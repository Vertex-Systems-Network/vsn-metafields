#!/usr/bin/env node

import fs from "node:fs";
import { pathToFileURL } from "node:url";
import pg from "pg";

const { Pool } = pg;
const API_VERSION = "2026-07";
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;

function fail(message) {
  throw new Error(message);
}

function emitEnv(name, value) {
  const path = process.env.GITHUB_ENV;
  if (!path) return;
  fs.appendFileSync(path, `${name}=${value}\n`, "utf8");
}

async function subscriptionProbe(shop, accessToken) {
  const response = await fetch(
    `https://${shop}/admin/api/${API_VERSION}/graphql.json`,
    {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": accessToken,
        "User-Agent": "vsn-metafields-production-token-refresh/1.0",
      },
      body: JSON.stringify({
        query: `
          query ProductionTokenRefreshProbe {
            currentAppInstallation {
              id
              activeSubscriptions {
                id
                status
                test
              }
            }
          }
        `,
      }),
      signal: AbortSignal.timeout(15000),
    }
  );

  const body = await response.text();
  let payload = {};
  try {
    payload = JSON.parse(body);
  } catch {
    payload = {};
  }

  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      activeSubscriptionCount: null,
    };
  }

  if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
    fail(`Admin GraphQL returned query errors for ${shop}.`);
  }

  const subscriptions =
    payload?.data?.currentAppInstallation?.activeSubscriptions;
  if (!Array.isArray(subscriptions)) {
    fail(`Admin GraphQL activeSubscriptions was unavailable for ${shop}.`);
  }

  return {
    ok: true,
    status: response.status,
    activeSubscriptionCount: subscriptions.length,
  };
}

export async function refreshOfflineToken({
  shop,
  refreshToken,
  clientId,
  clientSecret,
  beforeAttempt,
  fetchImpl = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxAttempts = MAX_ATTEMPTS,
}) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(shop) ||
      !refreshToken || !clientId || !clientSecret || typeof beforeAttempt !== "function" ||
      !Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS) {
    fail("Invalid offline token refresh configuration.");
  }
  let lastStatus = "transport";
  // Shopify permits recovery with the previously stored token after transient
  // failures until its replacement is refreshed, subject to the recovery window.
  // Recheck storage before every attempt; do not retry stale credentials.
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await beforeAttempt();
    let response;
    try {
      response = await fetchImpl(
        `https://${shop}/admin/oauth/access_token`,
        {
          method: "POST",
          redirect: "manual",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Accept: "application/json",
            "User-Agent": "vsn-metafields-production-token-refresh/1.0",
          },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "refresh_token",
            refresh_token: refreshToken,
          }),
          signal: AbortSignal.timeout(15000),
        }
      );
    } catch {
      lastStatus = "transport";
    }
    if (response) {
      lastStatus = response.status;
      if (response.ok) {
        let payload;
        try { payload = await response.json(); } catch { payload = null; }
        const accessToken = payload?.access_token;
        const nextRefreshToken = payload?.refresh_token;
        const expiresIn = payload?.expires_in;
        const refreshExpiresIn = payload?.refresh_token_expires_in;
        const scope = typeof payload?.scope === "string" && payload.scope ? payload.scope : null;
        if (typeof accessToken === "string" && accessToken &&
            typeof nextRefreshToken === "string" && nextRefreshToken &&
            Number.isSafeInteger(expiresIn) && expiresIn > 0 &&
            Number.isSafeInteger(refreshExpiresIn) && refreshExpiresIn > 0) {
          return { accessToken, refreshToken: nextRefreshToken, expiresIn, refreshExpiresIn, scope };
        }
        // A lost/truncated success response is recoverable within Shopify's
        // documented window, provided the same stored token remains eligible.
        lastStatus = "incomplete_response";
      } else if (response.status === 401) {
        fail("Offline token refresh rejected (HTTP 401); reconcile stored session and reauthorize if required.");
      } else if (response.status !== 429 && !(response.status >= 500 && response.status <= 599)) {
        fail(`Offline token refresh failed: HTTP ${response.status}.`);
      }
    }
    if (attempt < maxAttempts) await sleep(attempt * 1500);
  }
  fail(`Offline token refresh failed after ${maxAttempts} attempts: ${lastStatus}; reconcile stored session before rerun.`);
}

async function rotateAndPersist({ row, pool, clientId, clientSecret, rotate = refreshOfflineToken, clock = Date.now }) {
  const shop = row.shop;
  const refreshToken = row.refreshToken;
  // Persist the rotated pair before any independent network verification.
  // A failed verification must block release, not discard the new refresh token.
  const rotated = await rotate({
    shop,
    refreshToken,
    clientId,
    clientSecret,
    beforeAttempt: async () => {
      const current = await pool.query(
        'SELECT 1 FROM "Session" WHERE "id" = $1 AND "shop" = $2 AND "isOnline" = false AND "refreshToken" = $3 AND "refreshTokenExpires" > clock_timestamp() LIMIT 1',
        [row.id, shop, refreshToken],
      );
      if (current.rowCount !== 1) fail("Offline token state changed or expired; stop and reconcile before retrying.");
    },
  });

  const nextExpiresAt = new Date(clock() + rotated.expiresIn * 1000);
  const nextRefreshExpiresAt = new Date(
    clock() + rotated.refreshExpiresIn * 1000
  );

  const updated = await pool.query(
    `UPDATE "Session"
     SET "accessToken" = $1,
         "expires" = $2,
         "refreshToken" = $3,
         "refreshTokenExpires" = $4,
         "scope" = COALESCE($5, "scope")
     WHERE "id" = $6
       AND "refreshToken" = $7
       AND "shop" = $8
       AND "isOnline" = false
     RETURNING "id"`,
    [
      rotated.accessToken,
      nextExpiresAt,
      rotated.refreshToken,
      nextRefreshExpiresAt,
      rotated.scope,
      row.id,
      refreshToken,
      shop,
    ]
  );

  if (updated.rowCount !== 1) {
    fail(
      `Refreshed token pair could not be atomically persisted for ${shop}; stop and reconcile Session state before retrying.`
    );
  }

  return rotated;
}

// Transaction-scoped advisory locks work with Neon transaction pooling. Only
// callers taking this same lock participate; the Shopify SDK is not yet covered.
export async function rotatePersistAndVerify({ row, pool, clientId, clientSecret, rotate = refreshOfflineToken, probe = subscriptionProbe, clock = Date.now }) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(row?.shop || "")) fail("Invalid refresh shop.");
  const client = await pool.connect();
  let committed = false;
  let discardClient = false;
  let rotated;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '120s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const lock = await client.query(
      "SELECT pg_try_advisory_xact_lock(hashtext($1), hashtext($2)) AS held",
      ["vsn-offline-token-refresh-v1", row.shop],
    );
    if (lock.rows[0]?.held !== true) fail("Offline token refresh already in progress; reconcile before rerun.");
    rotated = await rotateAndPersist({ row, pool: client, clientId, clientSecret, rotate, clock });
    await client.query("COMMIT");
    committed = true;
  } catch (error) {
    // A failed or ambiguous COMMIT must stop release. Do not rotate again here.
    try { await client.query("ROLLBACK"); } catch { discardClient = true; }
    throw error;
  } finally {
    client.release(discardClient || !committed);
  }
  const shop = row.shop;
  const verify = await probe(shop, rotated.accessToken);
  if (!verify.ok) {
    fail(
      `Refreshed production offline token failed verification for ${shop}: HTTP ${verify.status}.`
    );
  }

  return verify;
}

// All existing offline sessions must be inventoried and probed before the
// first OAuth mutation. An expired access token may produce 401; it cannot
// prove that a newly issued credential will be accepted from this runner.
// 403 (or any other unexpected response) blocks admission even for expired
// tokens. This is a preflight, not an authorization to retry a failed release.
export async function preflightProductionTokenInventory(rows, { probe = subscriptionProbe, clock = Date.now } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) fail("No offline production Shopify sessions were found.");
  const seen = new Set();
  for (const row of rows) {
    const shop = row?.shop;
    if (typeof shop !== "string" || !/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(shop) ||
        seen.has(shop) || typeof row.accessToken !== "string" || !row.accessToken.trim() ||
        typeof row.refreshToken !== "string" || !row.refreshToken.trim() ||
        !row.expires || !Number.isFinite(new Date(row.expires).getTime()) ||
        !row.refreshTokenExpires || !Number.isFinite(new Date(row.refreshTokenExpires).getTime()) ||
        new Date(row.refreshTokenExpires).getTime() <= clock()) {
      fail("Production offline inventory is incomplete, duplicated or expired; reconcile before rotation.");
    }
    seen.add(shop);
  }
  let verified = 0, unauthorized = 0;
  for (const row of rows) {
    const result = await probe(row.shop, row.accessToken);
    if (result?.ok === true && result.status === 200) verified++;
    else if (result?.ok === false && result.status === 401) unauthorized++;
    else if (result?.ok === false && result.status === 403)
      fail("Production Admin API preflight denied (HTTP 403); no OAuth rotation attempted by this invocation. Verify authorized network access before recovery.");
    else fail("Production Admin API preflight failed; no OAuth rotation attempted by this invocation.");
  }
  return { verified, unauthorized, total: rows.length };
}

async function main({ preflightOnly = false } = {}) {
  const databaseUrl = process.env.DATABASE_URL || "";
  const clientId = process.env.SHOPIFY_API_KEY || "";
  const clientSecret = process.env.SHOPIFY_API_SECRET || "";

  if (
    !databaseUrl.startsWith("postgres://") &&
    !databaseUrl.startsWith("postgresql://")
  ) {
    fail("DATABASE_URL must be a PostgreSQL connection string.");
  }
  if (!clientId || !clientSecret) {
    fail("SHOPIFY_API_KEY and SHOPIFY_API_SECRET are required.");
  }

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 2,
    connectionTimeoutMillis: 10000,
    query_timeout: 10000,
  });

  let refreshed = 0;
  let unchanged = 0;

  try {
    const result = await pool.query(
      `SELECT "id", "shop", "accessToken", "expires", "refreshToken",
              "refreshTokenExpires", "scope"
       FROM "Session"
       WHERE "isOnline" = false
       ORDER BY "shop", "id"`
    );

    const preflight = await preflightProductionTokenInventory(result.rows);
    console.log("production_admin_preflight_verified_count=" + preflight.verified);
    console.log("production_admin_preflight_unauthorized_count=" + preflight.unauthorized);
    console.log("production_admin_preflight_inventory_count=" + preflight.total);
    console.log("production_admin_preflight=pass");
    if (preflightOnly) {
      console.log("production_oauth_rotation_attempted=false");
      console.log("production_provider_validity_verified=" + (preflight.unauthorized === 0));
      console.log("production_release_retry_authorized=false");
      return;
    }

    for (const row of result.rows) {
      const shop = String(row.shop || "");
      const accessToken = String(row.accessToken || "");
      const refreshToken = String(row.refreshToken || "");
      const expiresAt = row.expires ? new Date(row.expires) : null;
      const refreshExpiresAt = row.refreshTokenExpires
        ? new Date(row.refreshTokenExpires)
        : null;

      if (
        !/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(shop) ||
        !accessToken ||
        !refreshToken ||
        !expiresAt ||
        Number.isNaN(expiresAt.getTime()) ||
        !refreshExpiresAt ||
        Number.isNaN(refreshExpiresAt.getTime())
      ) {
        fail(`Expiring production offline token metadata is incomplete for ${shop || "unknown shop"}.`);
      }

      const now = Date.now();
      if (refreshExpiresAt.getTime() <= now) {
        fail(
          `Stored production refresh token has expired for ${shop}; merchant re-authorization is required.`
        );
      }

      const accessTokenFresh =
        expiresAt.getTime() - now > REFRESH_MARGIN_MS;

      if (accessTokenFresh) {
        const probe = await subscriptionProbe(shop, accessToken);
        if (probe.ok) {
          unchanged += 1;
          console.log(
            `production_offline_token_refresh_status=${shop}:still_valid`
          );
          continue;
        }
        if (probe.status !== 401) {
          fail(
            `Existing production offline token failed validation for ${shop}: HTTP ${probe.status}.`
          );
        }
      }

      const verify = await rotatePersistAndVerify({ row, pool, clientId, clientSecret });

      refreshed += 1;
      console.log(
        `production_offline_token_refresh_status=${shop}:refreshed_and_verified`
      );
      console.log(
        `production_offline_subscription_count=${shop}:${verify.activeSubscriptionCount}`
      );
    }

    const finalState = await pool.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (
                WHERE "accessToken" IS NOT NULL
                  AND "accessToken" <> ''
                  AND "expires" IS NOT NULL
                  AND "expires" > NOW()
                  AND "refreshToken" IS NOT NULL
                  AND "refreshToken" <> ''
                  AND "refreshTokenExpires" IS NOT NULL
                  AND "refreshTokenExpires" > NOW()
              )::int AS ready
       FROM "Session"
       WHERE "isOnline" = false`
    );

    const total = Number(finalState.rows[0]?.total ?? 0);
    const ready = Number(finalState.rows[0]?.ready ?? 0);
    if (total === 0 || total !== ready) {
      fail(
        `Production offline token refresh incomplete: ${ready}/${total} sessions are currently valid.`
      );
    }

    emitEnv(
      "SESSION_CREDENTIAL_REFRESH_PERFORMED",
      refreshed > 0 ? "true" : "false"
    );

    console.log(`production_offline_tokens_refreshed=${refreshed}`);
    console.log(`production_offline_tokens_unchanged=${unchanged}`);
    console.log(`production_offline_tokens_ready=${ready}/${total}`);
    console.log("production_offline_token_refresh=pass");
    console.log("production_token_credentials_logged=false");
    console.log("production_billing_mutation_performed=false");
    console.log("production_subscription_mutation_performed=false");
    console.log("production_schema_mutation_performed=false");
    console.log("production_merchant_reinstall_required=false");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--preflight"))
    fail("Unknown production token refresh operation.");
  if (args[0] === "--preflight") {
    try { await main({ preflightOnly: true }); }
    catch {
      console.error("Production read-only Admin API preflight failed; no OAuth rotation attempted; retry not authorized.");
      process.exitCode = 1;
    }
  } else await main();
}

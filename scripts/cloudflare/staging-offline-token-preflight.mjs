import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { rotatePersistAndVerify } from "../database/refresh-production-offline-tokens.mjs";

const SHOP = "staging-oath3rth.myshopify.com";
const APP_URL = "https://vsn-metafields-staging.vertexsystemsnetwork.workers.dev";
const ENDPOINT = "ep-snowy-surf-b3gxl2wf";
const VERSION = "2026-07";
const MIN_VALID_MS = 5 * 60 * 1000;

export function hasRequiredScopes(granted, required) {
  if (!Array.isArray(granted) || !Array.isArray(required) || !required.length) return false;
  const available = new Set(granted.filter((x) => typeof x === "string" && x.trim()).map((x) => x.trim()));
  return required.every((x) => available.has(x));
}

export function verifyStagingConfig(env, productionClientId) {
  if (env.STAGING_SHOP !== SHOP || env.SHOPIFY_APP_URL !== APP_URL ||
      !env.SHOPIFY_API_KEY || !env.SHOPIFY_API_SECRET ||
      env.SHOPIFY_API_KEY === productionClientId || !productionClientId)
    throw new Error("Dedicated staging Shopify app identity required.");
  const requiredScopes = String(env.SCOPES || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!hasRequiredScopes(requiredScopes, ["read_products", "write_products", "read_orders",
    "write_metaobjects", "write_metaobject_definitions"]))
    throw new Error("Staging required Shopify scopes are incomplete.");
  const urls = [env.DATABASE_URL, env.DIRECT_URL].map((v) => {
    try { return new URL(v); } catch { throw new Error("Staging Neon connection URL is invalid."); }
  });
  if (!urls.every((u) => ["postgres:", "postgresql:"].includes(u.protocol)))
    throw new Error("Staging database must be PostgreSQL.");
  if (!urls[0].hostname.startsWith(ENDPOINT + "-pooler.") ||
      !urls[1].hostname.startsWith(ENDPOINT + ".") ||
      !urls.every((u) => u.hostname.endsWith(".neon.tech")))
    throw new Error("Staging databases must use the isolated Neon endpoint and pooled/direct pairing.");
  return { shop: SHOP, appKey: env.SHOPIFY_API_KEY, appSecret: env.SHOPIFY_API_SECRET,
    requiredScopes, databaseUrl: env.DATABASE_URL };
}

export function parseTokenResponse(payload) {
  const accessToken = payload?.access_token;
  const refreshToken = payload?.refresh_token;
  const expiresIn = payload?.expires_in;
  const refreshExpiresIn = payload?.refresh_token_expires_in;
  if (typeof accessToken !== "string" || !accessToken ||
      typeof refreshToken !== "string" || !refreshToken ||
      !Number.isSafeInteger(expiresIn) || expiresIn <= 0 ||
      !Number.isSafeInteger(refreshExpiresIn) || refreshExpiresIn <= 0)
    throw new Error("Staging OAuth refresh did not return a complete expiring token pair.");
  return { accessToken, refreshToken, expiresIn, refreshExpiresIn,
    scope: typeof payload.scope === "string" && payload.scope ? payload.scope : null };
}

export function verifyShopifyInstallation(payload, appKey, requiredScopes) {
  if (Array.isArray(payload?.errors) && payload.errors.length)
    throw new Error("Staging Shopify Admin returned a GraphQL authorization error.");
  const installation = payload?.data?.currentAppInstallation;
  if (installation?.app?.apiKey !== appKey)
    throw new Error("Staging OAuth token belongs to a different Shopify app.");
  const handles = installation?.accessScopes;
  if (!Array.isArray(handles) || !hasRequiredScopes(handles.map((s) => s?.handle), requiredScopes))
    throw new Error("Staging Shopify did not confirm all required installed scopes.");
  if (!Array.isArray(installation.activeSubscriptions))
    throw new Error("Staging Shopify subscription access is unverified.");
  return installation.activeSubscriptions.length;
}

async function probeShopify(fetchImpl, shop, token, config) {
  const response = await fetchImpl("https://" + shop + "/admin/api/" + VERSION + "/graphql.json", {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query: "query StagingOfflinePreflight { currentAppInstallation { app { apiKey } accessScopes { handle } activeSubscriptions { id status } } }" }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    if (response.status === 401) return { authorized: false };
    throw new Error("Staging Shopify token probe failed with HTTP " + response.status + ".");
  }
  let json;
  try { json = await response.json(); }
  catch { throw new Error("Staging Shopify token probe returned invalid JSON."); }
  const count = verifyShopifyInstallation(json, config.appKey, config.requiredScopes);
  return { authorized: true, subscriptionCount: count };
}

export async function reconcileStagingOfflineToken(config, { pool, fetchImpl = fetch, clock = Date.now }) {
  if (config.shop !== SHOP) throw new Error("Dedicated staging shop required.");
  const found = await pool.query(
    'SELECT "id","shop","accessToken","expires","refreshToken","refreshTokenExpires","scope" FROM "Session" WHERE "shop"=$1 AND "isOnline"=false',
    [config.shop],
  );
  if (found.rows.length !== 1)
    throw new Error("Expected exactly one dedicated staging Shopify offline session.");
  const row = found.rows[0], now = clock();
  if (!row.accessToken || !row.refreshToken ||
      !row.refreshTokenExpires || new Date(row.refreshTokenExpires).getTime() <= now)
    throw new Error("Staging refresh token missing or expired; reauthorization required.");
  const currentScopes = String(row.scope || "").split(",").map((s) => s.trim());
  if (row.expires && new Date(row.expires).getTime() - now > MIN_VALID_MS &&
      hasRequiredScopes(currentScopes, config.requiredScopes)) {
    const existing = await probeShopify(fetchImpl, config.shop, row.accessToken, config);
    if (existing.authorized) return { refreshed: false, verified: true,
      subscriptionCount: existing.subscriptionCount };
  }

  // Participate in the same per-shop transaction lock and commit-before-probe
  // protocol as the release CLI. Keep the staging identity/scopes proof.
  // This is not a lock around the SDK's internal OAuth/token exchange yet.
  const installed = await rotatePersistAndVerify({
    row, pool, clientId: config.appKey, clientSecret: config.appSecret, clock,
    rotate: async ({ beforeAttempt }) => {
      await beforeAttempt();
      const refresh = await fetchImpl("https://" + config.shop + "/admin/oauth/access_token", {
        method: "POST",
        redirect: "manual",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          client_id: config.appKey, client_secret: config.appSecret,
          grant_type: "refresh_token", refresh_token: row.refreshToken,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!refresh.ok)
        throw new Error("Staging Shopify offline OAuth refresh failed with HTTP " + refresh.status + ".");
      let tokenBody;
      try { tokenBody = await refresh.json(); }
      catch { throw new Error("Staging Shopify OAuth returned invalid JSON."); }
      return parseTokenResponse(tokenBody);
    },
    probe: async (shop, accessToken) => {
      const verified = await probeShopify(fetchImpl, shop, accessToken, config);
      if (!verified.authorized)
        throw new Error("Rotated staging token was rejected by Shopify.");
      return { ok: true, status: 200, activeSubscriptionCount: verified.subscriptionCount };
    },
  });
  return { refreshed: true, verified: true, subscriptionCount: installed.activeSubscriptionCount };
}

async function main() {
  const toml = readFileSync("shopify.app.toml", "utf8");
  const clientId = toml.match(/^client_id\s*=\s*"([^"]+)"/m)?.[1];
  const config = verifyStagingConfig(process.env, clientId);
  const pool = new Pool({ connectionString: config.databaseUrl, max: 2,
    connectionTimeoutMillis: 10000, query_timeout: 10000 });
  try {
    const result = await reconcileStagingOfflineToken(config, { pool });
    console.log("staging_offline_token_verified=pass");
    console.log("staging_offline_token_rotated=" + result.refreshed);
    console.log("staging_subscription_read_count=" + result.subscriptionCount);
    console.log("token_credentials_logged=false");
    console.log("production_credentials_or_sessions_touched=false");
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

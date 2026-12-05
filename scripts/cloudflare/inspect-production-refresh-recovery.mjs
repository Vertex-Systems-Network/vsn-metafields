#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { readProductionIdentity } from "../../app/production-identity.server.js";
import { MAX_PRODUCTION_AUDIT_SHOPS } from "../../app/production-release-audit.server.js";
import { validProductionRefreshScopes } from "../../app/production-refresh-scopes.server.js";
const counts = ["shop_count", "offline_row_count", "invalid_identity_count", "duplicate_row_count",
  "missing_pair_count", "invalid_refresh_expiry_count", "expired_access_count", "near_expiry_count",
  "missing_scope_count"];
const whole = value => Number.isSafeInteger(value) && value >= 0;

// No credential, shop domain, session ID, or provider response crosses the
// SQL boundary. A database-enforced read-only snapshot is not OAuth proof.
export async function inspectRecoverySnapshot(client, stagingShop, requiredScopes, { legacy = false } = {}) {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    await client.query("SET LOCAL statement_timeout = '10s'");
    const inventory = await client.query(`
      WITH bounded AS (
        SELECT "id", "shop", "accessToken", "refreshToken", "expires", "refreshTokenExpires", "scope"
        FROM public."Session" WHERE "isOnline" = false
        ORDER BY "id" LIMIT $3
      ), inspected AS (
        SELECT *, CURRENT_TIMESTAMP AT TIME ZONE 'UTC' AS observed_at,
          regexp_split_to_array(btrim(COALESCE("scope", '')), '[[:space:]]*,[[:space:]]*') AS granted_scopes FROM bounded
      )
      SELECT count(DISTINCT "shop")::int AS shop_count,
        count(*)::int AS offline_row_count,
        count(*) FILTER (WHERE "shop" !~ '^[a-z0-9][a-z0-9-]{0,62}\\.myshopify\\.com$'
          OR "shop" = $1 OR "id" <> 'offline_' || "shop")::int AS invalid_identity_count,
        (count(*) - count(DISTINCT "shop"))::int AS duplicate_row_count,
        count(*) FILTER (WHERE COALESCE(btrim("accessToken"), '') = ''
          OR COALESCE(btrim("refreshToken"), '') = '')::int AS missing_pair_count,
        count(*) FILTER (WHERE "refreshTokenExpires" IS NULL OR "refreshTokenExpires" <= observed_at)::int AS invalid_refresh_expiry_count,
        count(*) FILTER (WHERE "expires" IS NULL OR "expires" <= observed_at)::int AS expired_access_count,
        count(*) FILTER (WHERE "expires" > observed_at AND "expires" <= observed_at + interval '5 minutes')::int AS near_expiry_count,
        count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM unnest($2::text[]) AS required(scope)
          WHERE NOT (required.scope = ANY(granted_scopes) OR
            (left(required.scope, 5) = 'read_' AND ('write_' || substr(required.scope, 6)) = ANY(granted_scopes)))
        ))::int AS missing_scope_count
      FROM inspected
    `, [stagingShop, requiredScopes, MAX_PRODUCTION_AUDIT_SHOPS + 1]);
    let gateAvailable = true;
    if (legacy) {
      const schema = await client.query(`SELECT to_regclass('public."ReleaseRefreshGate"') IS NOT NULL AS gate_available`);
      if (schema.rows.length !== 1 || typeof schema.rows[0]?.gate_available !== "boolean")
        throw new Error("Recovery gate schema observation invalid.");
      gateAvailable = schema.rows[0].gate_available;
    }
    const gate = gateAvailable ? await client.query(`
      SELECT GREATEST(0, CEIL(EXTRACT(EPOCH FROM
        ("lastAcceptedAt" + interval '15 minutes' - (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')))))::int AS cooldown_seconds
      FROM public."ReleaseRefreshGate" WHERE "id" = 'production-offline-refresh-v1'
    `) : { rows: [] };
    const row = inventory.rows[0];
    const cooldown = gate.rows[0]?.cooldown_seconds ?? 0;
    if (inventory.rows.length !== 1 || !row || counts.some(key => !whole(row[key])) ||
        row.shop_count > row.offline_row_count || counts.slice(2).some(key => row[key] > row.offline_row_count) ||
        gate.rows.length > 1 || !whole(cooldown))
      throw new Error("Recovery snapshot shape invalid.");
    const aggregate = Object.fromEntries(counts.map(key => [key, row[key]]));
    const complete = row.offline_row_count >= 1 && row.offline_row_count <= MAX_PRODUCTION_AUDIT_SHOPS;
    const storedReady = complete && counts.slice(2).every(key => row[key] === 0);
    await client.query("COMMIT");
    return { ...aggregate, inventory_complete: complete, stored_credentials_ready: storedReady,
      cooldown_seconds: gateAvailable ? cooldown : null,
      refresh_claim_present: gateAvailable ? gate.rows.length === 1 : null,
      ...(legacy ? { gate_schema_present: gateAvailable, inspection_mode: "legacy" } : {}),
      provider_verified: false, retry_authorized: false };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* discard connection in caller */ }
    throw error;
  }
}

// Existing certified production identity, existing direct URL, explicit inspect
// only. No automatic recovery, claim reset, token refresh, or Admin API call.
export async function inspectProductionRecovery(env, { clientFactory, legacy = false } = {}) {
  const identity = readProductionIdentity(env);
  const flags = ["VSN_COORDINATED_OFFLINE_AUTH", "VSN_PRODUCTION_WORKER_REFRESH", "VSN_PRODUCTION_WORKER_AUDIT"];
  if (!identity || !validProductionRefreshScopes(env.SCOPES) ||
      (legacy ? !flags.every(key => !env[key] || env[key] === "0") :
        !flags.every(key => env[key] === "1")))
    throw new Error("Certified coordinated production recovery identity or explicit legacy inspection required.");
  const scopes = env.SCOPES.split(",");
  let client;
  try {
    if (clientFactory) client = await clientFactory(env.DIRECT_URL);
    else {
      const { default: pg } = await import("pg");
      client = new pg.Client({ connectionString: env.DIRECT_URL, connectionTimeoutMillis: 10000, query_timeout: 15000 });
    }
    await client.connect();
    return await inspectRecoverySnapshot(client, identity.stagingShop, scopes, { legacy });
  } finally {
    if (client) await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3 || !["--inspect", "--inspect-legacy"].includes(process.argv[2]))
      throw new Error("Explicit inspect operation required.");
    const result = await inspectProductionRecovery(process.env, { legacy: process.argv[2] === "--inspect-legacy" });
    console.log(JSON.stringify(result));
    // Inspection success is not a successful release or permission to retry.
  } catch {
    console.error("Production read-only recovery inspection failed; no retry authorized.");
    process.exitCode = 1;
  }
}

import test from "node:test";
import assert from "node:assert/strict";
import { rotatePersistAndVerify, refreshOfflineToken, preflightProductionTokenInventory } from "../../scripts/database/refresh-production-offline-tokens.mjs";

const row = { id: "offline_example", shop: "example.myshopify.com", refreshToken: "old-test-refresh" };
const rotated = { accessToken: "new-test-access", refreshToken: "new-test-refresh", expiresIn: 3600, refreshExpiresIn: 86400, scope: "read_products" };
function fixture({ rowCount = 1, probeError = false, persistError = false, lockHeld = true, commitError = false } = {}) {
  const events = [];
  const input = { row, clientId: "test-id", clientSecret: "test-secret", clock: () => 1000000,
    rotate: async () => { events.push("rotate"); return rotated; },
    pool: { query: async (sql, values) => {
      events.push("persist");
      assert.match(sql, /AND "refreshToken" = \$7/);
      assert.match(sql, /AND "shop" = \$8/);
      assert.deepEqual(values, [rotated.accessToken, new Date(4600000), rotated.refreshToken, new Date(87400000), rotated.scope, row.id, row.refreshToken, row.shop]);
      if (persistError) throw new Error("database unavailable");
      return { rowCount };
    } },
    probe: async (shop, token) => {
      events.push("probe");
      assert.equal(shop, row.shop);
      assert.equal(token, rotated.accessToken);
      return { ok: !probeError, status: probeError ? 403 : 200, activeSubscriptionCount: 1 };
    }
  };
  input.pool.connect = async () => ({
    query: async (sql, values) => {
      if (sql.startsWith("BEGIN")) { events.push("begin"); return {}; }
      if (sql.startsWith("SET LOCAL")) return {};
      if (sql.includes("pg_try_advisory_xact_lock")) {
        events.push("lock");
        assert.deepEqual(values, ["vsn-offline-token-refresh-v1", row.shop]);
        return { rows: [{ held: lockHeld }] };
      }
      if (sql === "COMMIT") { events.push("commit"); if (commitError) throw new Error("commit failed"); return {}; }
      if (sql === "ROLLBACK") { events.push("rollback"); return {}; }
      return input.pool.query(sql, values);
    },
    release: (destroy) => events.push(destroy ? "discard" : "release"),
  });
  return { input, events };
}

test("rotated offline token pair is persisted before verification", async () => {
  const { input, events } = fixture();
  assert.equal((await rotatePersistAndVerify(input)).ok, true);
  assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "commit", "release", "probe"]);
});
test("blocked subscription probe fails release only after the new pair is persisted", async () => {
  const { input, events } = fixture({ probeError: true });
  await assert.rejects(rotatePersistAndVerify(input), /HTTP 403/);
  assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "commit", "release", "probe"]);
});
test("CAS mismatch or database failure stops without probing or rotating again", async () => {
  for (const opt of [{ rowCount: 0 }, { persistError: true }]) {
    const { input, events } = fixture(opt);
    await assert.rejects(rotatePersistAndVerify(input));
    assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "rollback", "discard"]);
  }
});

const refreshInput = { shop: row.shop, refreshToken: row.refreshToken, clientId: "test-id", clientSecret: "test-secret", sleep: async () => {}, beforeAttempt: async () => {} };
const success = () => Response.json({ access_token: rotated.accessToken, refresh_token: rotated.refreshToken, expires_in: rotated.expiresIn, refresh_token_expires_in: rotated.refreshExpiresIn, scope: rotated.scope });
test("documented transient OAuth retry rechecks stored state before every attempt", async () => {
  for (const first of [() => { throw new Error("network"); }, () => new Response(null, { status: 429 }), () => new Response(null, { status: 503 }), () => new Response("truncated", { status: 200 })]) {
    let attempts = 0, checks = 0;
    const result = await refreshOfflineToken({ ...refreshInput, beforeAttempt: async () => { checks++; }, fetchImpl: async (url, init) => {
      assert.equal(url, "https://" + row.shop + "/admin/oauth/access_token");
      assert.equal(init.redirect, "manual");
      assert.equal(init.body.get("refresh_token"), row.refreshToken);
      return ++attempts === 1 ? first() : success();
    } });
    assert.deepEqual(result, rotated);
    assert.equal(attempts, 2);
    assert.equal(checks, 2);
  }
});
test("permanent OAuth failures and redirects never retry or expose upstream content", async () => {
  for (const status of [302, 400, 401, 403, 404]) {
    let attempts = 0;
    await assert.rejects(refreshOfflineToken({ ...refreshInput, fetchImpl: async () => { attempts++; return new Response("sensitive upstream body", { status }); } }), (e) => e.message.includes(String(status)) && !e.message.includes("sensitive"));
    assert.equal(attempts, 1);
  }
});
test("changed token state blocks another request and retries are bounded", async () => {
  let checks = 0, calls = 0;
  await assert.rejects(refreshOfflineToken({ ...refreshInput, beforeAttempt: async () => { if (++checks === 2) throw new Error("state changed"); }, fetchImpl: async () => { calls++; return new Response(null, { status: 503 }); } }), /state changed/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(refreshOfflineToken({ ...refreshInput, fetchImpl: async () => { calls++; return new Response(null, { status: 503 }); } }), /after 3 attempts/);
  assert.equal(calls, 3);
});
test("invalid shop cannot send refresh credentials to another host", async () => {
  await assert.rejects(refreshOfflineToken({ ...refreshInput, shop: "attacker.example/path.myshopify.com", fetchImpl: async () => assert.fail("unexpected outbound call") }), /Invalid/);
});
test("rotation checks the exact unexpired stored refresh token before OAuth", async () => {
  const { input, events } = fixture();
  const originalQuery = input.pool.query;
  input.pool.query = async (sql, values) => {
    if (sql.startsWith("SELECT 1")) {
      events.push("check");
      assert.match(sql, /"refreshTokenExpires" > clock_timestamp\(\)/);
      assert.deepEqual(values, [row.id, row.shop, row.refreshToken]);
      return { rowCount: 0 };
    }
    return originalQuery(sql, values);
  };
  input.rotate = async ({ beforeAttempt }) => { await beforeAttempt(); assert.fail("stale token must not rotate"); };
  await assert.rejects(rotatePersistAndVerify(input), /state changed or expired/);
  assert.deepEqual(events, ["begin", "lock", "check", "rollback", "discard"]);
});

test("contended release refresh lock stops before OAuth and releases transaction", async () => {
  const { input, events } = fixture({ lockHeld: false });
  await assert.rejects(rotatePersistAndVerify(input), /already in progress/);
  assert.deepEqual(events, ["begin", "lock", "rollback", "discard"]);
});
test("ambiguous commit stops release without probing or repeating OAuth", async () => {
  const { input, events } = fixture({ commitError: true });
  await assert.rejects(rotatePersistAndVerify(input), /commit failed/);
  assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "commit", "rollback", "discard"]);
});

import { inspectRecoverySnapshot, inspectProductionRecovery } from "../../scripts/cloudflare/inspect-production-refresh-recovery.mjs";
const recoveryEnv = { APP_ENV: "production", VSN_DB_TARGET: "neon",
  SHOPIFY_APP_URL: "https://ci-prod.example.workers.dev", PRODUCTION_APP_URL: "https://ci-prod.example.workers.dev",
  SHOPIFY_API_KEY: "ci-prod", PRODUCTION_SHOPIFY_API_KEY: "ci-prod", SHOPIFY_API_SECRET: "synthetic",
  APP_COMMIT_SHA: "a".repeat(40), STAGING_APP_URL: "https://ci-stage.example.workers.dev",
  STAGING_SHOP: "ci-stage.myshopify.com", STAGING_NEON_ENDPOINT_ID: "ep-ci-stage", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
  DATABASE_URL: "postgresql://ci@ep-ci-prod-pooler.region.neon.tech/db", DIRECT_URL: "postgresql://ci@ep-ci-prod.region.neon.tech/db",
  VSN_COORDINATED_OFFLINE_AUTH: "1", VSN_PRODUCTION_WORKER_REFRESH: "1", VSN_PRODUCTION_WORKER_AUDIT: "1",
  SCOPES: "read_products,write_products,read_orders,write_metaobjects,write_metaobject_definitions" };
const recoveryRow = { shop_count: 2, offline_row_count: 2, invalid_identity_count: 0, duplicate_row_count: 0,
  missing_pair_count: 0, invalid_refresh_expiry_count: 0, expired_access_count: 0, near_expiry_count: 0,
  missing_scope_count: 0 };
function recoveryClient({ row = recoveryRow, cooldown = 100, fail = false } = {}) {
  const events = [];
  return { events, client: { connect: async () => events.push("connect"), end: async () => events.push("end"),
    query: async (sql, params) => {
      if (sql.includes("WITH bounded")) {
        events.push("inventory");
        assert.deepEqual(params, [recoveryEnv.STAGING_SHOP, recoveryEnv.SCOPES.split(","), 21]);
        if (fail) throw Error("private provider data");
        return { rows: [{ ...row, accessToken: "must-not-export" }] };
      }
      if (sql.includes('FROM public."ReleaseRefreshGate"')) {
        events.push("gate");
        return { rows: cooldown === null ? [] : [{ cooldown_seconds: cooldown }] };
      }
      events.push(sql);
      return {};
    } } };
}

test("recovery inspection is explicitly production-only, read-only, aggregate and never authorizes retry", async () => {
  const h = recoveryClient();
  const result = await inspectProductionRecovery(recoveryEnv, { clientFactory: async url => {
    assert.equal(url, recoveryEnv.DIRECT_URL);
    return h.client;
  } });
  assert.deepEqual(result, { ...recoveryRow, inventory_complete: true, stored_credentials_ready: true,
    cooldown_seconds: 100, refresh_claim_present: true, provider_verified: false, retry_authorized: false });
  assert.deepEqual(h.events, ["connect", "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    "SET LOCAL statement_timeout = '10s'", "inventory", "gate", "COMMIT", "end"]);
  for (const override of [{ APP_ENV: "staging" }, { DIRECT_URL: recoveryEnv.DATABASE_URL },
    { VSN_PRODUCTION_WORKER_REFRESH: "0" }, { SCOPES: "read_products" }])
    await assert.rejects(inspectProductionRecovery({ ...recoveryEnv, ...override }, {
      clientFactory: async () => assert.fail("Unexpected DB connection"),
    }), /certified coordinated production/i);
});

test("recovery inspection identifies partial readiness and capacity without claiming provider proof", async () => {
  for (const row of [{ ...recoveryRow, expired_access_count: 1 }, { ...recoveryRow, near_expiry_count: 1 },
    { ...recoveryRow, missing_pair_count: 1 }, { ...recoveryRow, missing_scope_count: 1 },
    { ...recoveryRow, offline_row_count: 21, shop_count: 21 }]) {
    const h = recoveryClient({ row, cooldown: null });
    const result = await inspectRecoverySnapshot(h.client, recoveryEnv.STAGING_SHOP, recoveryEnv.SCOPES.split(","));
    assert.equal(result.stored_credentials_ready, false);
    assert.equal(result.provider_verified, false);
    assert.equal(result.retry_authorized, false);
    assert.equal(result.refresh_claim_present, false);
  }
  const h = recoveryClient({ fail: true });
  await assert.rejects(inspectRecoverySnapshot(h.client, recoveryEnv.STAGING_SHOP, recoveryEnv.SCOPES.split(",")));
  assert.equal(h.events.at(-1), "ROLLBACK");
});

const admissionRows = [
  { ...row, accessToken: "synthetic-first", expires: new Date(1), refreshTokenExpires: new Date(2000000) },
  { ...row, id: "offline_second", shop: "second.myshopify.com", accessToken: "synthetic-second",
    expires: new Date(1), refreshTokenExpires: new Date(2000000) },
];
test("expired access still receives read-only preflight and any later merchant 403 denies the whole inventory", async () => {
  const calls = [];
  await assert.rejects(preflightProductionTokenInventory(admissionRows, {
    clock: () => 1000000, probe: async (shop, token) => {
      calls.push([shop, token]);
      return { ok: false, status: calls.length === 1 ? 401 : 403 };
    },
  }), /HTTP 403.*no OAuth rotation attempted/);
  assert.deepEqual(calls, admissionRows.map(row => [row.shop, row.accessToken]));
});
test("inventory defects fail before any provider request; 401 is not provider proof", async () => {
  for (const invalid of [{ ...admissionRows[1], shop: admissionRows[0].shop },
    { ...admissionRows[1], refreshTokenExpires: new Date(1) },
    { ...admissionRows[1], accessToken: "" }]) {
    await assert.rejects(preflightProductionTokenInventory([admissionRows[0], invalid], {
      clock: () => 1000000, probe: async () => assert.fail("unexpected request"),
    }), /inventory/);
  }
  const result = await preflightProductionTokenInventory(admissionRows, {
    clock: () => 1000000, probe: async shop => shop === row.shop ? { ok: true, status: 200 } : { ok: false, status: 401 },
  });
  assert.deepEqual(result, { verified: 1, unauthorized: 1, total: 2 });
  for (const status of [302, 429, 500]) {
    await assert.rejects(preflightProductionTokenInventory(admissionRows, {
      clock: () => 1000000, probe: async () => ({ ok: false, status }),
    }), /no OAuth rotation attempted/);
  }
});

test("legacy inspection tolerates a genuinely missing gate schema without asserting cooldown or retry readiness", async () => {
  const legacyEnv = { ...recoveryEnv, VSN_COORDINATED_OFFLINE_AUTH: "0",
    VSN_PRODUCTION_WORKER_REFRESH: "0", VSN_PRODUCTION_WORKER_AUDIT: "0" };
  const h = recoveryClient();
  const query = h.client.query;
  h.client.query = async (sql, params) => {
    if (sql.includes("to_regclass")) { h.events.push("schema"); return { rows: [{ gate_available: false }] }; }
    return query(sql, params);
  };
  const result = await inspectProductionRecovery(legacyEnv, { legacy: true, clientFactory: async () => h.client });
  assert.equal(result.gate_schema_present, false);
  assert.equal(result.cooldown_seconds, null);
  assert.equal(result.refresh_claim_present, null);
  assert.equal(result.retry_authorized, false);
  assert.equal(result.provider_verified, false);
  assert.equal(h.events.includes("gate"), false);
  await assert.rejects(inspectProductionRecovery(recoveryEnv, { legacy: true,
    clientFactory: async () => assert.fail("Legacy mode must not accept coordinated flags"),
  }), /explicit legacy inspection/);
  await assert.rejects(inspectProductionRecovery({ ...legacyEnv, SCOPES: legacyEnv.SCOPES + ",read_products" }, { legacy: true,
    clientFactory: async () => assert.fail("Invalid scope contract"),
  }), /explicit legacy inspection/);
});

import { hasGrantedProductionScopes } from "../../app/production-refresh-scopes.server.js";
import { recoverProductionCanary, proveCanaryInstallation } from "../../scripts/database/recover-production-offline-canary.mjs";

test("Shopify write grants imply only matching read grants; configured scope contract remains unchanged", () => {
  const required = recoveryEnv.SCOPES.split(",");
  const granted = required.filter(s => s !== "read_products");
  assert.equal(hasGrantedProductionScopes(granted, required), true);
  assert.equal(hasGrantedProductionScopes(granted.join(", "), required), true);
  assert.equal(hasGrantedProductionScopes(granted.filter(s => s !== "write_products").concat("read_products"), required), false);
  assert.equal(hasGrantedProductionScopes(granted.filter(s => s !== "read_orders"), required), false);
  assert.equal(hasGrantedProductionScopes([null], required), false);
});

test("canary OAuth uses a single attempt even on transient failure", async () => {
  let calls = 0;
  await assert.rejects(refreshOfflineToken({ ...refreshInput, maxAttempts: 1,
    fetchImpl: async () => { calls++; return new Response(null, { status: 503 }); } }), /after 1 attempts/);
  assert.equal(calls, 1);
});

function canaryFixture({ status = 200, fresh = false, missingScope = false, wrongApp = false } = {}) {
  const now = 1000000, events = [];
  const granted = recoveryEnv.SCOPES.split(",").filter(s => s !== "read_products");
  const env = { ...recoveryEnv, VSN_COORDINATED_OFFLINE_AUTH: "0", VSN_PRODUCTION_WORKER_AUDIT: "0",
    VSN_PRODUCTION_WORKER_REFRESH: "0", PRODUCTION_RECOVERY_OPERATION: "RECOVER_ONE_PRODUCTION_OFFLINE_SESSION" };
  const rows = ["one.myshopify.com", "two.myshopify.com"].map(shop => ({ shop, id: "offline_" + shop,
    accessToken: fresh ? "fresh-test" : "expired-test", refreshToken: "stored-test",
    expires: new Date(fresh ? now + 3600000 : now - 1), refreshTokenExpires: new Date(now + 86400000), scope: granted.join(",") }));
  const pool = { query: async (_sql, values) => { assert.deepEqual(values, [21]); events.push("inventory"); return { rows }; },
    connect: async () => ({ query: async (sql, values) => {
      if (sql.startsWith("BEGIN")) events.push("begin");
      else if (sql.includes("pg_try_advisory_xact_lock")) { assert.equal(values[1], rows[0].shop); return { rows: [{ held: true }] }; }
      else if (sql.startsWith("SELECT 1")) return { rowCount: 1 };
      else if (sql.startsWith('UPDATE "Session"')) { assert.equal(values[7], rows[0].shop); events.push("persist"); return { rowCount: 1 }; }
      else if (sql === "COMMIT") events.push("commit");
      return {};
    }, release: () => {} }) };
  const fetchImpl = async (url, init) => {
    if (url.endsWith("/healthz")) return Response.json({ ok: true, commitSha: "a".repeat(40) });
    const shop = new URL(url).hostname;
    if (url.endsWith("/admin/oauth/access_token")) {
      events.push("oauth:" + shop);
      return Response.json({ access_token: "new-test", refresh_token: "new-refresh", expires_in: 3600,
        refresh_token_expires_in: 86400, scope: granted.join(",") });
    }
    if (init.headers["X-Shopify-Access-Token"] === "expired-test") return new Response(null, { status: 401 });
    events.push("proof:" + shop);
    if (status !== 200) return new Response(null, { status });
    return Response.json({ data: { currentAppInstallation: { app: { apiKey: wrongApp ? "foreign" : env.SHOPIFY_API_KEY },
      accessScopes: (missingScope ? ["read_products"] : granted).map(handle => ({ handle })), activeSubscriptions: [] } } });
  };
  return { env, options: { pool, fetchImpl, clock: () => now }, events };
}

test("legacy recovery canary commits exactly one deterministic pair before provider proof and never authorizes release", async () => {
  const h = canaryFixture();
  const result = await recoverProductionCanary(h.env, h.options);
  assert.deepEqual(result, { inventory_count: 2, verified_count: 1, rotated_count: 1,
    provider_verified: true, subscription_count: 0, release_authorized: false, retry_authorized: false });
  assert.deepEqual(h.events, ["inventory", "begin", "oauth:one.myshopify.com", "persist", "commit", "proof:one.myshopify.com"]);
  const fresh = canaryFixture({ fresh: true });
  assert.equal((await recoverProductionCanary(fresh.env, fresh.options)).rotated_count, 0);
  assert.equal(fresh.events.some(e => e.startsWith("oauth:")), false);
});

test("canary denies missing explicit intent and stops after one committed pair on failed proof", async () => {
  const h = canaryFixture();
  await assert.rejects(recoverProductionCanary({ ...h.env, PRODUCTION_RECOVERY_OPERATION: "" }, h.options), /certified legacy/i);
  assert.deepEqual(h.events, []);
  for (const config of [{ status: 403 }, { missingScope: true }, { wrongApp: true }]) {
    const broken = canaryFixture(config);
    await assert.rejects(recoverProductionCanary(broken.env, broken.options));
    assert.equal(broken.events.filter(e => e.startsWith("oauth:")).length, 1);
    assert.equal(broken.events.includes("commit"), true);
  }
});

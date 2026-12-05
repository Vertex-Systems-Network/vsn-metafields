import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { signStagingAudit } from "../../app/release-subscription-audit.server.js";
import { handleStagingReleaseRefresh, REFRESH_PATH, signStagingRefresh, refreshRuntimeMismatch } from "../../app/staging-release-refresh.server.js";
import { reconcileWorkerOfflineToken } from "../../app/staging-worker-offline-token.server.js";
import { readStagingIdentity } from "../../app/staging-identity.server.js";
const STAGING_ORIGIN = "https://ci-stage.example.workers.dev";
const STAGING_SHOP = "ci-stage.myshopify.com";
const now = 1796330000000, stamp = String(now / 1000);
const required = "read_products,write_products,read_orders,write_metaobjects,write_metaobject_definitions";
const env = { APP_ENV: "staging", SHOPIFY_APP_URL: STAGING_ORIGIN,
  STAGING_APP_URL: STAGING_ORIGIN, STAGING_SHOP, PRODUCTION_SHOP: "ci-prod.myshopify.com",
  PRODUCTION_SHOPIFY_API_KEY: "ci-prod", STAGING_NEON_ENDPOINT_ID: "ep-ci-stage",
  PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod", DIRECT_URL: "postgresql://ci@ep-ci-stage.region.neon.tech/db", SHOPIFY_API_KEY: "ci-stage",
  SHOPIFY_API_SECRET: "ci-shopify", APP_COMMIT_SHA: "a".repeat(40),
  VSN_COORDINATED_OFFLINE_AUTH: "1", VSN_STAGING_WORKER_REFRESH: "1",
  SCOPES: required,
  DATABASE_URL: "postgresql://ci@ep-ci-stage-pooler.region.neon.tech/db" };
function request({ timestamp = stamp, sha = env.APP_COMMIT_SHA, secret = env.SHOPIFY_API_SECRET,
  method = "POST", suffix = "", body } = {}) {
  return new Request(STAGING_ORIGIN + REFRESH_PATH + suffix, { method, body,
    headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp,
      "X-VSN-Signature": signStagingRefresh(secret, sha, timestamp, readStagingIdentity(env)) } });
}
const never = () => assert.fail("Unauthorized operation");
const disabled = { claim: never, reconcile: never, now: () => now };
test("staging identity and both opt-in gates required", async () => {
  for (const override of [{ APP_ENV: "production" }, { VSN_STAGING_WORKER_REFRESH: "0" },
    { VSN_COORDINATED_OFFLINE_AUTH: "0" }, { SHOPIFY_API_KEY: "ci-prod" },
    { DATABASE_URL: "postgresql://ci@foreign.neon.tech/db" }, { SHOPIFY_API_SECRET: "" }, { STAGING_SHOP: "" }, { STAGING_SHOP: env.PRODUCTION_SHOP },
    { STAGING_NEON_ENDPOINT_ID: env.PRODUCTION_NEON_ENDPOINT_ID }, { DIRECT_URL: env.DATABASE_URL },
    { STAGING_APP_URL: "" }, { PRODUCTION_SHOPIFY_API_KEY: "" }])
    assert.equal((await handleStagingReleaseRefresh(request(), { ...env, ...override }, disabled)).status, 404);
});
test("wrong signature, stale timestamp, source, method, query and body never claim or rotate", async () => {
  for (const [req, status] of [
    [request({ secret: "cd".repeat(32) }), 401],
    [request({ timestamp: String(Number(stamp) - 61) }), 401],
    [request({ sha: "b".repeat(40) }), 401], [request({ method: "GET" }), 405],
    [request({ suffix: "?shop=other" }), 400], [request({ body: "unexpected" }), 400],
  ]) assert.equal((await handleStagingReleaseRefresh(req, env, disabled)).status, status);
});
test("claim before rotation, replay fails, response excludes secrets", async () => {
  const events = [];
  const opts = { now: () => now, claim: async () => { events.push("claim"); return events.length === 1; },
    reconcile: async () => { events.push("rotate"); return { verified: true, refreshed: true, subscriptionCount: 1, token: "never-export" }; } };
  const success = await handleStagingReleaseRefresh(request(), env, opts);
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { ok: true, sourceSha: env.APP_COMMIT_SHA, refreshed: true, verified: true, subscriptionCount: 1 });
  assert.equal((await handleStagingReleaseRefresh(request(), env, opts)).status, 429);
  assert.deepEqual(events, ["claim", "rotate", "claim"]);
  assert.equal((await handleStagingReleaseRefresh(request(), env, { ...disabled, claim: async () => { throw Error("sensitive"); } })).status, 503);
  const failed = await handleStagingReleaseRefresh(request(), env, { ...disabled, claim: async () => true,
    reconcile: async () => { throw Error("sensitive"); } });
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { ok: false, code: "refresh_or_verification_failed" });
});
const initial = { id: "offline_" + STAGING_SHOP, shop: STAGING_SHOP, isOnline: false, scope: required,
  accessToken: "old-access", refreshToken: "old-refresh", expires: new Date(now + 60000),
  refreshTokenExpires: new Date(now + 86400000) };
function harness(row = initial, { oauthStatus = 200, probeStatus = 200 } = {}) {
  const events = [];
  let current = { ...row };
  const transaction = async (shop, callback) => {
    assert.equal(shop, STAGING_SHOP); events.push("lock");
    const next = await callback({ session: {
      findMany: async () => [current],
      updateMany: async ({ where, data }) => {
        assert.equal(where.refreshToken, current.refreshToken);
        events.push("persist"); current = { ...current, ...data }; return { count: 1 };
      },
    } });
    events.push("commit"); return next;
  };
  const fetchImpl = async (url, init) => {
    assert.equal(init.redirect, "manual");
    if (url.endsWith("/admin/oauth/access_token")) {
      assert.equal(url, "https://" + STAGING_SHOP + "/admin/oauth/access_token");
      assert.equal(init.body.get("refresh_token"), row.refreshToken);
      events.push("oauth");
      return Response.json({ access_token: "new-access", refresh_token: "new-refresh",
        expires_in: 3600, refresh_token_expires_in: 86400, scope: required }, { status: oauthStatus });
    }
    assert.equal(url, "https://" + STAGING_SHOP + "/admin/api/2026-07/graphql.json");
    assert.equal(events.at(-1), "commit");
    assert.equal(init.headers["X-Shopify-Access-Token"], current.accessToken);
    events.push("probe");
    return Response.json({ data: { currentAppInstallation: { app: { apiKey: env.SHOPIFY_API_KEY },
      accessScopes: granted.split(",").map(handle => ({ handle })), activeSubscriptions: [{ id: "synthetic" }] } } }, { status: probeStatus });
  };
  return { events, current: () => current, options: { transaction, fetchImpl, clock: () => now } };
}
test("rotation commits complete pair before read-only proof", async () => {
  const h = harness();
  assert.deepEqual(await reconcileWorkerOfflineToken(env, h.options), { refreshed: true, verified: true, subscriptionCount: 1 });
  assert.deepEqual(h.events, ["lock", "oauth", "persist", "commit", "probe"]);
  assert.equal(h.current().refreshToken, "new-refresh");
});
test("fresh session only probes; failed postcommit proof preserves pair; redirect rejected", async () => {
  const fresh = harness({ ...initial, expires: new Date(now + 3600000) });
  assert.equal((await reconcileWorkerOfflineToken(env, fresh.options)).refreshed, false);
  assert.deepEqual(fresh.events, ["lock", "commit", "probe"]);
  const failed = harness(initial, { probeStatus: 403 });
  await assert.rejects(reconcileWorkerOfflineToken(env, failed.options), /verification failed/);
  assert.equal(failed.current().refreshToken, "new-refresh");
  assert.deepEqual(failed.events, ["lock", "oauth", "persist", "commit", "probe"]);
  const redirect = harness(initial, { oauthStatus: 302 });
  await assert.rejects(reconcileWorkerOfflineToken(env, redirect.options), /OAuth refresh failed/);
  assert.deepEqual(redirect.events, ["lock", "oauth"]);
});

test("signed refresh cannot be redirected to another origin or replayed across configured shop identities", async () => {
  const signed = request();
  const foreign = new Request("https://other.example.workers.dev" + REFRESH_PATH, {
    method: "POST", headers: signed.headers,
  });
  assert.equal((await handleStagingReleaseRefresh(foreign, env, disabled)).status, 400);
  assert.equal((await handleStagingReleaseRefresh(request(), {
    ...env, STAGING_SHOP: "other-stage.myshopify.com",
  }, disabled)).status, 401);
});

test("incomplete OAuth pair or ambiguous transport failure stops without retry or proof", async () => {
  for (const fetchImpl of [
    async () => Response.json({ access_token: "new-access" }),
    async () => { throw new Error("synthetic transport failure"); },
  ]) {
    const h = harness();
    let calls = 0;
    await assert.rejects(reconcileWorkerOfflineToken(env, {
      ...h.options, fetchImpl: async () => { calls++; return fetchImpl(); },
    }));
    assert.equal(calls, 1);
    assert.deepEqual(h.events, ["lock"]);
    assert.equal(h.current().refreshToken, "old-refresh");
  }
});

test("fresh but revoked token fails closed rather than starting another OAuth operation", async () => {
  const h = harness({ ...initial, expires: new Date(now + 3600000) }, { probeStatus: 401 });
  await assert.rejects(reconcileWorkerOfflineToken(env, h.options), /verification failed/);
  assert.deepEqual(h.events, ["lock", "commit", "probe"]);
  assert.equal(h.current().refreshToken, "old-refresh");
});

test("missing, expired-refresh or incorrectly scoped session identity never calls upstream", async () => {
  for (const row of [
    { ...initial, id: "offline_other.myshopify.com" },
    { ...initial, shop: "other.myshopify.com" },
    { ...initial, isOnline: true },
    { ...initial, refreshTokenExpires: new Date(now - 1) },
  ]) {
    const h = harness(row);
    await assert.rejects(reconcileWorkerOfflineToken(env, { ...h.options, fetchImpl: never }), /session is not ready/);
    assert.deepEqual(h.events, ["lock"]);
  }
  await assert.rejects(reconcileWorkerOfflineToken(env, {
    transaction: async (_shop, callback) => callback({ session: { findMany: async () => [] } }),
    fetchImpl: never,
  }), /session is not ready/);
});

test("existing Shopify secret signs only the domain-separated refresh operation", async () => {
  const identity = readStagingIdentity(env);
  const message = ["vsn-staging-offline-refresh-v2", "POST", identity.origin, REFRESH_PATH,
    identity.shop, env.APP_COMMIT_SHA, stamp].join("\n");
  const derived = createHmac("sha256", env.SHOPIFY_API_SECRET).update("vsn-staging-offline-refresh-key-v2").digest();
  assert.equal(signStagingRefresh(env.SHOPIFY_API_SECRET, env.APP_COMMIT_SHA, stamp, identity),
    createHmac("sha256", derived).update(message).digest("hex"));
  const signatures = [
    signStagingAudit(env.SHOPIFY_API_SECRET, env.APP_COMMIT_SHA, stamp, identity),
    createHmac("sha256", env.SHOPIFY_API_SECRET).update(message).digest("hex"),
    createHmac("sha256", env.SHOPIFY_API_SECRET).update(stamp + "\n" + identity.shop + "\n/internal/staging-acceptance").digest("hex"),
  ];
  for (const signature of signatures) {
    const req = request();
    req.headers.set("X-VSN-Signature", signature);
    assert.equal((await handleStagingReleaseRefresh(req, env, disabled)).status, 401);
  }
  assert.throws(() => signStagingRefresh("", env.APP_COMMIT_SHA, stamp, identity), /Shopify secret required/);
});

test("Worker runtime compares effective default DB target, all other bindings exactly", async () => {
  const explicit = { ...env, VSN_DB_TARGET: "neon" };
  assert.equal(refreshRuntimeMismatch(explicit, env), null);
  assert.equal(refreshRuntimeMismatch(env, { ...env, VSN_DB_TARGET: "" }), null);
  const accepted = await handleStagingReleaseRefresh(request(), explicit, {
    ...disabled, runtimeEnv: env, claim: async () => true,
    reconcile: async () => ({ verified: true, refreshed: false, subscriptionCount: 0 }),
  });
  assert.equal(accepted.status, 200);
  for (const [key, value] of Object.entries({
    VSN_DB_TARGET: "local-sqlite", SHOPIFY_API_SECRET: "different-secret",
    DATABASE_URL: "postgresql://ci@different.neon.tech/db",
    VSN_COORDINATED_OFFLINE_AUTH: "0", APP_COMMIT_SHA: "b".repeat(40),
  })) {
    const runtimeEnv = { ...env, [key]: value };
    const denied = await handleStagingReleaseRefresh(request(), env, { ...disabled, runtimeEnv });
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), { ok: false, code: "runtime_binding_mismatch", binding: key });
    const unauthenticated = await handleStagingReleaseRefresh(request({ secret: "wrong" }), env, { ...disabled, runtimeEnv });
    assert.equal(unauthenticated.status, 401);
    assert.deepEqual(await unauthenticated.json(), { ok: false, code: "unauthorized" });
  }
});

import { reconcileProductionOfflineTokens } from "../../app/production-worker-offline-token.server.js";
const prodOrigin = "https://ci-prod.example.workers.dev";
const production = { ...env, APP_ENV: "production", VSN_DB_TARGET: "neon",
  VSN_PRODUCTION_WORKER_AUDIT: "1", VSN_PRODUCTION_WORKER_REFRESH: "1",
  VSN_STAGING_WORKER_REFRESH: "0", SHOPIFY_API_KEY: "ci-prod",
  PRODUCTION_APP_URL: prodOrigin, SHOPIFY_APP_URL: prodOrigin,
  DATABASE_URL: "postgresql://ci@ep-ci-prod-pooler.region.neon.tech/db",
  DIRECT_URL: "postgresql://ci@ep-ci-prod.region.neon.tech/db" };
const productionRow = shop => ({ ...initial, id: "offline_" + shop, shop });
function productionHarness({ rows = [productionRow("one.myshopify.com"), productionRow("two.myshopify.com")],
  failProof = false, incomplete = false, granted = required } = {}) {
  const current = new Map(rows.map(row => [row.shop, { ...row }]));
  const events = [];
  const options = {
    clock: () => now,
    readSessions: async take => { assert.equal(take, 21); return [...current.values()]; },
    transaction: async (shop, callback) => {
      events.push("lock:" + shop);
      const result = await callback({ session: {
        findMany: async () => [current.get(shop)],
        updateMany: async ({ where, data }) => {
          assert.equal(where.refreshToken, current.get(shop).refreshToken);
          assert.deepEqual(Object.keys(data).sort(), ["accessToken", "expires", "refreshToken", "refreshTokenExpires", "scope"].sort());
          current.set(shop, { ...current.get(shop), ...data });
          events.push("persist:" + shop);
          return { count: 1 };
        },
      } });
      events.push("commit:" + shop);
      return result;
    },
    fetchImpl: async (url, init) => {
      const shop = new URL(url).hostname;
      assert.equal(init.redirect, "manual");
      if (url.endsWith("/admin/oauth/access_token")) {
        events.push("oauth:" + shop);
        assert.equal(init.body.get("refresh_token"), current.get(shop).refreshToken);
        return Response.json(incomplete ? { access_token: "incomplete" } :
          { access_token: "replacement-access", refresh_token: "replacement-refresh",
            expires_in: 3600, refresh_token_expires_in: 86400, scope: granted });
      }
      assert.equal(events.at(-1), "commit:" + shop);
      assert.equal(init.headers["X-Shopify-Access-Token"], current.get(shop).accessToken);
      events.push("probe:" + shop);
      return Response.json({ data: { currentAppInstallation: { app: { apiKey: production.SHOPIFY_API_KEY },
        accessScopes: required.split(",").map(handle => ({ handle })), activeSubscriptions: [{ id: "synthetic" }] } } },
        { status: failProof ? 403 : 200 });
    },
  };
  return { current, events, options };
}

test("production reconciliation disabled by default; isolated identity and coordination flags required", async () => {
  for (const override of [{ VSN_PRODUCTION_WORKER_REFRESH: "" }, { VSN_PRODUCTION_WORKER_AUDIT: "0" },
    { VSN_COORDINATED_OFFLINE_AUTH: "0" }, { APP_ENV: "staging" },
    { SCOPES: "read_products" }, { DATABASE_URL: env.DATABASE_URL }])
    await assert.rejects(reconcileProductionOfflineTokens({ ...production, ...override }, {
      readSessions: never, transaction: never, fetchImpl: never,
    }), /disabled or invalid/);
});

test("production reconciliation serializes every shop, commits pairs before proofs and emits counts only", async () => {
  const h = productionHarness({ rows: [productionRow("one.myshopify.com"),
    { ...productionRow("two.myshopify.com"), expires: new Date(now + 3600000) }] });
  assert.deepEqual(await reconcileProductionOfflineTokens(production, h.options),
    { verified: true, refreshedCount: 1, shopCount: 2, subscriptionCount: 2 });
  assert.deepEqual(h.events, ["lock:one.myshopify.com", "oauth:one.myshopify.com", "persist:one.myshopify.com",
    "commit:one.myshopify.com", "probe:one.myshopify.com", "lock:two.myshopify.com",
    "commit:two.myshopify.com", "probe:two.myshopify.com"]);
});

test("production reconciliation stops on ambiguous or failed proof without re-rotating committed pair", async () => {
  const h = productionHarness({ failProof: true });
  await assert.rejects(reconcileProductionOfflineTokens(production, h.options), /verification failed/);
  assert.equal(h.current.get("one.myshopify.com").refreshToken, "replacement-refresh");
  assert.equal(h.current.get("two.myshopify.com").refreshToken, "old-refresh");
  const incomplete = productionHarness({ incomplete: true });
  await assert.rejects(reconcileProductionOfflineTokens(production, incomplete.options), /Incomplete production OAuth pair/);
  assert.deepEqual(incomplete.events, ["lock:one.myshopify.com", "oauth:one.myshopify.com"]);
});

test("invalid production inventory fails before OAuth; changing final inventory blocks success", async () => {
  const row = productionRow("one.myshopify.com");
  for (const rows of [[], [row, row], [productionRow(STAGING_SHOP)],
    [{ ...row, refreshTokenExpires: new Date(now - 1) }],
    Array.from({ length: 21 }, (_, i) => productionRow("shop-" + i + ".myshopify.com"))])
    await assert.rejects(reconcileProductionOfflineTokens(production, {
      readSessions: async () => rows, transaction: never, fetchImpl: never,
    }), /inventory is incomplete/);
  const h = productionHarness();
  let reads = 0;
  await assert.rejects(reconcileProductionOfflineTokens(production, { ...h.options,
    readSessions: async () => ++reads === 1 ? [...h.current.values()] : [h.current.get("one.myshopify.com")],
  }), /inventory changed/);
});

import { readProductionIdentity } from "../../app/production-identity.server.js";
import { signProductionAudit } from "../../app/production-release-audit.server.js";
import { PRODUCTION_REFRESH_PATH, signProductionRefresh, handleProductionReleaseRefresh } from "../../app/production-release-refresh.server.js";
const productionRequest = ({ signature, timestamp = stamp, sha = production.APP_COMMIT_SHA,
  method = "POST", suffix = "", body } = {}) => new Request(prodOrigin + PRODUCTION_REFRESH_PATH + suffix, {
  method, body, headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp,
    "X-VSN-Signature": signature || signProductionRefresh(production.SHOPIFY_API_SECRET, sha, timestamp, readProductionIdentity(production)) },
});
const prodDisabled = { claim: never, reconcile: never, now: () => now };
test("production signed refresh rejects disabled flags, staging, identity mismatch and foreign signatures before claim", async () => {
  for (const override of [{ VSN_PRODUCTION_WORKER_REFRESH: "0" }, { VSN_PRODUCTION_WORKER_AUDIT: "0" },
    { VSN_COORDINATED_OFFLINE_AUTH: "0" }, { APP_ENV: "staging" }, { DIRECT_URL: production.DATABASE_URL }])
    assert.equal((await handleProductionReleaseRefresh(productionRequest(), { ...production, ...override }, prodDisabled)).status, 404);
  for (const [req, status] of [
    [productionRequest({ signature: "0".repeat(64) }), 401],
    [productionRequest({ signature: signProductionAudit(production.SHOPIFY_API_SECRET, production.APP_COMMIT_SHA, stamp, readProductionIdentity(production)) }), 401],
    [productionRequest({ timestamp: String(Number(stamp) - 61) }), 401],
    [productionRequest({ sha: "b".repeat(40) }), 401],
    [productionRequest({ method: "GET" }), 405],
    [productionRequest({ suffix: "?shop=other" }), 400],
    [productionRequest({ body: "not-empty" }), 400],
  ]) assert.equal((await handleProductionReleaseRefresh(req, production, prodDisabled)).status, status);
  assert.equal((await handleProductionReleaseRefresh(productionRequest(), production, {
    ...prodDisabled, runtimeEnv: { ...production, SCOPES: "read_products" },
  })).status, 503);
});

test("production signed refresh claims once, returns aggregate only and rejects replay or invalid results", async () => {
  let claims = 0, calls = 0;
  const opts = { now: () => now, claim: async signedAt => { assert.equal(signedAt.getTime(), now); return ++claims === 1; },
    reconcile: async () => { calls++; return { verified: true, shopCount: 2, refreshedCount: 1, subscriptionCount: 3, token: "private" }; } };
  const success = await handleProductionReleaseRefresh(productionRequest({ body: "" }), production, opts);
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { ok: true, sourceSha: production.APP_COMMIT_SHA,
    verified: true, shopCount: 2, refreshedCount: 1, subscriptionCount: 3 });
  assert.equal((await handleProductionReleaseRefresh(productionRequest(), production, opts)).status, 429);
  assert.equal(calls, 1);
  for (const reconcile of [async () => ({ verified: true, shopCount: 1, refreshedCount: 2, subscriptionCount: 0 }),
    async () => { throw Error("private"); }]) {
    const response = await handleProductionReleaseRefresh(productionRequest(), production, {
      now: () => now, claim: async () => true, reconcile,
    });
    assert.equal(response.status, 502);
    assert.doesNotMatch(JSON.stringify(await response.json()), /private/);
  }
});

test("production refresh stops admitting new work after time budget, preserves committed pairs", async () => {
  const h = productionHarness();
  let clock = now;
  await assert.rejects(reconcileProductionOfflineTokens(production, {
    ...h.options, clock: () => clock,
    fetchImpl: async (url, init) => {
      const result = await h.options.fetchImpl(url, init);
      if (url.includes("/graphql.json")) clock += 121000;
      return result;
    },
  }), /time budget exhausted/);
  assert.equal(h.current.get("one.myshopify.com").refreshToken, "replacement-refresh");
  assert.equal(h.current.get("two.myshopify.com").refreshToken, "old-refresh");
});

test("production refresh missing required scopes fails before durable claim", async () => {
  for (const SCOPES of ["read_products", required + ",read_products", required + ","]) {
    assert.equal((await handleProductionReleaseRefresh(productionRequest(), { ...production, SCOPES }, prodDisabled)).status, 404);
  }
});

test("production refresh registers bounded keep-alive before reconciliation, not for rejected requests", async () => {
  const events = [];
  const opts = { now: () => now, claim: async () => { events.push("claim"); return true; },
    keepAlive: promise => { assert.ok(promise instanceof Promise); events.push("keepAlive"); },
    reconcile: async ({ signal }) => { assert.equal(signal.aborted, false); events.push("reconcile");
      return { verified: true, shopCount: 1, refreshedCount: 0, subscriptionCount: 0 }; } };
  assert.equal((await handleProductionReleaseRefresh(productionRequest({ signature: "0".repeat(64) }), production, opts)).status, 401);
  assert.deepEqual(events, []);
  assert.equal((await handleProductionReleaseRefresh(productionRequest(), production, opts)).status, 200);
  assert.deepEqual(events, ["claim", "keepAlive", "reconcile"]);
  const failed = await handleProductionReleaseRefresh(productionRequest(), production, {
    ...opts, keepAlive: () => { throw Error("private runtime error"); }, reconcile: never,
  });
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify(await failed.json()), /private/);
});

test("production refresh disconnect before OAuth admits no mutation; after OAuth preserves committed pair", async () => {
  const early = new AbortController();
  early.abort();
  await assert.rejects(reconcileProductionOfflineTokens(production, {
    signal: early.signal, readSessions: never, transaction: never, fetchImpl: never,
  }), /client disconnected/);
  const duringLock = new AbortController(), lockHarness = productionHarness();
  await assert.rejects(reconcileProductionOfflineTokens(production, {
    ...lockHarness.options, signal: duringLock.signal,
    transaction: (shop, callback) => lockHarness.options.transaction(shop, db => {
      duringLock.abort(); return callback(db);
    }),
    fetchImpl: never,
  }), /client disconnected/);
  assert.equal(lockHarness.current.get("one.myshopify.com").refreshToken, "old-refresh");
  const duringOAuth = new AbortController(), h = productionHarness();
  await assert.rejects(reconcileProductionOfflineTokens(production, {
    ...h.options, signal: duringOAuth.signal,
    fetchImpl: async (url, init) => {
      assert.ok(url.endsWith("/admin/oauth/access_token"));
      assert.notEqual(init.signal, duringOAuth.signal);
      const result = await h.options.fetchImpl(url, init);
      duringOAuth.abort();
      return result;
    },
  }), /client disconnected/);
  assert.deepEqual(h.events, ["lock:one.myshopify.com", "oauth:one.myshopify.com",
    "persist:one.myshopify.com", "commit:one.myshopify.com"]);
  assert.equal(h.current.get("one.myshopify.com").refreshToken, "replacement-refresh");
  assert.equal(h.current.get("two.myshopify.com").refreshToken, "old-refresh");
});

test("production signed refresh does not reconcile when client disconnects during claim", async () => {
  const controller = new AbortController();
  const req = new Request(productionRequest(), { signal: controller.signal });
  const result = await handleProductionReleaseRefresh(req, production, {
    now: () => now, claim: async () => { controller.abort(); return true; },
    reconcile: never,
  });
  assert.equal(result.status, 502);
});

test("only valid signed staging requests receive fixed source or freshness diagnostics, never claim", async () => {
  for (const [req, code] of [
    [request({ sha: "b".repeat(40) }), "source_mismatch"],
    [request({ timestamp: String(Number(stamp) - 61) }), "signed_timestamp_outside_window"],
    [request({ sha: "b".repeat(40), secret: "wrong" }), "unauthorized"],
    [request({ timestamp: String(Number(stamp) - 61), secret: "wrong" }), "unauthorized"],
  ]) {
    const response = await handleStagingReleaseRefresh(req, env, disabled);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { ok: false, code });
  }
});

test("staging refresh signed freshness is rechecked after durable claim before OAuth", async () => {
  let clock = now, claims = 0;
  const response = await handleStagingReleaseRefresh(request(), env, {
    now: () => clock, claim: async () => { claims++; clock += 61000; return true; }, reconcile: never,
  });
  assert.equal(claims, 1);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, code: "signed_timestamp_outside_window" });
});

test("production Worker accepts implied read_products but rejects a genuinely missing write grant", async () => {
  const granted = required.split(",").filter(s => s !== "read_products").join(",");
  const h = productionHarness({ granted });
  assert.equal((await reconcileProductionOfflineTokens(production, h.options)).verified, true);
  const broken = productionHarness({ granted: granted.split(",").filter(s => s !== "write_products").join(",") });
  await assert.rejects(reconcileProductionOfflineTokens(production, broken.options), /installation verification failed/);
  assert.equal(broken.events.filter(e => e.startsWith("oauth:")).length, 1);
});

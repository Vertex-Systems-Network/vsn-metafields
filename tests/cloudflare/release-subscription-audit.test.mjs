import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AUDIT_PATH, signStagingAudit, handleStagingReleaseAudit } from "../../app/release-subscription-audit.server.js";
import { subscriptionFingerprint } from "../../app/release-subscription-fingerprint.server.js";

import { readStagingIdentity } from "../../app/staging-identity.server.js";
const STAGING_ORIGIN = "https://ci-stage.example.workers.dev";
const STAGING_SHOP = "ci-stage.myshopify.com";
const certified = { APP_ENV: "staging", STAGING_APP_URL: STAGING_ORIGIN, STAGING_SHOP,
  PRODUCTION_SHOP: "ci-prod.myshopify.com", PRODUCTION_SHOPIFY_API_KEY: "ci-prod",
  STAGING_NEON_ENDPOINT_ID: "ep-ci-stage", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
  DIRECT_URL: "postgresql://ci@ep-ci-stage.region.neon.tech/db" };

const now = 1796300000000;
const sha = "a".repeat(40);
const env = { ...certified, SHOPIFY_APP_URL: STAGING_ORIGIN, SHOPIFY_API_KEY: "test-staging-id", SHOPIFY_API_SECRET: "test-only-key", APP_COMMIT_SHA: sha, DATABASE_URL: "postgresql://test:test@ep-ci-stage-pooler.region.neon.tech/test" };
const timestamp = String(now / 1000);
const validRequest = (overrides = {}) => new Request(STAGING_ORIGIN + AUDIT_PATH, { method: "GET", headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp, "X-VSN-Signature": signStagingAudit(env.SHOPIFY_API_SECRET, sha, timestamp, readStagingIdentity(env)), ...overrides } });
const session = { shop: STAGING_SHOP, accessToken: "fake-access-token", expires: new Date(now + 60000) };
const subscriptions = [{ id: "sub1", status: "ACTIVE", test: false, trialDays: 0, lineItems: [{ id: "line1", plan: { pricingDetails: { __typename: "AppRecurringPricing", price: { amount: "55.00", currencyCode: "USD" }, interval: "EVERY_30_DAYS" } } }] }];
const payload = { data: { currentAppInstallation: { app: { apiKey: env.SHOPIFY_API_KEY }, activeSubscriptions: subscriptions } } };
const options = { now: () => now, readSessions: async () => [session], fetchImpl: async () => Response.json(payload) };

test("fingerprint matches legacy normalization and digest", () => {
  const baseline = [{ shop: session.shop, subscriptions: [{ id: "sub1", status: "ACTIVE", test: false, trialDays: 0, lineItems: [{ id: "line1", pricing: { __typename: "AppRecurringPricing", amount: "55.00", currencyCode: "USD", interval: "EVERY_30_DAYS" } }] }] }];
  assert.deepEqual(subscriptionFingerprint([{ shop: session.shop, subscriptions }]), { digest: createHash("sha256").update(JSON.stringify(baseline)).digest("hex"), shopCount: 1, activeCount: 1 });
});

test("signed staging audit makes fixed read only call and returns aggregate only", async () => {
  const response = await handleStagingReleaseAudit(validRequest(), env, { ...options, readSessions: async (shop, take) => { assert.equal(shop, STAGING_SHOP); assert.equal(take, 2); return [session]; }, fetchImpl: async (url, init) => {
    assert.equal(url, "https://" + STAGING_SHOP + "/admin/api/2026-07/graphql.json");
    assert.equal(init.redirect, "manual");
    assert.equal(init.method, "POST");
    assert.match(JSON.parse(init.body).query, /query StagingSubscriptionSnapshot/);
    assert.doesNotMatch(JSON.parse(init.body).query, /mutation/);
    return Response.json(payload);
  } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(result, { ok: true, sourceSha: sha, ...subscriptionFingerprint([{ shop: session.shop, subscriptions }]) });
  assert.doesNotMatch(JSON.stringify(result), /fake-access-token|ci-stage.myshopify.com|sub1/);
});

test("rejects production, wrong database, wrong app, missing secret and invalid signatures before reads", async () => {
  const noRead = { ...options, readSessions: async () => assert.fail("unauthorized read") };
  for (const invalid of [{ APP_ENV: "production" }, { DATABASE_URL: "postgres://x:y@ep-ci-prod.region.neon.tech/db" }, { SHOPIFY_API_KEY: "ci-prod" }, { SHOPIFY_API_SECRET: "" }, { STAGING_SHOP: "" }, { STAGING_SHOP: certified.PRODUCTION_SHOP }, { DIRECT_URL: "" }]) {
    assert.equal((await handleStagingReleaseAudit(validRequest(), { ...env, ...invalid }, noRead)).status, 404);
  }
  for (const headers of [{ "X-VSN-Signature": "0".repeat(64) }, { "X-VSN-Timestamp": String(Number(timestamp)-61) }, { "X-VSN-Source": "b".repeat(40) }]) {
    assert.equal((await handleStagingReleaseAudit(validRequest(headers), env, noRead)).status, 401);
  }
  assert.equal((await handleStagingReleaseAudit(new Request(STAGING_ORIGIN + AUDIT_PATH, { method: "POST", body: "" }), env, noRead)).status, 405);
  assert.equal((await handleStagingReleaseAudit(new Request(STAGING_ORIGIN + AUDIT_PATH), env, noRead)).status, 401);
  assert.equal((await handleStagingReleaseAudit(new Request(STAGING_ORIGIN + AUDIT_PATH + "?shop=other", { headers: validRequest().headers }), env, noRead)).status, 400);
  assert.equal((await handleStagingReleaseAudit(new Request("https://other.example" + AUDIT_PATH, { headers: validRequest().headers }), env, noRead)).status, 400);
});

test("fails closed for stale, duplicate, malformed and excessive sessions", async () => {
  for (const sessions of [[], [session, session], [{ ...session, expires: new Date(now-1) }], [{ ...session, shop: "example.com" }], [{ ...session, shop: "other.myshopify.com" }]]) {
    const res = await handleStagingReleaseAudit(validRequest(), env, { ...options, readSessions: async () => sessions, fetchImpl: async () => assert.fail("invalid session fetched") });
    assert.equal(res.status, 409);
  }
});

test("upstream IP errors fail closed and do not reveal response body", async () => {
  const res = await handleStagingReleaseAudit(validRequest(), env, { ...options, fetchImpl: async () => new Response("secret upstream error", { status: 403 }) });
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { ok: false, code: "shopify_http_failure", upstreamStatus: 403 });
});

test("rejects a token issued to a different Shopify application", async () => {
  const res = await handleStagingReleaseAudit(validRequest(), env, { ...options, fetchImpl: async () => Response.json({ data: { currentAppInstallation: { app: { apiKey: "other-app" }, activeSubscriptions: [] } } }) });
  assert.equal(res.status, 502);
  assert.equal((await res.json()).code, "shopify_response_invalid");
});

test("rejects redirects without forwarding token or following Location", async () => {
  let calls = 0;
  const res = await handleStagingReleaseAudit(validRequest(), env, { ...options, fetchImpl: async (_url, init) => {
    calls += 1;
    assert.equal(init.redirect, "manual");
    return new Response(null, { status: 302, headers: { Location: "https://untrusted.example/" } });
  } });
  assert.equal(calls, 1);
  assert.equal(res.status, 502);
  assert.deepEqual(await res.json(), { ok: false, code: "shopify_redirect_rejected", upstreamStatus: 302 });
});

test("reports sanitized distinct database, transport, parse and fingerprint failures", async () => {
  const error = () => { throw new Error("never expose credentials"); };
  const cases = [
    [{ readSessions: error }, "session_store_read_failed"],
    [{ fetchImpl: error }, "shopify_transport_failed"],
    [{ fetchImpl: async () => new Response("not JSON") }, "shopify_response_parse_failed"],
    [{ fetchImpl: async () => Response.json({ data: { currentAppInstallation: { app: { apiKey: env.SHOPIFY_API_KEY }, activeSubscriptions: [null] } } }) }, "fingerprint_failed"],
  ];
  for (const [override, code] of cases) {
    const res = await handleStagingReleaseAudit(validRequest(), env, { ...options, ...override });
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { ok: false, code });
  }
});

test("default runtime fetch preserves global receiver", async (t) => {
  t.mock.method(globalThis, "fetch", function (_url, init) {
    assert.equal(this, globalThis);
    assert.equal(init.redirect, "manual");
    return Promise.resolve(Response.json(payload));
  });
  const res = await handleStagingReleaseAudit(validRequest(), env, { now: options.now, readSessions: options.readSessions });
  assert.equal(res.status, 200);
});

import { PRODUCTION_AUDIT_PATH, MAX_PRODUCTION_AUDIT_SHOPS, handleProductionReleaseAudit,
  readProductionAuditIdentity, signProductionAudit } from "../../app/production-release-audit.server.js";
const prodOrigin = "https://ci-prod.example.workers.dev";
const prod = { APP_ENV: "production", VSN_DB_TARGET: "neon", VSN_PRODUCTION_WORKER_AUDIT: "1",
  SHOPIFY_API_KEY: "ci-prod", PRODUCTION_SHOPIFY_API_KEY: "ci-prod",
  SHOPIFY_API_SECRET: "synthetic-production-key", SHOPIFY_APP_URL: prodOrigin,
  PRODUCTION_APP_URL: prodOrigin, STAGING_APP_URL: STAGING_ORIGIN, STAGING_SHOP,
  DATABASE_URL: "postgresql://ci@ep-ci-prod-pooler.region.neon.tech/db",
  DIRECT_URL: "postgresql://ci@ep-ci-prod.region.neon.tech/db",
  PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod", STAGING_NEON_ENDPOINT_ID: "ep-ci-stage", APP_COMMIT_SHA: sha };
const prodRow = (shop) => ({ ...session, id: "offline_" + shop, shop, isOnline: false });
const prodRows = [prodRow("one.myshopify.com"), prodRow("two.myshopify.com")];
const prodRequest = (headers = {}, suffix = "") => new Request(prodOrigin + PRODUCTION_AUDIT_PATH + suffix, {
  headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp,
    "X-VSN-Signature": signProductionAudit(prod.SHOPIFY_API_SECRET, sha, timestamp, readProductionAuditIdentity(prod)), ...headers },
});
const prodPayload = { data: { currentAppInstallation: { app: { apiKey: prod.SHOPIFY_API_KEY }, activeSubscriptions: subscriptions } } };
const prodOpts = { now: () => now, claim: async () => true, readSessions: async () => prodRows,
  fetchImpl: async () => Response.json(prodPayload) };
const never = () => assert.fail("Unexpected database or Shopify access");

test("production audit defaults disabled and rejects staging or invalid bindings before DB access", async () => {
  for (const override of [{ VSN_PRODUCTION_WORKER_AUDIT: "" }, { APP_ENV: "staging" },
    { VSN_DB_TARGET: "local-sqlite" }, { SHOPIFY_API_KEY: "foreign" }, { STAGING_NEON_ENDPOINT_ID: "ep-ci-prod" },
    { DIRECT_URL: prod.DATABASE_URL }, { PRODUCTION_APP_URL: STAGING_ORIGIN }, { SHOPIFY_API_SECRET: "" }])
    assert.equal((await handleProductionReleaseAudit(prodRequest(), { ...prod, ...override }, {
      ...prodOpts, claim: never, readSessions: never, fetchImpl: never,
    })).status, 404);
  const forbidden = { ...prodOpts, claim: never, readSessions: never, fetchImpl: never };
  for (const headers of [{ "X-VSN-Signature": "0".repeat(64) }, { "X-VSN-Source": "b".repeat(40) },
    { "X-VSN-Timestamp": String(Number(timestamp) - 61) },
    { "X-VSN-Signature": signStagingAudit(prod.SHOPIFY_API_SECRET, sha, timestamp, readStagingIdentity(env)) }])
    assert.equal((await handleProductionReleaseAudit(prodRequest(headers), prod, forbidden)).status, 401);
  assert.equal((await handleProductionReleaseAudit(prodRequest({}, "?shop=other"), prod, forbidden)).status, 400);
  assert.equal((await handleProductionReleaseAudit(prodRequest(), prod, { ...forbidden,
    runtimeEnv: { ...prod, DATABASE_URL: prod.DIRECT_URL } })).status, 503);
});

test("production audit claims before reading all shops, fixed query only, aggregate parity", async () => {
  let claimed = false;
  const calls = [];
  const response = await handleProductionReleaseAudit(prodRequest(), prod, { ...prodOpts,
    claim: async (stamp) => { assert.equal(stamp.getTime(), now); claimed = true; return true; },
    readSessions: async (take) => { assert.equal(claimed, true); assert.equal(take, MAX_PRODUCTION_AUDIT_SHOPS + 1); return prodRows; },
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, "manual");
      assert.equal(init.method, "POST");
      assert.doesNotMatch(JSON.parse(init.body).query, /mutation/);
      return Response.json(prodPayload);
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, prodRows.map(row => "https://" + row.shop + "/admin/api/2026-07/graphql.json"));
  assert.deepEqual(await response.json(), { ok: true, sourceSha: sha,
    ...subscriptionFingerprint(prodRows.map(row => ({ shop: row.shop, subscriptions }))) });
  assert.equal((await handleProductionReleaseAudit(prodRequest(), prod, { ...prodOpts,
    claim: async () => false, readSessions: never, fetchImpl: never })).status, 429);
});

test("production audit rejects incomplete shop coverage and upstream failures without partial digest", async () => {
  for (const rows of [[], [...prodRows, prodRows[0]], [prodRow(STAGING_SHOP)],
    [{ ...prodRows[0], accessToken: "" }], [{ ...prodRows[0], expires: new Date(now - 1) }],
    Array.from({ length: MAX_PRODUCTION_AUDIT_SHOPS + 1 }, (_, i) => prodRow("shop-" + i + ".myshopify.com"))]) {
    assert.equal((await handleProductionReleaseAudit(prodRequest(), prod, { ...prodOpts,
      readSessions: async () => rows, fetchImpl: never })).status, 409);
  }
  for (const failure of [() => new Response("private", { status: 403 }),
    () => new Response(null, { status: 302, headers: { Location: "https://foreign.example/" } }),
    () => Response.json(payload)]) {
    const response = await handleProductionReleaseAudit(prodRequest(), prod, { ...prodOpts,
      fetchImpl: async (url) => url.includes("two.myshopify.com") ? failure() : Response.json(prodPayload) });
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { ok: false, code: "shopify_read_failed" });
  }
});

import { requestProductionWorkerRelease, releaseResultOutputs } from "../../scripts/cloudflare/production-worker-release.mjs";
import { signProductionRefresh, PRODUCTION_REFRESH_PATH } from "../../app/production-release-refresh.server.js";
import { readProductionIdentity } from "../../app/production-identity.server.js";

test("production Worker client verifies exact source and baseline, emits existing workflow output names", async () => {
  const digest = "d".repeat(64);
  const expected = { EXPECTED_SUBSCRIPTION_SNAPSHOT_DIGEST: digest,
    EXPECTED_SUBSCRIPTION_SHOP_COUNT: "2", EXPECTED_ACTIVE_SUBSCRIPTION_COUNT: "3" };
  const options = { now: () => now, fetchImpl: async (url, init) => {
    assert.equal(url, prodOrigin + PRODUCTION_AUDIT_PATH);
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.headers["X-VSN-Source"], sha);
    assert.equal(init.headers["X-VSN-Signature"], signProductionAudit(prod.SHOPIFY_API_SECRET, sha, timestamp, readProductionIdentity(prod)));
    return Response.json({ ok: true, sourceSha: sha, digest, shopCount: 2, activeCount: 3, private: "not exported" });
  } };
  const result = await requestProductionWorkerRelease("audit-verify", { ...prod, ...expected }, options);
  assert.deepEqual(result, { digest, shopCount: 2, activeCount: 3 });
  assert.deepEqual(releaseResultOutputs("audit-verify", result), { env: {}, output: {
    subscription_snapshot_digest: digest, subscription_shop_count: 2, subscription_active_count: 3,
  } });
  assert.deepEqual(await requestProductionWorkerRelease("audit-snapshot", prod, options), result);
  await assert.rejects(requestProductionWorkerRelease("audit-verify", prod, { fetchImpl: never }), /baseline required/);
  await assert.rejects(requestProductionWorkerRelease("audit-verify", {
    ...prod, ...expected, EXPECTED_ACTIVE_SUBSCRIPTION_COUNT: "4",
  }, options), /snapshot changed/);
  await assert.rejects(requestProductionWorkerRelease("audit-snapshot", { ...prod, ...expected }, { fetchImpl: never }), /Unexpected subscription baseline/);
});

test("production Worker client refresh signs distinct operation and emits refresh metadata only", async () => {
  const env = { ...prod, VSN_PRODUCTION_WORKER_REFRESH: "1", VSN_COORDINATED_OFFLINE_AUTH: "1",
    SCOPES: "read_products,write_products,read_orders,write_metaobjects,write_metaobject_definitions" };
  const result = await requestProductionWorkerRelease("refresh", env, { now: () => now, fetchImpl: async (url, init) => {
    assert.equal(url, prodOrigin + PRODUCTION_REFRESH_PATH);
    assert.equal(init.method, "POST");
    assert.equal(init.body, undefined);
    assert.equal(init.headers["X-VSN-Signature"], signProductionRefresh(env.SHOPIFY_API_SECRET, sha, timestamp, readProductionIdentity(env)));
    return Response.json({ ok: true, verified: true, sourceSha: sha, shopCount: 2, refreshedCount: 1, subscriptionCount: 3, token: "private" });
  } });
  assert.deepEqual(result, { shopCount: 2, refreshedCount: 1, subscriptionCount: 3 });
  assert.deepEqual(releaseResultOutputs("refresh", result), {
    env: { SESSION_CREDENTIAL_REFRESH_PERFORMED: "true" },
    output: { production_offline_tokens_refreshed: 1, production_offline_tokens_unchanged: 1, production_offline_tokens_ready: 2 },
  });
  await assert.rejects(requestProductionWorkerRelease("refresh", prod, { fetchImpl: never }), /explicitly enabled/);
});

test("production Worker client refuses invalid identity, stale source and failed/ambiguous request without fallback", async () => {
  await assert.rejects(requestProductionWorkerRelease("audit-snapshot", { ...prod, APP_ENV: "staging" }, { fetchImpl: never }), /explicitly enabled/);
  for (const response of [
    () => new Response("private upstream body", { status: 404 }),
    () => new Response("private upstream body", { status: 429 }),
    () => Response.json({ ok: true, sourceSha: "b".repeat(40), digest: "d".repeat(64), shopCount: 1, activeCount: 0 }),
    () => { throw new Error("private transport"); },
  ]) {
    let calls = 0;
    await assert.rejects(requestProductionWorkerRelease("audit-snapshot", prod, { now: () => now,
      fetchImpl: async () => { calls++; return response(); },
    }), error => !error.message.includes("private"));
    assert.equal(calls, 1);
  }
});

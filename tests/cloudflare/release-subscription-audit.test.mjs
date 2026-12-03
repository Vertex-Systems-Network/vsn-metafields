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

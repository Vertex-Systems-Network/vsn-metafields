import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHmac } from "node:crypto";
import { Buffer } from "node:buffer";
import "@shopify/shopify-app-react-router/adapters/node";
import { ApiVersion, AppDistribution, shopifyApp } from "@shopify/shopify-app-react-router/server";
import { createOfflineCoordinationHooks } from "../app/sdk-offline-coordination.server.js";
import { patchRefresh, patchExchange, applyPinnedSdkPatch } from "../scripts/shopify-sdk/patch-offline-coordination.mjs";

const shop = "ci-stage.myshopify.com";
const env = {
  VSN_COORDINATED_OFFLINE_AUTH: "1", APP_ENV: "staging",
  SHOPIFY_APP_URL: "https://ci-stage.example.workers.dev",
  STAGING_APP_URL: "https://ci-stage.example.workers.dev", STAGING_SHOP: shop,
  PRODUCTION_SHOP: "ci-prod.myshopify.com", PRODUCTION_SHOPIFY_API_KEY: "synthetic-production-key",
  STAGING_NEON_ENDPOINT_ID: "ep-ci-stage", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
  DIRECT_URL: "postgresql://ci@ep-ci-stage.region.neon.tech/db",
  SHOPIFY_API_KEY: "synthetic-staging-key", SHOPIFY_API_SECRET: "synthetic-secret",
  APP_COMMIT_SHA: "a".repeat(40),
  DATABASE_URL: "postgresql://ci@ep-ci-stage-pooler.region.neon.tech/db",
};
const logger = { info() {}, debug() {}, warning() {}, error() {} };

test("pinned installed SDK patch is present in both module formats and rejects drift", () => {
  applyPinnedSdkPatch(process.cwd(), { check: true });
  assert.throws(() => patchRefresh("unexpected source"), /Unexpected pinned SDK source/);
  assert.throws(() => patchExchange("unexpected source"), /Unexpected pinned SDK source/);
});

test("SDK hook activation is disabled by default and rejects nonstaging identity", async () => {
  assert.deepEqual(createOfflineCoordinationHooks({ APP_ENV: "production" }), {});
  for (const overrides of [
    { APP_ENV: "production" }, { SHOPIFY_API_KEY: "synthetic-production-key" },
    { SHOPIFY_APP_URL: "https://other.workers.dev" },
    { DATABASE_URL: "postgresql://ci@foreign.neon.tech/db" },
    { APP_COMMIT_SHA: "" }, { VSN_DB_TARGET: "local-sqlite" },
    { STAGING_SHOP: "" }, { STAGING_SHOP: env.PRODUCTION_SHOP },
    { STAGING_NEON_ENDPOINT_ID: env.PRODUCTION_NEON_ENDPOINT_ID },
    { PRODUCTION_SHOPIFY_API_KEY: "" }, { STAGING_APP_URL: "" },
    { DIRECT_URL: env.DATABASE_URL },
  ]) assert.throws(() => createOfflineCoordinationHooks({ ...env, ...overrides }), /certified isolated staging or production/);
  const hooks = createOfflineCoordinationHooks(env, {
    refresh: async (requestedShop, callback) => callback({ shop: requestedShop, refreshToken: "current" }),
    exchange: async (requestedShop, callback) => callback({ shop: requestedShop }),
  });
  assert.equal(await hooks.vsnRefreshOfflineSession(shop, ({ refreshToken }) => refreshToken), "current");
  assert.equal(await hooks.vsnExchangeOfflineSession(shop, ({ shop }) => shop), shop);
  await assert.rejects(hooks.vsnRefreshOfflineSession("other.myshopify.com", () => assert.fail("must not call")), /shop mismatch/);
});

for (const [format, ext] of [["esm", "mjs"], ["cjs", "js"]]) {
  const load = async (path) => {
    const module = await import(pathToFileURL(resolve("node_modules/@shopify/shopify-app-react-router/dist", format, "server", path + "." + ext)).href);
    return format === "cjs" ? module.default : module;
  };
  test(format + ": actual installed SDK refresh invokes coordinated current-token callback without a second write", async () => {
    const { ensureOfflineTokenIsNotExpired } = await load("helpers/ensure-offline-token-is-not-expired");
    const old = { refreshToken: "stale-snapshot", isExpired: () => true };
    const next = { refreshToken: "replacement" };
    const events = [];
    const params = {
      api: { auth: { refreshToken: async ({ shop: actualShop, refreshToken }) => {
        assert.equal(actualShop, shop);
        assert.equal(refreshToken, "current-under-lock");
        events.push("oauth");
        return { session: next };
      } } },
      config: {
        future: { expiringOfflineAccessTokens: true }, distribution: "app_store",
        sessionStorage: {
          vsnRefreshOfflineSession: async (actualShop, callback) => {
            assert.equal(actualShop, shop);
            events.push("lock");
            const result = await callback({ refreshToken: "current-under-lock" });
            events.push("commit");
            return result;
          },
          storeSession: async () => assert.fail("Uncoordinated second store"),
        },
      },
    };
    assert.equal(await ensureOfflineTokenIsNotExpired(old, params, shop), next);
    assert.deepEqual(events, ["lock", "oauth", "commit"]);
    assert.equal(await ensureOfflineTokenIsNotExpired({ ...old, isExpired: () => false }, params, shop).then((s) => s.refreshToken), "stale-snapshot");
    // Non-opt-in retains the original refresh/store behavior.
    const legacyEvents = [];
    params.api.auth.refreshToken = async ({ refreshToken }) => {
      assert.equal(refreshToken, old.refreshToken);
      legacyEvents.push("oauth");
      return { session: next };
    };
    params.config.sessionStorage = { storeSession: async () => legacyEvents.push("store") };
    assert.equal(await ensureOfflineTokenIsNotExpired(old, params, shop), next);
    assert.deepEqual(legacyEvents, ["oauth", "store"]);
  });

  test(format + ": actual installed SDK strategy commits offline before online exchange and afterAuth", async () => {
    const { createTokenExchangeStrategy } = await load("authenticate/admin/strategies/token-exchange");
    const offline = { shop, isOnline: false }, online = { shop, isOnline: true };
    const events = [];
    let exchanges = 0;
    const params = {
      api: { auth: { tokenExchange: async () => {
        exchanges++;
        events.push(exchanges === 1 ? "offline-oauth" : "online-oauth");
        return { session: exchanges === 1 ? offline : online };
      } } },
      config: {
        future: { expiringOfflineAccessTokens: true }, useOnlineTokens: true,
        sessionStorage: {
          vsnExchangeOfflineSession: async (actualShop, callback) => {
            assert.equal(actualShop, shop);
            events.push("lock");
            const result = await callback();
            assert.equal(result, offline);
            events.push("commit");
            return result;
          },
          storeSession: async (session) => {
            assert.equal(session, online);
            events.push("online-store");
          },
        },
        idempotentPromiseHandler: { handlePromise: async () => { events.push("afterAuth"); } },
      },
      logger,
    };
    const strategy = createTokenExchangeStrategy(params);
    const request = new Request("https://example.invalid/app");
    assert.equal(await strategy.authenticate(request, { shop, sessionToken: "synthetic-already-validated" }), online);
    assert.deepEqual(events, ["lock", "offline-oauth", "commit", "online-oauth", "online-store", "afterAuth"]);
    // A rejected lock must not fall back to the original OAuth flow.
    exchanges = 0;
    params.config.sessionStorage.vsnExchangeOfflineSession = async () => { throw new Error("lock held"); };
    await assert.rejects(strategy.authenticate(request, { shop, sessionToken: "synthetic-already-validated" }), /lock held/);
    assert.equal(exchanges, 0);
  });
}

// Public SDK authentication entry points, real JWT/HMAC validation. Use only
// synthetic credentials and stop at the coordination boundary before OAuth.
function signedJwt(overrides = {}, signingKey = env.SHOPIFY_API_SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: "https://" + shop + "/admin", dest: "https://" + shop,
    aud: env.SHOPIFY_API_KEY, sub: "12345678", exp: now + 120,
    nbf: now - 5, iat: now - 5, jti: "ci-jwt", sid: "ci-session",
    ...overrides,
  };
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const unsigned = encode({ alg: "HS256", typ: "JWT" }) + "." + encode(payload);
  return unsigned + "." + createHmac("sha256", signingKey).update(unsigned).digest("base64url");
}

function testApp(storage) {
  return shopifyApp({
    apiKey: env.SHOPIFY_API_KEY, apiSecretKey: env.SHOPIFY_API_SECRET,
    apiVersion: ApiVersion.July26, appUrl: env.SHOPIFY_APP_URL,
    scopes: ["read_products"], distribution: AppDistribution.AppStore,
    useOnlineTokens: true, sessionStorage: storage,
    future: { expiringOfflineAccessTokens: true },
    logger: { log: () => {} },
    hooks: { afterAuth: async () => assert.fail("OAuth was intentionally stopped before afterAuth") },
  });
}

function guardedStorage(events, initialSession) {
  return {
    async loadSession(id) { events.push(["load", id]); return initialSession; },
    async storeSession() { assert.fail("Unexpected session write"); },
    async deleteSession() { assert.fail("Unexpected deletion"); },
    async deleteSessions() { assert.fail("Unexpected deletion"); },
    async findSessionsByShop() { assert.fail("Unexpected session scan"); },
    ...createOfflineCoordinationHooks(env, {
      refresh: async (actualShop) => {
        events.push(["refresh", actualShop]);
        throw new Error("synthetic-stop-before-refresh");
      },
      exchange: async (actualShop) => {
        events.push(["exchange", actualShop]);
        throw new Error("synthetic-stop-before-exchange");
      },
    }),
  };
}

test("public SDK admin validates signed JWT before storage/exchange and uses the verified shop", async () => {
  const events = [];
  const sdk = testApp(guardedStorage(events, undefined));
  const request = (token) => new Request(env.SHOPIFY_APP_URL + "/app?shop=untrusted.myshopify.com", {
    headers: { Authorization: "Bearer " + token, "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
  });
  for (const token of [
    signedJwt({}, "wrong-signing-key"),
    signedJwt({ aud: "wrong-app" }),
    signedJwt({ exp: Math.floor(Date.now() / 1000) - 60 }),
  ]) {
    await assert.rejects(sdk.authenticate.admin(request(token)), (error) => {
      assert.ok(error instanceof Response, "Expected SDK authentication Response, got " + error?.name);
      assert.equal(error.status, 401, "Invalid JWT must reach authentication and return 401");
      return true;
    });
    assert.deepEqual(events, []);
  }
  await assert.rejects(sdk.authenticate.admin(request(signedJwt())), /synthetic-stop-before-exchange/);
  assert.deepEqual(events.map(([kind]) => kind), ["load", "exchange"]);
  assert.equal(events[1][1], shop);
  events.length = 0;
  await assert.rejects(sdk.authenticate.admin(request(signedJwt({
    dest: "https://other.myshopify.com", iss: "https://other.myshopify.com/admin",
  }))), /shop mismatch/);
  assert.deepEqual(events.map(([kind]) => kind), ["load"]);
});

test("public SDK webhook validates body HMAC before offline load and refresh coordination", async () => {
  const events = [];
  const sdk = testApp(guardedStorage(events, {
    id: "offline_" + shop, shop, isOnline: false,
    refreshToken: "synthetic-refresh", isExpired: () => true,
  }));
  const body = JSON.stringify({ synthetic: true });
  const sign = (data) => createHmac("sha256", env.SHOPIFY_API_SECRET).update(data).digest("base64");
  const request = (signature, payload = body, domain = shop) => new Request(env.SHOPIFY_APP_URL + "/webhooks/app/uninstalled", {
    method: "POST", body: payload,
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Shop-Domain": domain, "X-Shopify-Topic": "app/uninstalled",
      "X-Shopify-API-Version": "2026-07", "X-Shopify-Webhook-Id": "ci-webhook",
      "X-Shopify-Hmac-Sha256": signature,
    },
  });
  for (const invalid of [request(sign("wrong-body")), request(sign(body), JSON.stringify({ tampered: true }))]) {
    await assert.rejects(sdk.authenticate.webhook(invalid), (error) => error instanceof Response && error.status === 401);
    assert.deepEqual(events, []);
  }
  await assert.rejects(sdk.authenticate.webhook(request(sign(body))), /synthetic-stop-before-refresh/);
  assert.deepEqual(events, [["load", "offline_" + shop], ["refresh", shop]]);
  events.length = 0;
  await assert.rejects(sdk.authenticate.webhook(request(sign(body), body, "other.myshopify.com")), /shop mismatch/);
  assert.deepEqual(events, [["load", "offline_other.myshopify.com"]]);
});

const productionEnv = { ...env, APP_ENV: "production", VSN_DB_TARGET: "neon",
  SHOPIFY_API_KEY: env.PRODUCTION_SHOPIFY_API_KEY,
  SHOPIFY_APP_URL: "https://ci-prod.example.workers.dev",
  PRODUCTION_APP_URL: "https://ci-prod.example.workers.dev",
  DATABASE_URL: "postgresql://ci@ep-ci-prod-pooler.region.neon.tech/db",
  DIRECT_URL: "postgresql://ci@ep-ci-prod.region.neon.tech/db",
  VSN_PRODUCTION_WORKER_AUDIT: "0", VSN_PRODUCTION_WORKER_REFRESH: "0" };

test("production SDK coordination is independent of release endpoint activation and excludes staging", async () => {
  assert.deepEqual(createOfflineCoordinationHooks({ ...productionEnv, VSN_COORDINATED_OFFLINE_AUTH: "0" }), {});
  for (const override of [{ APP_ENV: "staging" }, { VSN_DB_TARGET: "local-sqlite" },
    { DATABASE_URL: env.DATABASE_URL }, { DIRECT_URL: productionEnv.DATABASE_URL },
    { PRODUCTION_APP_URL: env.STAGING_APP_URL }, { STAGING_NEON_ENDPOINT_ID: "ep-ci-prod" },
    { SHOPIFY_API_KEY: "foreign" }, { SHOPIFY_API_SECRET: "" }, { APP_COMMIT_SHA: "bad" },
    { STAGING_SHOP: "" }, { VSN_COORDINATED_OFFLINE_AUTH: "yes" }])
    assert.throws(() => createOfflineCoordinationHooks({ ...productionEnv, ...override }), /certified isolated staging or production/);
  const calls = [];
  const hooks = createOfflineCoordinationHooks(productionEnv, {
    refresh: async (merchant, callback) => { calls.push(["refresh", merchant]); return callback({ shop: merchant }); },
    exchange: async (merchant, callback) => { calls.push(["exchange", merchant]); return callback({ shop: merchant }); },
  });
  for (const merchant of ["first.myshopify.com", "new-merchant.myshopify.com"]) {
    assert.equal(await hooks.vsnRefreshOfflineSession(merchant, result => result.shop), merchant);
    assert.equal(await hooks.vsnExchangeOfflineSession(merchant, result => result.shop), merchant);
  }
  for (const merchant of [shop, "evil.example", "a.myshopify.com.evil.example", "https://a.myshopify.com", undefined]) {
    await assert.rejects(hooks.vsnRefreshOfflineSession(merchant, () => assert.fail("Unexpected OAuth")), /shop mismatch/);
    await assert.rejects(hooks.vsnExchangeOfflineSession(merchant, () => assert.fail("Unexpected OAuth")), /shop mismatch/);
  }
  assert.equal(calls.length, 4);
});

test("Shopify API OAuth debug logging excludes credential bodies while retaining rotated session values", async () => {
  // A real installed SDK call with synthetic credentials and a strictly
  // intercepted transport. Never call the actual Shopify token endpoint.
  const { shopifyApi, LogSeverity, RequestedTokenType } = await import("@shopify/shopify-api");
  const { abstractFetch, setAbstractFetchFunc } = await import("@shopify/shopify-api/runtime");
  const original = abstractFetch;
  const logs = [], requests = [];
  const inputRefresh = "synthetic-redaction-refresh-input";
  const outputAccess = "synthetic-redaction-access-output";
  const outputRefresh = "synthetic-redaction-refresh-output";
  const api = shopifyApi({
    apiKey: env.SHOPIFY_API_KEY, apiSecretKey: env.SHOPIFY_API_SECRET,
    apiVersion: ApiVersion.July26, hostName: new URL(env.SHOPIFY_APP_URL).hostname,
    hostScheme: "https", scopes: ["read_products"], isEmbeddedApp: true,
    logger: { level: LogSeverity.Debug, httpRequests: true, timestamps: false,
      log: (...args) => logs.push(args) },
  });
  setAbstractFetchFunc(async (url, options) => {
    assert.equal(String(url), "https://" + shop + "/admin/oauth/access_token");
    assert.equal(options.method, "POST");
    const body = JSON.parse(options.body);
    assert.equal(body.client_secret, env.SHOPIFY_API_SECRET);
    requests.push(body);
    return new Response(JSON.stringify({
      access_token: outputAccess, scope: "read_products", expires_in: 3600,
      refresh_token: outputRefresh, refresh_token_expires_in: 86400,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  try {
    const refreshed = await api.auth.refreshToken({ shop, refreshToken: inputRefresh });
    const jwt = signedJwt();
    const exchanged = await api.auth.tokenExchange({ shop, sessionToken: jwt,
      requestedTokenType: RequestedTokenType.OfflineAccessToken, expiring: true });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].refresh_token, inputRefresh);
    assert.equal(requests[1].subject_token, jwt);
    for (const result of [refreshed, exchanged]) {
      assert.equal(result.session.shop, shop);
      assert.equal(result.session.isOnline, false);
      assert.equal(result.session.accessToken, outputAccess);
      assert.equal(result.session.refreshToken, outputRefresh);
      assert.ok(result.session.expires instanceof Date);
    }
    const captured = JSON.stringify(logs);
    assert.match(captured, /Making HTTP request/);
    assert.match(captured, /HTTP request completed/);
    for (const secret of [env.SHOPIFY_API_SECRET, inputRefresh, outputAccess, outputRefresh, jwt])
      assert.equal(captured.includes(secret), false, "credential reached debug logs");
  } finally {
    setAbstractFetchFunc(original);
  }
});

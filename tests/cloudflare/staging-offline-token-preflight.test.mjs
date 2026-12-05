import test from "node:test";
import assert from "node:assert/strict";
import { hasRequiredScopes, parseTokenResponse, verifyShopifyInstallation,
  verifyStagingConfig, reconcileStagingOfflineToken } from "../../scripts/cloudflare/staging-offline-token-preflight.mjs";

const scopes = ["read_products", "read_orders", "write_products",
  "write_metaobjects", "write_metaobject_definitions"];
const STAGING_ORIGIN = "https://ci-stage.example.workers.dev";
const STAGING_SHOP = "ci-stage.myshopify.com";
const certified = { APP_ENV: "staging", STAGING_APP_URL: STAGING_ORIGIN, STAGING_SHOP,
  PRODUCTION_SHOP: "ci-prod.myshopify.com", PRODUCTION_SHOPIFY_API_KEY: "ci-prod",
  STAGING_NEON_ENDPOINT_ID: "ep-ci-stage", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
  DIRECT_URL: "postgresql://ci@ep-ci-stage.region.neon.tech/db" };
const environment = { ...certified, SHOPIFY_APP_URL: STAGING_ORIGIN, SHOPIFY_API_KEY: "ci-stage",
  SHOPIFY_API_SECRET: "test-secret", APP_COMMIT_SHA: "a".repeat(40),
  SCOPES: scopes.join(","), DATABASE_URL: "postgresql://ci@ep-ci-stage-pooler.region.neon.tech/db" };
const config = verifyStagingConfig(environment);
const validShopify = { data: { currentAppInstallation: {
  app: { apiKey: config.appKey }, accessScopes: scopes.map((handle) => ({ handle })),
  activeSubscriptions: [],
} } };
const token = { access_token: "rotated-access", refresh_token: "rotated-refresh",
  expires_in: 7200, refresh_token_expires_in: 200000, scope: scopes.join(",") };
const ok = (value) => ({ ok: true, json: async () => value });
const expired = () => ({ id: "offline_staging", shop: config.shop, accessToken: "old-token",
  refreshToken: "old-refresh", refreshTokenExpires: new Date("2027-01-01"),
  expires: new Date("2026-01-01"), scope: "read_orders" });

test("Staging token preflight fails closed for production shops or wrong Neon identity", () => {
  assert.equal(verifyStagingConfig(environment).shop, config.shop);
  for (const delta of [
    { STAGING_SHOP: certified.PRODUCTION_SHOP },
    { SHOPIFY_API_KEY: certified.PRODUCTION_SHOPIFY_API_KEY }, { SCOPES: "read_orders" },
    { DATABASE_URL: "postgres://fake@ep-foreign-pooler.neon.tech/db" },
    { DIRECT_URL: environment.DATABASE_URL },
    { SHOPIFY_APP_URL: "https://other.workers.dev" },
  ]) assert.throws(() => verifyStagingConfig({ ...environment, ...delta }));
});

test("Required scopes and Shopify identity must be verified from provider evidence", () => {
  assert.equal(hasRequiredScopes(scopes, scopes), true);
  assert.equal(hasRequiredScopes(["read_orders"], scopes), false);
  assert.equal(verifyShopifyInstallation(validShopify, config.appKey, scopes), 0);
  assert.throws(() => verifyShopifyInstallation(validShopify, "production-id", scopes));
  assert.throws(() => verifyShopifyInstallation({ data: {
    currentAppInstallation: { ...validShopify.data.currentAppInstallation, accessScopes: [] },
  } }, config.appKey, scopes));
  assert.throws(() => verifyShopifyInstallation({ errors: [{ message: "denied" }] }, config.appKey, scopes));
  assert.throws(() => parseTokenResponse({ ...token, refresh_token: "" }));
});

function transactionalPool({ rowCount = 1, held = true, current = true } = {}) {
  const events = [], statements = [];
  const pool = {
    query: async () => ({ rows: [expired()] }),
    connect: async () => ({
      query: async (sql, args) => {
        statements.push({ sql, args });
        if (sql.startsWith("BEGIN")) events.push("begin");
        else if (sql.startsWith("SET LOCAL")) return {};
        else if (sql.includes("pg_try_advisory_xact_lock")) {
          events.push("lock");
          assert.deepEqual(args, ["vsn-offline-token-refresh-v1", config.shop]);
          return { rows: [{ held }] };
        } else if (sql.startsWith("SELECT 1")) {
          events.push("check");
          assert.deepEqual(args, ["offline_staging", config.shop, "old-refresh"]);
          return { rowCount: current ? 1 : 0 };
        } else if (sql.startsWith("UPDATE")) {
          events.push("persist");
          assert.match(sql, /AND "refreshToken" = \$7/);
          assert.equal(args[6], "old-refresh");
          assert.equal(args[2], "rotated-refresh");
          return { rowCount };
        } else if (sql === "COMMIT") events.push("commit");
        else if (sql === "ROLLBACK") events.push("rollback");
        else assert.fail("Unexpected database operation");
        return {};
      },
      release: () => events.push("release"),
    }),
  };
  return { pool, events, statements };
}

test("Expired staging offline token locks and commits before GraphQL readback", async () => {
  const { pool, events } = transactionalPool();
  const result = await reconcileStagingOfflineToken(config, { pool,
    fetchImpl: async (url, options) => {
      assert.equal(options.redirect, "manual");
      if (url.endsWith("/oauth/access_token")) {
        events.push("oauth");
        assert.equal(options.body.get("grant_type"), "refresh_token");
        return ok(token);
      }
      events.push("probe");
      return ok(validShopify);
    },
    clock: () => Date.parse("2026-10-18T00:00:00Z"),
  });
  assert.deepEqual(result, { refreshed: true, verified: true, subscriptionCount: 0 });
  assert.deepEqual(events, ["begin", "lock", "check", "oauth", "persist", "commit", "release", "probe"]);
});

test("Invalid refresh response and CAS races stop without claiming success", async () => {
  const clock = () => Date.parse("2026-10-18T00:00:00Z");
  await assert.rejects(reconcileStagingOfflineToken(config, {
    pool: transactionalPool().pool, clock, fetchImpl: async () => ok({ access_token: "only" }),
  }), /complete expiring token pair/);
  await assert.rejects(reconcileStagingOfflineToken(config, {
    pool: transactionalPool({ rowCount: 0 }).pool, clock, fetchImpl: async () => ok(token),
  }), /could not be atomically persisted/);
});

test("Staging lock contention and changed token stop before OAuth", async () => {
  for (const options of [{ held: false }, { current: false }]) {
    const { pool, events } = transactionalPool(options);
    await assert.rejects(reconcileStagingOfflineToken(config, {
      pool, clock: () => Date.parse("2026-10-18T00:00:00Z"),
      fetchImpl: async () => assert.fail("OAuth must not be attempted"),
    }), /already in progress|state changed or expired/);
    assert.deepEqual(events.slice(-2), ["rollback", "release"]);
  }
});

test("Staging preflight refuses another shop even when called directly", async () => {
  await assert.rejects(reconcileStagingOfflineToken({ ...config, shop: "other.myshopify.com" }, {
    pool: { query: async () => assert.fail("Unexpected database call") },
  }), /Dedicated staging shop required/);
});

test("Fresh installed scopes avoid token rotation; invalid app proof fails", async () => {
  const row = { ...expired(), expires: new Date("2026-11-01"), scope: scopes.join(",") };
  const pool = { query: async () => ({ rows: [row] }) };
  let calls = 0;
  const result = await reconcileStagingOfflineToken(config, {
    pool, clock: () => Date.parse("2026-10-18T00:00:00Z"),
    fetchImpl: async () => { calls++; return ok(validShopify); },
  });
  assert.equal(result.refreshed, false);
  assert.equal(calls, 1);
  await assert.rejects(reconcileStagingOfflineToken(config, {
    pool, clock: () => Date.parse("2026-10-18T00:00:00Z"),
    fetchImpl: async () => ok({ data: { currentAppInstallation: {
      ...validShopify.data.currentAppInstallation, app: { apiKey: "other" },
    } } }),
  }), /different Shopify app/);
});

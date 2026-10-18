import test from "node:test";
import assert from "node:assert/strict";
import { hasRequiredScopes, parseTokenResponse, verifyShopifyInstallation,
  verifyStagingConfig, reconcileStagingOfflineToken } from "../../scripts/cloudflare/staging-offline-token-preflight.mjs";

const scopes = ["read_products", "read_orders", "write_products",
  "write_metaobjects", "write_metaobject_definitions"];
const config = { shop: "staging-oath3rth.myshopify.com", appKey: "staging-id",
  appSecret: "test-secret", requiredScopes: scopes };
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
  const environment = {
    STAGING_SHOP: config.shop,
    SHOPIFY_APP_URL: "https://vsn-metafields-staging.vertexsystemsnetwork.workers.dev",
    SHOPIFY_API_KEY: config.appKey, SHOPIFY_API_SECRET: config.appSecret,
    SCOPES: scopes.join(","),
    DATABASE_URL: "postgresql://fake@ep-snowy-surf-b3gxl2wf-pooler.c-4.ap-southeast-1.aws.neon.tech/db",
    DIRECT_URL: "postgresql://fake@ep-snowy-surf-b3gxl2wf.c-4.ap-southeast-1.aws.neon.tech/db",
  };
  assert.equal(verifyStagingConfig(environment, "production-id").shop, config.shop);
  for (const delta of [
    { STAGING_SHOP: "vertex-systems-network.myshopify.com" },
    { SHOPIFY_API_KEY: "production-id" }, { SCOPES: "read_orders" },
    { DATABASE_URL: "postgres://fake@ep-foreign-pooler.neon.tech/db" },
    { DIRECT_URL: environment.DATABASE_URL },
    { SHOPIFY_APP_URL: "https://other.workers.dev" },
  ]) assert.throws(() => verifyStagingConfig({ ...environment, ...delta }, "production-id"));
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

test("Expired staging offline token rotates atomically before GraphQL readback", async () => {
  const statements = [];
  const pool = { query: async (sql, args) => {
    statements.push({ sql, args });
    if (sql.startsWith("SELECT")) return { rows: [expired()] };
    if (sql.startsWith("UPDATE")) return { rowCount: 1 };
    throw Error("Unexpected database operation");
  } };
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return url.endsWith("/oauth/access_token") ? ok(token) : ok(validShopify);
  };
  const result = await reconcileStagingOfflineToken(config, { pool, fetchImpl,
    clock: () => Date.parse("2026-10-18T00:00:00Z") });
  assert.deepEqual(result, { refreshed: true, verified: true, subscriptionCount: 0 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.body.get("grant_type"), "refresh_token");
  assert.equal(statements.length, 2);
  assert.match(statements[1].sql, /AND "refreshToken"=\$8/);
  assert.equal(statements[1].args[7], "old-refresh");
  assert.equal(statements[1].args[2], "rotated-refresh");
});

test("Invalid refresh response and CAS races stop without claiming success", async () => {
  const pool = (rowCount) => ({ query: async (sql) =>
    sql.startsWith("SELECT") ? { rows: [expired()] } : { rowCount } });
  const clock = () => Date.parse("2026-10-18T00:00:00Z");
  await assert.rejects(reconcileStagingOfflineToken(config, {
    pool: pool(1), clock, fetchImpl: async () => ok({ access_token: "only" }),
  }), /complete expiring token pair/);
  await assert.rejects(reconcileStagingOfflineToken(config, {
    pool: pool(0), clock, fetchImpl: async () => ok(token),
  }), /CAS failed/);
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

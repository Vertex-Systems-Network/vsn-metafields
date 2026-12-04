import test from "node:test";
import assert from "node:assert/strict";
import { validHealthPayload } from "../../scripts/cloudflare/health-contract.mjs";
import { APP_VERSION } from "../../app/product-config.js";

const healthy = {
  ok: true,
  service: "vsn-metafields",
  displayName: "VSN | Metafields (Staging)",
  appVersion: APP_VERSION,
  commitSha: "a".repeat(40),
  plan: {
    id: "pro-plan",
    amount: 60,
    currencyCode: "USD",
    interval: "EVERY_30_DAYS",
    trialDays: 5,
  },
};

test("META-011 Workerd smoke requires exact health, pricing and trial evidence", () => {
  assert.equal(validHealthPayload(healthy), true);
  assert.equal(validHealthPayload(healthy, "a".repeat(40)), true);
  for (const [field, value] of [
    ["ok", false], ["service", "other-app"],
    ["appVersion", "0.0.0"], ["displayName", "Wrong App"],
  ]) assert.equal(validHealthPayload({ ...healthy, [field]: value }), false, field);
  for (const [field, value] of [
    ["id", "starter-plan"], ["amount", 0],
    ["currencyCode", "PKR"], ["interval", "ANNUAL"], ["trialDays", 10],
  ]) assert.equal(validHealthPayload({
    ...healthy, plan: { ...healthy.plan, [field]: value },
  }), false, field);
});

test("META-011 mismatched deployed commit must fail readiness", () => {
  assert.equal(validHealthPayload(healthy, "b".repeat(40)), false);
  assert.equal(validHealthPayload({ ...healthy, plan: null }), false);
  assert.equal(validHealthPayload({ ...healthy, displayName: null }), false);
  assert.equal(validHealthPayload(null), false);
  assert.equal(validHealthPayload("healthy"), false);
});

import { productionReleaseMode } from "../../app/production-release-mode.server.js";
test("production release capability is default legacy, explicitly worker or fail-closed invalid", () => {
  const origin = "https://ci-prod.example.workers.dev";
  const env = { APP_ENV: "production", VSN_DB_TARGET: "neon",
    SHOPIFY_APP_URL: origin, PRODUCTION_APP_URL: origin, SHOPIFY_API_KEY: "ci-prod",
    PRODUCTION_SHOPIFY_API_KEY: "ci-prod", SHOPIFY_API_SECRET: "synthetic",
    APP_COMMIT_SHA: "a".repeat(40), STAGING_APP_URL: "https://ci-stage.example.workers.dev",
    STAGING_SHOP: "ci-stage.myshopify.com", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
    STAGING_NEON_ENDPOINT_ID: "ep-ci-stage",
    DATABASE_URL: "postgresql://ci@ep-ci-prod-pooler.region.neon.tech/db",
    DIRECT_URL: "postgresql://ci@ep-ci-prod.region.neon.tech/db",
    SCOPES: "read_products,write_products,read_orders,write_metaobjects,write_metaobject_definitions" };
  assert.equal(productionReleaseMode(undefined), undefined);
  assert.equal(productionReleaseMode({ ...env, APP_ENV: "staging" }), undefined);
  assert.equal(productionReleaseMode(env), "legacy");
  assert.equal(productionReleaseMode({ ...env, VSN_PRODUCTION_WORKER_AUDIT: "1" }), "invalid");
  const enabled = { ...env, VSN_PRODUCTION_WORKER_AUDIT: "1", VSN_PRODUCTION_WORKER_REFRESH: "1",
    VSN_COORDINATED_OFFLINE_AUTH: "1" };
  assert.equal(productionReleaseMode(enabled), "worker");
  assert.equal(productionReleaseMode({ ...enabled, DIRECT_URL: env.DATABASE_URL }), "invalid");
});

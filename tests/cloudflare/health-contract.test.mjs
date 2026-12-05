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

import { buildReleaseEvidence, singleDeploymentVersion } from "../../scripts/cloudflare/record-production-release-evidence.mjs";
const previousVersion = "11111111-1111-1111-1111-111111111111";
const releasedVersion = "22222222-2222-2222-2222-222222222222";
const recoveryEnv = {
  RELEASE_MODE: "worker", GITHUB_REPOSITORY: "owner/repository", GITHUB_RUN_ID: "123",
  GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_NUMBER: "5", SHOPIFY_RELEASE_VERSION: "production-release-bbbbbbbbbbbb-5", EXPECTED_SOURCE_SHA: "b".repeat(40), PREVIOUS_SOURCE_SHA: "a".repeat(40),
  PREVIOUS_VERSION_ID: previousVersion, PREVIOUS_RELEASE_MODE: "worker", RELEASED_VERSION_ID: releasedVersion,
  EXPECTED_SUBSCRIPTION_SNAPSHOT_DIGEST: "d".repeat(64), EXPECTED_SUBSCRIPTION_SHOP_COUNT: "2",
  EXPECTED_ACTIVE_SUBSCRIPTION_COUNT: "1", EXPECTED_SESSION_COUNT: "4", PENDING_MIGRATIONS: "none",
  DATABASE_URL: "must-not-leak",
};
const deployment = (id, percentage = 100, created_on = "2026-12-01T00:00:00Z") =>
  ({ created_on, versions: [{ version_id: id, percentage }], metadata: "private" });
const releaseHealth = (sha, mode = "worker") =>
  ({ ...healthy, commitSha: sha, productionReleaseMode: mode, secret: "must-not-leak" });

test("release recovery evidence captures preflight and completed exact version, source and baseline without secrets or authorization", () => {
  const before = buildReleaseEvidence("before", recoveryEnv, [deployment(previousVersion)],
    releaseHealth(recoveryEnv.PREVIOUS_SOURCE_SHA));
  assert.equal(before.observed.versionId, previousVersion);
  assert.equal(before.subscriptionParityVerified, false);
  assert.equal(before.appReleaseVerified, false);
  const deployed = buildReleaseEvidence("worker", recoveryEnv, [deployment(releasedVersion)],
    releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA));
  assert.equal(deployed.subscriptionParityVerified, true);
  assert.equal(deployed.appReleaseVerified, false);
  const complete = buildReleaseEvidence("complete", recoveryEnv, [deployment(releasedVersion)],
    releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA));
  assert.equal(complete.appReleaseVerified, true);
  assert.equal(complete.shopifyReleaseVersion, "production-release-bbbbbbbbbbbb-5");
  assert.equal(before.shopifyReleaseVersion, null);
  assert.deepEqual(complete.baseline, { digest: "d".repeat(64), shopCount: 2, activeCount: 1, sessionCount: 4 });
  for (const record of [before, deployed, complete]) {
    assert.equal(record.rollbackAuthorized, false);
    assert.doesNotMatch(JSON.stringify(record), /must-not-leak|private|DATABASE_URL/);
  }
});

test("release recovery evidence rejects split traffic, ties, source or capability drift, and mismatched version", () => {
  for (const list of [[], [deployment(previousVersion, 90)],
    [{ ...deployment(previousVersion), versions: [{ version_id: previousVersion, percentage: 50 }, { version_id: releasedVersion, percentage: 50 }] }],
    [deployment(previousVersion), deployment(releasedVersion)], [deployment("invalid")]])
    assert.throws(() => singleDeploymentVersion(list), /evidence invalid/);
  assert.equal(singleDeploymentVersion([deployment(previousVersion), deployment(releasedVersion, 100, "2026-12-02T00:00:00Z")]), releasedVersion);
  for (const [phase, env, version, health] of [
    ["before", recoveryEnv, releasedVersion, releaseHealth(recoveryEnv.PREVIOUS_SOURCE_SHA)],
    ["complete", { ...recoveryEnv, SHOPIFY_RELEASE_VERSION: "foreign" }, releasedVersion, releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA)],
    ["complete", recoveryEnv, previousVersion, releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA)],
    ["complete", recoveryEnv, releasedVersion, releaseHealth(recoveryEnv.PREVIOUS_SOURCE_SHA)],
    ["worker", recoveryEnv, releasedVersion, releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA, "legacy")],
    ["worker", recoveryEnv, releasedVersion, { ...releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA), plan: { ...healthy.plan, amount: 1 } }],
    ["worker", { ...recoveryEnv, EXPECTED_SUBSCRIPTION_SNAPSHOT_DIGEST: "" }, releasedVersion, releaseHealth(recoveryEnv.EXPECTED_SOURCE_SHA)],
  ]) assert.throws(() => buildReleaseEvidence(phase, env, [deployment(version)], health), /evidence invalid/);
});

test("bootstrap evidence preserves a legacy previous runtime but requires coordinated new runtime", () => {
  const env = { ...recoveryEnv, RELEASE_MODE: "bootstrap", PREVIOUS_RELEASE_MODE: "legacy" };
  const old = releaseHealth(env.PREVIOUS_SOURCE_SHA);
  delete old.productionReleaseMode;
  assert.equal(buildReleaseEvidence("before", env, [deployment(previousVersion)], old).observed.mode, "legacy");
  assert.equal(buildReleaseEvidence("complete", env, [deployment(releasedVersion)],
    releaseHealth(env.EXPECTED_SOURCE_SHA)).observed.mode, "worker");
});

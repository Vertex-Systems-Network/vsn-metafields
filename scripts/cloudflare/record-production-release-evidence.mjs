#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[1-9][0-9]*$/;
const COUNT = /^(0|[1-9][0-9]*)$/;
const modes = ["legacy", "bootstrap", "worker"];
const phases = ["before", "worker", "complete"];
const allowedMode = value => value === "legacy" || value === "worker";
const validCount = value => typeof value === "string" && COUNT.test(value) && Number.isSafeInteger(Number(value));

function fail() { throw new Error("Production release recovery evidence invalid or inconsistent."); }

export function singleDeploymentVersion(deployments) {
  if (!Array.isArray(deployments) || !deployments.length ||
      deployments.some(item => !item || typeof item.created_on !== "string" || !Number.isFinite(Date.parse(item.created_on)))) fail();
  const sorted = [...deployments].sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on));
  if (sorted.length > 1 && Date.parse(sorted[0].created_on) === Date.parse(sorted[1].created_on)) fail();
  const versions = sorted[0].versions;
  if (!Array.isArray(versions) || versions.length !== 1 || versions[0]?.percentage !== 100 ||
      !UUID.test(versions[0]?.version_id || "")) fail();
  return versions[0].version_id;
}

export function buildReleaseEvidence(phase, env, deployments, health) {
  if (!phases.includes(phase) || !modes.includes(env.RELEASE_MODE) ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY || "") ||
      !ID.test(env.GITHUB_RUN_ID || "") || !ID.test(env.GITHUB_RUN_ATTEMPT || "") ||
      !SHA.test(env.EXPECTED_SOURCE_SHA || "") || !SHA.test(env.PREVIOUS_SOURCE_SHA || "") ||
      !UUID.test(env.PREVIOUS_VERSION_ID || "") || !allowedMode(env.PREVIOUS_RELEASE_MODE) ||
      env.PREVIOUS_RELEASE_MODE !== (env.RELEASE_MODE === "worker" ? "worker" : "legacy") ||
      !DIGEST.test(env.EXPECTED_SUBSCRIPTION_SNAPSHOT_DIGEST || "") ||
      !validCount(env.EXPECTED_SUBSCRIPTION_SHOP_COUNT) || Number(env.EXPECTED_SUBSCRIPTION_SHOP_COUNT) < 1 ||
      !validCount(env.EXPECTED_ACTIVE_SUBSCRIPTION_COUNT) ||
      !validCount(env.EXPECTED_SESSION_COUNT) ||
      !/^(none|[0-9A-Za-z_]+(?:,[0-9A-Za-z_]+)*)$/.test(env.PENDING_MIGRATIONS || "")) fail();
  const version = singleDeploymentVersion(deployments);
  const before = phase === "before";
  const source = before ? env.PREVIOUS_SOURCE_SHA : env.EXPECTED_SOURCE_SHA;
  const mode = before ? env.PREVIOUS_RELEASE_MODE : env.RELEASE_MODE === "legacy" ? "legacy" : "worker";
  const actualMode = before ? (health?.productionReleaseMode ?? "legacy") : health?.productionReleaseMode;
  if (health?.ok !== true || health.service !== "vsn-metafields" || health.commitSha !== source || actualMode !== mode ||
      (before && version !== env.PREVIOUS_VERSION_ID) ||
      (!before && source !== env.PREVIOUS_SOURCE_SHA && version === env.PREVIOUS_VERSION_ID) ||
      (phase === "complete" && (!UUID.test(env.RELEASED_VERSION_ID || "") || version !== env.RELEASED_VERSION_ID))) fail();
  if (phase === "complete" && (!ID.test(env.GITHUB_RUN_NUMBER || "") ||
      env.SHOPIFY_RELEASE_VERSION !== "production-release-" + env.EXPECTED_SOURCE_SHA.slice(0, 12) + "-" + env.GITHUB_RUN_NUMBER)) fail();
  const expectedPlan = { id: "pro-plan", amount: 60, currencyCode: "USD", interval: "EVERY_30_DAYS", trialDays: 5 };
  if (!health.plan || Object.keys(expectedPlan).some(key => health.plan[key] !== expectedPlan[key])) fail();

  return {
    schemaVersion: 1, phase, repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, runAttempt: env.GITHUB_RUN_ATTEMPT,
    releaseMode: env.RELEASE_MODE, intendedSource: env.EXPECTED_SOURCE_SHA,
    previous: { versionId: env.PREVIOUS_VERSION_ID, sourceSha: env.PREVIOUS_SOURCE_SHA, mode: env.PREVIOUS_RELEASE_MODE },
    observed: { versionId: version, sourceSha: source, mode },
    baseline: { digest: env.EXPECTED_SUBSCRIPTION_SNAPSHOT_DIGEST, shopCount: Number(env.EXPECTED_SUBSCRIPTION_SHOP_COUNT),
      activeCount: Number(env.EXPECTED_ACTIVE_SUBSCRIPTION_COUNT), sessionCount: Number(env.EXPECTED_SESSION_COUNT) },
    pendingMigrationsAtPreflight: env.PENDING_MIGRATIONS,
    subscriptionParityVerified: !before,
    appReleaseVerified: phase === "complete",
    shopifyReleaseVersion: phase === "complete" ? env.SHOPIFY_RELEASE_VERSION : null,
    rollbackAuthorized: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 5) fail();
    const record = buildReleaseEvidence(process.argv[2], process.env,
      JSON.parse(fs.readFileSync(process.argv[3], "utf8")), JSON.parse(fs.readFileSync(process.argv[4], "utf8")));
    const json = JSON.stringify(record);
    if (!process.env.GITHUB_STEP_SUMMARY || !process.env.GITHUB_OUTPUT) fail();
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "\n### Release recovery evidence: " + record.phase + "\n\n```json\n" + json + "\n```\n", "utf8");
    fs.appendFileSync(process.env.GITHUB_OUTPUT, "version_id=" + record.observed.versionId + "\n", "utf8");
    console.log("production_release_recovery_evidence=" + json);
  } catch {
    console.error("Production release recovery evidence could not be verified.");
    process.exitCode = 1;
  }
}

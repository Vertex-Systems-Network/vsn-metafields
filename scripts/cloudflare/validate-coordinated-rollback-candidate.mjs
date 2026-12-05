#!/usr/bin/env node
// Offline candidate validation only. Never calls Shopify, Cloudflare or Neon,
// changes a checkout, activates a version, or grants rollback authorization.
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const SHA = /^[a-f0-9]{40}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[1-9][0-9]*$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MODES = ["legacy", "worker"];
const CONTRACT_PATHS = [
  "prisma",
  "shopify.app.toml",
  "shopify.app.cloudflare-production.toml",
  "extensions",
  "wrangler.production.jsonc",
  "config/cloudflare/production-cutover.json",
  "config/cloudflare/staging-bindings.json",
];
const REQUIRED_PATHS = [
  "prisma/schema.prisma", "prisma/migrations",
  "shopify.app.toml", "shopify.app.cloudflare-production.toml", "extensions",
  "wrangler.production.jsonc", "config/cloudflare/production-cutover.json",
  "config/cloudflare/staging-bindings.json",
  "app/production-release-mode.server.js", "app/production-release-refresh.server.js",
  "app/production-release-audit.server.js",
];
const validCount = value => Number.isSafeInteger(value) && value >= 0;
const validVersion = value => typeof value?.versionId === "string" && UUID.test(value.versionId) &&
  typeof value.sourceSha === "string" && SHA.test(value.sourceSha) && MODES.includes(value.mode);
const sameVersion = (a, b) => a.versionId === b.versionId && a.sourceSha === b.sourceSha && a.mode === b.mode;
function fail(reason) { throw new Error("Rollback candidate rejected: " + reason); }

function validRecord(record, phase, repository) {
  if (record?.schemaVersion !== 1 || record.phase !== phase || record.repository !== repository ||
      typeof record.runId !== "string" || !ID.test(record.runId) ||
      typeof record.runAttempt !== "string" || !ID.test(record.runAttempt) ||
      typeof record.intendedSource !== "string" || !SHA.test(record.intendedSource) ||
      !validVersion(record.previous) || !validVersion(record.observed) ||
      !["worker", "bootstrap"].includes(record.releaseMode) ||
      record.previous.mode !== (record.releaseMode === "worker" ? "worker" : "legacy") ||
      record.rollbackAuthorized !== false ||
      !DIGEST.test(record.baseline?.digest || "") ||
      !validCount(record.baseline?.shopCount) || record.baseline.shopCount < 1 ||
      !validCount(record.baseline?.activeCount) || !validCount(record.baseline?.sessionCount) ||
      record.baseline.sessionCount < record.baseline.shopCount ||
      typeof record.pendingMigrationsAtPreflight !== "string" ||
      !/^(none|[0-9A-Za-z_]+(?:,[0-9A-Za-z_]+)*)$/.test(record.pendingMigrationsAtPreflight)) return false;
  if (phase === "complete") return record.subscriptionParityVerified === true &&
    record.appReleaseVerified === true && record.observed.mode === "worker" &&
    record.observed.sourceSha === record.intendedSource &&
    typeof record.shopifyReleaseVersion === "string" &&
    record.shopifyReleaseVersion.startsWith("production-release-" + record.intendedSource.slice(0, 12) + "-") &&
    ID.test(record.shopifyReleaseVersion.slice("production-release-".length + 13));
  return record.releaseMode === "worker" && record.subscriptionParityVerified === false &&
    record.appReleaseVerified === false && record.shopifyReleaseVersion === null &&
    sameVersion(record.previous, record.observed);
}

function git(cwd, args) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd, encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.error || result.status !== 0) fail("source history or contract could not be verified");
  return result.stdout.trim();
}

// Evidence is supplied from separately verified Actions runs; JSON alone is
// not an attestation. The pinned main commit is supplied by the operator,
// not inferred from a mutable branch or caller-controlled remote URL.
export function validateRollbackCandidate({ repository, protectedMainSha, target, incident, cwd }) {
  if (typeof repository !== "string" || !REPO.test(repository) ||
      typeof protectedMainSha !== "string" || !SHA.test(protectedMainSha))
    fail("missing exact repository and protected-main source");
  if (!validRecord(target, "complete", repository) || !validRecord(incident, "before", repository))
    fail("complete coordinated target and incident pre-deployment evidence required");
  if (target.runId === incident.runId || !sameVersion(target.observed, incident.previous))
    fail("target is not the exact previously observed coordinated version");
  // An added migration is not automatically backward-compatible. Conservatively
  // refuse incidents with pending migrations, even if they were additive.
  if (incident.pendingMigrationsAtPreflight !== "none")
    fail("incident has pending migrations; separate schema review required");
  for (const sha of [protectedMainSha, target.observed.sourceSha, incident.intendedSource]) {
    if (git(cwd, ["rev-parse", "--verify", sha + "^{commit}"]) !== sha)
      fail("source is not an exact commit");
  }
  git(cwd, ["merge-base", "--is-ancestor", target.observed.sourceSha, incident.intendedSource]);
  git(cwd, ["merge-base", "--is-ancestor", incident.intendedSource, protectedMainSha]);
  for (const sha of [target.observed.sourceSha, incident.intendedSource]) {
    for (const path of REQUIRED_PATHS) git(cwd, ["cat-file", "-e", sha + ":" + path]);
  }
  git(cwd, ["diff", "--quiet", "--no-ext-diff", "--no-textconv", target.observed.sourceSha,
    incident.intendedSource, "--", ...CONTRACT_PATHS]);
  return {
    schemaVersion: 1, repository, protectedMainSha,
    target: { ...Object.fromEntries(["versionId", "sourceSha", "mode"].map(key => [key, target.observed[key]])),
      runId: target.runId, runAttempt: target.runAttempt, shopifyReleaseVersion: target.shopifyReleaseVersion },
    incident: { runId: incident.runId, runAttempt: incident.runAttempt, intendedSource: incident.intendedSource },
    originalIncidentBaseline: Object.fromEntries(["digest", "shopCount", "activeCount", "sessionCount"].map(key => [key, incident.baseline[key]])),
    sourceContractCompatible: true,
    evidenceAuthenticityVerified: false,
    liveDeploymentVerified: false,
    liveDatabaseVerified: false,
    liveShopifyVersionVerified: false,
    rollbackAuthorized: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 7 || process.argv[2] !== "--inspect")
      fail("expected --inspect repository exact-main-sha target-json incident-json");
    const [, , , repository, protectedMainSha, targetFile, incidentFile] = process.argv;
    const result = validateRollbackCandidate({ repository, protectedMainSha,
      target: JSON.parse(fs.readFileSync(targetFile, "utf8")),
      incident: JSON.parse(fs.readFileSync(incidentFile, "utf8")),
      cwd: process.cwd() });
    console.log(JSON.stringify(result));
  } catch {
    console.error("Offline rollback candidate validation failed; no rollback authorized.");
    process.exitCode = 1;
  }
}

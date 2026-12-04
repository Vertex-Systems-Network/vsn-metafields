import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  nonAdditiveStatements,
  createdTables,
} from "../scripts/database/verify-additive-migrations.mjs";

test("every source migration after the Session baseline is additive", () => {
  const dirs = fs.readdirSync("prisma/migrations").filter((d) => /^\d+_/.test(d)).sort();
  for (const dir of dirs.slice(1)) {
    const sql = fs.readFileSync(`prisma/migrations/${dir}/migration.sql`, "utf8");
    assert.deepEqual(nonAdditiveStatements(sql), [], dir);
  }
  const jobs = fs.readFileSync("prisma/migrations/20261002092000_metafield_jobs/migration.sql", "utf8");
  assert.deepEqual(createdTables(jobs), ["MetafieldJob"]);
});

test("destructive or altering SQL is rejected", () => {
  for (const sql of [
    'DROP TABLE "Session";',
    'ALTER TABLE "Session" ADD COLUMN "x" TEXT;',
    'DELETE FROM "Session";',
    'UPDATE "Session" SET "scope" = NULL;',
    'TRUNCATE "Session";',
    'CREATE TABLE "A" ("id" TEXT); ALTER TABLE "Session" RENAME TO "Old";',
  ])
    assert.notDeepEqual(nonAdditiveStatements(sql), [], sql);
  assert.deepEqual(
    nonAdditiveStatements('-- note\nCREATE TABLE "A" ("id" TEXT);\nCREATE UNIQUE INDEX "A_id" ON "A"("id");'),
    [],
  );
});

import { validateRollbackCandidate } from "../scripts/cloudflare/validate-coordinated-rollback-candidate.mjs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

function rollbackFixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vsn-rollback-fixture-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const write = (name, content) => {
    const file = path.join(cwd, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const commit = message => { git("add", "."); git("commit", "-m", message); return git("rev-parse", "HEAD"); };
  git("init", "-q");
  git("config", "user.name", "Synthetic CI");
  git("config", "user.email", "ci@example.invalid");
  for (const file of ["prisma/schema.prisma", "prisma/migrations/0001_init/migration.sql",
    "shopify.app.toml", "shopify.app.cloudflare-production.toml", "extensions/test/blocks/demo.liquid",
    "wrangler.production.jsonc", "config/cloudflare/production-cutover.json",
    "config/cloudflare/staging-bindings.json", "app/production-release-mode.server.js",
    "app/production-release-refresh.server.js", "app/production-release-audit.server.js"])
    write(file, "synthetic fixture");
  const previousSha = commit("previous");
  write("app/feature.js", "candidate feature");
  const incidentSha = commit("incident");
  const version = { versionId: "11111111-1111-1111-1111-111111111111", sourceSha: previousSha, mode: "worker" };
  const baseline = { digest: "d".repeat(64), shopCount: 2, activeCount: 1, sessionCount: 3 };
  const target = { schemaVersion: 1, phase: "complete", repository: "owner/project", runId: "12", runAttempt: "1",
    releaseMode: "bootstrap", intendedSource: previousSha,
    previous: { versionId: "22222222-2222-2222-2222-222222222222", sourceSha: previousSha, mode: "legacy" },
    observed: version, baseline, pendingMigrationsAtPreflight: "none",
    subscriptionParityVerified: true, appReleaseVerified: true,
    shopifyReleaseVersion: "production-release-" + previousSha.slice(0, 12) + "-9", rollbackAuthorized: false };
  const incident = { schemaVersion: 1, phase: "before", repository: "owner/project", runId: "13", runAttempt: "1",
    releaseMode: "worker", intendedSource: incidentSha, previous: version, observed: version,
    baseline: { ...baseline, digest: "e".repeat(64) }, pendingMigrationsAtPreflight: "none",
    subscriptionParityVerified: false, appReleaseVerified: false, shopifyReleaseVersion: null, rollbackAuthorized: false };
  return { cwd, git, write, commit, args: { cwd, repository: "owner/project", protectedMainSha: incidentSha, target, incident } };
}

test("offline rollback candidate verifies exact prior coordinated version and immutable source contracts, never authorization", t => {
  const { args } = rollbackFixture(t);
  const result = validateRollbackCandidate(args);
  assert.equal(result.target.versionId, args.target.observed.versionId);
  assert.equal(result.originalIncidentBaseline.digest, "e".repeat(64));
  assert.equal(result.sourceContractCompatible, true);
  for (const key of ["evidenceAuthenticityVerified", "liveDeploymentVerified", "liveDatabaseVerified", "liveShopifyVersionVerified", "rollbackAuthorized"])
    assert.equal(result[key], false);
});

test("offline rollback rejects forged, legacy, incomplete and unrelated evidence", t => {
  const { args } = rollbackFixture(t);
  for (const patch of [
    { target: { ...args.target, repository: "foreign/project" } },
    { target: { ...args.target, phase: "worker" } },
    { target: { ...args.target, shopifyReleaseVersion: "wrong" } },
    { target: { ...args.target, rollbackAuthorized: true } },
    { target: { ...args.target, observed: { ...args.target.observed, mode: "legacy" } } },
    { incident: { ...args.incident, runId: args.target.runId } },
    { incident: { ...args.incident, previous: { ...args.incident.previous, versionId: "33333333-3333-3333-3333-333333333333" } } },
    { incident: { ...args.incident, pendingMigrationsAtPreflight: "0002_additive" } },
    { incident: { ...args.incident, baseline: { ...args.incident.baseline, sessionCount: 0 } } },
    { protectedMainSha: args.target.observed.sourceSha },
    { protectedMainSha: "--help" },
  ]) assert.throws(() => validateRollbackCandidate({ ...args, ...patch }), /Rollback candidate rejected/);
});

test("offline rollback rejects changed migration, Shopify extension and production config contracts", t => {
  const { args, git, write, commit } = rollbackFixture(t);
  for (const file of ["prisma/migrations/0002_additive/migration.sql",
    "extensions/test/blocks/demo.liquid", "shopify.app.cloudflare-production.toml",
    "wrangler.production.jsonc", "config/cloudflare/staging-bindings.json"]) {
    git("checkout", "--detach", args.incident.intendedSource);
    write(file, "changed contract");
    const sha = commit("changed contract " + file);
    assert.throws(() => validateRollbackCandidate({ ...args, protectedMainSha: sha,
      incident: { ...args.incident, intendedSource: sha } }), /Rollback candidate rejected/);
  }
});

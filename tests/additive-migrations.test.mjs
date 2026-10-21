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

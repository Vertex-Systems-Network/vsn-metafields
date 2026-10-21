#!/usr/bin/env node
// Production release guard: only additive Prisma migrations may be applied,
// and the Shopify Session store (existing merchants) must stay untouched.
//   MODE=before  -> lists pending migrations, rejects non-additive SQL,
//                   records the Session row count.
//   MODE=after   -> requires no pending migrations, the same Session count
//                   and every table created by the applied migrations.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = "prisma/migrations";

export function sqlStatements(sql) {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(";")
    .map((statement) => statement.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

const ADDITIVE = /^CREATE (?:TABLE|(?:UNIQUE )?INDEX) (?!IF EXISTS)/i;

export function nonAdditiveStatements(sql) {
  return sqlStatements(sql).filter((statement) => !ADDITIVE.test(statement));
}

export function createdTables(sql) {
  return sqlStatements(sql)
    .map((statement) => statement.match(/^CREATE TABLE "?([A-Za-z_][\w]*)"?/i)?.[1])
    .filter(Boolean);
}

function fail(message) {
  throw new Error(message);
}

function emit(name, value) {
  if (process.env.GITHUB_OUTPUT)
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`, "utf8");
}

async function main() {
  const mode = process.env.MODE;
  if (!["before", "after"].includes(mode)) fail("MODE must be before or after.");
  const url = process.env.DIRECT_URL || "";
  if (!/^postgres(?:ql)?:\/\//.test(url)) fail("DIRECT_URL must be PostgreSQL.");

  const local = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const applied = new Set(
      (
        await client.query(
          `select migration_name from public."_prisma_migrations"
           where finished_at is not null and rolled_back_at is null`,
        )
      ).rows.map((row) => row.migration_name),
    );
    const unknown = [...applied].filter((name) => !local.includes(name));
    if (unknown.length) fail(`Database has migrations missing from source: ${unknown.join(", ")}`);
    const pending = local.filter((name) => !applied.has(name));
    const sessions = (
      await client.query(`select count(*)::int as count from public."Session"`)
    ).rows[0].count;

    if (mode === "before") {
      for (const name of pending) {
        const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
        const rejected = nonAdditiveStatements(sql);
        if (rejected.length)
          fail(`Migration ${name} is not additive: ${rejected[0].slice(0, 120)}`);
      }
      emit("session_count", sessions);
      emit("pending_migrations", pending.join(",") || "none");
      console.log(`production_pending_migrations=${pending.join(",") || "none"}`);
      console.log("production_pending_migrations_additive=pass");
      console.log(`production_session_rows=${sessions}`);
      return;
    }

    if (pending.length) fail(`Migrations still pending: ${pending.join(", ")}`);
    const expected = process.env.EXPECTED_SESSION_COUNT;
    if (!/^\d+$/.test(expected || "")) fail("EXPECTED_SESSION_COUNT is required.");
    if (sessions !== Number(expected))
      fail(`Session rows changed: expected ${expected}, found ${sessions}.`);
    for (const name of local) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
      for (const table of createdTables(sql)) {
        const found = await client.query(`select to_regclass($1) as t`, [`public."${table}"`]);
        if (!found.rows[0].t) fail(`Table ${table} from ${name} is missing.`);
      }
    }
    console.log("production_migrations_applied=pass");
    console.log(`production_session_rows_preserved=${sessions}`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

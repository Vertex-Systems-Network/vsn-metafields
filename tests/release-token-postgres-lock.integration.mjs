// Real PostgreSQL, synthetic credentials only. Never target staging or production.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { rotatePersistAndVerify } from "../scripts/database/refresh-production-offline-tokens.mjs";

const url = new URL(process.env.DATABASE_URL || "http://invalid.invalid");
if (!["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    url.pathname !== "/vsn_metafields_ci" ||
    process.env.NODE_ENV !== "test" ||
    process.env.SHOPIFY_API_KEY !== "ci-placeholder" ||
    process.env.SHOPIFY_API_SECRET !== "ci-placeholder") {
  throw new Error("Offline refresh integration requires disposable local PostgreSQL CI and placeholder credentials.");
}

const poolOptions = { connectionString: url.href, max: 2, connectionTimeoutMillis: 5000, query_timeout: 5000 };
const rotated = { accessToken: "synthetic-new-access", refreshToken: "synthetic-new-refresh", expiresIn: 3600, refreshExpiresIn: 86400, scope: "read_products" };
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}
function syntheticRow() {
  const shop = "ci-refresh-" + randomUUID() + ".myshopify.com";
  return { shop, id: "offline_" + shop, refreshToken: "synthetic-old-refresh" };
}
async function insert(pool, row) {
  await pool.query(
    'INSERT INTO "Session" ("id","shop","state","isOnline","scope","accessToken","expires","refreshToken","refreshTokenExpires") VALUES ($1,$2,$3,false,$4,$5,clock_timestamp() + interval \'1 minute\',$6,clock_timestamp() + interval \'1 day\')',
    [row.id, row.shop, "ci-state", "read_products", "synthetic-old-access", row.refreshToken],
  );
}
async function stored(pool, row) {
  const result = await pool.query('SELECT "accessToken","refreshToken" FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]);
  assert.equal(result.rowCount, 1);
  return result.rows[0];
}
const input = (row, pool, extra = {}) => ({
  row, pool, clientId: "ci-placeholder", clientSecret: "ci-placeholder",
  rotate: async ({ beforeAttempt }) => { await beforeAttempt(); return rotated; },
  probe: async () => ({ ok: true, status: 200, activeSubscriptionCount: 1 }),
  ...extra,
});

test("real Postgres: same-shop contention fails before OAuth, other shop proceeds, commit precedes probe", { timeout: 20000 }, async () => {
  const firstPool = new pg.Pool(poolOptions);
  const secondPool = new pg.Pool(poolOptions);
  const row = syntheticRow(), other = syntheticRow();
  const entered = deferred(), release = deferred();
  let first;
  try {
    await insert(firstPool, row);
    await insert(firstPool, other);
    first = rotatePersistAndVerify(input(row, firstPool, {
      rotate: async ({ beforeAttempt }) => {
        await beforeAttempt();
        entered.resolve();
        await release.promise;
        return rotated;
      },
      probe: async () => {
        assert.deepEqual(await stored(secondPool, row), { accessToken: rotated.accessToken, refreshToken: rotated.refreshToken });
        return { ok: true, status: 200, activeSubscriptionCount: 1 };
      },
    }));
    await Promise.race([entered.promise, first.then(() => { throw new Error("First rotation ended prematurely"); })]);
    await assert.rejects(rotatePersistAndVerify(input(row, secondPool, {
      rotate: async () => assert.fail("Contender must not call OAuth"),
    })), /already in progress/);
    assert.equal((await stored(secondPool, row)).refreshToken, row.refreshToken);
    assert.equal((await rotatePersistAndVerify(input(other, secondPool))).ok, true);
    release.resolve();
    assert.equal((await first).ok, true);
    await assert.rejects(rotatePersistAndVerify(input(row, secondPool, {
      rotate: async ({ beforeAttempt }) => {
        await beforeAttempt();
        assert.fail("Stale stored token must not call OAuth");
      },
    })), /state changed or expired/);
    assert.equal((await stored(secondPool, row)).refreshToken, rotated.refreshToken);
  } finally {
    release.resolve();
    if (first) await first.catch(() => {});
    try {
      await firstPool.query('DELETE FROM "Session" WHERE "id" = ANY($1::text[])', [[row.id, other.id]]);
    } finally { await Promise.all([firstPool.end(), secondPool.end()]); }
  }
});

test("real Postgres: rollback frees lock, failed post-commit probe preserves rotated pair", { timeout: 15000 }, async () => {
  const firstPool = new pg.Pool(poolOptions);
  const secondPool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  try {
    await insert(firstPool, row);
    await assert.rejects(rotatePersistAndVerify(input(row, firstPool, {
      rotate: async ({ beforeAttempt }) => { await beforeAttempt(); throw new Error("synthetic transport failure"); },
    })), /synthetic transport failure/);
    assert.equal((await stored(secondPool, row)).refreshToken, row.refreshToken);
    await assert.rejects(rotatePersistAndVerify(input(row, secondPool, {
      probe: async () => ({ ok: false, status: 403 }),
    })), /HTTP 403/);
    assert.deepEqual(await stored(firstPool, row), { accessToken: rotated.accessToken, refreshToken: rotated.refreshToken });
  } finally {
    try {
      await firstPool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]);
    } finally { await Promise.all([firstPool.end(), secondPool.end()]); }
  }
});

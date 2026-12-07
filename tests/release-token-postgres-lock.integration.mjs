// Real PostgreSQL, synthetic credentials only. Never target staging or production.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createOfflineCoordinationHooks } from "../app/sdk-offline-coordination.server.js";
import { claimReleaseRefresh, claimProductionReleaseAudit, claimProductionReleaseRefresh } from "../app/release-refresh-gate.server.js";
import { reconcileWorkerOfflineToken } from "../app/staging-worker-offline-token.server.js";
import { createPrismaClient } from "../app/db.server.js";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { withOfflineCredentialTransaction } from "../app/offline-credential-transaction.server.js";
import { withOfflineSessionStorage } from "../app/offline-session-storage.server.js";
import { refreshOfflineSessionIfNeeded, exchangeOfflineSession } from "../app/offline-session-rotation.server.js";
import { deleteAuthenticatedShopData, updateAuthenticatedOfflineScope } from "../app/offline-session-lifecycle.server.js";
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

test("real Postgres: runtime Prisma transaction and CLI use the same lock in both directions", { timeout: 25000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  const entered = deferred(), release = deferred();
  let runtime;
  try {
    await insert(pool, row);
    runtime = withOfflineCredentialTransaction(row.shop, async (tx) => {
      const current = await tx.session.findUnique({ where: { id: row.id } });
      assert.equal(current.refreshToken, row.refreshToken);
      entered.resolve();
      await release.promise;
      await tx.session.update({ where: { id: row.id }, data: {
        accessToken: rotated.accessToken, refreshToken: rotated.refreshToken,
      } });
    });
    await Promise.race([entered.promise, runtime.then(() => { throw new Error("Runtime transaction ended prematurely"); })]);
    await assert.rejects(rotatePersistAndVerify(input(row, pool, {
      rotate: async () => assert.fail("CLI must not call OAuth while runtime holds lock"),
    })), /already in progress/);
    assert.equal((await stored(pool, row)).refreshToken, row.refreshToken);
    release.resolve();
    await runtime;
    assert.equal((await stored(pool, row)).refreshToken, rotated.refreshToken);
    // Reverse direction: CLI owns lock and runtime must not enter callback.
    await rotatePersistAndVerify(input({ ...row, refreshToken: rotated.refreshToken }, pool, {
      rotate: async ({ beforeAttempt }) => {
        await beforeAttempt();
        await assert.rejects(withOfflineCredentialTransaction(row.shop,
          async () => assert.fail("Runtime must not enter while CLI holds lock")), /already in progress/);
        return { ...rotated, refreshToken: "synthetic-final-refresh" };
      },
    }));
    assert.equal((await stored(pool, row)).refreshToken, "synthetic-final-refresh");
  } finally {
    release.resolve();
    if (runtime) await runtime.catch(() => {});
    try {
      await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]);
    } finally { await pool.end(); }
  }
});

test("real Postgres: runtime transaction rollback preserves stored pair and releases lock", { timeout: 15000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  try {
    await insert(pool, row);
    await assert.rejects(withOfflineCredentialTransaction(row.shop, async (tx) => {
      await tx.session.update({ where: { id: row.id }, data: { refreshToken: "synthetic-uncommitted" } });
      throw new Error("synthetic persistence failure");
    }), /synthetic persistence failure/);
    assert.equal((await stored(pool, row)).refreshToken, row.refreshToken);
    assert.equal((await rotatePersistAndVerify(input(row, pool))).ok, true);
  } finally {
    try {
      await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]);
    } finally { await pool.end(); }
  }
});

test("runtime transaction rejects invalid shop and unsupported target before DB access", async () => {
  const dbFactory = async () => assert.fail("Unexpected database access");
  for (const shop of ["other.example", "x.example/path.myshopify.com", "SHOP.myshopify.com"]) {
    await assert.rejects(withOfflineCredentialTransaction(shop, async () => {}, { dbFactory }), /Invalid/);
  }
  await assert.rejects(withOfflineCredentialTransaction("valid.myshopify.com", async () => {}, { target: "local-sqlite", dbFactory }), /requires explicit local file configuration/);
});

test("real Postgres: transaction-bound SDK storage preserves offline identity and commits the complete pair", { timeout: 15000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  let escaped;
  try {
    await insert(pool, row);
    const result = await withOfflineSessionStorage(row.shop, async (storage) => {
      escaped = storage;
      const session = await storage.loadSession();
      assert.equal(session.id, row.id);
      assert.equal(session.shop, row.shop);
      assert.equal(session.isOnline, false);
      assert.equal(session.refreshToken, row.refreshToken);
      session.accessToken = rotated.accessToken;
      session.refreshToken = rotated.refreshToken;
      session.expires = new Date(Date.now() + 3600000);
      session.refreshTokenExpires = new Date(Date.now() + 86400000);
      assert.equal(await storage.storeSession(session), true);
      assert.equal((await stored(pool, row)).refreshToken, row.refreshToken);
      assert.equal((await storage.loadSession()).refreshToken, rotated.refreshToken);
      await assert.rejects(storage.storeSession(session), /Only one/);
      return "committed";
    });
    assert.equal(result, "committed");
    assert.deepEqual(await stored(pool, row), { accessToken: rotated.accessToken, refreshToken: rotated.refreshToken });
    await assert.rejects(escaped.loadSession(), /transaction is closed/);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: scoped SDK storage rejects other shop, online and incomplete tokens; rollback leaves original pair", { timeout: 15000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow(), other = syntheticRow();
  try {
    await insert(pool, row);
    await insert(pool, other);
    await assert.rejects(withOfflineSessionStorage(row.shop, async (storage) => {
      const session = await storage.loadSession();
      await assert.rejects(storage.storeSession({ ...session, shop: other.shop }), /identity mismatch/);
      await assert.rejects(storage.storeSession({ ...session, id: other.id }), /identity mismatch/);
      await assert.rejects(storage.storeSession({ ...session, isOnline: true }), /identity mismatch/);
      await assert.rejects(storage.storeSession({ ...session, refreshToken: "" }), /Complete expiring/);
      session.accessToken = rotated.accessToken;
      session.refreshToken = rotated.refreshToken;
      await storage.storeSession(session);
      throw new Error("synthetic failure before commit");
    }), /synthetic failure before commit/);
    assert.equal((await stored(pool, row)).refreshToken, row.refreshToken);
    assert.equal((await stored(pool, other)).refreshToken, other.refreshToken);
    assert.equal((await rotatePersistAndVerify(input(row, pool))).ok, true);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id" = ANY($1::text[])', [[row.id, other.id]]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: refresh reads current token under lock, commits before returning, fresh token is reused", { timeout: 15000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  try {
    await insert(pool, row);
    const result = await refreshOfflineSessionIfNeeded(row.shop, async ({ shop, refreshToken }) => {
      assert.equal(shop, row.shop);
      assert.equal(refreshToken, row.refreshToken);
      await assert.rejects(rotatePersistAndVerify(input(row, pool, {
        rotate: async () => assert.fail("CLI must not enter while rotation callback holds lock"),
      })), /already in progress/);
      return {
        id: row.id, shop, state: "ci-state", isOnline: false, scope: "read_products",
        accessToken: rotated.accessToken, refreshToken: rotated.refreshToken,
        expires: new Date(Date.now() + 3600000), refreshTokenExpires: new Date(Date.now() + 86400000),
        toObject() { return this; },
      };
    });
    assert.equal(result.refreshToken, rotated.refreshToken);
    assert.equal((await stored(pool, row)).refreshToken, rotated.refreshToken);
    const fresh = await refreshOfflineSessionIfNeeded(row.shop, async () => assert.fail("Fresh session must not rotate"));
    assert.equal(fresh.refreshToken, rotated.refreshToken);
    const missing = syntheticRow();
    assert.equal(await refreshOfflineSessionIfNeeded(missing.shop, async () => assert.fail("Missing session must not refresh")), undefined);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: explicit offline exchange creates a new session and rejects cross-shop response", { timeout: 15000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  const next = {
    id: row.id, shop: row.shop, state: "ci-state", isOnline: false, scope: "read_products",
    accessToken: rotated.accessToken, refreshToken: rotated.refreshToken,
    expires: new Date(Date.now() + 3600000), refreshTokenExpires: new Date(Date.now() + 86400000),
    toObject() { return this; },
  };
  try {
    await assert.rejects(exchangeOfflineSession(row.shop, async () => {
      throw new Error("synthetic OAuth failure before persistence");
    }), /synthetic OAuth failure before persistence/);
    await assert.rejects(exchangeOfflineSession(row.shop, async () => ({ ...next, shop: "foreign.myshopify.com" })), /identity mismatch/);
    assert.equal((await pool.query('SELECT 1 FROM "Session" WHERE "id"=$1', [row.id])).rowCount, 0);
    await exchangeOfflineSession(row.shop, async () => next);
    assert.equal((await stored(pool, row)).refreshToken, rotated.refreshToken);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: authenticated lifecycle writes share CLI lock and remain shop scoped", { timeout: 20000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow(), other = syntheticRow();
  const session = { id: row.id, shop: row.shop, isOnline: false };
  try {
    await insert(pool, row);
    await insert(pool, other);
    await rotatePersistAndVerify(input(row, pool, {
      rotate: async ({ beforeAttempt }) => {
        await beforeAttempt();
        await assert.rejects(deleteAuthenticatedShopData(row.shop), /already in progress/);
        await assert.rejects(updateAuthenticatedOfflineScope(row.shop, session, "read_orders"), /already in progress/);
        return rotated;
      },
    }));
    await assert.rejects(updateAuthenticatedOfflineScope(other.shop, session, "read_orders"), /identity mismatch/);
    await assert.rejects(updateAuthenticatedOfflineScope(row.shop, { ...session, isOnline: true }, "read_orders"), /identity mismatch/);
    await assert.rejects(updateAuthenticatedOfflineScope(row.shop, session, "read_orders,,write_products"), /Invalid Shopify webhook scope list/);
    assert.equal((await updateAuthenticatedOfflineScope(row.shop, session, "read_orders")).count, 1);
    assert.equal((await stored(pool, row)).refreshToken, rotated.refreshToken);
    const scoped = await pool.query('SELECT "scope" FROM "Session" WHERE "id"=$1', [row.id]);
    assert.equal(scoped.rows[0].scope, "read_orders");
    await deleteAuthenticatedShopData(row.shop);
    await deleteAuthenticatedShopData(row.shop);
    assert.equal((await updateAuthenticatedOfflineScope(row.shop, session, "read_orders")).count, 0);
    assert.equal((await pool.query('SELECT 1 FROM "Session" WHERE "id"=$1', [row.id])).rowCount, 0);
    assert.equal((await stored(pool, other)).refreshToken, other.refreshToken);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id" = ANY($1::text[])', [[row.id, other.id]]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: production installed SDK refresh hook uses shared lock, current credentials and commit before return", { timeout: 15000 }, async () => {
  const { ensureOfflineTokenIsNotExpired } = await import(pathToFileURL(resolve(
    "node_modules/@shopify/shopify-app-react-router/dist/esm/server/helpers/ensure-offline-token-is-not-expired.mjs")).href);
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  try {
    await insert(pool, row);
    // Identity is synthetic; default transaction uses the guarded disposable CI DB.
    const hooks = createOfflineCoordinationHooks({
      APP_ENV: "production", VSN_DB_TARGET: "neon", VSN_COORDINATED_OFFLINE_AUTH: "1",
      SHOPIFY_APP_URL: "https://ci-prod.example.workers.dev",
      PRODUCTION_APP_URL: "https://ci-prod.example.workers.dev",
      STAGING_APP_URL: "https://ci-stage.example.workers.dev", STAGING_SHOP: "ci-stage-only.myshopify.com",
      SHOPIFY_API_KEY: "ci-prod", PRODUCTION_SHOPIFY_API_KEY: "ci-prod", SHOPIFY_API_SECRET: "synthetic",
      APP_COMMIT_SHA: "a".repeat(40), STAGING_NEON_ENDPOINT_ID: "ep-ci-stage",
      PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
      DATABASE_URL: "postgresql://ci@ep-ci-prod-pooler.region.neon.tech/db",
      DIRECT_URL: "postgresql://ci@ep-ci-prod.region.neon.tech/db",
    });
    const params = {
      api: { auth: { refreshToken: async ({ shop, refreshToken }) => {
        assert.equal(shop, row.shop);
        assert.equal(refreshToken, row.refreshToken);
        await assert.rejects(rotatePersistAndVerify(input(row, pool, {
          rotate: async () => assert.fail("CLI must not call OAuth while SDK holds lock"),
        })), /already in progress/);
        return { session: {
          id: row.id, shop, state: "ci-state", isOnline: false, scope: "read_products",
          accessToken: rotated.accessToken, refreshToken: rotated.refreshToken,
          expires: new Date(Date.now() + 3600000), refreshTokenExpires: new Date(Date.now() + 86400000),
          toObject() { return this; },
        } };
      } } },
      config: {
        future: { expiringOfflineAccessTokens: true }, distribution: "app_store",
        sessionStorage: {
          ...hooks,
          storeSession: async () => assert.fail("Unexpected second SDK write"),
        },
      },
    };
    const result = await ensureOfflineTokenIsNotExpired(
      { refreshToken: "stale-snapshot", isExpired: () => true }, params, row.shop);
    assert.equal(result.refreshToken, rotated.refreshToken);
    assert.equal((await stored(pool, row)).refreshToken, rotated.refreshToken);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: release refresh claim blocks concurrent replay and cooldown across clients", { timeout: 15000 }, async () => {
  const a = createPrismaClient(), b = createPrismaClient();
  const id = "staging-offline-refresh-v1";
  try {
    await a.releaseRefreshGate.deleteMany({ where: { id } });
    const stamp = new Date();
    const results = await Promise.all([claimReleaseRefresh(a, stamp), claimReleaseRefresh(b, stamp)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await claimReleaseRefresh(b, new Date(stamp.getTime() + 1000)), false);
    await a.releaseRefreshGate.update({ where: { id }, data: { lastAcceptedAt: new Date(Date.now() - 120000) } });
    assert.equal(await claimReleaseRefresh(b, stamp), false);
    assert.equal(await claimReleaseRefresh(b, new Date(stamp.getTime() + 1000)), true);
  } finally {
    try { await a.releaseRefreshGate.deleteMany({ where: { id } }); }
    finally { await Promise.all([a.$disconnect(), b.$disconnect()]); }
  }
});

test("real Postgres: Worker refresh shares CLI lock, persists pair before proof, and reuses fresh credentials", { timeout: 20000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow();
  const scope = "read_products,write_products,read_orders,write_metaobjects,write_metaobject_definitions";
  // Synthetic identity passes the same validator; the explicitly injected
  // transaction uses the guarded disposable CI database, never this fake URL.
  const env = {
    APP_ENV: "staging", APP_COMMIT_SHA: "a".repeat(40), VSN_COORDINATED_OFFLINE_AUTH: "1",
    VSN_STAGING_WORKER_REFRESH: "1",
    STAGING_SHOP: row.shop, PRODUCTION_SHOP: "ci-production.myshopify.com",
    STAGING_APP_URL: "https://ci-stage.example.workers.dev",
    SHOPIFY_APP_URL: "https://ci-stage.example.workers.dev",
    SHOPIFY_API_KEY: "ci-stage", PRODUCTION_SHOPIFY_API_KEY: "ci-prod",
    SHOPIFY_API_SECRET: "synthetic-secret", SCOPES: scope,
    STAGING_NEON_ENDPOINT_ID: "ep-ci-stage", PRODUCTION_NEON_ENDPOINT_ID: "ep-ci-prod",
    DATABASE_URL: "postgresql://ci@ep-ci-stage-pooler.region.neon.tech/db",
    DIRECT_URL: "postgresql://ci@ep-ci-stage.region.neon.tech/db",
  };
  let oauthCalls = 0, probes = 0;
  try {
    await insert(pool, row);
    const options = {
      transaction: (shop, operation) => {
        assert.equal(shop, row.shop);
        return withOfflineCredentialTransaction(shop, operation, { target: "neon", dbFactory: createPrismaClient });
      },
      fetchImpl: async (url, init) => {
        assert.equal(init.redirect, "manual");
        if (url === "https://" + row.shop + "/admin/oauth/access_token") {
          oauthCalls++;
          assert.equal(init.body.get("refresh_token"), row.refreshToken);
          await assert.rejects(rotatePersistAndVerify(input(row, pool, {
            rotate: async () => assert.fail("CLI must not rotate while Worker holds lock"),
          })), /already in progress/);
          return Response.json({ access_token: rotated.accessToken, refresh_token: rotated.refreshToken,
            expires_in: rotated.expiresIn, refresh_token_expires_in: rotated.refreshExpiresIn, scope });
        }
        assert.equal(url, "https://" + row.shop + "/admin/api/2026-07/graphql.json");
        probes++;
        assert.deepEqual(await stored(pool, row), { accessToken: rotated.accessToken, refreshToken: rotated.refreshToken });
        assert.equal(init.headers["X-Shopify-Access-Token"], rotated.accessToken);
        return Response.json({ data: { currentAppInstallation: { app: { apiKey: env.SHOPIFY_API_KEY },
          accessScopes: scope.split(",").map(handle => ({ handle })), activeSubscriptions: [] } } });
      },
    };
    assert.deepEqual(await reconcileWorkerOfflineToken(env, options), { refreshed: true, verified: true, subscriptionCount: 0 });
    assert.deepEqual(await reconcileWorkerOfflineToken(env, options), { refreshed: false, verified: true, subscriptionCount: 0 });
    assert.equal(oauthCalls, 1);
    assert.equal(probes, 2);
  } finally {
    try { await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]); }
    finally { await pool.end(); }
  }
});

test("real Postgres: production audit claims are durable, bounded, and separate from staging", { timeout: 20000 }, async () => {
  const a = createPrismaClient(), b = createPrismaClient();
  const id = "production-subscription-audit-v1";
  try {
    await a.releaseRefreshGate.deleteMany({ where: { id } });
    const stamp = new Date();
    const results = await Promise.all([claimProductionReleaseAudit(a, stamp), claimProductionReleaseAudit(b, stamp)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await claimProductionReleaseAudit(b, new Date(stamp.getTime() + 1000)), false);
    assert.equal(await a.releaseRefreshGate.count({ where: { id } }), 1);
    await a.releaseRefreshGate.update({ where: { id }, data: { lastAcceptedAt: new Date(Date.now() - 120000) } });
    assert.equal(await claimProductionReleaseAudit(b, stamp), false);
    assert.equal(await claimProductionReleaseAudit(b, new Date(stamp.getTime() + 1000)), true);
  } finally {
    try { await a.releaseRefreshGate.deleteMany({ where: { id } }); }
    finally { await Promise.all([a.$disconnect(), b.$disconnect()]); }
  }
});

test("real Postgres: production mutation claim rejects replay and enforces separate long cooldown", { timeout: 20000 }, async () => {
  const a = createPrismaClient(), b = createPrismaClient();
  const id = "production-offline-refresh-v1";
  try {
    await a.releaseRefreshGate.deleteMany({ where: { id } });
    const stamp = new Date(), next = new Date(stamp.getTime() + 1000);
    const results = await Promise.all([claimProductionReleaseRefresh(a, stamp), claimProductionReleaseRefresh(b, stamp)]);
    assert.equal(results.filter(Boolean).length, 1);
    await a.releaseRefreshGate.update({ where: { id }, data: { lastAcceptedAt: new Date(Date.now() - 120000) } });
    assert.equal(await claimProductionReleaseRefresh(b, next), false);
    await a.releaseRefreshGate.update({ where: { id }, data: { lastAcceptedAt: new Date(Date.now() - 960000) } });
    assert.equal(await claimProductionReleaseRefresh(b, stamp), false);
    assert.equal(await claimProductionReleaseRefresh(b, next), true);
  } finally {
    try { await a.releaseRefreshGate.deleteMany({ where: { id } }); }
    finally { await Promise.all([a.$disconnect(), b.$disconnect()]); }
  }
});

import { inspectRecoverySnapshot } from "../scripts/cloudflare/inspect-production-refresh-recovery.mjs";
test("real Postgres: read-only recovery inventory detects partial readiness and leaves credentials/claim untouched", { timeout: 20000 }, async () => {
  const pool = new pg.Pool(poolOptions);
  const row = syntheticRow(), id = "production-offline-refresh-v1";
  const required = ["read_products"];
  const staging = "ci-stage-only.myshopify.com";
  try {
    await insert(pool, row);
    await pool.query('DELETE FROM "ReleaseRefreshGate" WHERE "id"=$1', [id]);
    await pool.query('INSERT INTO "ReleaseRefreshGate" ("id","lastSignedAt","lastAcceptedAt") VALUES ($1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)', [id]);
    await pool.query('UPDATE "Session" SET "scope"=$1 WHERE "id"=$2', ["write_products", row.id]);
    const before = await stored(pool, row);
    const originalClaim = (await pool.query('SELECT * FROM "ReleaseRefreshGate" WHERE "id"=$1', [id])).rows[0];
    const client = await pool.connect();
    try {
      const snapshot = await inspectRecoverySnapshot(client, staging, required);
      assert.ok(snapshot.near_expiry_count >= 1);
      assert.equal(snapshot.missing_scope_count, 0);
      assert.equal(snapshot.stored_credentials_ready, false);
      assert.equal(snapshot.provider_verified, false);
      assert.equal(snapshot.retry_authorized, false);
      assert.ok(snapshot.cooldown_seconds > 0);
    } finally { client.release(); }
    assert.deepEqual(await stored(pool, row), before);
    assert.deepEqual((await pool.query('SELECT * FROM "ReleaseRefreshGate" WHERE "id"=$1', [id])).rows[0], originalClaim);
  } finally {
    try {
      await pool.query('DELETE FROM "Session" WHERE "id"=$1 AND "shop"=$2', [row.id, row.shop]);
      await pool.query('DELETE FROM "ReleaseRefreshGate" WHERE "id"=$1', [id]);
    } finally { await pool.end(); }
  }
});

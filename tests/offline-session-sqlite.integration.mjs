// Disposable local file, synthetic session, no network/OAuth.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { withOfflineCredentialTransaction } from "../app/offline-credential-transaction.server.js";
import { withOfflineSessionStorage } from "../app/offline-session-storage.server.js";
import { refreshOfflineSessionIfNeeded, exchangeOfflineSession } from "../app/offline-session-rotation.server.js";

if (process.env.NODE_ENV !== "test" || process.env.SHOPIFY_API_KEY !== "ci-placeholder" ||
    process.env.SHOPIFY_API_SECRET !== "ci-placeholder")
  throw new Error("SQLite integration requires disposable CI and placeholder credentials.");

test("real local SQLite: serialize participating callbacks, commit and rollback synthetic credential pairs", { timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "vsn-offline-ci-"));
  const oldEnv = { VSN_DB_TARGET: process.env.VSN_DB_TARGET, DATABASE_URL: process.env.DATABASE_URL };
  process.env.VSN_DB_TARGET = "local-sqlite";
  process.env.DATABASE_URL = "file:" + join(dir, "test.db");
  let release;
  let pending;
  try {
    const result = spawnSync(process.execPath, ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate", "--schema", "prisma/local/schema.prisma"],
      { env: process.env, encoding: "utf8", timeout: 15000 });
    assert.equal(result.status, 0, "Disposable SQLite schema setup failed");
    const shop = "ci-local-refresh.myshopify.com";
    const initial = {
      id: "offline_" + shop, shop, state: "ci-state", isOnline: false, scope: "read_products",
      accessToken: "synthetic-old-access", refreshToken: "synthetic-old-refresh",
      expires: new Date(Date.now() + 60000), refreshTokenExpires: new Date(Date.now() + 86400000),
      toObject() { return this; },
    };
    await exchangeOfflineSession(shop, async () => initial);
    let entered;
    const started = new Promise((resolve) => { entered = resolve; });
    const hold = new Promise((resolve) => { release = resolve; });
    pending = refreshOfflineSessionIfNeeded(shop, async ({ refreshToken }) => {
      assert.equal(refreshToken, initial.refreshToken);
      entered();
      await hold;
      return { ...initial, accessToken: "synthetic-new-access", refreshToken: "synthetic-new-refresh",
        expires: new Date(Date.now() + 3600000) };
    });
    await Promise.race([started, pending.then(() => { throw new Error("Refresh ended prematurely"); })]);
    await assert.rejects(withOfflineCredentialTransaction(shop,
      async () => assert.fail("Contender entered local transaction")), /already in progress/);
    release();
    assert.equal((await pending).refreshToken, "synthetic-new-refresh");
    await assert.rejects(withOfflineSessionStorage(shop, async (storage) => {
      const session = await storage.loadSession();
      assert.equal(session.refreshToken, "synthetic-new-refresh");
      session.refreshToken = "synthetic-uncommitted";
      await storage.storeSession(session);
      throw new Error("synthetic rollback");
    }), /synthetic rollback/);
    const fresh = await refreshOfflineSessionIfNeeded(shop, async () => assert.fail("Fresh token must not rotate"));
    assert.equal(fresh.refreshToken, "synthetic-new-refresh");
  } finally {
    if (release) release();
    if (pending) await pending.catch(() => {});
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

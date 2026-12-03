import test from "node:test";
import assert from "node:assert/strict";
import { rotatePersistAndVerify, refreshOfflineToken } from "../../scripts/database/refresh-production-offline-tokens.mjs";

const row = { id: "offline_example", shop: "example.myshopify.com", refreshToken: "old-test-refresh" };
const rotated = { accessToken: "new-test-access", refreshToken: "new-test-refresh", expiresIn: 3600, refreshExpiresIn: 86400, scope: "read_products" };
function fixture({ rowCount = 1, probeError = false, persistError = false, lockHeld = true, commitError = false } = {}) {
  const events = [];
  const input = { row, clientId: "test-id", clientSecret: "test-secret", clock: () => 1000000,
    rotate: async () => { events.push("rotate"); return rotated; },
    pool: { query: async (sql, values) => {
      events.push("persist");
      assert.match(sql, /AND "refreshToken" = \$7/);
      assert.match(sql, /AND "shop" = \$8/);
      assert.deepEqual(values, [rotated.accessToken, new Date(4600000), rotated.refreshToken, new Date(87400000), rotated.scope, row.id, row.refreshToken, row.shop]);
      if (persistError) throw new Error("database unavailable");
      return { rowCount };
    } },
    probe: async (shop, token) => {
      events.push("probe");
      assert.equal(shop, row.shop);
      assert.equal(token, rotated.accessToken);
      return { ok: !probeError, status: probeError ? 403 : 200, activeSubscriptionCount: 1 };
    }
  };
  input.pool.connect = async () => ({
    query: async (sql, values) => {
      if (sql.startsWith("BEGIN")) { events.push("begin"); return {}; }
      if (sql.startsWith("SET LOCAL")) return {};
      if (sql.includes("pg_try_advisory_xact_lock")) {
        events.push("lock");
        assert.deepEqual(values, ["vsn-offline-token-refresh-v1", row.shop]);
        return { rows: [{ held: lockHeld }] };
      }
      if (sql === "COMMIT") { events.push("commit"); if (commitError) throw new Error("commit failed"); return {}; }
      if (sql === "ROLLBACK") { events.push("rollback"); return {}; }
      return input.pool.query(sql, values);
    },
    release: (destroy) => events.push(destroy ? "discard" : "release"),
  });
  return { input, events };
}

test("rotated offline token pair is persisted before verification", async () => {
  const { input, events } = fixture();
  assert.equal((await rotatePersistAndVerify(input)).ok, true);
  assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "commit", "release", "probe"]);
});
test("blocked subscription probe fails release only after the new pair is persisted", async () => {
  const { input, events } = fixture({ probeError: true });
  await assert.rejects(rotatePersistAndVerify(input), /HTTP 403/);
  assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "commit", "release", "probe"]);
});
test("CAS mismatch or database failure stops without probing or rotating again", async () => {
  for (const opt of [{ rowCount: 0 }, { persistError: true }]) {
    const { input, events } = fixture(opt);
    await assert.rejects(rotatePersistAndVerify(input));
    assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "rollback", "discard"]);
  }
});

const refreshInput = { shop: row.shop, refreshToken: row.refreshToken, clientId: "test-id", clientSecret: "test-secret", sleep: async () => {}, beforeAttempt: async () => {} };
const success = () => Response.json({ access_token: rotated.accessToken, refresh_token: rotated.refreshToken, expires_in: rotated.expiresIn, refresh_token_expires_in: rotated.refreshExpiresIn, scope: rotated.scope });
test("documented transient OAuth retry rechecks stored state before every attempt", async () => {
  for (const first of [() => { throw new Error("network"); }, () => new Response(null, { status: 429 }), () => new Response(null, { status: 503 }), () => new Response("truncated", { status: 200 })]) {
    let attempts = 0, checks = 0;
    const result = await refreshOfflineToken({ ...refreshInput, beforeAttempt: async () => { checks++; }, fetchImpl: async (url, init) => {
      assert.equal(url, "https://" + row.shop + "/admin/oauth/access_token");
      assert.equal(init.redirect, "manual");
      assert.equal(init.body.get("refresh_token"), row.refreshToken);
      return ++attempts === 1 ? first() : success();
    } });
    assert.deepEqual(result, rotated);
    assert.equal(attempts, 2);
    assert.equal(checks, 2);
  }
});
test("permanent OAuth failures and redirects never retry or expose upstream content", async () => {
  for (const status of [302, 400, 401, 403, 404]) {
    let attempts = 0;
    await assert.rejects(refreshOfflineToken({ ...refreshInput, fetchImpl: async () => { attempts++; return new Response("sensitive upstream body", { status }); } }), (e) => e.message.includes(String(status)) && !e.message.includes("sensitive"));
    assert.equal(attempts, 1);
  }
});
test("changed token state blocks another request and retries are bounded", async () => {
  let checks = 0, calls = 0;
  await assert.rejects(refreshOfflineToken({ ...refreshInput, beforeAttempt: async () => { if (++checks === 2) throw new Error("state changed"); }, fetchImpl: async () => { calls++; return new Response(null, { status: 503 }); } }), /state changed/);
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(refreshOfflineToken({ ...refreshInput, fetchImpl: async () => { calls++; return new Response(null, { status: 503 }); } }), /after 3 attempts/);
  assert.equal(calls, 3);
});
test("invalid shop cannot send refresh credentials to another host", async () => {
  await assert.rejects(refreshOfflineToken({ ...refreshInput, shop: "attacker.example/path.myshopify.com", fetchImpl: async () => assert.fail("unexpected outbound call") }), /Invalid/);
});
test("rotation checks the exact unexpired stored refresh token before OAuth", async () => {
  const { input, events } = fixture();
  const originalQuery = input.pool.query;
  input.pool.query = async (sql, values) => {
    if (sql.startsWith("SELECT 1")) {
      events.push("check");
      assert.match(sql, /"refreshTokenExpires" > clock_timestamp\(\)/);
      assert.deepEqual(values, [row.id, row.shop, row.refreshToken]);
      return { rowCount: 0 };
    }
    return originalQuery(sql, values);
  };
  input.rotate = async ({ beforeAttempt }) => { await beforeAttempt(); assert.fail("stale token must not rotate"); };
  await assert.rejects(rotatePersistAndVerify(input), /state changed or expired/);
  assert.deepEqual(events, ["begin", "lock", "check", "rollback", "discard"]);
});

test("contended release refresh lock stops before OAuth and releases transaction", async () => {
  const { input, events } = fixture({ lockHeld: false });
  await assert.rejects(rotatePersistAndVerify(input), /already in progress/);
  assert.deepEqual(events, ["begin", "lock", "rollback", "discard"]);
});
test("ambiguous commit stops release without probing or repeating OAuth", async () => {
  const { input, events } = fixture({ commitError: true });
  await assert.rejects(rotatePersistAndVerify(input), /commit failed/);
  assert.deepEqual(events, ["begin", "lock", "rotate", "persist", "commit", "rollback", "discard"]);
});

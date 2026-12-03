import test from "node:test";
import assert from "node:assert/strict";
import { rotatePersistAndVerify } from "../../scripts/database/refresh-production-offline-tokens.mjs";

const row = { id: "offline_example", shop: "example.myshopify.com", refreshToken: "old-test-refresh" };
const rotated = { accessToken: "new-test-access", refreshToken: "new-test-refresh", expiresIn: 3600, refreshExpiresIn: 86400, scope: "read_products" };
function fixture({ rowCount = 1, probeError = false, persistError = false } = {}) {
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
  return { input, events };
}

test("rotated offline token pair is persisted before verification", async () => {
  const { input, events } = fixture();
  assert.equal((await rotatePersistAndVerify(input)).ok, true);
  assert.deepEqual(events, ["rotate", "persist", "probe"]);
});
test("blocked subscription probe fails release only after the new pair is persisted", async () => {
  const { input, events } = fixture({ probeError: true });
  await assert.rejects(rotatePersistAndVerify(input), /HTTP 403/);
  assert.deepEqual(events, ["rotate", "persist", "probe"]);
});
test("CAS mismatch or database failure stops without probing or rotating again", async () => {
  for (const opt of [{ rowCount: 0 }, { persistError: true }]) {
    const { input, events } = fixture(opt);
    await assert.rejects(rotatePersistAndVerify(input));
    assert.deepEqual(events, ["rotate", "persist"]);
  }
});

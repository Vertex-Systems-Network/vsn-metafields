import assert from "node:assert/strict";
import test from "node:test";
import { confirmDisposableMetaobjectAbsent } from "../scripts/metafields/staging-metaobject-cleanup.mjs";

const type = "vsn_qa_20261004";
const handle = "meta007-race-012345abcd";
const id = "gid://shopify/Metaobject/123456";

function fixture({ existingId = id, deletedId = id, failedReadback = false } = {}) {
  const calls = [];
  let entry = existingId ? { id: existingId, type, handle } : null;
  const graph = async (_admin, query, vars) => {
    if (query.includes("Meta007DisposableByHandle")) {
      calls.push("read:" + vars.handle.handle);
      if (failedReadback && calls.includes("delete")) return { metaobjectByHandle: entry };
      return { metaobjectByHandle: entry };
    }
    assert.match(query, /Meta007DisposableDelete/);
    calls.push("delete");
    const result = { metaobjectDelete: { deletedId, userErrors: [] } };
    if (!failedReadback) entry = null;
    return result;
  };
  return { calls, graph };
}

test("META-007 recovers unknown create ID only by verified nonce handle and re-reads absence", async () => {
  const x = fixture();
  assert.deepEqual(await confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, createdId: null,
  }), { confirmedAbsent: true, deleted: true });
  assert.deepEqual(x.calls, ["read:" + handle, "delete", "read:" + handle]);
});

test("META-007 no object by handle is a read-confirmed clean state", async () => {
  const x = fixture({ existingId: null });
  const res = await confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, createdId: null,
  });
  assert.equal(res.confirmedAbsent, true);
  assert.equal(res.deleted, false);
  assert.deepEqual(x.calls, ["read:" + handle]);
});

test("META-007 known ID mismatch never deletes another QA entry", async () => {
  const x = fixture({ existingId: "gid://shopify/Metaobject/999" });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, createdId: id,
  }), /identity mismatch/);
  assert.deepEqual(x.calls, ["read:" + handle]);
});

test("META-007 cleanup rejects missing or foreign nonce identity before Shopify calls", async () => {
  const x = fixture();
  for (const overrides of [
    { type: "vsn_other" }, { handle: "shopify-managed" },
    { handle: "meta007-race-01234zzzzy" },
    { createdId: "gid://shopify/Product/123" },
  ]) {
    await assert.rejects(confirmDisposableMetaobjectAbsent({
      graph: x.graph, admin: {}, type, handle, createdId: id, ...overrides,
    }), /identity was not verified/);
  }
  assert.equal(x.calls.length, 0);
});

test("META-007 cleanup refuses unconfirmed delete and nonempty readback", async () => {
  const incorrect = fixture({ deletedId: "gid://shopify/Metaobject/999" });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: incorrect.graph, admin: {}, type, handle,
  }), /deletion not confirmed/);
  const retained = fixture({ failedReadback: true });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: retained.graph, admin: {}, type, handle,
  }), /still exists after delete/);
});

test("META-007 cleanup rejects GraphQL omission before any deletion", async () => {
  const x = fixture();
  const graph = async () => ({ unexpected: null });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph, admin: {}, type, handle,
  }), /lookup was not confirmed/);
  assert.equal(x.calls.length, 0);
});

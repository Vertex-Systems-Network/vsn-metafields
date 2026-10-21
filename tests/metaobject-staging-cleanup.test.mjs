import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import test from "node:test";
import { confirmDisposableMetaobjectAbsent } from "../scripts/metafields/staging-metaobject-cleanup.mjs";

const type = "vsn_qa_20261004";
const handle = "meta007-race-012345abcd";
const id = "gid://shopify/Metaobject/123456";

function fixture({
  existingId = id, deletedId = id, failedReadback = false,
  hideHandle = false, hideId = false,
} = {}) {
  const calls = [];
  let entry = existingId ? { id: existingId, type, handle } : null;
  const graph = async (_admin, query, vars) => {
    if (query.includes("Meta007DisposableByHandle")) {
      calls.push("read:" + vars.handle.handle);
      return { metaobjectByHandle: hideHandle ? null : entry };
    }
    if (query.includes("Meta007DisposableById")) {
      calls.push("readId:" + vars.id);
      return { metaobject: hideId ? null : entry };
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
    graph: x.graph, admin: {}, type, handle, createdId: null, sleep: async () => {},
  }), { confirmedAbsent: true, deleted: true });
  assert.deepEqual(x.calls, ["read:" + handle, "delete", "read:" + handle, "readId:" + id]);
});

test("META-007 no object by handle is a read-confirmed clean state", async () => {
  const x = fixture({ existingId: null });
  const res = await confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, createdId: null, sleep: async () => {},
  });
  assert.equal(res.confirmedAbsent, true);
  assert.equal(res.deleted, false);
  assert.deepEqual(x.calls, Array(3).fill("read:" + handle));
});

test("META-007 known ID mismatch never deletes another QA entry", async () => {
  const x = fixture({ existingId: "gid://shopify/Metaobject/999" });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, createdId: id, sleep: async () => {},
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
      graph: x.graph, admin: {}, type, handle, createdId: id, sleep: async () => {}, ...overrides,
    }), /identity was not verified/);
  }
  assert.equal(x.calls.length, 0);
});

test("META-007 cleanup refuses unconfirmed delete and nonempty readback", async () => {
  const incorrect = fixture({ deletedId: "gid://shopify/Metaobject/999" });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: incorrect.graph, admin: {}, type, handle, sleep: async () => {},
  }), /deletion not confirmed/);
  const retained = fixture({ failedReadback: true });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: retained.graph, admin: {}, type, handle, sleep: async () => {},
  }), /still exists after delete/);
});

test("META-007 cleanup rejects GraphQL omission before any deletion", async () => {
  const x = fixture();
  const graph = async () => ({ unexpected: null });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph, admin: {}, type, handle, sleep: async () => {},
  }), /lookup was not confirmed/);
  assert.equal(x.calls.length, 0);
});

test("META-007 delayed Shopify create becomes visible on retry and is cleaned", async () => {
  let readCount = 0;
  let deleteCount = 0;
  let deleted = false;
  const graph = async (_admin, query, variables) => {
    if (query.includes("Meta007DisposableByHandle")) {
      readCount++;
      assert.equal(variables.handle.handle, handle);
      return { metaobjectByHandle: deleted || readCount === 1
        ? null : { id, type, handle } };
    }
    if (query.includes("Meta007DisposableById"))
      return { metaobject: deleted ? null : { id, type, handle } };
    assert.match(query, /Meta007DisposableDelete/);
    assert.equal(variables.id, id);
    deleteCount++;
    deleted = true;
    return { metaobjectDelete: { deletedId: id, userErrors: [] } };
  };
  assert.deepEqual(await confirmDisposableMetaobjectAbsent({
    graph, admin: {}, type, handle, sleep: async () => {},
  }), { confirmedAbsent: true, deleted: true });
  assert.equal(deleteCount, 1);
  assert.equal(readCount, 3);
});

test("META-007 delayed delete readback is retried without a second mutation", async () => {
  let deletes = 0;
  let afterDeleteReads = 0;
  const graph = async (_admin, query, variables) => {
    if (query.includes("Meta007DisposableByHandle")) {
      if (!deletes) return { metaobjectByHandle: { id, type, handle } };
      afterDeleteReads++;
      return { metaobjectByHandle: afterDeleteReads < 3
        ? { id, type, handle } : null };
    }
    if (query.includes("Meta007DisposableById"))
      return { metaobject: deletes && afterDeleteReads >= 3 ? null : { id, type, handle } };
    deletes++;
    assert.equal(variables.id, id);
    return { metaobjectDelete: { deletedId: id, userErrors: [] } };
  };
  assert.deepEqual(await confirmDisposableMetaobjectAbsent({
    graph, admin: {}, type, handle, sleep: async () => {},
  }), { confirmedAbsent: true, deleted: true });
  assert.equal(deletes, 1);
  assert.equal(afterDeleteReads, 3);
});

test("META-007 four stale post-delete reads fail closed without extra deletes", async () => {
  const x = fixture({ failedReadback: true });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, sleep: async () => {},
  }), /still exists after delete/);
  assert.equal(x.calls.filter((x) => x === "delete").length, 1);
  assert.equal(x.calls.filter((x) => x.startsWith("read:")).length, 5);
});

test("META-007 known create ID recovers entry when handle index remains invisible", async () => {
  const f = fixture({ hideHandle: true });
  assert.deepEqual(await confirmDisposableMetaobjectAbsent({
    graph: f.graph, admin: {}, type, handle, createdId: id, sleep: async () => {},
  }), { confirmedAbsent: true, deleted: true });
  assert.equal(f.calls.filter((x) => x === "delete").length, 1);
  assert.equal(f.calls.filter((x) => x === "readId:" + id).length, 2);
});

test("META-007 deletion cannot pass when handle is absent but ID is still readable", async () => {
  const f = fixture({ hideHandle: true, failedReadback: true });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: f.graph, admin: {}, type, handle, createdId: id, sleep: async () => {},
  }), /still exists after delete/);
  assert.equal(f.calls.filter((x) => x === "delete").length, 1);
});

test("META-007 ID lookup enforces matching nonce handle before deletion", async () => {
  const calls = [];
  const graph = async (_admin, operation, vars) => {
    if (operation.includes("Meta007DisposableByHandle")) {
      calls.push("handle");
      return { metaobjectByHandle: null };
    }
    if (operation.includes("Meta007DisposableById")) {
      calls.push("id");
      assert.equal(vars.id, id);
      return { metaobject: { id, type, handle: "different-nonce" } };
    }
    calls.push("delete");
    throw new Error("Unsafe mutation");
  };
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph, admin: {}, type, handle, createdId: id, sleep: async () => {},
  }), /identity mismatch/);
  assert.equal(calls.includes("delete"), false);
});

test("META-007 staging runner retains its known Shopify ID through finally cleanup", async () => {
  // Guard the runner's safety wiring, not just the isolated cleanup helper.
  // Resetting createdId after a successful delete response can defeat the
  // independent by-ID verification if the post-delete readback then fails.
  const source = await readFile(
    new URL("../scripts/metafields/staging-metaobject-race.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /const removedId = createdId;/);
  assert.doesNotMatch(source, /^\s+createdId\s*=\s*null;/m);
  assert.match(source, /confirmDisposableMetaobjectAbsent\(\{[\s\S]*?createdId,/);
});

test("META-007 unknown create outcome does not treat three null handle reads as proof of cleanup", async () => {
  const x = fixture({ existingId: null });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle,
    createdId: null, creationOutcomeUncertain: true, sleep: async () => {},
  }), /create outcome unknown.*manual Shopify nonce-handle review/);
  assert.deepEqual(x.calls, Array(3).fill("read:" + handle));
  assert.equal(x.calls.includes("delete"), false);
});

test("META-007 unknown create result still cleans a late-discovered exact nonce handle", async () => {
  const x = fixture();
  const result = await confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle,
    createdId: null, creationOutcomeUncertain: true, sleep: async () => {},
  });
  assert.deepEqual(result, { confirmedAbsent: true, deleted: true });
  assert.deepEqual(x.calls, ["read:" + handle, "delete", "read:" + handle, "readId:" + id]);
});

test("META-007 staging race runner marks unknown create responses for fail-closed cleanup", async () => {
  const source = await readFile(
    new URL("../scripts/metafields/staging-metaobject-race.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /createdId = created\.metaobjectCreate\?\.metaobject\?\.id \?\? null/);
  assert.match(source, /creationOutcomeUncertain:\s*createdId === null \|\| createdId === undefined/);
});

test("META-007 create response without object ID remains an uncertain cleanup, not PASS", async () => {
  const f = fixture({ existingId: null });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: f.graph, admin: {}, type, handle, createdId: undefined,
    creationOutcomeUncertain: true, sleep: async () => {},
  }), /create outcome unknown/);
  assert.deepEqual(f.calls, Array(3).fill("read:" + handle));
});

test("META-007 acknowledged delete never submits a second Shopify delete during stale readback", async () => {
  let visible = 0;
  const calls = [];
  const graph = async (_admin, operation) => {
    if (operation.includes("Meta007DisposableByHandle")) {
      visible++;
      calls.push("handle");
      return { metaobjectByHandle: visible < 3 ? { id, type, handle } : null };
    }
    if (operation.includes("Meta007DisposableById")) {
      calls.push("id");
      return { metaobject: visible < 3 ? { id, type, handle } : null };
    }
    calls.push("delete");
    throw Error("A second delete must never be issued");
  };
  const result = await confirmDisposableMetaobjectAbsent({
    graph, admin: {}, type, handle, createdId: id,
    deletionAlreadyConfirmed: true, sleep: async () => {},
  });
  assert.deepEqual(result, { confirmedAbsent: true, deleted: false });
  assert.deepEqual(calls, ["handle", "id", "handle", "id", "handle", "id"]);
});

test("META-007 acknowledged delete still visible after retries fails closed without duplicate mutation", async () => {
  const x = fixture({ failedReadback: true });
  await assert.rejects(confirmDisposableMetaobjectAbsent({
    graph: x.graph, admin: {}, type, handle, createdId: id,
    deletionAlreadyConfirmed: true, sleep: async () => {},
  }), /confirmed delete still visible/);
  assert.equal(x.calls.includes("delete"), false);
  assert.equal(x.calls.filter(call => call === "readId:" + id).length, 4);
});

test("META-007 acknowledged deletion requires a known ID and unambiguous create outcome", async () => {
  const x = fixture();
  for (const invalid of [
    { createdId: null, deletionAlreadyConfirmed: true },
    { createdId: id, creationOutcomeUncertain: true, deletionAlreadyConfirmed: true },
  ]) {
    await assert.rejects(confirmDisposableMetaobjectAbsent({
      graph: x.graph, admin: {}, type, handle, sleep: async () => {}, ...invalid,
    }), /identity was not verified/);
  }
  assert.equal(x.calls.length, 0);
});

test("META-007 race runner records deletion confirmation before final cleanup", async () => {
  const source = await readFile(
    new URL("../scripts/metafields/staging-metaobject-race.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /let deletionAlreadyConfirmed = false;/);
  assert.match(source, /deletionAlreadyConfirmed = true;/);
  assert.match(source, /confirmDisposableMetaobjectAbsent\(\{[\s\S]*?deletionAlreadyConfirmed,/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { metaobjectApiUrl, metaobjectPageMatches, nextMetaobjectPage, metaobjectPageParams, createMetaobjectSubmissionGate } from "../app/metaobject-workspace.js";

test("META-007 API URL preserves embedded context and removes stale selectors", () => {
  const search = "?shop=test.myshopify.com&host=abc&type=old&after=old&entryId=old&refresh=1&pageRequest=9&locale=fr";
  const catalog = new URL(metaobjectApiUrl(search), "https://app.invalid");
  assert.equal(catalog.searchParams.get("shop"), "test.myshopify.com");
  assert.equal(catalog.searchParams.get("host"), "abc");
  assert.equal(catalog.searchParams.get("locale"), "fr");
  for (const key of ["type", "after", "entryId", "refresh", "pageRequest"])
    assert.equal(catalog.searchParams.has(key), false);
  const entries = new URL(metaobjectApiUrl(search, { type: "faq", after: "a+b/c=", pageRequest: "11" }), "https://app.invalid");
  assert.equal(entries.searchParams.get("after"), "a+b/c=");
  assert.equal(entries.searchParams.get("pageRequest"), "11");
});

const response = (page, cursor, ok = true) => ({
  ...metaobjectPageParams(page), ok, nodes: [],
  pageInfo: { hasNextPage: cursor !== null, endCursor: cursor },
});

test("META-007 cursor history is opaque, scoped, retryable and rejects stale page responses", () => {
  const first = nextMetaobjectPage(null, "faq", "first", null, "1");
  const second = nextMetaobjectPage(first, "faq", "next", response(first, "A+"), "2");
  const third = nextMetaobjectPage(second, "faq", "next", response(second, "B/="), "3");
  assert.deepEqual(third.cursors, [null, "A+", "B/="]);
  assert.equal(third.index, 2);
  assert.equal(metaobjectPageMatches(third, response(second, "B/=")), false);
  assert.equal(nextMetaobjectPage(third, "other", "next", response(third, "C"), "4"), null);
  assert.equal(nextMetaobjectPage(third, "faq", "next", response(third, "A+"), "4"), null);
  assert.equal(nextMetaobjectPage(third, "faq", "next", response(third, "C", false), "4"), null);
  const previous = nextMetaobjectPage(third, "faq", "previous", null, "4");
  assert.equal(previous.index, 1);
  assert.equal(metaobjectPageParams(previous).after, "A+");
  assert.equal(metaobjectPageMatches(previous, response(second, "B/=")), false);
  const retry = nextMetaobjectPage(previous, "faq", "retry", null, "5");
  assert.equal(retry.index, 1);
  assert.equal(retry.requestId, "5");
  const changed = nextMetaobjectPage(retry, "faq", "next", response(retry, "new"), "6");
  assert.deepEqual(changed.cursors, [null, "A+", "new"]);
  assert.deepEqual(nextMetaobjectPage(changed, "other", "first", null, "7").cursors, [null]);
  assert.equal(nextMetaobjectPage(first, "faq", "previous", null, "8"), null);
});

test("META-007 submission gate reserves synchronously across prepare and send, and recovers after errors", async () => {
  const gate = createMetaobjectSubmissionGate();
  let releasePrepare, releaseSend, sends = 0;
  const preparing = new Promise(resolve => { releasePrepare = resolve; });
  const sending = new Promise(resolve => { releaseSend = resolve; });
  const work = gate.run(() => preparing, async input => { assert.equal(input, "first"); sends++; await sending; });
  assert.equal(gate.active, true);
  assert.equal(await gate.run(() => "duplicate", () => { sends++; }), false);
  releasePrepare("first");
  await Promise.resolve(); await Promise.resolve();
  assert.equal(sends, 1);
  assert.equal(await gate.run(() => "duplicate", () => { sends++; }), false);
  releaseSend();
  assert.equal(await work, true);
  assert.equal(gate.active, false);
  await assert.rejects(gate.run(() => { throw Error("fingerprint failed"); }, () => { sends++; }), /fingerprint failed/);
  assert.equal(sends, 1);
  await assert.rejects(gate.run(() => "payload", () => { throw Error("submit failed"); }), /submit failed/);
  assert.equal(gate.active, false);
  assert.equal(await gate.run(() => "fresh", () => { sends++; }), true);
  assert.equal(sends, 2);
});

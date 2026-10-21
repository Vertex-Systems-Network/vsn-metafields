import assert from "node:assert/strict";
import test from "node:test";
import { createLockAttemptBarrier } from "../scripts/metafields/staging-lock-attempts.mjs";

test("META-007 staging contender barrier waits for BOTH lock queries", async () => {
  const barrier = createLockAttemptBarrier(["save", "delete"]);
  let resolved = false;
  const waiting = barrier.waitForAll(500).then(() => { resolved = true; });
  barrier.mark("save");
  await Promise.resolve();
  assert.equal(resolved, false, "single contender is insufficient");
  barrier.mark("delete");
  await waiting;
  assert.equal(resolved, true);
});

test("META-007 staging contender barrier reports a missing lock query", async () => {
  const barrier = createLockAttemptBarrier(["save", "delete"]);
  barrier.mark("save");
  await assert.rejects(barrier.waitForAll(5), /did not reach.*delete/);
});

test("META-007 staging contender barrier rejects invalid and duplicate signals", async () => {
  assert.throws(() => createLockAttemptBarrier(["save", "save"]), /unique labels/);
  const barrier = createLockAttemptBarrier(["save"]);
  assert.throws(() => barrier.mark("missing"), /Unknown or repeated/);
  barrier.mark("save");
  assert.throws(() => barrier.mark("save"), /Unknown or repeated/);
  await assert.rejects(barrier.waitForAll(0), /Invalid lock attempt timeout/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { validHealthPayload } from "../../scripts/cloudflare/health-contract.mjs";
import { APP_VERSION } from "../../app/product-config.js";

const healthy = {
  ok: true,
  service: "vsn-metafields",
  displayName: "VSN | Metafields (Staging)",
  appVersion: APP_VERSION,
  commitSha: "a".repeat(40),
  plan: {
    id: "pro-plan",
    amount: 55,
    currencyCode: "USD",
    interval: "EVERY_30_DAYS",
    trialDays: 5,
  },
};

test("META-011 Workerd smoke requires exact health, pricing and trial evidence", () => {
  assert.equal(validHealthPayload(healthy), true);
  assert.equal(validHealthPayload(healthy, "a".repeat(40)), true);
  for (const [field, value] of [
    ["ok", false], ["service", "other-app"],
    ["appVersion", "0.0.0"], ["displayName", "Wrong App"],
  ]) assert.equal(validHealthPayload({ ...healthy, [field]: value }), false, field);
  for (const [field, value] of [
    ["id", "starter-plan"], ["amount", 0],
    ["currencyCode", "PKR"], ["interval", "ANNUAL"], ["trialDays", 10],
  ]) assert.equal(validHealthPayload({
    ...healthy, plan: { ...healthy.plan, [field]: value },
  }), false, field);
});

test("META-011 mismatched deployed commit must fail readiness", () => {
  assert.equal(validHealthPayload(healthy, "b".repeat(40)), false);
  assert.equal(validHealthPayload({ ...healthy, plan: null }), false);
  assert.equal(validHealthPayload({ ...healthy, displayName: null }), false);
  assert.equal(validHealthPayload(null), false);
  assert.equal(validHealthPayload("healthy"), false);
});

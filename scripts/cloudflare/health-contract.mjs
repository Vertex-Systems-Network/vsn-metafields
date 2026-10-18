import { APP_NAME, APP_VERSION } from "../../app/product-config.js";
import { PRO_PLAN } from "../../app/billing-config.js";

// A rendering a valid home page is not sufficient evidence of a healthy
// Shopify Worker. Verify the noncached health contract and price/trial data.
export function validHealthPayload(payload, expectedCommitSha = null) {
  if (!payload || typeof payload !== "object" ||
      payload.ok !== true || payload.service !== "vsn-metafields" ||
      (typeof payload.displayName !== "string" || !payload.displayName.startsWith(APP_NAME)) ||
      payload.appVersion !== APP_VERSION ||
      (expectedCommitSha && payload.commitSha !== expectedCommitSha)) return false;
  const expected = {
    id: PRO_PLAN.id,
    amount: PRO_PLAN.amount,
    currencyCode: PRO_PLAN.currencyCode,
    interval: PRO_PLAN.interval,
    trialDays: PRO_PLAN.trialDays,
  };
  return Boolean(payload.plan) && typeof payload.plan === "object" &&
    Object.entries(expected).every(([field, value]) => payload.plan[field] === value);
}

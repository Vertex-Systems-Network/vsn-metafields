export const PRO_PLAN = Object.freeze({
  id: "pro-plan",
  name: "pro-plan",
  amount: 60,
  currencyCode: "USD",
  interval: "EVERY_30_DAYS",
  trialDays: 5,
});

const tier = (id, label, amount, description, limits, features = {}, extra = {}) =>
  Object.freeze({
    id,
    name: id,
    label,
    amount,
    description,
    currencyCode: "USD",
    interval: "EVERY_30_DAYS",
    trialDays: 5,
    limits: Object.freeze(limits),
    features: Object.freeze({
      publicMetaobjects: false,
      retryImports: false,
      ...features,
    }),
    ...extra,
  });
const FULL = { publicMetaobjects: true, retryImports: true };
// Shopify caps list values at 128 items; the app caps metaobject definitions
// at 25 fields. Tiers above Pro differ by import capacity only.
const MAX = { listItems: 128, metaobjectFields: 25 };
// Unlimited has no plan limit on import rows; one CSV file is still bounded
// by IMPORT_ROWS_PER_FILE for request safety.
export const IMPORT_ROWS_PER_FILE = 10000;
export const PLANS = Object.freeze([
  tier("lite-plan", "Lite", 10, "Try typed fields on a small catalog.", {
    importRows: 2, listItems: 4, metaobjectFields: 1,
  }),
  tier(
    "starter-plan",
    "Starter",
    20,
    "For a focused store getting its content organized.",
    { importRows: 5, listItems: 8, metaobjectFields: 2 },
  ),
  tier(
    "growth-plan",
    "Growth",
    40,
    "More room for richer content and regular imports.",
    { importRows: 20, listItems: 32, metaobjectFields: 5 },
  ),
  tier(
    PRO_PLAN.id,
    "Premium",
    PRO_PLAN.amount,
    "The full workspace for a complex catalog.",
    { importRows: 100, ...MAX },
    FULL,
  ),
  tier("business-plan", "Business", 80, "Bigger imports for growing catalogs.", {
    importRows: 500, ...MAX,
  }, FULL),
  tier("advanced-plan", "Advanced", 100, "High-volume imports for large stores.", {
    importRows: 1000, ...MAX,
  }, FULL),
  tier("enterprise-plan", "Enterprise", 150, "Catalog-scale imports for big teams.", {
    importRows: 5000, ...MAX,
  }, FULL),
  tier(
    "unlimited-plan",
    "Unlimited",
    250,
    "Every option at its maximum, with no plan limits.",
    { importRows: IMPORT_ROWS_PER_FILE, ...MAX },
    FULL,
    { unlimited: true },
  ),
]);
// Display text for a plan limit; Unlimited has no plan limit on import rows.
export const limitText = (plan, key) =>
  plan?.limits?.[key] === undefined
    ? "—"
    : plan.unlimited && key === "importRows"
      ? "Unlimited"
      : plan.limits[key].toLocaleString("en-US");

export const PLAN_BY_ID = Object.freeze(
  Object.fromEntries(PLANS.map((p) => [p.id, p])),
);

// Billing API charges carry the plan id ("growth-plan"); Shopify App Pricing
// subscriptions may carry the Partner Dashboard display name ("Growth Plan").
export function planForName(name) {
  const key = String(name || "").toLowerCase().replace(/[^a-z]+/g, " ")
    .replace(/\bplan\b/g, "").trim();
  // "Premium" is the display name of the original pro-plan tier.
  return PLAN_BY_ID[`${key === "premium" ? "pro" : key}-plan`] || null;
}

// ACTIVE is verified by Shopify. Preserve the prior any-active-subscription
// contract for older provider names; a client cannot choose its entitlement.
export function planFromSubscriptions(subscriptions) {
  const active = subscriptions.filter((s) => s.status === "ACTIVE");
  if (!active.length) return null;
  return active.reduce((best, s) => {
    const plan = planForName(s.name) || PLAN_BY_ID[PRO_PLAN.id];
    return !best || plan.amount > best.amount ? plan : best;
  }, null);
}

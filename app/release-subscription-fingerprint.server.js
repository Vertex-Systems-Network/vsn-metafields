import { createHash } from "node:crypto";

function stablePricingDetails(details) {
  if (!details || typeof details !== "object") return null;
  if (details.__typename === "AppRecurringPricing") {
    return {
      __typename: details.__typename,
      amount: String(details.price?.amount ?? ""),
      currencyCode: String(details.price?.currencyCode ?? ""),
      interval: String(details.interval ?? ""),
    };
  }
  if (details.__typename === "AppUsagePricing") {
    return {
      __typename: details.__typename,
      amount: String(details.cappedAmount?.amount ?? ""),
      currencyCode: String(details.cappedAmount?.currencyCode ?? ""),
      terms: String(details.terms ?? ""),
    };
  }
  return { __typename: String(details.__typename ?? "unknown") };
}

function normalizeSubscriptions(shop, subscriptions) {
  return {
    shop,
    subscriptions: subscriptions
      .map((subscription) => ({
        id: String(subscription.id ?? ""),
        status: String(subscription.status ?? ""),
        test: Boolean(subscription.test),
        trialDays: Number(subscription.trialDays ?? 0),
        lineItems: (subscription.lineItems ?? [])
          .map((lineItem) => ({
            id: String(lineItem.id ?? ""),
            pricing: stablePricingDetails(lineItem?.plan?.pricingDetails),
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

// Identical to the existing release audit fingerprint.
export function subscriptionFingerprint(entries) {
  const snapshot = entries.map(({ shop, subscriptions }) => normalizeSubscriptions(shop, subscriptions));
  snapshot.sort((a, b) => a.shop.localeCompare(b.shop));
  return {
    digest: createHash("sha256").update(JSON.stringify(snapshot)).digest("hex"),
    shopCount: snapshot.length,
    activeCount: snapshot.reduce((total, entry) => total + entry.subscriptions.length, 0),
  };
}

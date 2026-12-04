// Validate repository-certified runtime bindings independently of operation opt-in.
const SHOP = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;
const KEY = /^[a-zA-Z0-9_-]+$/;
const ENDPOINT = /^ep-[a-z0-9-]+$/;

export function readProductionIdentity(env) {
  const { PRODUCTION_APP_URL: origin, STAGING_APP_URL: stagingOrigin, STAGING_SHOP: stagingShop,
    PRODUCTION_NEON_ENDPOINT_ID: endpoint, STAGING_NEON_ENDPOINT_ID: stagingEndpoint,
    PRODUCTION_SHOPIFY_API_KEY: appKey } = env;
  if (env.APP_ENV !== "production" || env.VSN_DB_TARGET !== "neon" ||
      !KEY.test(appKey || "") ||
      env.SHOPIFY_API_KEY !== appKey || typeof env.SHOPIFY_API_SECRET !== "string" ||
      !env.SHOPIFY_API_SECRET.trim() || !/^[a-f0-9]{40}$/.test(env.APP_COMMIT_SHA || "") ||
      !SHOP.test(stagingShop || "") || !ENDPOINT.test(endpoint || "") ||
      !ENDPOINT.test(stagingEndpoint || "") || endpoint === stagingEndpoint ||
      env.SHOPIFY_APP_URL !== origin || origin === stagingOrigin) return null;
  try {
    for (const value of [origin, stagingOrigin]) {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.origin !== value ||
          !url.hostname.endsWith(".workers.dev")) return null;
    }
    for (const [value, target] of [[env.DATABASE_URL, endpoint + "-pooler"], [env.DIRECT_URL, endpoint]]) {
      const url = new URL(value);
      if (!["postgres:", "postgresql:"].includes(url.protocol) ||
          !url.hostname.endsWith(".neon.tech") || url.hostname.split(".")[0] !== target) return null;
    }
  } catch { return null; }
  return Object.freeze({ origin, stagingShop, appKey });
}

// The SDK must already have authenticated the shop. No request-controlled
// target or merchant allowlist is introduced here; new installs still work.
export function isProductionMerchantShop(shop, identity) {
  return Boolean(identity && typeof shop === "string" && SHOP.test(shop) && shop !== identity.stagingShop);
}

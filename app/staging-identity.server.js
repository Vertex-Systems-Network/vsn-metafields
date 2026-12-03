// Deployment supplies certified identity from the repository's environment
// configuration. Runtime never guesses values or derives the allowed target
// from the untrusted request, current database URL, or actual app key.
const SHOP = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;
const ENDPOINT = /^ep-[a-z0-9-]+$/;
const KEY = /^[a-zA-Z0-9_-]+$/;

export function readStagingIdentity(env) {
  const { STAGING_SHOP: shop, PRODUCTION_SHOP: productionShop,
    STAGING_APP_URL: origin, STAGING_NEON_ENDPOINT_ID: endpoint,
    PRODUCTION_NEON_ENDPOINT_ID: productionEndpoint,
    PRODUCTION_SHOPIFY_API_KEY: productionKey } = env;
  if (env.APP_ENV !== "staging" || !SHOP.test(shop || "") ||
      !SHOP.test(productionShop || "") || shop === productionShop ||
      !ENDPOINT.test(endpoint || "") || !ENDPOINT.test(productionEndpoint || "") ||
      endpoint === productionEndpoint || !KEY.test(productionKey || "") ||
      !KEY.test(env.SHOPIFY_API_KEY || "") || env.SHOPIFY_API_KEY === productionKey ||
      !env.SHOPIFY_API_SECRET || !/^[a-f0-9]{40}$/.test(env.APP_COMMIT_SHA || "") ||
      (env.VSN_DB_TARGET && env.VSN_DB_TARGET !== "neon") || env.SHOPIFY_APP_URL !== origin)
    return null;
  try {
    const app = new URL(origin);
    const database = new URL(env.DATABASE_URL);
    const direct = new URL(env.DIRECT_URL);
    if (app.protocol !== "https:" || app.origin !== origin ||
        !app.hostname.endsWith(".workers.dev") ||
        ![database, direct].every((url) =>
          ["postgres:", "postgresql:"].includes(url.protocol) &&
          url.hostname.endsWith(".neon.tech")) ||
        database.hostname.split(".")[0] !== endpoint + "-pooler" ||
        direct.hostname.split(".")[0] !== endpoint)
      return null;
  } catch { return null; }
  return Object.freeze({ shop, origin, endpoint });
}

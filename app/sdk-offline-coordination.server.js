import { exchangeOfflineSession, refreshOfflineSessionIfNeeded } from "./offline-session-rotation.server.js";

const STAGING_SHOP = "staging-oath3rth.myshopify.com";
const STAGING_URL = "https://vsn-metafields-staging.vertexsystemsnetwork.workers.dev";
const PRODUCTION_KEY = "f5266ba8dba403005deb695fedad053a";

// Only staging may opt in. Existing production/local SDK behavior is unchanged.
// Enabling this flag is a separate reviewed deployment decision.
export function createOfflineCoordinationHooks(env, {
  refresh = refreshOfflineSessionIfNeeded,
  exchange = exchangeOfflineSession,
} = {}) {
  const flag = env.VSN_COORDINATED_OFFLINE_AUTH;
  if (flag === undefined || flag === "" || flag === "0") return {};
  let validDatabase = false;
  try {
    const db = new URL(env.DATABASE_URL);
    validDatabase = ["postgres:", "postgresql:"].includes(db.protocol) &&
      /^ep-snowy-surf-b3gxl2wf(?:-pooler)?\.[a-z0-9.-]+\.neon\.tech$/.test(db.hostname);
  } catch { /* Fail closed on malformed configuration. */ }
  if (flag !== "1" || env.APP_ENV !== "staging" ||
      env.SHOPIFY_APP_URL !== STAGING_URL || !env.SHOPIFY_API_KEY ||
      env.SHOPIFY_API_KEY === PRODUCTION_KEY || !env.SHOPIFY_API_SECRET ||
      !/^[a-f0-9]{40}$/.test(env.APP_COMMIT_SHA || "") ||
      (env.VSN_DB_TARGET && env.VSN_DB_TARGET !== "neon") || !validDatabase)
    throw new Error("Offline SDK coordination requires the certified isolated staging environment.");

  const assertShop = (shop) => {
    if (shop !== STAGING_SHOP) throw new Error("Offline SDK coordination shop mismatch.");
  };
  return {
    async vsnRefreshOfflineSession(shop, callback) {
      assertShop(shop);
      return refresh(shop, callback);
    },
    async vsnExchangeOfflineSession(shop, callback) {
      assertShop(shop);
      return exchange(shop, callback);
    },
  };
}

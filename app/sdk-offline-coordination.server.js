import { exchangeOfflineSession, refreshOfflineSessionIfNeeded } from "./offline-session-rotation.server.js";
import { readStagingIdentity } from "./staging-identity.server.js";
import { readProductionIdentity, isProductionMerchantShop } from "./production-identity.server.js";

// Only explicitly activated, certified staging or production may use the SDK hooks.
export function createOfflineCoordinationHooks(env, {
  refresh = refreshOfflineSessionIfNeeded,
  exchange = exchangeOfflineSession,
} = {}) {
  const flag = env.VSN_COORDINATED_OFFLINE_AUTH;
  if (flag === undefined || flag === "" || flag === "0") return {};
  const staging = readStagingIdentity(env);
  const production = readProductionIdentity(env);
  if (flag !== "1" || (!staging && !production))
    throw new Error("Offline SDK coordination requires certified isolated staging or production identity.");
  const assertShop = (shop) => {
    // The installed SDK authenticates JWT/HMAC before invoking these hooks.
    // Production supports any authenticated merchant except the certified staging shop.
    if (staging ? shop !== staging.shop : !isProductionMerchantShop(shop, production))
      throw new Error("Offline SDK coordination shop mismatch.");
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

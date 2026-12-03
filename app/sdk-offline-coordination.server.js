import { exchangeOfflineSession, refreshOfflineSessionIfNeeded } from "./offline-session-rotation.server.js";
import { readStagingIdentity } from "./staging-identity.server.js";

// Only explicitly activated, certified staging may use the SDK hooks.
export function createOfflineCoordinationHooks(env, {
  refresh = refreshOfflineSessionIfNeeded,
  exchange = exchangeOfflineSession,
} = {}) {
  const flag = env.VSN_COORDINATED_OFFLINE_AUTH;
  if (flag === undefined || flag === "" || flag === "0") return {};
  const identity = readStagingIdentity(env);
  if (flag !== "1" || !identity)
    throw new Error("Offline SDK coordination requires the certified isolated staging environment.");
  const assertShop = (shop) => {
    if (shop !== identity.shop) throw new Error("Offline SDK coordination shop mismatch.");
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

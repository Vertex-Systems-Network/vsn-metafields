import { validProductionRefreshEnvironment } from "./production-release-refresh.server.js";

// Public capability marker contains no identity, credentials or shop details.
// A partially enabled production configuration is never reported as legacy.
export function productionReleaseMode(env) {
  if (!env || env.APP_ENV !== "production") return undefined;
  const flags = ["VSN_COORDINATED_OFFLINE_AUTH", "VSN_PRODUCTION_WORKER_AUDIT", "VSN_PRODUCTION_WORKER_REFRESH"];
  if (flags.every(key => env[key] == null || env[key] === "" || env[key] === "0")) return "legacy";
  return validProductionRefreshEnvironment(env) ? "worker" : "invalid";
}

import { signStagingRefresh, REFRESH_PATH } from "../../app/staging-release-refresh.server.js";
import { readStagingIdentity } from "../../app/staging-identity.server.js";
const identity = readStagingIdentity({ ...process.env, APP_COMMIT_SHA: process.env.STAGING_WORKER_SOURCE_SHA });
if (!identity) throw new Error("Certified staging environment required.");
const sha = process.env.STAGING_WORKER_SOURCE_SHA || "";
const secret = process.env.SHOPIFY_API_SECRET || "";
if (!/^[a-f0-9]{40}$/.test(sha) || !secret.trim())
  throw new Error("Exact staging Worker source SHA and existing staging Shopify secret required.");
const timestamp = String(Math.floor(Date.now() / 1000));
const response = await fetch(identity.origin + REFRESH_PATH, {
  method: "POST", redirect: "manual", signal: AbortSignal.timeout(55000),
  headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp,
    "X-VSN-Signature": signStagingRefresh(secret, sha, timestamp, identity) },
});
if (!response.ok) {
  const payload = await response.json().catch(() => null);
  const knownCodes = new Set(["refresh_disabled", "runtime_binding_mismatch", "invalid_method", "invalid_target",
    "invalid_body", "unauthorized", "source_mismatch", "signed_timestamp_outside_window", "claim_failed", "replay_or_cooldown",
    "verification_failed", "refresh_or_verification_failed"]);
  const knownBindings = new Set(["DATABASE_URL", "DIRECT_URL", "APP_ENV", "SHOPIFY_APP_URL", "SHOPIFY_API_KEY",
    "STAGING_APP_URL", "STAGING_SHOP", "PRODUCTION_SHOP", "PRODUCTION_SHOPIFY_API_KEY",
    "STAGING_NEON_ENDPOINT_ID", "PRODUCTION_NEON_ENDPOINT_ID", "SHOPIFY_API_SECRET", "SCOPES",
    "APP_COMMIT_SHA", "VSN_COORDINATED_OFFLINE_AUTH", "VSN_STAGING_WORKER_REFRESH", "VSN_DB_TARGET", "runtime_identity"]);
  const code = knownCodes.has(payload?.code) ? payload.code : "unknown";
  const binding = code === "runtime_binding_mismatch" && knownBindings.has(payload?.binding) ? "; binding " + payload.binding : "";
  throw new Error("Staging Worker refresh failed with HTTP " + response.status + "; code " + code + binding + "; reconcile before rerun.");
}
const result = await response.json();
if (result?.ok !== true || result.verified !== true || result.sourceSha !== sha ||
    typeof result.refreshed !== "boolean" || !Number.isSafeInteger(result.subscriptionCount) ||
    result.subscriptionCount < 0) throw new Error("Staging Worker refresh verification invalid.");
console.log("staging_worker_offline_token_verified=pass");
console.log("staging_worker_offline_token_rotated=" + result.refreshed);
console.log("staging_worker_subscription_count=" + result.subscriptionCount);

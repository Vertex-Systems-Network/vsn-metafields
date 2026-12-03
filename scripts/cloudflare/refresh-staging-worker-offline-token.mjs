import { signStagingRefresh, REFRESH_PATH } from "../../app/staging-release-refresh.server.js";
import { readStagingIdentity } from "../../app/staging-identity.server.js";
const identity = readStagingIdentity({ ...process.env, APP_COMMIT_SHA: process.env.STAGING_WORKER_SOURCE_SHA });
if (!identity) throw new Error("Certified staging environment required.");
const sha = process.env.STAGING_WORKER_SOURCE_SHA || "";
const secret = process.env.VSN_STAGING_REFRESH_SECRET || "";
if (!/^[a-f0-9]{40}$/.test(sha) || !/^[a-f0-9]{64}$/.test(secret))
  throw new Error("Exact staging Worker source SHA and dedicated refresh secret required.");
const timestamp = String(Math.floor(Date.now() / 1000));
const response = await fetch(identity.origin + REFRESH_PATH, {
  method: "POST", redirect: "manual", signal: AbortSignal.timeout(55000),
  headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp,
    "X-VSN-Signature": signStagingRefresh(secret, sha, timestamp, identity) },
});
if (!response.ok) throw new Error("Staging Worker refresh failed with HTTP " + response.status + "; reconcile before rerun.");
const result = await response.json();
if (result?.ok !== true || result.verified !== true || result.sourceSha !== sha ||
    typeof result.refreshed !== "boolean" || !Number.isSafeInteger(result.subscriptionCount) ||
    result.subscriptionCount < 0) throw new Error("Staging Worker refresh verification invalid.");
console.log("staging_worker_offline_token_verified=pass");
console.log("staging_worker_offline_token_rotated=" + result.refreshed);
console.log("staging_worker_subscription_count=" + result.subscriptionCount);

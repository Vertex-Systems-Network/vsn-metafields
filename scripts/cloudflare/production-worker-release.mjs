#!/usr/bin/env node
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { readProductionIdentity } from "../../app/production-identity.server.js";
import { PRODUCTION_AUDIT_PATH, MAX_PRODUCTION_AUDIT_SHOPS, signProductionAudit } from "../../app/production-release-audit.server.js";
import { PRODUCTION_REFRESH_PATH, validProductionRefreshEnvironment, signProductionRefresh } from "../../app/production-release-refresh.server.js";

const DIGEST = /^[a-f0-9]{64}$/;
const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
const validShopCount = value => nonnegative(value) && value >= 1 && value <= MAX_PRODUCTION_AUDIT_SHOPS;

function expectedSnapshot(env, mode) {
  const raw = [env.EXPECTED_SUBSCRIPTION_SNAPSHOT_DIGEST, env.EXPECTED_SUBSCRIPTION_SHOP_COUNT,
    env.EXPECTED_ACTIVE_SUBSCRIPTION_COUNT];
  if (mode !== "audit-verify") {
    if (raw.some(value => value != null && value !== "")) throw new Error("Unexpected subscription baseline.");
    return null;
  }
  const [digest, shops, active] = raw;
  if (!DIGEST.test(digest || "") || !/^\d+$/.test(shops || "") || !/^\d+$/.test(active || "") ||
      !validShopCount(Number(shops)) || !nonnegative(Number(active)))
    throw new Error("Complete production subscription baseline required.");
  return { digest, shopCount: Number(shops), activeCount: Number(active) };
}

// Caller must supply the exact source SHA of the currently served Worker,
// not the proposed deployment SHA. No automatic downgrade to direct Shopify
// or automatic refresh retry on ambiguous transport, 404, 429, or 5xx.
export async function requestProductionWorkerRelease(mode, env, {
  fetchImpl = (url, init) => fetch(url, init), now = Date.now,
} = {}) {
  const identity = readProductionIdentity(env);
  if (!["audit-snapshot", "audit-verify", "refresh"].includes(mode) ||
      !identity || env.VSN_PRODUCTION_WORKER_AUDIT !== "1" ||
      (mode === "refresh" && !validProductionRefreshEnvironment(env)))
    throw new Error("Certified explicitly enabled production Worker operation required.");
  const baseline = expectedSnapshot(env, mode);
  const refresh = mode === "refresh";
  const sha = env.APP_COMMIT_SHA, timestamp = String(Math.floor(now() / 1000));
  const path = refresh ? PRODUCTION_REFRESH_PATH : PRODUCTION_AUDIT_PATH;
  const sign = refresh ? signProductionRefresh : signProductionAudit;
  let response;
  try {
    response = await fetchImpl(identity.origin + path, {
      method: refresh ? "POST" : "GET", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(refresh ? 240000 : 90000),
      headers: { "X-VSN-Source": sha, "X-VSN-Timestamp": timestamp,
        "X-VSN-Signature": sign(env.SHOPIFY_API_SECRET, sha, timestamp, identity) },
    });
  } catch { throw new Error("Production Worker transport failed; reconcile before any retry."); }
  if (!response.ok) throw new Error("Production Worker HTTP " + response.status + "; operation not verified.");
  let result;
  try { result = await response.json(); }
  catch { throw new Error("Production Worker response invalid; operation not verified."); }
  if (result?.ok !== true || result.sourceSha !== sha || !validShopCount(result.shopCount))
    throw new Error("Production Worker source or inventory verification failed.");
  if (refresh) {
    if (result.verified !== true || !nonnegative(result.refreshedCount) ||
        result.refreshedCount > result.shopCount || !nonnegative(result.subscriptionCount))
      throw new Error("Production Worker refresh verification failed.");
    return { shopCount: result.shopCount, refreshedCount: result.refreshedCount, subscriptionCount: result.subscriptionCount };
  }
  if (!DIGEST.test(result.digest || "") || !nonnegative(result.activeCount))
    throw new Error("Production Worker subscription fingerprint invalid.");
  const snapshot = { digest: result.digest, shopCount: result.shopCount, activeCount: result.activeCount };
  if (baseline && Object.keys(baseline).some(key => baseline[key] !== snapshot[key]))
    throw new Error("Production Worker subscription snapshot changed.");
  return snapshot;
}

export function releaseResultOutputs(mode, result) {
  if (mode === "refresh") return { env: {
    SESSION_CREDENTIAL_REFRESH_PERFORMED: result.refreshedCount > 0 ? "true" : "false",
  }, output: { production_offline_tokens_refreshed: result.refreshedCount,
    production_offline_tokens_unchanged: result.shopCount - result.refreshedCount,
    production_offline_tokens_ready: result.shopCount,
  } };
  return { env: {}, output: {
    subscription_snapshot_digest: result.digest, subscription_shop_count: result.shopCount,
    subscription_active_count: result.activeCount,
  } };
}

async function main() {
  if (process.argv.length !== 3) throw new Error("Expected one explicit production Worker release operation.");
  const mode = process.argv[2];
  const result = await requestProductionWorkerRelease(mode, process.env);
  const outputs = releaseResultOutputs(mode, result);
  for (const [file, values] of [[process.env.GITHUB_ENV, outputs.env], [process.env.GITHUB_OUTPUT, outputs.output]]) {
    if (file) for (const [key, value] of Object.entries(values)) fs.appendFileSync(file, key + "=" + value + "\n", "utf8");
  }
  for (const [key, value] of Object.entries(outputs.output)) console.log(key + "=" + value);
  console.log("production_worker_release_operation=" + mode + ":pass");
  if (mode === "audit-verify") console.log("production_existing_subscriptions_preserved=pass");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

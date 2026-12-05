#!/usr/bin/env node
import fs from "node:fs";
import { AUDIT_PATH, signStagingAudit } from "../../app/release-subscription-audit.server.js";

import { readStagingIdentity } from "../../app/staging-identity.server.js";

async function main() {
  const identity = readStagingIdentity(process.env);
  const { SHOPIFY_API_SECRET: secret, SHOPIFY_APP_URL: origin, APP_COMMIT_SHA: sha } = process.env;
  if (!identity || !secret || process.argv.length !== 3) {
    throw new Error("Expected isolated staging credentials, source SHA and baseline file");
  }
  const entries = fs.readFileSync(process.argv[2], "utf8").trim().split("\n").map((line) => line.split("="));
  const expected = Object.fromEntries(entries);
  const digest = expected.subscription_snapshot_digest;
  const shopCount = Number(expected.subscription_shop_count);
  const activeCount = Number(expected.subscription_active_count);
  if (!/^[a-f0-9]{64}$/.test(digest || "") || !/^\d+$/.test(expected.subscription_shop_count || "") ||
      !/^\d+$/.test(expected.subscription_active_count || "") || !Number.isSafeInteger(shopCount) ||
      !Number.isSafeInteger(activeCount) || shopCount !== 1) {
    throw new Error("Invalid staging baseline");
  }
  const timestamp = String(Math.floor(Date.now() / 1000));
  const response = await fetch(origin + AUDIT_PATH, {
    method: "GET", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(60000),
    headers: {
      "X-VSN-Source": sha,
      "X-VSN-Timestamp": timestamp,
      "X-VSN-Signature": signStagingAudit(secret, sha, timestamp, identity),
    },
  });
  if (!response.ok) {
    const diagnostic = await response.json().catch(() => ({}));
    const status = Number.isInteger(diagnostic.upstreamStatus) ? diagnostic.upstreamStatus : "none";
    const code = typeof diagnostic.code === "string" && /^[a-z_]{1,64}$/.test(diagnostic.code) ? diagnostic.code : "unknown";
    throw new Error("Staging Worker audit HTTP " + response.status + "; code " + code + "; upstream status " + status);
  }
  const snapshot = await response.json();
  if (snapshot.ok !== true || snapshot.sourceSha !== sha || snapshot.digest !== digest ||
      snapshot.shopCount !== shopCount || snapshot.activeCount !== activeCount) {
    throw new Error("Staging Worker subscription fingerprint differs from existing audit");
  }
  console.log("staging_worker_subscription_fingerprint_parity=pass");
  console.log("staging_worker_subscription_shop_count=" + shopCount);
  console.log("staging_worker_subscription_active_count=" + activeCount);
}

await main();

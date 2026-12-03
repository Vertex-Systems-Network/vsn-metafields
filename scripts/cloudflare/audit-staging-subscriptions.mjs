import fs from "node:fs";
import { Pool } from "pg";
import { verifyStagingConfig } from "./staging-offline-token-preflight.mjs";
import { STAGING_SNAPSHOT_QUERY } from "../../app/release-subscription-audit.server.js";
import { subscriptionFingerprint } from "../../app/release-subscription-fingerprint.server.js";

const config = verifyStagingConfig(process.env);
if (!process.env.GITHUB_OUTPUT) throw new Error("Certified staging baseline configuration required");
const pool = new Pool({ connectionString: config.databaseUrl, max: 2, connectionTimeoutMillis: 10000, query_timeout: 10000 });
try {
  const { rows } = await pool.query(
    'SELECT "shop", "accessToken", "expires" FROM "Session" WHERE "shop" = $1 AND "isOnline" = false LIMIT 2',
    [config.shop],
  );
  if (rows.length !== 1 || rows[0].shop !== config.shop || !rows[0].accessToken || !rows[0].expires || !(new Date(rows[0].expires).getTime() > Date.now())) {
    throw new Error("Certified staging offline session unavailable or stale");
  }
  const response = await fetch("https://" + config.shop + "/admin/api/2026-07/graphql.json", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": rows[0].accessToken },
    body: JSON.stringify({ query: STAGING_SNAPSHOT_QUERY }),
  });
  if (!response.ok) throw new Error("Certified staging baseline Admin GraphQL HTTP " + response.status);
  const payload = await response.json();
  const installation = payload?.data?.currentAppInstallation;
  if ((payload?.errors != null && (!Array.isArray(payload.errors) || payload.errors.length)) ||
      installation?.app?.apiKey !== config.appKey || !Array.isArray(installation?.activeSubscriptions)) {
    throw new Error("Certified staging Shopify app identity or subscription response invalid");
  }
  const result = subscriptionFingerprint([{ shop: config.shop, subscriptions: installation.activeSubscriptions }]);
  fs.appendFileSync(process.env.GITHUB_OUTPUT, "subscription_snapshot_digest=" + result.digest + "\nsubscription_shop_count=" + result.shopCount + "\nsubscription_active_count=" + result.activeCount + "\n");
  console.log("staging_direct_subscription_snapshot=pass");
} finally {
  await pool.end();
}

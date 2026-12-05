#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { readProductionIdentity, isProductionMerchantShop } from "../../app/production-identity.server.js";
import { validProductionRefreshScopes, hasGrantedProductionScopes } from "../../app/production-refresh-scopes.server.js";
import { MAX_PRODUCTION_AUDIT_SHOPS } from "../../app/production-release-audit.server.js";
import { preflightProductionTokenInventory, refreshOfflineToken, rotatePersistAndVerify } from "./refresh-production-offline-tokens.mjs";

export async function proveCanaryInstallation(shop, token, { identity, required, fetchImpl = fetch }) {
  if (!isProductionMerchantShop(shop, identity) || typeof token !== "string" || !token.trim())
    throw new Error("Invalid canary proof identity.");
  const response = await fetchImpl("https://" + shop + "/admin/api/2026-07/graphql.json", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
    body: JSON.stringify({ query: "query ProductionRecoveryCanary { currentAppInstallation { app { apiKey } accessScopes { handle } activeSubscriptions { id status } } }" }),
  });
  if (!response.ok) return { ok: false, status: response.status };
  const payload = await response.json(), installation = payload?.data?.currentAppInstallation;
  if (response.status !== 200 ||
      (payload?.errors != null && (!Array.isArray(payload.errors) || payload.errors.length)) ||
      installation?.app?.apiKey !== identity.appKey || !Array.isArray(installation?.accessScopes) ||
      !hasGrantedProductionScopes(installation.accessScopes.map(s => s?.handle), required) ||
      !Array.isArray(installation.activeSubscriptions))
    throw new Error("Production canary installation or granted-scope proof failed.");
  return { ok: true, status: 200, activeSubscriptionCount: installation.activeSubscriptions.length };
}

export async function recoverProductionCanary(env, { pool, fetchImpl = fetch, clock = Date.now } = {}) {
  const identity = readProductionIdentity(env);
  if (!identity || !validProductionRefreshScopes(env.SCOPES) ||
      env.PRODUCTION_RECOVERY_OPERATION !== "RECOVER_ONE_PRODUCTION_OFFLINE_SESSION" ||
      ["VSN_COORDINATED_OFFLINE_AUTH", "VSN_PRODUCTION_WORKER_AUDIT", "VSN_PRODUCTION_WORKER_REFRESH"]
        .some(key => env[key] && env[key] !== "0"))
    throw new Error("Certified legacy canary operation required.");
  // Explicit recovery only on a healthy legacy runtime; never use this path
  // after the coordinated Worker has been activated.
  const health = await fetchImpl(identity.origin + "/healthz", {
    method: "GET", redirect: "manual", signal: AbortSignal.timeout(15000),
  });
  if (health.status !== 200) throw new Error("Production legacy health proof failed.");
  const live = await health.json();
  if (live?.ok !== true || !/^[a-f0-9]{40}$/.test(live.commitSha || "") ||
      (live.productionReleaseMode ?? "legacy") !== "legacy")
    throw new Error("Production legacy health proof failed.");

  const result = await pool.query(`
    SELECT "id", "shop", "accessToken", "expires", "refreshToken", "refreshTokenExpires", "scope"
    FROM public."Session" WHERE "isOnline" = false ORDER BY "shop", "id" LIMIT $1
  `, [MAX_PRODUCTION_AUDIT_SHOPS + 1]);
  const rows = result.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_PRODUCTION_AUDIT_SHOPS ||
      rows.some(row => !isProductionMerchantShop(row?.shop, identity) || row.id !== "offline_" + row.shop))
    throw new Error("Production canary inventory identity or capacity invalid.");

  const required = env.SCOPES.split(",");
  const proof = (shop, token) => proveCanaryInstallation(shop, token, { identity, required, fetchImpl });
  await preflightProductionTokenInventory(rows, { probe: proof, clock });
  // Always select the same lexicographically first merchant, not the next
  // expired merchant. Reinvocation is not a bulk-rotation mechanism.
  const row = [...rows].sort((a, b) => a.shop < b.shop ? -1 : a.shop > b.shop ? 1 : 0)[0];
  let verified, rotated = false, storedScope = row.scope;
  if (new Date(row.expires).getTime() - clock() > 300000) {
    verified = await proof(row.shop, row.accessToken);
    if (!verified.ok) throw new Error("Fresh production canary credential failed proof; reconcile before retry.");
  } else {
    verified = await rotatePersistAndVerify({
      row, pool, clientId: identity.appKey, clientSecret: env.SHOPIFY_API_SECRET, clock,
      rotate: async args => {
        const pair = await refreshOfflineToken({ ...args, fetchImpl, maxAttempts: 1 });
        storedScope = pair.scope ?? row.scope;
        return pair;
      },
      probe: proof,
    });
    rotated = true;
  }
  if (!hasGrantedProductionScopes(storedScope, required))
    throw new Error("Production canary stored scope proof failed; preserve current credential pair.");
  return { inventory_count: rows.length, verified_count: 1, rotated_count: Number(rotated),
    provider_verified: true, subscription_count: verified.activeSubscriptionCount,
    release_authorized: false, retry_authorized: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let pool;
  try {
    if (process.argv.length !== 2 || process.env.PRODUCTION_RECOVERY_OPERATION !== "RECOVER_ONE_PRODUCTION_OFFLINE_SESSION")
      throw new Error("Explicit canary recovery required.");
    const { default: pg } = await import("pg");
    // Identity validation precedes any connection; Pool is lazy.
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2,
      connectionTimeoutMillis: 10000, query_timeout: 15000 });
    console.log(JSON.stringify(await recoverProductionCanary(process.env, { pool })));
  } catch (error) {
    const status = /HTTP (401|403|429|5[0-9]{2})\b/.exec(String(error?.message || ""))?.[1];
    console.error("Production canary recovery failed" + (status ? " (HTTP " + status + ")" : "") +
      "; preserve any committed pair, inspect before retry; release not authorized.");
    process.exitCode = 1;
  } finally { if (pool) await pool.end(); }
}

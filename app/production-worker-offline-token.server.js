/* global globalThis: readonly */
import { MAX_PRODUCTION_AUDIT_SHOPS, readProductionAuditIdentity } from "./production-release-audit.server.js";
import { withOfflineCredentialTransaction } from "./offline-credential-transaction.server.js";
import { validProductionRefreshScopes } from "./production-refresh-scopes.server.js";

const SHOP = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;

const scopes = value => String(value || "").split(",").map(s => s.trim()).filter(Boolean);
const hasScopes = (granted, required) => required.every(scope => granted.includes(scope));
const validDate = value => value instanceof Date && Number.isFinite(value.getTime());
const nonempty = value => typeof value === "string" && value.trim().length > 0;

// Invoked only by the explicitly enabled, signed production release route.
// The time budget is an admission boundary, not cancellation of an in-flight
// OAuth/persistence transaction. Never discard a rotated pair to meet a deadline.
const START_BUDGET_MS = 120000;
export async function reconcileProductionOfflineTokens(env, {
  readSessions, transaction = withOfflineCredentialTransaction,
  fetchImpl = (url, init) => globalThis.fetch(url, init), clock = Date.now, signal,
} = {}) {
  const identity = readProductionAuditIdentity(env);
  const required = scopes(env.SCOPES);
  if (!identity || env.VSN_PRODUCTION_WORKER_REFRESH !== "1" ||
      env.VSN_COORDINATED_OFFLINE_AUTH !== "1" || !validProductionRefreshScopes(env.SCOPES))
    throw new Error("Production reconciliation is disabled or invalid.");

  const deadline = clock() + START_BUDGET_MS;
  const requireBudget = () => {
    if (signal?.aborted) throw new Error("Production reconciliation client disconnected; inspect before rerun.");
    if (clock() >= deadline) throw new Error("Production reconciliation time budget exhausted.");
  };

  function ready(row, now) {
    return row && SHOP.test(row.shop || "") && row.shop !== identity.stagingShop &&
      row.id === "offline_" + row.shop && row.isOnline === false &&
      nonempty(row.accessToken) && nonempty(row.refreshToken) &&
      validDate(row.expires) && validDate(row.refreshTokenExpires) &&
      row.refreshTokenExpires.getTime() > now;
  }

  async function inventory(final = false) {
    const rows = await readSessions(MAX_PRODUCTION_AUDIT_SHOPS + 1);
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX_PRODUCTION_AUDIT_SHOPS ||
        rows.some(row => !ready(row, clock()) || (final &&
          (row.expires.getTime() <= clock() || !hasScopes(scopes(row.scope), required)))) ||
        new Set(rows.map(row => row.shop)).size !== rows.length)
      throw new Error("Production offline session inventory is incomplete.");
    return rows.map(row => row.shop).sort();
  }

  requireBudget();
  const shops = await inventory();
  let refreshed = 0;
  let subscriptionCount = 0;
  for (const shop of shops) {
    requireBudget();
    // Re-read current credentials under the same per-shop lock as the CLI/SDK.
    // Never use credentials from the initial inventory for OAuth.
    const state = await transaction(shop, async db => {
      const rows = await db.session.findMany({ where: { shop, isOnline: false }, take: 2,
        select: { id: true, shop: true, isOnline: true, scope: true, accessToken: true,
          expires: true, refreshToken: true, refreshTokenExpires: true } });
      requireBudget();
      const row = rows[0], now = clock();
      if (rows.length !== 1 || row.shop !== shop || !ready(row, now))
        throw new Error("Production offline session changed or is not ready.");
      if (row.expires.getTime() - now > 300000 && hasScopes(scopes(row.scope), required))
        return { accessToken: row.accessToken, refreshed: false };

      requireBudget();
      // No automatic retry after ambiguous provider response. Reconcile stored
      // state before any subsequent authorized attempt.
      const response = await fetchImpl("https://" + shop + "/admin/oauth/access_token", {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ client_id: identity.appKey, client_secret: env.SHOPIFY_API_SECRET,
          grant_type: "refresh_token", refresh_token: row.refreshToken }),
      });
      if (!response.ok) throw new Error("Production OAuth refresh failed.");
      const p = await response.json();
      if (!nonempty(p?.access_token) || !nonempty(p.refresh_token) ||
          !Number.isSafeInteger(p.expires_in) || p.expires_in <= 0 ||
          !Number.isSafeInteger(p.refresh_token_expires_in) || p.refresh_token_expires_in <= 0)
        throw new Error("Incomplete production OAuth pair.");
      const at = clock(), expires = new Date(at + p.expires_in * 1000),
        refreshTokenExpires = new Date(at + p.refresh_token_expires_in * 1000);
      if (!validDate(expires) || !validDate(refreshTokenExpires))
        throw new Error("Invalid production OAuth expiration.");
      const changed = await db.session.updateMany({
        where: { id: row.id, shop, isOnline: false, refreshToken: row.refreshToken },
        data: { accessToken: p.access_token, refreshToken: p.refresh_token, expires,
          refreshTokenExpires, scope: nonempty(p.scope) ? p.scope : row.scope },
      });
      if (changed.count !== 1) throw new Error("Production credential persistence failed.");
      return { accessToken: p.access_token, refreshed: true };
    });
    // A disconnected caller must not start more work, but the transaction
    // above must finish persisting any pair already returned by Shopify.
    requireBudget();
    // Commit precedes independent read-only verification. A failed proof must
    // not roll back a successfully rotated pair or trigger a second OAuth call.
    const proof = await fetchImpl("https://" + shop + "/admin/api/2026-07/graphql.json", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": state.accessToken },
      body: JSON.stringify({ query: "query ProductionWorkerRefreshProof { currentAppInstallation { app { apiKey } accessScopes { handle } activeSubscriptions { id status } } }" }),
    });
    if (!proof.ok) throw new Error("Production verification failed; reconcile before rerun.");
    const payload = await proof.json(), installation = payload?.data?.currentAppInstallation;
    if ((payload?.errors != null && (!Array.isArray(payload.errors) || payload.errors.length)) ||
        installation?.app?.apiKey !== identity.appKey || !Array.isArray(installation?.accessScopes) ||
        !hasScopes(installation.accessScopes.map(scope => scope?.handle), required) ||
        !Array.isArray(installation.activeSubscriptions))
      throw new Error("Production installation verification failed.");
    refreshed += Number(state.refreshed);
    subscriptionCount += installation.activeSubscriptions.length;
  }
  requireBudget();
  const final = await inventory(true);
  requireBudget();
  if (final.length !== shops.length || final.some((shop, i) => shop !== shops[i]))
    throw new Error("Production offline shop inventory changed during reconciliation.");
  return { verified: true, refreshedCount: refreshed, shopCount: shops.length, subscriptionCount };
}

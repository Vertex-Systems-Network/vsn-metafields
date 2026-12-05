/* global globalThis: readonly */
import { readStagingIdentity } from "./staging-identity.server.js";
import { validRefreshEnvironment } from "./staging-release-refresh.server.js";
import { withOfflineCredentialTransaction } from "./offline-credential-transaction.server.js";
const REQUIRED = ["read_products", "write_products", "read_orders", "write_metaobjects", "write_metaobject_definitions"];
const scopes = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
const includesScopes = (granted, required) => required.every((scope) => granted.includes(scope));
export async function reconcileWorkerOfflineToken(env, {
  transaction = withOfflineCredentialTransaction,
  fetchImpl = (url, init) => globalThis.fetch(url, init), clock = Date.now,
} = {}) {
  if (!validRefreshEnvironment(env)) throw new Error("Staging refresh environment unavailable.");
  const required = scopes(env.SCOPES);
  if (!includesScopes(required, REQUIRED)) throw new Error("Staging scope configuration incomplete.");
  const { shop } = readStagingIdentity(env);
  const state = await transaction(shop, async (db) => {
    const rows = await db.session.findMany({ where: { shop, isOnline: false }, take: 2,
      select: { id: true, shop: true, isOnline: true, scope: true, accessToken: true,
        expires: true, refreshToken: true, refreshTokenExpires: true } });
    const row = rows[0], now = clock();
    if (rows.length !== 1 || row.id !== "offline_" + shop || row.shop !== shop ||
        row.isOnline !== false || !row.accessToken || !row.refreshToken ||
        !(row.expires instanceof Date) || !Number.isFinite(row.expires.getTime()) ||
        !(row.refreshTokenExpires instanceof Date) || !(row.refreshTokenExpires.getTime() > now))
      throw new Error("Dedicated staging session is not ready.");
    if (row.expires.getTime() - now > 300000 && includesScopes(scopes(row.scope), required))
      return { accessToken: row.accessToken, refreshed: false };
    const response = await fetchImpl("https://" + shop + "/admin/oauth/access_token", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: env.SHOPIFY_API_KEY, client_secret: env.SHOPIFY_API_SECRET,
        grant_type: "refresh_token", refresh_token: row.refreshToken }),
    });
    if (!response.ok) throw new Error("Staging OAuth refresh failed.");
    const p = await response.json();
    if (typeof p?.access_token !== "string" || !p.access_token ||
        typeof p.refresh_token !== "string" || !p.refresh_token ||
        !Number.isSafeInteger(p.expires_in) || p.expires_in <= 0 ||
        !Number.isSafeInteger(p.refresh_token_expires_in) || p.refresh_token_expires_in <= 0)
      throw new Error("Incomplete staging OAuth pair.");
    const at = clock(), expires = new Date(at + p.expires_in * 1000);
    const refreshTokenExpires = new Date(at + p.refresh_token_expires_in * 1000);
    if (!Number.isFinite(expires.getTime()) || !Number.isFinite(refreshTokenExpires.getTime()))
      throw new Error("Invalid staging OAuth expiration.");
    // Persist the rotated pair even when later scope/installation proof fails.
    const changed = await db.session.updateMany({
      where: { id: row.id, shop, isOnline: false, refreshToken: row.refreshToken },
      data: { accessToken: p.access_token, refreshToken: p.refresh_token, expires, refreshTokenExpires,
        scope: typeof p.scope === "string" && p.scope ? p.scope : row.scope },
    });
    if (changed.count !== 1) throw new Error("Staging credential persistence failed.");
    return { accessToken: p.access_token, refreshed: true };
  });
  const proof = await fetchImpl("https://" + shop + "/admin/api/2026-07/graphql.json", {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": state.accessToken },
    body: JSON.stringify({ query: "query StagingWorkerRefreshProof { currentAppInstallation { app { apiKey } accessScopes { handle } activeSubscriptions { id status } } }" }),
  });
  if (!proof.ok) throw new Error("Staging verification failed; reconcile before rerun.");
  const body = await proof.json(), installation = body?.data?.currentAppInstallation;
  if ((body?.errors != null && (!Array.isArray(body.errors) || body.errors.length)) ||
      installation?.app?.apiKey !== env.SHOPIFY_API_KEY ||
      !Array.isArray(installation?.accessScopes) ||
      !includesScopes(installation.accessScopes.map((s) => s?.handle), required) ||
      !Array.isArray(installation.activeSubscriptions))
    throw new Error("Staging installation verification failed.");
  return { refreshed: state.refreshed, verified: true, subscriptionCount: installation.activeSubscriptions.length };
}

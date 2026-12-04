/* global globalThis: readonly */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { STAGING_SNAPSHOT_QUERY } from "./release-subscription-audit.server.js";
import { subscriptionFingerprint } from "./release-subscription-fingerprint.server.js";

export const PRODUCTION_AUDIT_PATH = "/internal/production-release-subscription-audit";
export const MAX_PRODUCTION_AUDIT_SHOPS = 20;
const SHOP = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;
const KEY = /^[a-zA-Z0-9_-]+$/;
const ENDPOINT = /^ep-[a-z0-9-]+$/;
const BINDINGS = ["APP_ENV", "VSN_DB_TARGET", "VSN_PRODUCTION_WORKER_AUDIT", "SHOPIFY_API_KEY",
  "PRODUCTION_SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "SHOPIFY_APP_URL", "PRODUCTION_APP_URL",
  "STAGING_APP_URL", "STAGING_SHOP", "DATABASE_URL", "DIRECT_URL",
  "PRODUCTION_NEON_ENDPOINT_ID", "STAGING_NEON_ENDPOINT_ID", "APP_COMMIT_SHA"];

export function readProductionAuditIdentity(env) {
  const { PRODUCTION_APP_URL: origin, STAGING_APP_URL: stagingOrigin, STAGING_SHOP: stagingShop,
    PRODUCTION_NEON_ENDPOINT_ID: endpoint, STAGING_NEON_ENDPOINT_ID: stagingEndpoint,
    PRODUCTION_SHOPIFY_API_KEY: appKey } = env;
  if (env.APP_ENV !== "production" || env.VSN_DB_TARGET !== "neon" ||
      env.VSN_PRODUCTION_WORKER_AUDIT !== "1" || !KEY.test(appKey || "") ||
      env.SHOPIFY_API_KEY !== appKey || typeof env.SHOPIFY_API_SECRET !== "string" ||
      !env.SHOPIFY_API_SECRET.trim() || !/^[a-f0-9]{40}$/.test(env.APP_COMMIT_SHA || "") ||
      !SHOP.test(stagingShop || "") || !ENDPOINT.test(endpoint || "") ||
      !ENDPOINT.test(stagingEndpoint || "") || endpoint === stagingEndpoint ||
      env.SHOPIFY_APP_URL !== origin || origin === stagingOrigin) return null;
  try {
    for (const value of [origin, stagingOrigin]) {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.origin !== value ||
          !url.hostname.endsWith(".workers.dev")) return null;
    }
    for (const [value, target] of [[env.DATABASE_URL, endpoint + "-pooler"], [env.DIRECT_URL, endpoint]]) {
      const url = new URL(value);
      if (!["postgres:", "postgresql:"].includes(url.protocol) ||
          !url.hostname.endsWith(".neon.tech") || url.hostname.split(".")[0] !== target) return null;
    }
  } catch { return null; }
  return Object.freeze({ origin, stagingShop, appKey });
}

export function signProductionAudit(secret, sha, timestamp, identity) {
  if (!identity?.origin || !identity?.appKey || typeof secret !== "string" || !secret.trim())
    throw new Error("Certified production audit identity required.");
  const key = createHmac("sha256", secret).update("vsn-production-release-audit-key-v1").digest();
  return createHmac("sha256", key).update([
    "vsn-production-release-audit-v1", "GET", identity.origin, PRODUCTION_AUDIT_PATH,
    identity.appKey, sha, timestamp,
  ].join("\n")).digest("hex");
}

function reply(status, data) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function handleProductionReleaseAudit(request, env, {
  runtimeEnv = env, claim, readSessions, fetchImpl = (url, init) => globalThis.fetch(url, init),
  now = Date.now,
} = {}) {
  const identity = readProductionAuditIdentity(env);
  if (!identity) return reply(404, { ok: false });
  const url = new URL(request.url);
  if (request.method !== "GET") return reply(405, { ok: false, code: "invalid_method" });
  if (url.origin !== identity.origin || url.pathname !== PRODUCTION_AUDIT_PATH || url.search || request.body !== null)
    return reply(400, { ok: false, code: "invalid_target" });
  const sha = request.headers.get("X-VSN-Source") || "";
  const timestamp = request.headers.get("X-VSN-Timestamp") || "";
  const signature = request.headers.get("X-VSN-Signature") || "";
  if (sha !== env.APP_COMMIT_SHA || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(now() / 1000) - Number(timestamp)) > 60 || !/^[a-f0-9]{64}$/.test(signature))
    return reply(401, { ok: false, code: "unauthorized" });
  const expected = signProductionAudit(env.SHOPIFY_API_SECRET, sha, timestamp, identity);
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex")))
    return reply(401, { ok: false, code: "unauthorized" });
  if (!readProductionAuditIdentity(runtimeEnv) || BINDINGS.some(key => runtimeEnv[key] !== env[key]))
    return reply(503, { ok: false, code: "runtime_binding_mismatch" });
  try {
    if (!await claim(new Date(Number(timestamp) * 1000)))
      return reply(429, { ok: false, code: "replay_or_cooldown" });
  } catch { return reply(503, { ok: false, code: "claim_failed" }); }
  let sessions;
  try { sessions = await readSessions(MAX_PRODUCTION_AUDIT_SHOPS + 1); }
  catch { return reply(502, { ok: false, code: "session_store_read_failed" }); }
  if (!Array.isArray(sessions) || !sessions.length || sessions.length > MAX_PRODUCTION_AUDIT_SHOPS)
    return reply(409, { ok: false, code: "session_capacity_or_empty" });
  const seen = new Set();
  for (const session of sessions) {
    if (!session || !SHOP.test(session.shop || "") || session.shop === identity.stagingShop ||
        session.id !== "offline_" + session.shop || session.isOnline !== false || seen.has(session.shop) ||
        typeof session.accessToken !== "string" || !session.accessToken ||
        !session.expires || !(new Date(session.expires).getTime() > now()))
      return reply(409, { ok: false, code: "session_not_ready" });
    seen.add(session.shop);
  }
  // No partial snapshots. Bound fanout and do not expose any shop, token, or upstream body.
  const entries = [];
  async function readSubscription(session) {
    const response = await fetchImpl("https://" + session.shop + "/admin/api/2026-07/graphql.json", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(10000),
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": session.accessToken },
      body: JSON.stringify({ query: STAGING_SNAPSHOT_QUERY }),
    });
    if (!response.ok) throw new Error("Shopify read failed.");
    const payload = await response.json();
    const installation = payload?.data?.currentAppInstallation;
    if ((payload?.errors != null && (!Array.isArray(payload.errors) || payload.errors.length)) ||
        installation?.app?.apiKey !== identity.appKey || !Array.isArray(installation.activeSubscriptions))
      throw new Error("Shopify installation proof failed.");
    return { shop: session.shop, subscriptions: installation.activeSubscriptions };
  }
  try {
    for (let offset = 0; offset < sessions.length; offset += 4) {
      const batch = await Promise.allSettled(sessions.slice(offset, offset + 4).map(readSubscription));
      if (batch.some(result => result.status !== "fulfilled"))
        return reply(502, { ok: false, code: "shopify_read_failed" });
      entries.push(...batch.map(result => result.value));
    }
    return reply(200, { ok: true, sourceSha: sha, ...subscriptionFingerprint(entries) });
  } catch { return reply(502, { ok: false, code: "audit_failed" }); }
}

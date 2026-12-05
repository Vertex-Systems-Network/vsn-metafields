import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { readProductionIdentity } from "./production-identity.server.js";
import { MAX_PRODUCTION_AUDIT_SHOPS } from "./production-release-audit.server.js";
import { validProductionRefreshScopes } from "./production-refresh-scopes.server.js";

export const PRODUCTION_REFRESH_PATH = "/internal/production-release-offline-refresh";
const BINDINGS = ["APP_ENV", "VSN_DB_TARGET", "VSN_PRODUCTION_WORKER_AUDIT",
  "VSN_PRODUCTION_WORKER_REFRESH", "VSN_COORDINATED_OFFLINE_AUTH", "SHOPIFY_API_KEY",
  "PRODUCTION_SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "SHOPIFY_APP_URL", "PRODUCTION_APP_URL",
  "STAGING_APP_URL", "STAGING_SHOP", "DATABASE_URL", "DIRECT_URL", "SCOPES",
  "PRODUCTION_NEON_ENDPOINT_ID", "STAGING_NEON_ENDPOINT_ID", "APP_COMMIT_SHA"];

export function validProductionRefreshEnvironment(env) {
  return Boolean(readProductionIdentity(env) && env.VSN_PRODUCTION_WORKER_AUDIT === "1" &&
    env.VSN_PRODUCTION_WORKER_REFRESH === "1" && env.VSN_COORDINATED_OFFLINE_AUTH === "1" &&
    validProductionRefreshScopes(env.SCOPES));
}

export function signProductionRefresh(secret, sha, timestamp, identity) {
  if (typeof secret !== "string" || !secret.trim() || !identity?.origin || !identity?.appKey)
    throw new Error("Certified production refresh identity required.");
  const key = createHmac("sha256", secret).update("vsn-production-offline-refresh-key-v1").digest();
  return createHmac("sha256", key).update([
    "vsn-production-offline-refresh-v1", "POST", identity.origin, PRODUCTION_REFRESH_PATH,
    identity.appKey, sha, timestamp,
  ].join("\n")).digest("hex");
}

function reply(status, data) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

// Workers can represent an empty POST as an empty stream. Reject any
// nonempty chunk, never parse a payload, and recheck signed freshness.
async function emptyBody(request) {
  if (!request.body) return true;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      if (value?.byteLength) { await reader.cancel(); return false; }
    }
  } finally { reader.releaseLock(); }
}

export async function handleProductionReleaseRefresh(request, env, {
  claim, reconcile, runtimeEnv = env, now = Date.now, keepAlive = () => {},
} = {}) {
  if (!validProductionRefreshEnvironment(env)) return reply(404, { ok: false });
  const identity = readProductionIdentity(env);
  const url = new URL(request.url);
  if (request.method !== "POST") return reply(405, { ok: false, code: "invalid_method" });
  if (url.origin !== identity.origin || url.pathname !== PRODUCTION_REFRESH_PATH || url.search)
    return reply(400, { ok: false, code: "invalid_target" });
  const sha = request.headers.get("X-VSN-Source") || "";
  const stamp = request.headers.get("X-VSN-Timestamp") || "";
  const signature = request.headers.get("X-VSN-Signature") || "";
  const fresh = () => /^\d{10}$/.test(stamp) && Math.abs(Math.floor(now() / 1000) - Number(stamp)) <= 60;
  if (sha !== env.APP_COMMIT_SHA || !fresh() || !/^[a-f0-9]{64}$/.test(signature))
    return reply(401, { ok: false, code: "unauthorized" });
  const expected = signProductionRefresh(env.SHOPIFY_API_SECRET, sha, stamp, identity);
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex")))
    return reply(401, { ok: false, code: "unauthorized" });
  if (!validProductionRefreshEnvironment(runtimeEnv) || BINDINGS.some(key => runtimeEnv[key] !== env[key]))
    return reply(503, { ok: false, code: "runtime_binding_mismatch" });
  try {
    if (!await emptyBody(request)) return reply(400, { ok: false, code: "invalid_body" });
    if (request.signal?.aborted) return reply(409, { ok: false, code: "client_disconnected" });
    if (!fresh()) return reply(401, { ok: false, code: "unauthorized" });
    if (!await claim(new Date(Number(stamp) * 1000)))
      return reply(429, { ok: false, code: "replay_or_cooldown" });
    if (!fresh()) return reply(401, { ok: false, code: "unauthorized" });
  } catch { return reply(503, { ok: false, code: "claim_failed" }); }
  try {
    // Register the authenticated operation before admitting any OAuth work.
    // Cloudflare waitUntil only provides a bounded disconnect grace period.
    let admitted = false;
    const work = Promise.resolve().then(() => {
      if (!admitted || request.signal?.aborted) throw new Error("Production refresh not admitted.");
      return reconcile({ signal: request.signal });
    });
    keepAlive(work.then(() => {}, () => {}));
    admitted = true;
    const result = await work;
    if (result?.verified !== true || !Number.isSafeInteger(result.shopCount) ||
        result.shopCount < 1 || result.shopCount > MAX_PRODUCTION_AUDIT_SHOPS ||
        !Number.isSafeInteger(result.refreshedCount) || result.refreshedCount < 0 ||
        result.refreshedCount > result.shopCount ||
        !Number.isSafeInteger(result.subscriptionCount) || result.subscriptionCount < 0)
      return reply(502, { ok: false, code: "verification_failed" });
    return reply(200, { ok: true, sourceSha: sha, verified: true, shopCount: result.shopCount,
      refreshedCount: result.refreshedCount, subscriptionCount: result.subscriptionCount });
  } catch { return reply(502, { ok: false, code: "refresh_or_verification_failed" }); }
}

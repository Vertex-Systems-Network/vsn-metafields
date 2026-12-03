import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { STAGING_ORIGIN, STAGING_SHOP } from "./release-subscription-audit.server.js";
export const REFRESH_PATH = "/internal/release-offline-refresh";
function reply(status, data) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
export function validRefreshEnvironment(env) {
  if (env.VSN_STAGING_WORKER_REFRESH !== "1" || env.VSN_COORDINATED_OFFLINE_AUTH !== "1" ||
      env.APP_ENV !== "staging" || env.SHOPIFY_APP_URL !== STAGING_ORIGIN ||
      !env.SHOPIFY_API_KEY || env.SHOPIFY_API_KEY === "f5266ba8dba403005deb695fedad053a" ||
      !env.SHOPIFY_API_SECRET || !/^[a-f0-9]{64}$/.test(env.VSN_STAGING_REFRESH_SECRET || "") ||
      env.VSN_STAGING_REFRESH_SECRET === env.SHOPIFY_API_SECRET ||
      !/^[a-f0-9]{40}$/.test(env.APP_COMMIT_SHA || "") ||
      (env.VSN_DB_TARGET && env.VSN_DB_TARGET !== "neon")) return false;
  try {
    const url = new URL(env.DATABASE_URL);
    return ["postgres:", "postgresql:"].includes(url.protocol) &&
      /^ep-snowy-surf-b3gxl2wf(?:-pooler)?\.[a-z0-9.-]+\.neon\.tech$/.test(url.hostname);
  } catch { return false; }
}
export function signStagingRefresh(secret, sha, timestamp) {
  return createHmac("sha256", Buffer.from(secret, "hex")).update([
    "vsn-staging-offline-refresh-v1", "POST", STAGING_ORIGIN, REFRESH_PATH, STAGING_SHOP, sha, timestamp,
  ].join("\n")).digest("hex");
}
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
export async function handleStagingReleaseRefresh(request, env, { claim, reconcile, now = Date.now } = {}) {
  if (!validRefreshEnvironment(env)) return reply(404, { ok: false });
  const url = new URL(request.url);
  if (request.method !== "POST") return reply(405, { ok: false, code: "invalid_method" });
  if (url.origin !== STAGING_ORIGIN || url.pathname !== REFRESH_PATH || url.search)
    return reply(400, { ok: false, code: "invalid_target" });
  const sha = request.headers.get("X-VSN-Source") || "";
  const stamp = request.headers.get("X-VSN-Timestamp") || "";
  const signature = request.headers.get("X-VSN-Signature") || "";
  const fresh = () => Math.abs(Math.floor(now() / 1000) - Number(stamp)) <= 60;
  if (sha !== env.APP_COMMIT_SHA || !/^\d{10}$/.test(stamp) || !fresh() ||
      !/^[a-f0-9]{64}$/.test(signature)) return reply(401, { ok: false, code: "unauthorized" });
  const expected = signStagingRefresh(env.VSN_STAGING_REFRESH_SECRET, sha, stamp);
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex")))
    return reply(401, { ok: false, code: "unauthorized" });
  try {
    if (!await emptyBody(request)) return reply(400, { ok: false, code: "invalid_body" });
    if (!fresh()) return reply(401, { ok: false, code: "unauthorized" });
    if (!await claim(new Date(Number(stamp) * 1000))) return reply(429, { ok: false, code: "replay_or_cooldown" });
  } catch { return reply(503, { ok: false, code: "claim_failed" }); }
  try {
    const result = await reconcile();
    if (result?.verified !== true || typeof result.refreshed !== "boolean" ||
        !Number.isSafeInteger(result.subscriptionCount) || result.subscriptionCount < 0)
      return reply(502, { ok: false, code: "verification_failed" });
    return reply(200, { ok: true, sourceSha: sha, refreshed: result.refreshed,
      verified: true, subscriptionCount: result.subscriptionCount });
  } catch { return reply(502, { ok: false, code: "refresh_or_verification_failed" }); }
}

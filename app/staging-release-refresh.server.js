import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { readStagingIdentity } from "./staging-identity.server.js";
export const REFRESH_PATH = "/internal/release-offline-refresh";
function reply(status, data) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
export function validRefreshEnvironment(env) {
  return Boolean(readStagingIdentity(env) &&
    env.VSN_STAGING_WORKER_REFRESH === "1" && env.VSN_COORDINATED_OFFLINE_AUTH === "1");
}
// Compare effective database target, not the representation of an optional
// default. All identity, credential and opt-in bindings still match exactly.
export function refreshRuntimeMismatch(bindings, runtime) {
  const keys = ["DATABASE_URL", "DIRECT_URL", "APP_ENV", "SHOPIFY_APP_URL", "SHOPIFY_API_KEY",
    "STAGING_APP_URL", "STAGING_SHOP", "PRODUCTION_SHOP", "PRODUCTION_SHOPIFY_API_KEY",
    "STAGING_NEON_ENDPOINT_ID", "PRODUCTION_NEON_ENDPOINT_ID",
    "SHOPIFY_API_SECRET", "SCOPES", "APP_COMMIT_SHA",
    "VSN_COORDINATED_OFFLINE_AUTH", "VSN_STAGING_WORKER_REFRESH"];
  const mismatch = keys.find(key => runtime[key] !== bindings[key]);
  if (mismatch) return mismatch;
  if ((runtime.VSN_DB_TARGET || "neon") !== (bindings.VSN_DB_TARGET || "neon"))
    return "VSN_DB_TARGET";
  if (!validRefreshEnvironment(runtime)) return "runtime_identity";
  return null;
}
export function signStagingRefresh(secret, sha, timestamp, identity) {
  if (typeof secret !== "string" || !secret.trim() || !identity?.origin || !identity?.shop)
    throw new Error("Certified staging identity and existing Shopify secret required.");
  // Derive an operation-specific key; do not use raw webhook signatures or
  // the existing read-only audit key for the mutating refresh operation.
  const key = createHmac("sha256", secret).update("vsn-staging-offline-refresh-key-v2").digest();
  return createHmac("sha256", key).update([
    "vsn-staging-offline-refresh-v2", "POST", identity.origin, REFRESH_PATH, identity.shop, sha, timestamp,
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
export async function handleStagingReleaseRefresh(request, env, { claim, reconcile, runtimeEnv = env, now = Date.now } = {}) {
  const identity = readStagingIdentity(env);
  if (!identity) return reply(404, { ok: false });
  const url = new URL(request.url);
  if (request.method !== "POST") return reply(405, { ok: false, code: "invalid_method" });
  if (url.origin !== identity.origin || url.pathname !== REFRESH_PATH || url.search)
    return reply(400, { ok: false, code: "invalid_target" });
  const sha = request.headers.get("X-VSN-Source") || "";
  const stamp = request.headers.get("X-VSN-Timestamp") || "";
  const signature = request.headers.get("X-VSN-Signature") || "";
  const fresh = () => Math.abs(Math.floor(now() / 1000) - Number(stamp)) <= 60;
  if (!/^[a-f0-9]{40}$/.test(sha) || !/^\d{10}$/.test(stamp) ||
      !/^[a-f0-9]{64}$/.test(signature)) return reply(401, { ok: false, code: "unauthorized" });
  const expected = signStagingRefresh(env.SHOPIFY_API_SECRET, sha, stamp, identity);
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex")))
    return reply(401, { ok: false, code: "unauthorized" });
  // Authenticate the signed values before exposing fixed failure categories.
  // Neither a stale source nor a stale timestamp is eligible for a claim.
  if (!fresh()) return reply(401, { ok: false, code: "signed_timestamp_outside_window" });
  if (sha !== env.APP_COMMIT_SHA) return reply(401, { ok: false, code: "source_mismatch" });
  // Detailed, fixed-name diagnostics are only available after authentication.
  // Disabled or mismatched runtimes never reach the durable claim or OAuth.
  if (!validRefreshEnvironment(env)) return reply(404, { ok: false, code: "refresh_disabled" });
  const mismatch = refreshRuntimeMismatch(env, runtimeEnv);
  if (mismatch) return reply(503, { ok: false, code: "runtime_binding_mismatch", binding: mismatch });
  try {
    if (!await emptyBody(request)) return reply(400, { ok: false, code: "invalid_body" });
    if (!fresh()) return reply(401, { ok: false, code: "signed_timestamp_outside_window" });
    if (!await claim(new Date(Number(stamp) * 1000))) return reply(429, { ok: false, code: "replay_or_cooldown" });
    if (!fresh()) return reply(401, { ok: false, code: "signed_timestamp_outside_window" });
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

/* global globalThis: readonly */
import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { subscriptionFingerprint } from "./release-subscription-fingerprint.server.js";

export const AUDIT_PATH = "/internal/release-subscription-audit";
export const STAGING_ORIGIN = "https://vsn-metafields-staging.vertexsystemsnetwork.workers.dev";
export const STAGING_SHOP = "staging-oath3rth.myshopify.com";
const MAX_AGE_SECONDS = 60;
export const STAGING_SNAPSHOT_QUERY = "\n    query StagingSubscriptionSnapshot {\n      currentAppInstallation {\n        app { apiKey }\n        activeSubscriptions {\n          id\n          status\n          test\n          trialDays\n          lineItems {\n            id\n            plan {\n              pricingDetails {\n                __typename\n                ... on AppRecurringPricing {\n                  price {\n                    amount\n                    currencyCode\n                  }\n                  interval\n                }\n                ... on AppUsagePricing {\n                  cappedAmount {\n                    amount\n                    currencyCode\n                  }\n                  terms\n                }\n              }\n            }\n          }\n        }\n      }\n    }\n  ";

function reply(status, data) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function stagingIdentity(env) {
  if (env.APP_ENV !== "staging" || env.SHOPIFY_APP_URL !== STAGING_ORIGIN ||
      !env.SHOPIFY_API_KEY || env.SHOPIFY_API_KEY === "f5266ba8dba403005deb695fedad053a" ||
      !/^[a-f0-9]{40}$/.test(env.APP_COMMIT_SHA || "")) return false;
  try {
    const db = new URL(env.DATABASE_URL);
    return ["postgres:", "postgresql:"].includes(db.protocol) &&
      /^ep-snowy-surf-b3gxl2wf(?:-pooler)?\.[a-z0-9.-]+\.neon\.tech$/.test(db.hostname);
  } catch {
    return false;
  }
}

export function signStagingAudit(secret, sha, timestamp) {
  // Separate this signing purpose from Shopify webhooks and existing diagnostics.
  const key = createHmac("sha256", secret).update("vsn-staging-release-audit-key-v1").digest();
  return createHmac("sha256", key)
    .update(["vsn-release-audit-v2", "GET", STAGING_ORIGIN, AUDIT_PATH, sha, timestamp].join("\n"))
    .digest("hex");
}

export async function handleStagingReleaseAudit(request, env, { readSessions, fetchImpl = (url, init) => globalThis.fetch(url, init), now = Date.now } = {}) {
  // This experiment is unavailable in production even with a valid signature.
  if (!stagingIdentity(env) || !env.SHOPIFY_API_SECRET) return reply(404, { ok: false });
  const url = new URL(request.url);
  if (request.method !== "GET") return reply(405, { ok: false, code: "invalid_method" });
  if (url.origin !== STAGING_ORIGIN || url.pathname !== AUDIT_PATH || url.search) {
    return reply(400, { ok: false, code: "invalid_target" });
  }
  if (request.body !== null) return reply(400, { ok: false, code: "invalid_body" });
  const sha = request.headers.get("X-VSN-Source") || "";
  const timestamp = request.headers.get("X-VSN-Timestamp") || "";
  const signature = request.headers.get("X-VSN-Signature") || "";
  if (sha !== env.APP_COMMIT_SHA || !/^\d{10}$/.test(timestamp) ||
      Math.abs(Math.floor(now() / 1000) - Number(timestamp)) > MAX_AGE_SECONDS || !/^[a-f0-9]{64}$/.test(signature)) {
    return reply(401, { ok: false, code: "unauthorized" });
  }
  const expected = signStagingAudit(env.SHOPIFY_API_SECRET, sha, timestamp);
  if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(expected, "hex"))) {
    return reply(401, { ok: false, code: "unauthorized" });
  }
  let failureCode = "session_store_read_failed";
  try {
    const sessions = await readSessions(STAGING_SHOP, 2);
    if (!Array.isArray(sessions) || sessions.length !== 1) {
      return reply(409, { ok: false, code: "session_capacity_or_empty" });
    }
    const seen = new Set();
    for (const session of sessions) {
      if (session.shop !== STAGING_SHOP || seen.has(session.shop) ||
          typeof session.accessToken !== "string" || !session.accessToken ||
          !session.expires || !(new Date(session.expires).getTime() > now())) {
        return reply(409, { ok: false, code: "session_not_ready" });
      }
      seen.add(session.shop);
    }
    const entries = [];
    for (const session of sessions) {
      failureCode = "shopify_transport_failed";
      const response = await fetchImpl("https://" + session.shop + "/admin/api/2026-07/graphql.json", {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(10000),
        headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": session.accessToken },
        body: JSON.stringify({ query: STAGING_SNAPSHOT_QUERY }),
      });
      // Workers with the current compatibility date do not support redirect:error by default.
      // Manual redirects must never be followed, particularly with an Admin API token.
      if (response.status >= 300 && response.status < 400) return reply(502, { ok: false, code: "shopify_redirect_rejected", upstreamStatus: response.status });
      if (!response.ok) return reply(502, { ok: false, code: "shopify_http_failure", upstreamStatus: response.status });
      failureCode = "shopify_response_parse_failed";
      const payload = await response.json();
      const subscriptions = payload?.data?.currentAppInstallation?.activeSubscriptions;
      if ((payload?.errors != null && (!Array.isArray(payload.errors) || payload.errors.length)) ||
          payload?.data?.currentAppInstallation?.app?.apiKey !== env.SHOPIFY_API_KEY ||
          !Array.isArray(subscriptions)) return reply(502, { ok: false, code: "shopify_response_invalid" });
      entries.push({ shop: session.shop, subscriptions });
    }
    failureCode = "fingerprint_failed";
    return reply(200, { ok: true, sourceSha: sha, ...subscriptionFingerprint(entries) });
  } catch {
    return reply(502, { ok: false, code: failureCode });
  }
}

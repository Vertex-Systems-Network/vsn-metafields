import process from "node:process";
import { createRequestHandler } from "react-router";
import * as build from "../build/server/index.js";
import { createPrismaClient } from "../app/db.server.js";
import { purgeExpiredJobs } from "../app/bulk-values.server.js";
import { purgeCompletedRequests } from "../app/privacy-requests.server.js";
import { AUDIT_PATH, handleStagingReleaseAudit } from "../app/release-subscription-audit.server.js";

import { REFRESH_PATH, handleStagingReleaseRefresh } from "../app/staging-release-refresh.server.js";
import { claimReleaseRefresh, claimProductionReleaseAudit, claimProductionReleaseRefresh } from "../app/release-refresh-gate.server.js";
import { reconcileWorkerOfflineToken } from "../app/staging-worker-offline-token.server.js";

import { PRODUCTION_AUDIT_PATH, handleProductionReleaseAudit } from "../app/production-release-audit.server.js";

import { PRODUCTION_REFRESH_PATH, handleProductionReleaseRefresh } from "../app/production-release-refresh.server.js";
import { reconcileProductionOfflineTokens } from "../app/production-worker-offline-token.server.js";

const requestHandler = createRequestHandler(build, "production");

// Production runs without a cron trigger (the account's cron quota is shared),
// so retention also runs in the background from traffic, at most hourly per isolate.
const RETENTION_INTERVAL_MS = 60 * 60 * 1000;
let lastRetentionAt = 0;

async function runRetention() {
  const db = createPrismaClient();
  try {
    const removed = await purgeExpiredJobs(db);
    const completedRequestsRemoved = await purgeCompletedRequests(db);
    console.info("[vsn-retention]", JSON.stringify({ removed, completedRequestsRemoved }));
  } finally {
    await db.$disconnect();
  }
}

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === PRODUCTION_REFRESH_PATH) {
      return handleProductionReleaseRefresh(request, env, {
        runtimeEnv: process.env,
        keepAlive: promise => ctx.waitUntil(promise),
        claim: async (signedAt) => {
          const db = createPrismaClient();
          try { return await claimProductionReleaseRefresh(db, signedAt); }
          finally { await db.$disconnect(); }
        },
        reconcile: ({ signal }) => reconcileProductionOfflineTokens(env, {
          signal,
          readSessions: async (take) => {
            const db = createPrismaClient();
            try {
              return await db.session.findMany({
                where: { isOnline: false },
                select: { id: true, shop: true, isOnline: true, scope: true, accessToken: true,
                  expires: true, refreshToken: true, refreshTokenExpires: true },
                orderBy: [{ shop: "asc" }, { id: "asc" }],
                take,
              });
            } finally { await db.$disconnect(); }
          },
        }),
      });
    }
    if (new URL(request.url).pathname === PRODUCTION_AUDIT_PATH) {
      return handleProductionReleaseAudit(request, env, {
        runtimeEnv: process.env,
        claim: async (signedAt) => {
          const db = createPrismaClient();
          try { return await claimProductionReleaseAudit(db, signedAt); }
          finally { await db.$disconnect(); }
        },
        readSessions: async (take) => {
          const db = createPrismaClient();
          try {
            return await db.session.findMany({
              where: { isOnline: false },
              select: { id: true, shop: true, isOnline: true, accessToken: true, expires: true },
              orderBy: [{ shop: "asc" }, { id: "asc" }],
              take,
            });
          } finally { await db.$disconnect(); }
        },
      });
    }
    if (new URL(request.url).pathname === REFRESH_PATH) {
      return handleStagingReleaseRefresh(request, env, {
        runtimeEnv: process.env,
        claim: async (signedAt) => {
          const db = createPrismaClient();
          try { return await claimReleaseRefresh(db, signedAt); }
          finally { await db.$disconnect(); }
        },
        reconcile: () => reconcileWorkerOfflineToken(env),
      });
    }
    if (new URL(request.url).pathname === AUDIT_PATH) {
      return handleStagingReleaseAudit(request, env, {
        readSessions: async (shop, take) => {
          if (process.env.DATABASE_URL !== env.DATABASE_URL) throw new Error("Staging database binding mismatch");
          const db = createPrismaClient();
          try {
            return await db.session.findMany({
              where: { shop, isOnline: false },
              select: { shop: true, accessToken: true, expires: true },
              orderBy: [{ shop: "asc" }, { id: "asc" }],
              take,
            });
          } finally {
            await db.$disconnect();
          }
        },
      });
    }
    const now = Date.now();
    if (now - lastRetentionAt >= RETENTION_INTERVAL_MS) {
      lastRetentionAt = now;
      ctx.waitUntil(runRetention().catch((error) => console.error("[vsn-retention]", error?.message)));
    }
    return requestHandler(request, {
      cloudflare: { env, ctx },
    });
  },
  async scheduled(_controller, _env, ctx) {
    ctx.waitUntil(runRetention());
  },
};

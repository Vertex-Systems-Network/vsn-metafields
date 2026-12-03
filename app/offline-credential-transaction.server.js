// Building block for a future verified Shopify SDK integration. Not wired to
// authentication yet. The caller must authenticate the shop before invoking it
// and use the transaction client for every offline credential read/write.
// Do not include unrelated API probes or afterAuth hooks in this transaction.
const LOCK_NAMESPACE = "vsn-offline-token-refresh-v1";
let localTransactionActive = false;

async function defaultDbFactory() {
  const { createPrismaClient } = await import("./db.server.js");
  return createPrismaClient();
}

export async function withOfflineCredentialTransaction(
  shop,
  operation,
  { target = process.env.VSN_DB_TARGET || "neon", dbFactory = defaultDbFactory } = {},
) {
  if (typeof shop !== "string" ||
      !/^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(shop) ||
      typeof operation !== "function") {
    throw new Error("Invalid offline credential transaction.");
  }
  if (target === "local-sqlite") {
    // SQLite has a single database writer. Acquire the write transaction
    // before any remote call, including when the offline session is absent.
    // This is local development only, never a fallback for a Neon failure.
    if (process.env.NODE_ENV === "production" ||
        process.env.VSN_DB_TARGET !== "local-sqlite" ||
        !process.env.DATABASE_URL?.startsWith("file:"))
      throw new Error("Local SQLite credential transaction requires explicit local file configuration.");
    if (localTransactionActive)
      throw new Error("Offline token refresh already in progress; reconcile before rerun.");
    localTransactionActive = true;
    let localDb;
    try {
      localDb = await dbFactory();
      return await localDb.$transaction(async (tx) => {
        // Zero matching rows: reserve SQLite's writer without changing data.
        await tx.$executeRaw`UPDATE "Session" SET "id" = "id" WHERE 1 = 0`;
        return operation(tx);
      }, { maxWait: 5000, timeout: 60000 });
    } finally {
      try { if (localDb) await localDb.$disconnect(); }
      finally { localTransactionActive = false; }
    }
  }
  if (target !== "neon") throw new Error("Unsupported offline credential transaction target.");
  const db = await dbFactory();
  try {
    return await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL idle_in_transaction_session_timeout = '120s'`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`;
      const lock = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_NAMESPACE}), hashtext(${shop})) AS held`;
      if (lock[0]?.held !== true) {
        throw new Error("Offline token refresh already in progress; reconcile before rerun.");
      }
      return operation(tx);
    }, { isolationLevel: "ReadCommitted", maxWait: 10000, timeout: 60000 });
  } finally {
    await db.$disconnect();
  }
}

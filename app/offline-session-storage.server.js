import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import { withOfflineCredentialTransaction } from "./offline-credential-transaction.server.js";

// Prototype for the verified SDK boundary only. Never infer authenticated shop
// from an unverified request. Keep all remote refresh/exchange work inside the
// callback and independent probes/afterAuth work outside. Not wired to auth.
export async function withOfflineSessionStorage(shop, operation, options) {
  if (typeof operation !== "function") throw new Error("Invalid offline session operation.");
  return withOfflineCredentialTransaction(shop, async (tx) => {
    const id = "offline_" + shop;
    // The pinned adapter starts an asynchronous table readiness check in
    // its constructor. Construct it only when an awaited load/store is
    // actually needed, after input validation. Otherwise a rejected OAuth
    // callback can roll back before readiness settles.
    let storage;
    const getStorage = () => {
      if (!storage) {
        storage = new PrismaSessionStorage(tx, {
          connectionRetries: 1,
          connectionRetryIntervalMs: 10,
        });
      }
      return storage;
    };
    let active = true;
    let saved = false;
    const ensureActive = () => {
      if (!active) throw new Error("Offline session transaction is closed.");
    };
    const checkIdentity = (session) => {
      if (session?.id !== id || session.shop !== shop || session.isOnline !== false)
        throw new Error("Offline session identity mismatch.");
    };
    const scoped = Object.freeze({
      async loadSession() {
        ensureActive();
        const session = await getStorage().loadSession(id);
        if (session) checkIdentity(session);
        return session;
      },
      async storeSession(session) {
        ensureActive();
        checkIdentity(session);
        if (saved) throw new Error("Only one offline credential write is permitted per transaction.");
        if (typeof session.accessToken !== "string" || !session.accessToken ||
            typeof session.refreshToken !== "string" || !session.refreshToken ||
            !(session.expires instanceof Date) || !Number.isFinite(session.expires.getTime()) ||
            !(session.refreshTokenExpires instanceof Date) || !Number.isFinite(session.refreshTokenExpires.getTime()))
          throw new Error("Complete expiring offline credential pair required.");
        saved = true;
        if (!await getStorage().storeSession(session)) throw new Error("Offline credential persistence failed.");
        return true;
      },
    });
    try {
      return await operation(scoped);
    } finally {
      active = false;
    }
  }, options);
}

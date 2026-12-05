import { withOfflineSessionStorage } from "./offline-session-storage.server.js";

const EXPIRY_MARGIN_MS = 5 * 60 * 1000;

// The shop must already be authenticated by the SDK (or a separately
// authorized release operation). The callback must only perform the one
// offline OAuth operation; never run online exchange or afterAuth in it.
// These functions are integration candidates, not installed SDK hooks.
export async function refreshOfflineSessionIfNeeded(shop, refresh, options) {
  if (typeof refresh !== "function") throw new Error("Offline refresh callback required.");
  return withOfflineSessionStorage(shop, async (storage) => {
    const session = await storage.loadSession();
    if (!session || !session.isExpired(EXPIRY_MARGIN_MS) || !session.refreshToken)
      return session;
    const next = await refresh({ shop, refreshToken: session.refreshToken });
    await storage.storeSession(next);
    return next;
  }, options);
}

export async function exchangeOfflineSession(shop, exchange, options) {
  if (typeof exchange !== "function") throw new Error("Offline exchange callback required.");
  return withOfflineSessionStorage(shop, async (storage) => {
    // Preserve the SDK's explicit exchange decision, but serialize the actual
    // offline exchange and write. No unrelated online or webhook work here.
    const next = await exchange({ shop });
    await storage.storeSession(next);
    return next;
  }, options);
}

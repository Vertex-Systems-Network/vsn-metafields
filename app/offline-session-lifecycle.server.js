import { withOfflineCredentialTransaction } from "./offline-credential-transaction.server.js";

// Shopify's app/scopes_update payload contains a list of scope handles, not
// an arbitrary string. A genuine empty list represents no granted scopes.
export function parseWebhookScopeList(current) {
  if (!Array.isArray(current) ||
      current.some((scope) => typeof scope !== "string" || !/^[a-z][a-z0-9_]*$/.test(scope)) ||
      new Set(current).size !== current.length)
    throw new RangeError("Invalid Shopify webhook scope list.");
  return current.join(",");
}

// Call only after Shopify webhook authentication. No remote calls in this
// transaction. The shared lock protects participating CLI and runtime writers.
export async function deleteAuthenticatedShopData(shop, options) {
  return withOfflineCredentialTransaction(shop, async (db) => {
    await db.privacyRequest.deleteMany({ where: { shop } });
    await db.metafieldJob.deleteMany({ where: { shop } });
    await db.session.deleteMany({ where: { shop } });
  }, options);
}

export async function updateAuthenticatedOfflineScope(shop, session, scope, options) {
  if (session?.shop !== shop || session.id !== "offline_" + shop ||
      session.isOnline !== false || typeof scope !== "string") {
    throw new Error("Offline webhook session identity mismatch.");
  }
  // Defensive boundary for direct callers: only a valid serialized list,
  // including an explicitly empty list, can reach the credential transaction.
  parseWebhookScopeList(scope === "" ? [] : scope.split(","));
  return withOfflineCredentialTransaction(shop, async (db) => {
    // A concurrent uninstall may already have deleted the session. Do not
    // recreate it or update online sessions when processing this event.
    return db.session.updateMany({
      where: { id: session.id, shop, isOnline: false },
      data: { scope },
    });
  }, options);
}

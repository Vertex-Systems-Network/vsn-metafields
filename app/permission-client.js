export const REFERENCE_PERMISSIONS = Object.freeze({
  pageReferences: Object.freeze({
    label: "Pages & articles",
    scope: "read_content",
    purpose: "Find pages and articles to link in reference values.",
    action: "Enable page references",
  }),
  fileReferences: Object.freeze({
    label: "Files & media",
    scope: "read_files",
    purpose: "Find existing images, videos and files in your store.",
    action: "Enable file references",
  }),
});

export async function requestReferencePermission(shopify, feature) {
  const permission = REFERENCE_PERMISSIONS[feature];
  if (!permission) throw new Error("Choose a supported reference permission.");
  if (!shopify?.scopes?.query || !shopify?.scopes?.request)
    throw new Error("Open this app inside Shopify Admin to enable references.");
  const detail = await shopify.scopes.query();
  if (detail.granted?.includes(permission.scope)) return "already-granted";
  if (!detail.optional?.includes(permission.scope))
    throw new Error(
      "The permission update is not available on this app version yet. Ask the store owner to update or reopen the app, then try again.",
    );
  const response = await shopify.scopes.request([permission.scope]);
  if (response?.result === "declined-all") return "declined";
  if (response?.result !== "granted-all")
    throw new Error(
      "Shopify did not confirm permission. Refresh the connection status before retrying.",
    );
  // Shopify's permission modal is not evidence that the installed app now
  // has this scope. Re-query the provider after approval before enabling
  // the picker; bounded retries allow a short authorization propagation lag.
  for (let attempt = 0; attempt < 3; attempt++) {
    const latest = await shopify.scopes.query();
    if (latest?.granted?.includes(permission.scope)) return "granted";
    if (attempt < 2)
      await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(
    "Shopify approved the request but the permission is not active yet. " +
      "Refresh the connection status before using this picker.",
  );
}

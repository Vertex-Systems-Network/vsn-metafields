import { authenticate } from "../shopify.server";
import { deleteAuthenticatedShopData } from "../offline-session-lifecycle.server.js";

export const action = async ({ request }) => {
  const { shop } = await authenticate.webhook(request);
  // Authenticated, shop-scoped cleanup is idempotent even if sessions are already gone.
  await deleteAuthenticatedShopData(shop);
  return new Response();
};

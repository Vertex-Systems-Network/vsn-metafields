import { authenticate } from "../shopify.server";
import { deleteAuthenticatedShopData } from "../offline-session-lifecycle.server.js";

export const action = async ({ request }) => {
  const { shop } = await authenticate.webhook(request);
  // Do not race a participating credential rotation with shop erasure.
  await deleteAuthenticatedShopData(shop);
  return new Response();
};

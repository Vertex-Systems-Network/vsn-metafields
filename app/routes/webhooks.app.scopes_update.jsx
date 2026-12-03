import { authenticate } from "../shopify.server";
import { updateAuthenticatedOfflineScope } from "../offline-session-lifecycle.server.js";

export const action = async ({ request }) => {
  const { shop, payload, session } = await authenticate.webhook(request);
  const current = payload.current;

  if (session) {
    await updateAuthenticatedOfflineScope(shop, session, current.toString());
  }

  return new Response();
};

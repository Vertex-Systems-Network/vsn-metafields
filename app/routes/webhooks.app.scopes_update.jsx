import { authenticate } from "../shopify.server";
import { parseWebhookScopeList, updateAuthenticatedOfflineScope } from "../offline-session-lifecycle.server.js";

export const action = async ({ request }) => {
  const { shop, payload, session } = await authenticate.webhook(request);

  if (session) {
    const scope = parseWebhookScopeList(payload?.current);
    await updateAuthenticatedOfflineScope(shop, session, scope);
  }

  return new Response();
};

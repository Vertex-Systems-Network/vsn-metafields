import { pathToFileURL } from "node:url";
import { readStagingIdentity } from "../../app/staging-identity.server.js";
import { withOfflineCredentialTransaction } from "../../app/offline-credential-transaction.server.js";

// Explicit manual workflow only; never infer the target from stored sessions.
export async function resetStagingSessions(env, { transaction = withOfflineCredentialTransaction } = {}) {
  const identity = readStagingIdentity(env);
  if (!identity) throw new Error("Session reset requires certified staging configuration.");
  const { shop } = identity;
  const result = await transaction(shop, (db) => db.session.deleteMany({ where: { shop } }));
  return { ok: true, shop, deletedSessionCount: result.count, productionShopTouched: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(JSON.stringify(await resetStagingSessions(process.env)));
}

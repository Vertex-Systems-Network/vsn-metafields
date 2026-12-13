import process from "node:process";
import { authenticate } from "../shopify.server";
import { hasActivePlan } from "../active-plan.server";
import { featureDiagnostics } from "../diagnostics.server";
import { featureJson, featureError } from "../feature-request.server";
import { createPrismaClient } from "../db.server";
export const loader = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  const check = new URL(request.url).searchParams.get("check");
  const identity = check === null ? {} : { check };
  let db;
  try {
    if (check !== null && !/^\d{1,16}$/.test(check))
      throw new RangeError("Invalid connection check.");

    const hasPlan = await hasActivePlan(admin);
    db = createPrismaClient();
    // Only reachability and job count are exposed; credentials/session content never leave the server.
    const count = await db.metafieldJob.count({
      where: { shop: session.shop, expiresAt: { gt: new Date() } },
    });
    const diagnostics = await featureDiagnostics(admin, hasPlan, {
      database: "reachable",
      environment:
        process.env.APP_ENV ||
        (process.env.VSN_DB_TARGET === "local-sqlite" ? "local" : "unknown"),
    });
    return featureJson({
      ok: true,
      ...identity,
      diagnostics: { ...diagnostics, importJobCount: count },
    });
  } catch (error) {
    const response = featureError(error);
    return featureJson({ ...(await response.json()), ...identity }, response.status);
  } finally {
    if (db) await db.$disconnect();
  }
};

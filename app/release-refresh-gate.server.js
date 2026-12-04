// Durable replay/cooldown claim committed before OAuth.
export async function claimReleaseRefresh(db, signedAt) {
  if (!(signedAt instanceof Date) || !Number.isFinite(signedAt.getTime()))
    throw new Error("Invalid release refresh timestamp.");
  const result = await db.$queryRaw`
    INSERT INTO "ReleaseRefreshGate" ("id", "lastSignedAt", "lastAcceptedAt")
    VALUES ('staging-offline-refresh-v1', ${signedAt}, CURRENT_TIMESTAMP)
    ON CONFLICT ("id") DO UPDATE
    SET "lastSignedAt" = EXCLUDED."lastSignedAt", "lastAcceptedAt" = CURRENT_TIMESTAMP
    WHERE "ReleaseRefreshGate"."lastSignedAt" < EXCLUDED."lastSignedAt"
      AND "ReleaseRefreshGate"."lastAcceptedAt" <= CURRENT_TIMESTAMP - interval '90 seconds'
    RETURNING "id"
  `;
  return result.length === 1;
}

/** Separate durable replay/cooldown namespace; never consume the staging refresh claim. */
export async function claimProductionReleaseAudit(db, signedAt) {
  if (!(signedAt instanceof Date) || !Number.isFinite(signedAt.getTime()))
    throw new Error("Invalid release audit timestamp.");
  const result = await db.$queryRaw`
    INSERT INTO "ReleaseRefreshGate" ("id", "lastSignedAt", "lastAcceptedAt")
    VALUES ('production-subscription-audit-v1', ${signedAt}, CURRENT_TIMESTAMP)
    ON CONFLICT ("id") DO UPDATE
    SET "lastSignedAt" = EXCLUDED."lastSignedAt", "lastAcceptedAt" = CURRENT_TIMESTAMP
    WHERE "ReleaseRefreshGate"."lastSignedAt" < EXCLUDED."lastSignedAt"
      AND "ReleaseRefreshGate"."lastAcceptedAt" <= CURRENT_TIMESTAMP - interval '90 seconds'
    RETURNING "id"
  `;
  return result.length === 1;
}

/** Separate production mutation claim; longer than the reconciliation admission budget. */
export async function claimProductionReleaseRefresh(db, signedAt) {
  if (!(signedAt instanceof Date) || !Number.isFinite(signedAt.getTime()))
    throw new Error("Invalid release refresh timestamp.");
  const result = await db.$queryRaw`
    INSERT INTO "ReleaseRefreshGate" ("id", "lastSignedAt", "lastAcceptedAt")
    VALUES ('production-offline-refresh-v1', ${signedAt}, CURRENT_TIMESTAMP)
    ON CONFLICT ("id") DO UPDATE
    SET "lastSignedAt" = EXCLUDED."lastSignedAt", "lastAcceptedAt" = CURRENT_TIMESTAMP
    WHERE "ReleaseRefreshGate"."lastSignedAt" < EXCLUDED."lastSignedAt"
      AND "ReleaseRefreshGate"."lastAcceptedAt" <= CURRENT_TIMESTAMP - interval '15 minutes'
    RETURNING "id"
  `;
  return result.length === 1;
}

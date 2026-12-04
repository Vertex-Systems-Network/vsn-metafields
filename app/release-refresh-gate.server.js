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

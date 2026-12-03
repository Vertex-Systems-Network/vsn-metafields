CREATE TABLE "ReleaseRefreshGate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "lastSignedAt" DATETIME NOT NULL,
    "lastAcceptedAt" DATETIME NOT NULL
);

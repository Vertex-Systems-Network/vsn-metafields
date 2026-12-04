CREATE TABLE "ReleaseRefreshGate" (
    "id" TEXT NOT NULL,
    "lastSignedAt" TIMESTAMP(3) NOT NULL,
    "lastAcceptedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReleaseRefreshGate_pkey" PRIMARY KEY ("id")
);

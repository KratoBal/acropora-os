-- A library picture the tag table names and the library answered not_found for (task os-mediatar-eltunt-kepek). Additive.
CREATE TABLE "MediaAssetMissing" (
    "assetId" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "seenCount" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "MediaAssetMissing_pkey" PRIMARY KEY ("assetId")
);

CREATE INDEX "MediaAssetMissing_lastSeenAt_idx" ON "MediaAssetMissing"("lastSeenAt");

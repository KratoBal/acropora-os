-- What the OS knows of one library picture, for ordering a tag search by date or name (card 5fe0bd74). Additive.
CREATE TABLE "MediaAssetFact" (
    "assetId" TEXT NOT NULL,
    "fileName" TEXT,
    "fileNameKey" TEXT,
    "takenAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaAssetFact_pkey" PRIMARY KEY ("assetId")
);

CREATE INDEX "MediaAssetFact_takenAt_idx" ON "MediaAssetFact"("takenAt");

-- Where a library picture was last seen, by album id (task os-mediatar-eltunt-kepek, PR 2). Additive.
CREATE TABLE "MediaAssetAlbumSeen" (
    "assetId" TEXT NOT NULL,
    "albumId" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaAssetAlbumSeen_pkey" PRIMARY KEY ("assetId","albumId")
);

CREATE INDEX "MediaAssetAlbumSeen_albumId_idx" ON "MediaAssetAlbumSeen"("albumId");

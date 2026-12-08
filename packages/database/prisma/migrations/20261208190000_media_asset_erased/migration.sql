-- A picture erased on a person's request: the OS never shows or sends it again (task os-mediatar-eltunt-kepek, PR 3a). Additive.
CREATE TABLE "MediaAssetErased" (
    "assetId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "erasedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaAssetErased_pkey" PRIMARY KEY ("assetId")
);

-- A törzskártya Wallet-képei (kártya 55864e4c; acrobot 65186): egy új, üres tábla, a meglévő adathoz nem nyúl.
-- Üres tábla = nincs kép, a kártya a mai kinézettel megy ki. ROLLBACK: DROP TABLE "LoyaltyCardImage";

-- CreateTable
CREATE TABLE "LoyaltyCardImage" (
    "slot" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "content" BYTEA NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoyaltyCardImage_pkey" PRIMARY KEY ("slot")
);

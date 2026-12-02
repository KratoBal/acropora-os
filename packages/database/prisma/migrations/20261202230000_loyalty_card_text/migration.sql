-- A törzskártya szövegeinek felülírása (kártya e295215d; acrobot 65168): egy új, üres tábla, a meglévő adathoz nem nyúl.
-- Üres tábla = a kódban álló mai szövegek érvényesek. ROLLBACK: DROP TABLE "LoyaltyCardText";

-- CreateTable
CREATE TABLE "LoyaltyCardText" (
    "key" TEXT NOT NULL,
    "hu" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoyaltyCardText_pkey" PRIMARY KEY ("key")
);

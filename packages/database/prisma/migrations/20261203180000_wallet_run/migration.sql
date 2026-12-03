-- A Wallet-frissítések kimenete (task t-20261203-wallet-egeszseg): új, üres tábla, additív. A Google osztály-frissítés és az Apple push-kör
-- írja a kimenetét (név, darabszám, rövid kód; vevőadat nem), a `GET /health/wallet` olvassa. Egy sor ritkán keletkezik (egy mentés, egy
-- indulás), ezért a tábla kicsi marad.
-- ROLLBACK: DROP TABLE "WalletRun";

-- CreateTable
CREATE TABLE "WalletRun" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "outcome" TEXT NOT NULL,
    "code" TEXT,
    "devices" INTEGER,
    "sent" INTEGER,
    "removed" INTEGER,
    "failed" INTEGER,

    CONSTRAINT "WalletRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WalletRun_kind_at_idx" ON "WalletRun"("kind", "at");

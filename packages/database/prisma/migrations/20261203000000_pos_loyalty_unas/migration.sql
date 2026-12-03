-- A bolti pont a UNAS-egyenlegen (c6607f50): eladásonként egy sor (mit olvastunk, mit írtunk), mert a UNAS abszolút értéket ír.
-- Új enum és új tábla, additív. ROLLBACK: DROP TABLE "PosLoyaltyUnasAccrual"; DROP TYPE "PosLoyaltyUnasState";

-- CreateEnum
CREATE TYPE "PosLoyaltyUnasState" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'DIVERGED', 'DRY_RUN');

-- CreateTable
CREATE TABLE "PosLoyaltyUnasAccrual" (
    "id" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "basisGross" DECIMAL(19,4) NOT NULL,
    "percent" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "state" "PosLoyaltyUnasState" NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "unasCustomerId" TEXT,
    "balanceBefore" INTEGER,
    "balanceAfter" INTEGER,
    "balanceRead" INTEGER,
    "approval" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "doneAt" TIMESTAMP(3),
    "reverseBefore" INTEGER,
    "reverseAfter" INTEGER,
    "reverseReason" TEXT,
    "reversedAt" TIMESTAMP(3),

    CONSTRAINT "PosLoyaltyUnasAccrual_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyUnasAccrual_salesOrderId_key" ON "PosLoyaltyUnasAccrual"("salesOrderId");

-- CreateIndex
CREATE INDEX "PosLoyaltyUnasAccrual_state_updatedAt_idx" ON "PosLoyaltyUnasAccrual"("state", "updatedAt");

-- AddForeignKey
ALTER TABLE "PosLoyaltyUnasAccrual" ADD CONSTRAINT "PosLoyaltyUnasAccrual_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


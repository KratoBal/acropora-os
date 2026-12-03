-- A bolti eladás pontjának visszavonása (d21d0594, ac1ef733; acrobot 65293): egy sor egy visszavonás-kérés, tételenként, részlegesen is.
-- Új enumok és új tábla, additív. ROLLBACK: DROP TABLE "PosLoyaltyReversal"; DROP TYPE "PosLoyaltyReversalState"; DROP TYPE "PosLoyaltyReversalMode";

-- CreateEnum
CREATE TYPE "PosLoyaltyReversalMode" AS ENUM ('LOCAL', 'UNAS');

-- CreateEnum
CREATE TYPE "PosLoyaltyReversalState" AS ENUM ('PENDING', 'DONE', 'SKIPPED', 'DIVERGED', 'DRY_RUN');

-- CreateTable
CREATE TABLE "PosLoyaltyReversal" (
    "id" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "mode" "PosLoyaltyReversalMode" NOT NULL,
    "customerId" TEXT NOT NULL,
    "lines" JSONB NOT NULL,
    "points" INTEGER NOT NULL,
    "state" "PosLoyaltyReversalState" NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "medusaCustomerId" TEXT,
    "entryId" TEXT,
    "unasCustomerId" TEXT,
    "balanceBefore" INTEGER,
    "balanceAfter" INTEGER,
    "balanceRead" INTEGER,
    "approval" TEXT,
    "lastError" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "PosLoyaltyReversal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyReversal_requestKey_key" ON "PosLoyaltyReversal"("requestKey");

-- CreateIndex
CREATE INDEX "PosLoyaltyReversal_salesOrderId_idx" ON "PosLoyaltyReversal"("salesOrderId");

-- CreateIndex
CREATE INDEX "PosLoyaltyReversal_state_updatedAt_idx" ON "PosLoyaltyReversal"("state", "updatedAt");

-- AddForeignKey
ALTER TABLE "PosLoyaltyReversal" ADD CONSTRAINT "PosLoyaltyReversal_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


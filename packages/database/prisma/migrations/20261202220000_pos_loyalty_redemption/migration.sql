-- A bolti hűségpont-beváltás (e295215d, 4. szelet): új tábla és enum, és két új, nullázható oszlop a SalesOrder-en (a hűségponttal kiegyenlített
-- rész: pont és forint). Semmi meglévő nem változik; az oszlopok üresek maradnak, amíg a beváltás kapcsolója (POS_LOYALTY_REDEMPTION) ki van kapcsolva.
-- ROLLBACK: ALTER TABLE "SalesOrder" DROP COLUMN "loyaltyRedeemedHuf", DROP COLUMN "loyaltyRedeemedPoints"; DROP TABLE "PosLoyaltyRedemption"; DROP TYPE "PosLoyaltyRedemptionState";
-- CreateEnum
CREATE TYPE "PosLoyaltyRedemptionState" AS ENUM ('DEBITED', 'COMPLETED', 'UNDONE', 'UNDO_PENDING');

-- AlterTable
ALTER TABLE "SalesOrder" ADD COLUMN     "loyaltyRedeemedHuf" DECIMAL(19,4),
ADD COLUMN     "loyaltyRedeemedPoints" INTEGER;

-- CreateTable
CREATE TABLE "PosLoyaltyRedemption" (
    "id" TEXT NOT NULL,
    "redeemKey" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "medusaCustomerId" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "valueHuf" DECIMAL(19,4) NOT NULL,
    "pointValueHuf" INTEGER NOT NULL,
    "state" "PosLoyaltyRedemptionState" NOT NULL,
    "salesOrderId" TEXT,
    "entryId" TEXT,
    "undoEntryId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PosLoyaltyRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyRedemption_redeemKey_key" ON "PosLoyaltyRedemption"("redeemKey");

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyRedemption_salesOrderId_key" ON "PosLoyaltyRedemption"("salesOrderId");

-- CreateIndex
CREATE INDEX "PosLoyaltyRedemption_state_updatedAt_idx" ON "PosLoyaltyRedemption"("state", "updatedAt");

-- AddForeignKey
ALTER TABLE "PosLoyaltyRedemption" ADD CONSTRAINT "PosLoyaltyRedemption_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


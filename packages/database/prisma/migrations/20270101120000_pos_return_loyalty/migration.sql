-- A TILL RETURN OF A SALE PAID WITH POINTS (card 3b24c63d): what of the return goes back in points, and how its credit got on.
-- Additive: an earlier return gave back money only, so its points are 0 and it has no state.
-- ROLLBACK: DROP INDEX "PosReturn_loyaltyState_loyaltyTriedAt_idx"; ALTER TABLE "PosReturn" DROP COLUMN "loyaltyPoints", DROP COLUMN "loyaltyHuf", DROP COLUMN "loyaltyState", DROP COLUMN "loyaltyReason", DROP COLUMN "loyaltyEntryId", DROP COLUMN "loyaltyAttempts", DROP COLUMN "loyaltyTriedAt", DROP COLUMN "loyaltyLastError"; DROP TYPE "PosReturnLoyaltyState";

-- CreateEnum
CREATE TYPE "PosReturnLoyaltyState" AS ENUM ('PENDING', 'DONE', 'DIVERGED', 'RESOLVED');

-- AlterTable
ALTER TABLE "PosReturn" ADD COLUMN     "loyaltyAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "loyaltyEntryId" TEXT,
ADD COLUMN     "loyaltyHuf" DECIMAL(19,4) NOT NULL DEFAULT 0,
ADD COLUMN     "loyaltyLastError" TEXT,
ADD COLUMN     "loyaltyPoints" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "loyaltyReason" TEXT,
ADD COLUMN     "loyaltyState" "PosReturnLoyaltyState",
ADD COLUMN     "loyaltyTriedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "PosReturn_loyaltyState_loyaltyTriedAt_idx" ON "PosReturn"("loyaltyState", "loyaltyTriedAt");

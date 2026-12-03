-- The store redemption from the shared UNAS balance (card e295215d; Balázs 2026-12-02 21:59 UTC: one balance, the UNAS's). Additive:
-- the existing rows are the webshop (Medusa) ledger's and keep their values; a UNAS row has no Medusa customer.
-- Rollback, when no UNAS row was written: ALTER TABLE "PosLoyaltyRedemption" DROP COLUMN "ledger", DROP COLUMN "unasCustomerId",
-- DROP COLUMN "balanceBefore", DROP COLUMN "balanceAfter", DROP COLUMN "balanceRead", DROP COLUMN "approval", DROP COLUMN "reason",
-- ALTER COLUMN "medusaCustomerId" SET NOT NULL; DROP TYPE "PosLoyaltyLedger"; the DIVERGED enum value cannot be dropped, it stays unused.

-- AlterEnum
ALTER TYPE "PosLoyaltyRedemptionState" ADD VALUE 'DIVERGED';

-- CreateEnum
CREATE TYPE "PosLoyaltyLedger" AS ENUM ('MEDUSA', 'UNAS');

-- AlterTable
ALTER TABLE "PosLoyaltyRedemption" ADD COLUMN     "approval" TEXT,
ADD COLUMN     "balanceAfter" DECIMAL(12,2),
ADD COLUMN     "balanceBefore" DECIMAL(12,2),
ADD COLUMN     "balanceRead" DECIMAL(12,2),
ADD COLUMN     "ledger" "PosLoyaltyLedger" NOT NULL DEFAULT 'MEDUSA',
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "unasCustomerId" TEXT,
ALTER COLUMN "medusaCustomerId" DROP NOT NULL;

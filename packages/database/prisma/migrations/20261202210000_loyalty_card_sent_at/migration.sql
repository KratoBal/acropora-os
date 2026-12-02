-- A törzskártya levele kiment (kártya e295215d, 2. szelet, task t-20261202-torzskartya-level): egy nullás oszlop a kérés során.
-- Additív: a meglévő sorok üresek maradnak. ROLLBACK: ALTER TABLE "LoyaltyCardRequest" DROP COLUMN "sentAt";

-- AlterTable
ALTER TABLE "LoyaltyCardRequest" ADD COLUMN     "sentAt" TIMESTAMP(3);


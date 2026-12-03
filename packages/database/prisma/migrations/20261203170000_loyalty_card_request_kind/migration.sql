-- A kártya-levél újraküldésének jelölése (kártya ec749b25): a kérés sora kapja a fajtáját. Egy új, kitöltött oszlop (alap `REQUEST`:
-- minden meglévő sor kérés), additív. A `WALLET_REFRESH` sort csak az újraküldés ír, kifejezett megerősítéssel.
-- ROLLBACK: ALTER TABLE "LoyaltyCardRequest" DROP COLUMN "kind";

-- AlterTable
ALTER TABLE "LoyaltyCardRequest" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'REQUEST';

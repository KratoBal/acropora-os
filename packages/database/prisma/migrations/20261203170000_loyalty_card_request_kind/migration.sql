-- A kártya-levél újraküldésének jelölése (kártya ec749b25): a kérés sora kapja a fajtáját. Egy új, kitöltött oszlop (alap `REQUEST`:
-- minden meglévő sor kérés), additív. A `WALLET_REFRESH` sort csak az újraküldés ír, kifejezett megerősítéssel.
-- Egy vevőnek legfeljebb EGY újraküldés-sor lehet (részleges egyedi index): két egyidejű küldés ugyanazt a vevőt nem foglalhatja le kétszer,
-- tehát a levél sem megy ki kétszer (barracuda, #3194). A hibás, `sentAt` nélküli sort a lejárt foglalás után egy feltételes frissítés veszi át.
-- ROLLBACK: DROP INDEX "LoyaltyCardRequest_wallet_refresh_customer_key"; ALTER TABLE "LoyaltyCardRequest" DROP COLUMN "kind";

-- AlterTable
ALTER TABLE "LoyaltyCardRequest" ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'REQUEST';

-- CreateIndex
CREATE UNIQUE INDEX "LoyaltyCardRequest_wallet_refresh_customer_key" ON "LoyaltyCardRequest"("customerId") WHERE "kind" = 'WALLET_REFRESH';

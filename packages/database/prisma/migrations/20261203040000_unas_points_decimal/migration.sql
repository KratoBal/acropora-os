-- A UNAS-pontegyenleg tizedes (acrobot 65561, kártya 5cb844bf): a UNAS törtpontot is tárol (902.7, 1574.7), 126 élő vevőnél. Egész
-- oszlopban az olvasás ismeretlennek vette, a bolti jóváírás FIELD_FORMAT_INVALID-on állt. Hét oszlop INTEGER -> DECIMAL(12,2), a meglévő
-- egész értékek változatlanok (bővítő típusváltás, adatvesztés nincs).
-- ROLLBACK (csak ha minden érték egész; egy tört érték a visszaállításnál kerekülne):
--   ALTER TABLE "Customer" ALTER COLUMN "unasPointsBalance" SET DATA TYPE INTEGER;
--   ALTER TABLE "PosLoyaltyUnasAccrual" ALTER COLUMN "balanceBefore" SET DATA TYPE INTEGER, ALTER COLUMN "balanceAfter" SET DATA TYPE INTEGER, ALTER COLUMN "balanceRead" SET DATA TYPE INTEGER;
--   ALTER TABLE "PosLoyaltyReversal" ALTER COLUMN "balanceBefore" SET DATA TYPE INTEGER, ALTER COLUMN "balanceAfter" SET DATA TYPE INTEGER, ALTER COLUMN "balanceRead" SET DATA TYPE INTEGER;

-- AlterTable
ALTER TABLE "Customer" ALTER COLUMN "unasPointsBalance" SET DATA TYPE DECIMAL(12,2);

-- AlterTable
ALTER TABLE "PosLoyaltyReversal" ALTER COLUMN "balanceBefore" SET DATA TYPE DECIMAL(12,2),
ALTER COLUMN "balanceAfter" SET DATA TYPE DECIMAL(12,2),
ALTER COLUMN "balanceRead" SET DATA TYPE DECIMAL(12,2);

-- AlterTable
ALTER TABLE "PosLoyaltyUnasAccrual" ALTER COLUMN "balanceBefore" SET DATA TYPE DECIMAL(12,2),
ALTER COLUMN "balanceAfter" SET DATA TYPE DECIMAL(12,2),
ALTER COLUMN "balanceRead" SET DATA TYPE DECIMAL(12,2);

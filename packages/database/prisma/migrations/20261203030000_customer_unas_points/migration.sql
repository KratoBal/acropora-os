-- A vevő UNAS-beli pontegyenlege és az olvasás ideje (kártya 5cb844bf): a vevő-szinkron és az adatlap Frissítés gombja tölti, csak tükör.
-- Két új, üres oszlop, additív. ROLLBACK: ALTER TABLE "Customer" DROP COLUMN "unasPointsBalance", DROP COLUMN "unasPointsReadAt";

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "unasPointsBalance" INTEGER,
ADD COLUMN     "unasPointsReadAt" TIMESTAMP(3);


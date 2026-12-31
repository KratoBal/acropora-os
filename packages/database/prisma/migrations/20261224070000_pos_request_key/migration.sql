-- the till's request key on a sale and on an internal use (card 53db2255): two new nullable columns, no row is rewritten
-- AlterTable
ALTER TABLE "SalesOrder" ADD COLUMN     "posRequestKey" TEXT;

-- AlterTable
ALTER TABLE "PosInternalUse" ADD COLUMN     "requestKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "SalesOrder_posRequestKey_key" ON "SalesOrder"("posRequestKey");

-- CreateIndex
CREATE UNIQUE INDEX "PosInternalUse_requestKey_key" ON "PosInternalUse"("requestKey");

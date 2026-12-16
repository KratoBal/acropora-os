-- stock-take review point 17: the signed effect of a movement line on onHand; NULL on the rows written before (no backfill)
-- AlterTable
ALTER TABLE "StockMovementLine" ADD COLUMN     "signedQuantity" DECIMAL(19,6);

-- WHICH LINES OF A TILL SALE EARNED NO POINTS (card b8cb0c25): they were on sale then; taking the points back asks this, not today's prices.
-- Additive: an earlier row has NULL, and is taken back as before.
-- ROLLBACK: ALTER TABLE "PosLoyaltyAccrual" DROP COLUMN "leftOutLineIds"; ALTER TABLE "PosLoyaltyUnasAccrual" DROP COLUMN "leftOutLineIds";

-- AlterTable
ALTER TABLE "PosLoyaltyAccrual" ADD COLUMN     "leftOutLineIds" JSONB;

-- AlterTable
ALTER TABLE "PosLoyaltyUnasAccrual" ADD COLUMN     "leftOutLineIds" JSONB;

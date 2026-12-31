-- stock-take review point 7: who wrote a line's count, and when
-- AlterTable
ALTER TABLE "InventoryCountLine" ADD COLUMN     "countedAt" TIMESTAMP(3),
ADD COLUMN     "countedById" TEXT;

-- AddForeignKey
ALTER TABLE "InventoryCountLine" ADD CONSTRAINT "InventoryCountLine_countedById_fkey" FOREIGN KEY ("countedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


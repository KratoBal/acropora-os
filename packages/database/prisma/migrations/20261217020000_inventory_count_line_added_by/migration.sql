-- stock-take review point 18: a line added to an open count records who added it, and when
-- AlterTable
ALTER TABLE "InventoryCountLine" ADD COLUMN     "addedAt" TIMESTAMP(3),
ADD COLUMN     "addedById" TEXT;
-- AddForeignKey
ALTER TABLE "InventoryCountLine" ADD CONSTRAINT "InventoryCountLine_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

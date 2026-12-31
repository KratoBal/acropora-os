-- an open stock-take can be discarded without a close (acrobot 75691): stock and movements untouched, who and when recorded
-- AlterEnum
ALTER TYPE "InventoryCountStatus" ADD VALUE 'DISCARDED';
-- AlterTable
ALTER TABLE "InventoryCount" ADD COLUMN     "discardedAt" TIMESTAMP(3),
ADD COLUMN     "discardedById" TEXT;
-- AddForeignKey
ALTER TABLE "InventoryCount" ADD CONSTRAINT "InventoryCount_discardedById_fkey" FOREIGN KEY ("discardedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

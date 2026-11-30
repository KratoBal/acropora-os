-- Maintenance on the phone with Before / During / After photos (card 593d8014; replaced-parts photos for the general maintenance, e8d15fd8).
-- Additive only: a photo phase, the asset a photo shows and the phone's idempotency key on WorksheetDocument; the on-site start and finish on Worksheet. Old rows stay NULL.

-- CreateEnum
CREATE TYPE "WorksheetPhotoPhase" AS ENUM ('BEFORE', 'DURING', 'REPLACED_PARTS', 'AFTER');

-- AlterTable
ALTER TABLE "WorksheetDocument" ADD COLUMN     "assetId" TEXT,
ADD COLUMN     "clientOperationId" TEXT,
ADD COLUMN     "phase" "WorksheetPhotoPhase";

-- AlterTable
ALTER TABLE "Worksheet" ADD COLUMN     "workFinishedAt" TIMESTAMP(3),
ADD COLUMN     "workFinishedById" TEXT,
ADD COLUMN     "workStartedAt" TIMESTAMP(3),
ADD COLUMN     "workStartedById" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "WorksheetDocument_clientOperationId_key" ON "WorksheetDocument"("clientOperationId");

-- CreateIndex
CREATE INDEX "WorksheetDocument_assetId_createdAt_idx" ON "WorksheetDocument"("assetId", "createdAt");

-- AddForeignKey
ALTER TABLE "WorksheetDocument" ADD CONSTRAINT "WorksheetDocument_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Worksheet" ADD CONSTRAINT "Worksheet_workStartedById_fkey" FOREIGN KEY ("workStartedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Worksheet" ADD CONSTRAINT "Worksheet_workFinishedById_fkey" FOREIGN KEY ("workFinishedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Idempotent asset document upload from the phone queue (barracuda 63979, acrobot 63983): the client's operation id, unique.
-- Additive only: existing rows stay NULL; the web upload does not send it.

-- AlterTable
ALTER TABLE "AssetDocument" ADD COLUMN     "clientOperationId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AssetDocument_clientOperationId_key" ON "AssetDocument"("clientOperationId");


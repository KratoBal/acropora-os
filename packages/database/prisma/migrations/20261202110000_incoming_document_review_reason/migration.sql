-- A Javasolt számlák "Nem számla" kupaca és a nyugták (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): két nullás oszlop. A reviewState maga szabad
-- szöveg (OWN_INVOICE is az), az új értékek (NOT_INVOICE, RECEIPT, COPY) nem kérnek más változtatást. Additív: semmi meglévő sor nem változik.
-- ROLLBACK: DROP INDEX "IncomingSupplierDocument_mainDocumentId_idx"; ALTER TABLE "IncomingSupplierDocument" DROP COLUMN "reviewReason", DROP COLUMN "mainDocumentId";

-- AlterTable
ALTER TABLE "IncomingSupplierDocument" ADD COLUMN     "reviewReason" TEXT,
ADD COLUMN     "mainDocumentId" TEXT;

-- CreateIndex
CREATE INDEX "IncomingSupplierDocument_mainDocumentId_idx" ON "IncomingSupplierDocument"("mainDocumentId");

-- ICP RESULT READING, THE SCHEMA (task os-icp-faunamarin, slice 1; Balázs 2026-12-11, OS thread; barracuda's plan review 70482).
-- Nothing writes the ICP tables on main, so they are expected to be empty; the statements below are correct on a non-empty table too:
--   - the report number's uniqueness is WEAKENED (global -> per laboratory), which no existing row can break;
--   - the result's uniqueness gains a column (the sample kind), which no existing row can break;
--   - `value` becomes nullable, and the new CHECK allows exactly one of "has a value" and "not detected", which every existing row
--     (value set, notDetected false by default) satisfies.

-- CreateEnum
CREATE TYPE "IcpSampleKind" AS ENUM ('TANK', 'RO_WATER');

-- CreateEnum
CREATE TYPE "IcpReadStatus" AS ENUM ('READ', 'UNREADABLE', 'CONFLICT', 'SUPERSEDED');

-- DropIndex
DROP INDEX "IcpReport_reportNumber_key";

-- DropIndex
DROP INDEX "IcpResult_reportId_elementCode_key";

-- AlterTable
ALTER TABLE "IcpReport" ADD COLUMN     "documentId" TEXT,
ADD COLUMN     "sampleNumber" TEXT;

-- AlterTable
ALTER TABLE "IcpResult" ADD COLUMN     "notDetected" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sampleKind" "IcpSampleKind" NOT NULL DEFAULT 'TANK',
ALTER COLUMN "value" DROP NOT NULL;

-- CreateTable
CREATE TABLE "IcpDocumentRead" (
    "documentId" TEXT NOT NULL,
    "aquariumId" TEXT NOT NULL,
    "status" "IcpReadStatus" NOT NULL,
    "reasonCode" VARCHAR(40),
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reportId" TEXT,

    CONSTRAINT "IcpDocumentRead_pkey" PRIMARY KEY ("documentId")
);

-- CreateIndex
CREATE INDEX "IcpDocumentRead_aquariumId_idx" ON "IcpDocumentRead"("aquariumId");

-- CreateIndex
CREATE INDEX "IcpDocumentRead_reportId_idx" ON "IcpDocumentRead"("reportId");

-- CreateIndex
CREATE UNIQUE INDEX "IcpReport_documentId_key" ON "IcpReport"("documentId");

-- CreateIndex
CREATE UNIQUE INDEX "IcpReport_laboratoryCode_reportNumber_key" ON "IcpReport"("laboratoryCode", "reportNumber");

-- CreateIndex
CREATE UNIQUE INDEX "IcpResult_reportId_sampleKind_elementCode_key" ON "IcpResult"("reportId", "sampleKind", "elementCode");

-- AddForeignKey
ALTER TABLE "IcpReport" ADD CONSTRAINT "IcpReport_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IcpDocumentRead" ADD CONSTRAINT "IcpDocumentRead_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IcpDocumentRead" ADD CONSTRAINT "IcpDocumentRead_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "IcpReport"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A RESULT IS EITHER A VALUE OR "NOT DETECTED", NEVER NEITHER AND NEVER BOTH (barracuda): no row that is neither a value nor a "n.d.",
-- and no zero standing for a "n.d.".
ALTER TABLE "IcpResult" ADD CONSTRAINT "IcpResult_value_or_not_detected"
  CHECK (("notDetected" AND "value" IS NULL) OR (NOT "notDetected" AND "value" IS NOT NULL));

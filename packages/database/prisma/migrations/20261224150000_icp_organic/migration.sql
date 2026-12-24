-- Oceamo's organic analysis (card d9f9761f): a kind on the report and two tables of its own. Additive.
-- CreateEnum
CREATE TYPE "IcpReportKind" AS ENUM ('INORGANIC', 'ORGANIC');

-- AlterTable
ALTER TABLE "IcpReport" ADD COLUMN     "kind" "IcpReportKind" NOT NULL DEFAULT 'INORGANIC';

-- CreateTable
CREATE TABLE "IcpOrganicResult" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "groupCode" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" DECIMAL(19,8),
    "notDetected" BOOLEAN NOT NULL DEFAULT false,
    "unit" TEXT NOT NULL,
    "ideal" DECIMAL(19,8),
    "idealNotDetected" BOOLEAN NOT NULL DEFAULT false,
    "labRating" "IcpLabRating",

    CONSTRAINT "IcpOrganicResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IcpScreeningHit" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "signal" DECIMAL(19,3) NOT NULL,

    CONSTRAINT "IcpScreeningHit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IcpOrganicResult_reportId_name_key" ON "IcpOrganicResult"("reportId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "IcpScreeningHit_reportId_name_key" ON "IcpScreeningHit"("reportId", "name");

-- AddForeignKey
ALTER TABLE "IcpOrganicResult" ADD CONSTRAINT "IcpOrganicResult_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "IcpReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IcpScreeningHit" ADD CONSTRAINT "IcpScreeningHit_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "IcpReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- as on IcpResult: a value is missing exactly when it was not detected
ALTER TABLE "IcpOrganicResult" ADD CONSTRAINT "IcpOrganicResult_value_or_not_detected" CHECK (("value" IS NULL) = "notDetected");
-- an ideal is an amount or "not detected", never both
ALTER TABLE "IcpOrganicResult" ADD CONSTRAINT "IcpOrganicResult_ideal_or_not_detected" CHECK ("ideal" IS NULL OR NOT "idealNotDetected");

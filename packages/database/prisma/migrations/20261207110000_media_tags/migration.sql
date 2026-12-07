-- MEDIATAR TAGS (task mediatar-ai-cimkezes, slice 1b): the tags of library pictures from closed lists, and the cost of every tagging call.
-- Five new enums and two new tables (additive): no existing table is touched, no data is rewritten. Both tables start empty.
-- CreateEnum
CREATE TYPE "MediaTagKind" AS ENUM ('TAXON', 'EQUIPMENT', 'SCENE', 'QUALITY', 'PERSON');

-- CreateEnum
CREATE TYPE "MediaTagSource" AS ENUM ('AI', 'HUMAN');

-- CreateEnum
CREATE TYPE "MediaTagConfidence" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "MediaTaxonLevel" AS ENUM ('SPECIES', 'GENUS', 'GROUP');

-- CreateEnum
CREATE TYPE "MediaTaggingRunStatus" AS ENUM ('DONE', 'REFUSED', 'FAILED');

-- CreateTable
CREATE TABLE "MediaAssetTag" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "kind" "MediaTagKind" NOT NULL,
    "key" TEXT NOT NULL,
    "level" "MediaTaxonLevel",
    "confidence" "MediaTagConfidence",
    "source" "MediaTagSource" NOT NULL,
    "model" TEXT,
    "promptVersion" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rejectedAt" TIMESTAMP(3),
    "rejectedById" TEXT,

    CONSTRAINT "MediaAssetTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaTaggingRun" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptVersion" TEXT NOT NULL,
    "imageSize" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "status" "MediaTaggingRunStatus" NOT NULL,
    "errorCode" TEXT,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "ms" INTEGER,
    "answerKeys" TEXT[],
    "applied" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaTaggingRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MediaAssetTag_kind_key_idx" ON "MediaAssetTag"("kind", "key");

-- CreateIndex
CREATE INDEX "MediaAssetTag_assetId_idx" ON "MediaAssetTag"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAssetTag_assetId_kind_key_source_key" ON "MediaAssetTag"("assetId", "kind", "key", "source");

-- CreateIndex
CREATE INDEX "MediaTaggingRun_assetId_idx" ON "MediaTaggingRun"("assetId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaTaggingRun_assetId_model_promptVersion_imageSize_detai_key" ON "MediaTaggingRun"("assetId", "model", "promptVersion", "imageSize", "detail");


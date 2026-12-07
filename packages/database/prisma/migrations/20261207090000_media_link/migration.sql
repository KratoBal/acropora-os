-- MEDIATAR, S3 (task os-mediatar-menu): which media library picture belongs to which OS record. The first subject kind is the product.
-- One new enum and one new table (additive): no existing table is touched, no data is rewritten. The table starts empty.
CREATE TYPE "MediaLinkSubjectType" AS ENUM ('PRODUCT');

CREATE TABLE "MediaLink" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "subjectType" "MediaLinkSubjectType" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaLink_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MediaLink_subjectType_subjectId_idx" ON "MediaLink"("subjectType", "subjectId");

CREATE INDEX "MediaLink_assetId_idx" ON "MediaLink"("assetId");

CREATE UNIQUE INDEX "MediaLink_assetId_subjectType_subjectId_key" ON "MediaLink"("assetId", "subjectType", "subjectId");

ALTER TABLE "MediaLink" ADD CONSTRAINT "MediaLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

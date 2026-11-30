-- Az általános karbantartás lépései és a szervizben keletkezett külső munkalap (kártya e8d15fd8, Balázs 2026-11-30 21:27 UTC).
-- Additív: nullable oszlopok és egy új enum-érték, a meglévő sorok nem változnak.

-- A szervizben keletkezett külső munkalap az eszköz belső irata.
ALTER TYPE "AssetDocumentType" ADD VALUE 'SERVICE_WORKSHEET';

-- AlterTable
ALTER TABLE "ServiceJob" ADD COLUMN "removedAt" TIMESTAMP(3),
ADD COLUMN "atServiceAt" TIMESTAMP(3),
ADD COLUMN "reinstalledAt" TIMESTAMP(3),
ADD COLUMN "commissionedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "AssetDocument" ADD COLUMN "serviceJobId" TEXT;

-- CreateIndex
CREATE INDEX "AssetDocument_serviceJobId_idx" ON "AssetDocument"("serviceJobId");

-- AddForeignKey
ALTER TABLE "AssetDocument" ADD CONSTRAINT "AssetDocument_serviceJobId_fkey" FOREIGN KEY ("serviceJobId") REFERENCES "ServiceJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A lépések sorrendje kötött: egy későbbi lépéshez az összes korábbi megvan. Csak az ÁLTALÁNOS fajtájú karbantartási lapon lehet értékük.
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_maintenance_steps_ordered" CHECK (
  ("atServiceAt" IS NULL OR "removedAt" IS NOT NULL)
  AND ("reinstalledAt" IS NULL OR "atServiceAt" IS NOT NULL)
  AND ("commissionedAt" IS NULL OR "reinstalledAt" IS NOT NULL)
);
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_maintenance_steps_only_general" CHECK (
  ("removedAt" IS NULL AND "atServiceAt" IS NULL AND "reinstalledAt" IS NULL AND "commissionedAt" IS NULL)
  OR ("kind" = 'MAINTENANCE' AND "maintenanceKind" = 'GENERAL')
);

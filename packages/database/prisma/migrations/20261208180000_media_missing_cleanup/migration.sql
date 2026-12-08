-- The missing-picture cleanup's marks (task os-mediatar-eltunt-kepek, PR 2b). Additive, nullable.
ALTER TABLE "MediaAssetMissing" ADD COLUMN "cleanedAt" TIMESTAMP(3);

ALTER TABLE "MediaAssetTag" ADD COLUMN "orphanedAt" TIMESTAMP(3);

ALTER TABLE "MediaLink" ADD COLUMN "orphanedAt" TIMESTAMP(3);

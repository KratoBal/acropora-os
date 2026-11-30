-- Az eszköz karbantartási gyakorisága fajtánként, és a karbantartási lap fajtája (kártya c8f4ec0c, Balázs 2026-11-30 21:20 UTC).
-- Additive: a meglévő sorok mind NULL értéket kapnak (egyik fajta sincs bekapcsolva, egyik lapnak sincs fajtája), tehát semmi nem
-- változik addig, amíg valaki be nem kapcsol egy fajtát. A régi serviceIntervalDays / lastServicedAt / nextServiceAt mezők maradnak.

-- CreateEnum
CREATE TYPE "AssetMaintenanceKind" AS ENUM ('PREVENTIVE', 'GENERAL');

-- AlterTable
ALTER TABLE "Asset" ADD COLUMN "preventiveIntervalMonths" INTEGER,
ADD COLUMN "generalIntervalMonths" INTEGER,
ADD COLUMN "preventiveLastDoneAt" TIMESTAMP(3),
ADD COLUMN "generalLastDoneAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ServiceJob" ADD COLUMN "maintenanceKind" "AssetMaintenanceKind";

-- A gyakoriság 1 és 120 közötti egész hónap (vagy NULL = ki van kapcsolva).
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_preventiveIntervalMonths_range" CHECK ("preventiveIntervalMonths" IS NULL OR ("preventiveIntervalMonths" BETWEEN 1 AND 120));
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_generalIntervalMonths_range" CHECK ("generalIntervalMonths" IS NULL OR ("generalIntervalMonths" BETWEEN 1 AND 120));

-- A lap fajtája csak karbantartási lapon lehet.
ALTER TABLE "ServiceJob" ADD CONSTRAINT "ServiceJob_maintenanceKind_only_maintenance" CHECK ("maintenanceKind" IS NULL OR "kind" = 'MAINTENANCE');

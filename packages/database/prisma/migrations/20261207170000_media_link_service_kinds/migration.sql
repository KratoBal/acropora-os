-- MEDIATAR LINKS TO SERVICE RECORDS (task os-mediatar-szerviz-foto): the two new kinds a library picture can be attached to, a service ticket and a worksheet.
-- Additive: two enum values; the table does not change. (A new enum value cannot be used in the transaction that adds it: this migration only adds them.)
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "MediaLinkSubjectType" ADD VALUE 'SERVICE_JOB';
ALTER TYPE "MediaLinkSubjectType" ADD VALUE 'WORKSHEET';

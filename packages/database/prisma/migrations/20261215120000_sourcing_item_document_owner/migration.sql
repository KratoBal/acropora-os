-- A SOURCING REQUEST'S ITEM AS A DOCUMENT OWNER (task beszerzes-kep): the photos of what the customer asked for.
--
-- Only the enum value is added here; 20261215120100 uses it (an enum value added in a transaction cannot be used in the same one).
--
-- Additive. Back: none needed (enum values cannot be dropped in Postgres; unused, it is harmless).

ALTER TYPE "DocumentOwnerType" ADD VALUE IF NOT EXISTS 'SOURCING_REQUEST_ITEM';

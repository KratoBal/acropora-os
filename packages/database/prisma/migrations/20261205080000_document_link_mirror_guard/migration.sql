-- A MIRRORED DOCUMENT HAS ONE OWNER: ITS ORIGINAL ROW'S (task t-20261204-dokumodell-tar, step 2, slice 1; barracuda 66271,
-- 66289; acrobot 66288).
--
-- A "Document" that copies a "ServiceJobDocument", "WorksheetDocument" or "AssetDocument" row does not hold its bytes: they stay
-- on the original row, inline or on the volume, and every delete path of the three tables removes the stored file after the row
-- (measured on cd1ea0da: service-job-delete.repository.ts and worksheet-delete.repository.ts collect the keys, the caller deletes
-- the files). A link to another owner would therefore outlive the file and point at nothing. So the mirror delete trigger keeps
-- removing the document with every link, and this guard makes sure no other link can exist: on a mirrored document the database
-- accepts exactly the link the mirror trigger writes, the original row's owner type AND owner. An insert or an update that names
-- anything else is refused.
--
-- What passes: the mirror trigger's own insert, and its update that follows an original row moving to another owner (the guard
-- reads the original row AFTER its update, so the new owner is the one it compares with). Documents that are not mirrors (step
-- 2's own documents) are not touched and may have any number of links.
--
-- "Is a mirror" means: the id stands in one of the three original tables. A step-2 document created with the same id as an
-- original row would be taken for a mirror; with generated cuids that does not happen, and if it ever did, the refusal names it.
--
-- Additive. Back: DROP TRIGGER "DocumentLink_mirror_guard" ON "DocumentLink"; DROP FUNCTION "document_link_mirror_guard"().

CREATE OR REPLACE FUNCTION "document_link_mirror_guard"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_owner_type "DocumentOwnerType";
  v_owner_id text;
BEGIN
  SELECT 'SERVICE_JOB', "serviceJobId" INTO v_owner_type, v_owner_id
  FROM "ServiceJobDocument" WHERE "id" = NEW."documentId";
  IF NOT FOUND THEN
    SELECT 'WORKSHEET', "worksheetId" INTO v_owner_type, v_owner_id
    FROM "WorksheetDocument" WHERE "id" = NEW."documentId";
  END IF;
  IF NOT FOUND THEN
    SELECT 'ASSET', "assetId" INTO v_owner_type, v_owner_id
    FROM "AssetDocument" WHERE "id" = NEW."documentId";
  END IF;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NEW."ownerType" <> v_owner_type OR NEW."ownerId" <> v_owner_id THEN
    RAISE EXCEPTION 'document % is a mirror of a % row (owner %): its bytes live and are deleted with that row, so it cannot be linked to %/%',
      NEW."documentId", v_owner_type, v_owner_id, NEW."ownerType", NEW."ownerId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "DocumentLink_mirror_guard"
BEFORE INSERT OR UPDATE ON "DocumentLink"
FOR EACH ROW EXECUTE FUNCTION "document_link_mirror_guard"();

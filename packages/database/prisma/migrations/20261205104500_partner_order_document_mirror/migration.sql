-- THE PARTNER ORDER'S DOCUMENTS IN THE SHARED STORE (task t-20261204-dokumodell-tar, step 2, the order slice; acrobot 66325: option
-- A). "PartnerOrderDocument" is mirrored the same way as the three original tables: the same id, a trigger keeps the copy, the
-- order page and the billing chain read the original table and behave exactly as before. Replacing the table is a later decision.
--
-- What is different about this table:
--   * it keeps NO HASH and NO CAPTION. The copy's hash is computed from the row's bytes ("content"; every writer today stores
--     them inline). A row without bytes in the table would get a NULL hash rather than block the order's own write, so
--     "Document"."sha256" becomes nullable, and a CHECK keeps it required on the store's own documents.
--   * its type is "step" (INQUIRY ... OTHER). Each value gets a line in "document_kind_for_type" (all files that come into the
--     order, INCOMING; OTHER stays OTHER) and in "document_retention_class_for": the classes murena's inventory proposes for
--     the order steps are dated (CLAIM_5Y, ACCOUNTING_8Y), and the function hands out no dated class before the owner decides,
--     so those are a decided NULL ("keep"); OTHER lives with the order (HOST_LIFETIME), as in the inventory.
--   * the order is ON DELETE RESTRICT for its documents, so no cascade reaches this table: a row goes only by its own delete,
--     which the trigger mirrors.
--
-- The four functions are replaced whole, from their newest bodies (kind: 20261204230000; retention: 20261205103000;
-- mirrored: 20261205100000; link guard: 20261205080000), each with the new table added. The specs that read the newest
-- definitions check every step value has its lines.
--
-- Back: DROP TRIGGER "PartnerOrderDocument_document_mirror"; DROP FUNCTION "partner_order_document_mirror"(); restore the four
-- functions from the migrations named above; DELETE the ORDER documents ("mirrored" and linked to ORDER); restore NOT NULL on
-- "sha256" after that, and DROP CONSTRAINT "Document_own_has_hash".

LOCK TABLE "PartnerOrderDocument" IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE "Document" ALTER COLUMN "sha256" DROP NOT NULL;
ALTER TABLE "Document" ADD CONSTRAINT "Document_own_has_hash" CHECK ("mirrored" OR "sha256" IS NOT NULL);

CREATE OR REPLACE FUNCTION "document_kind_for_type"(p_type text)
RETURNS "DocumentKind"
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT (CASE p_type
    WHEN 'PHOTO' THEN 'PHOTO'
    WHEN 'GENERATED_SHEET' THEN 'GENERATED_SHEET'
    WHEN 'SIGNED_SHEET' THEN 'GENERATED_SHEET'
    WHEN 'INVOICE' THEN 'INCOMING'
    WHEN 'WARRANTY' THEN 'INCOMING'
    WHEN 'MANUAL' THEN 'INCOMING'
    WHEN 'SERVICE_WORKSHEET' THEN 'INCOMING'
    WHEN 'INQUIRY' THEN 'INCOMING'
    WHEN 'QUOTE' THEN 'INCOMING'
    WHEN 'SIGNED_ORDER_FORM' THEN 'INCOMING'
    WHEN 'COMPLETION' THEN 'INCOMING'
    WHEN 'SIGNED_COMPLETION' THEN 'INCOMING'
    WHEN 'OTHER' THEN 'OTHER'
    ELSE 'OTHER'
  END)::"DocumentKind"
$$;

CREATE OR REPLACE FUNCTION "document_retention_class_for"(p_owner_type text, p_role text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_owner_type || ':' || p_role
    WHEN 'ASSET:INVOICE' THEN 'PERMANENT'
    WHEN 'ASSET:WARRANTY' THEN 'HOST_LIFETIME'
    WHEN 'ASSET:MANUAL' THEN 'HOST_LIFETIME'
    WHEN 'ASSET:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'ASSET:PHOTO' THEN 'HOST_LIFETIME'
    WHEN 'ASSET:SERVICE_WORKSHEET' THEN 'HOST_LIFETIME'
    WHEN 'WORKSHEET:PHOTO' THEN 'HOST_LIFETIME'
    WHEN 'WORKSHEET:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'WORKSHEET:GENERATED_SHEET' THEN 'HOST_LIFETIME'
    WHEN 'WORKSHEET:SIGNED_SHEET' THEN NULL
    WHEN 'SERVICE_JOB:PHOTO' THEN 'HOST_LIFETIME'
    WHEN 'SERVICE_JOB:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:ICP_RESULT' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:LOG' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:PHOTO' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'ORDER:INQUIRY' THEN NULL
    WHEN 'ORDER:QUOTE' THEN NULL
    WHEN 'ORDER:SIGNED_ORDER_FORM' THEN NULL
    WHEN 'ORDER:COMPLETION' THEN NULL
    WHEN 'ORDER:SIGNED_COMPLETION' THEN NULL
    WHEN 'ORDER:INVOICE' THEN NULL
    WHEN 'ORDER:OTHER' THEN 'HOST_LIFETIME'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION "document_set_mirrored"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW."mirrored" := OLD."mirrored";
    RETURN NEW;
  END IF;
  NEW."mirrored" := EXISTS (SELECT 1 FROM "ServiceJobDocument" WHERE "id" = NEW."id")
    OR EXISTS (SELECT 1 FROM "WorksheetDocument" WHERE "id" = NEW."id")
    OR EXISTS (SELECT 1 FROM "AssetDocument" WHERE "id" = NEW."id")
    OR EXISTS (SELECT 1 FROM "PartnerOrderDocument" WHERE "id" = NEW."id");
  RETURN NEW;
END
$$;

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
    SELECT 'ORDER', "orderId" INTO v_owner_type, v_owner_id
    FROM "PartnerOrderDocument" WHERE "id" = NEW."documentId";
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

-- THE MIRROR TRIGGER. The hash is the bytes' SHA-256 when the row holds them; the caption is NULL (the table has none).
CREATE OR REPLACE FUNCTION "partner_order_document_mirror"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "Document" WHERE "id" = OLD."id";
    RETURN OLD;
  END IF;
  PERFORM "document_mirror_write"(TG_OP = 'INSERT', NEW."id", 'ORDER', NEW."orderId", NEW."step"::text,
    NEW."fileName", NEW."contentType", NEW."sizeBytes",
    CASE WHEN NEW."content" IS NULL THEN NULL ELSE encode(sha256(NEW."content"), 'hex') END,
    NEW."storageKey", NULL, NEW."createdAt", NEW."uploadedById");
  RETURN NEW;
END
$$;

-- THE COPY of the rows already there, through the same writer, so the kind and the class come out exactly as for a new row.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN SELECT * FROM "PartnerOrderDocument" ORDER BY "createdAt", "id" LOOP
    PERFORM "document_mirror_write"(true, r."id", 'ORDER', r."orderId", r."step"::text, r."fileName", r."contentType",
      r."sizeBytes", CASE WHEN r."content" IS NULL THEN NULL ELSE encode(sha256(r."content"), 'hex') END,
      r."storageKey", NULL, r."createdAt", r."uploadedById");
  END LOOP;
END
$$;

CREATE TRIGGER "PartnerOrderDocument_document_mirror"
AFTER INSERT OR UPDATE OR DELETE ON "PartnerOrderDocument"
FOR EACH ROW EXECUTE FUNCTION "partner_order_document_mirror"();

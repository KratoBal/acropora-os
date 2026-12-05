-- THE RETENTION CLASS AND THE HOLD, STEP 3 OF THE DOCUMENT PLAN (task t-20261204-dokumodell-leltar; the classes and their sources:
-- docs/DOKUMENTUM-LELTAR-MEGORZESI-OSZTALYOK.md, sections 2 to 4; the instruction: acrobot 2026-12-05 08:00:24, "only where there is
-- no open question: PERMANENT and HOST_LIFETIME, every other row stays NULL").
--
-- What this migration does, and what it does NOT:
--   * fixes the vocabulary of "Document"."retentionClass" as a CHECK: PERMANENT, HOST_LIFETIME, ACCOUNTING_8Y, CLAIM_5Y, TRANSIENT.
--     A column of the type VARCHAR(64) stays (the step 1 shape), so a later class is one migration, not a type change.
--   * adds "retentionUntil" (when a DATED class expires), and the hold: "retentionHoldAt", "retentionHoldReason", "retentionHoldById".
--   * fills PERMANENT and HOST_LIFETIME, by the link's owner type and role (the original type), on the rows that exist and, through
--     "document_mirror_write", on every row the three mirror triggers write from now on.
--   * does NOT fill a dated class, and does NOT fill "retentionUntil": ACCOUNTING_8Y, CLAIM_5Y and TRANSIENT wait for the owner's
--     decisions, and a row whose class is not decided stays NULL, which every reader treats as "keep".
--   * removes nothing. No cleanup exists in this migration or in this change that deletes a row or a file.
--
-- Additive. Back: restore the previous "document_mirror_write" (migration 20261204230000), DROP FUNCTION "document_retention_class_for",
-- DROP the three CHECKs, DROP COLUMN the four new columns. The class values that were written go with the columns.

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "retentionHoldAt" TIMESTAMP(3),
ADD COLUMN     "retentionHoldById" TEXT,
ADD COLUMN     "retentionHoldReason" VARCHAR(300),
ADD COLUMN     "retentionUntil" TIMESTAMP(3);

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_retentionHoldById_fkey" FOREIGN KEY ("retentionHoldById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- THE VOCABULARY. `retentionClass IN (...)` is NULL for a NULL class, and a CHECK lets NULL through: that is wanted here (not decided
-- means keep), but NOT in the next constraint.
ALTER TABLE "Document" ADD CONSTRAINT "Document_retentionClass_known"
  CHECK ("retentionClass" IS NULL OR "retentionClass" IN ('PERMANENT', 'HOST_LIFETIME', 'ACCOUNTING_8Y', 'CLAIM_5Y', 'TRANSIENT'));

-- A DATE ONLY ON A DATED CLASS. COALESCE, because a date on a row with NO class would otherwise pass: `NULL IN (...)` is NULL, and
-- a CHECK accepts NULL. A class that never expires (PERMANENT, HOST_LIFETIME) must not carry an expiry either, or a reader that
-- looks at the date first could remove it.
ALTER TABLE "Document" ADD CONSTRAINT "Document_retentionUntil_dated_class"
  CHECK ("retentionUntil" IS NULL OR COALESCE("retentionClass" IN ('ACCOUNTING_8Y', 'CLAIM_5Y', 'TRANSIENT'), false));

-- A HOLD HAS A REASON, AND A REASON IS A HOLD: both set or both empty, so a hold nobody can explain cannot block a cleanup for good
-- and a note that looks like a hold cannot sit on a row that is not held.
ALTER TABLE "Document" ADD CONSTRAINT "Document_retentionHold_complete"
  CHECK (("retentionHoldAt" IS NULL) = ("retentionHoldReason" IS NULL));

-- THE CLASS OF AN ORIGINAL TYPE. The key is '<DocumentOwnerType>:<role>', the role being the original type that the mirror writes into
-- "DocumentLink"."role". EVERY value of the three type enums has a line: a value with no line would be NULL (keep) silently, so
-- `document-retention.spec.ts` fails the build when one is missing here. A line that says NULL is a DECISION ("the owner has not
-- decided"), and the spec tells it from a missing line.
--
-- WORKSHEET:SIGNED_SHEET is NULL on purpose: the inventory proposes ACCOUNTING_8Y for it, but that rests on the bookkeeper's reading
-- of "indirectly supporting document" (inventory, section 7, question 1), which is open. The generated sheet and the photos are
-- HOST_LIFETIME, a class with no timer: it cannot remove anything, and it can be tightened later.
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
    ELSE NULL
  END
$$;

-- NO WRITE TO THE THREE TABLES BETWEEN THE FUNCTION AND THE FILL: the mirror triggers call "document_mirror_write", which this
-- migration replaces below. The lock (it lets readers through) is held until the migration commits, so a row written meanwhile
-- cannot get the old function's NULL class and then be missed by the fill.
LOCK TABLE "ServiceJobDocument", "WorksheetDocument", "AssetDocument" IN SHARE ROW EXCLUSIVE MODE;

-- THE MIRROR WRITER, REPLACED (the body of 20261204230000_document_shared_store with the class added; the signature is the same, so
-- the three triggers keep calling it):
--   * an insert writes the class of the new row;
--   * an update leaves the class alone, EXCEPT when the role (the original type) changed and the class still is the one the OLD role
--     gave: then the class follows the new role. A class that somebody set by hand (it differs from what the old role gives) is kept;
--   * a missing copy that is written again gets its class like an insert.
CREATE OR REPLACE FUNCTION "document_mirror_write"(
  p_insert boolean,
  p_id text,
  p_owner_type "DocumentOwnerType",
  p_owner_id text,
  p_type text,
  p_file_name text,
  p_content_type text,
  p_size_bytes integer,
  p_sha256 varchar,
  p_storage_key text,
  p_caption varchar,
  p_created_at timestamp(3),
  p_created_by_id text
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_role text;
BEGIN
  IF NOT p_insert THEN
    SELECT "role" INTO v_old_role
    FROM "DocumentLink"
    WHERE "documentId" = p_id AND "ownerType" = p_owner_type;
    UPDATE "Document"
    SET "kind" = "document_kind_for_type"(p_type), "fileName" = p_file_name, "contentType" = p_content_type,
        "sizeBytes" = p_size_bytes, "sha256" = p_sha256, "storageKey" = p_storage_key, "caption" = p_caption,
        "createdAt" = p_created_at, "createdById" = p_created_by_id,
        "retentionClass" = CASE
          WHEN v_old_role IS DISTINCT FROM p_type
            AND "retentionClass" IS NOT DISTINCT FROM "document_retention_class_for"(p_owner_type::text, v_old_role)
          THEN "document_retention_class_for"(p_owner_type::text, p_type)
          ELSE "retentionClass"
        END
    WHERE "id" = p_id;
    IF FOUND THEN
      UPDATE "DocumentLink"
      SET "ownerId" = p_owner_id, "role" = p_type
      WHERE "documentId" = p_id AND "ownerType" = p_owner_type;
      IF NOT FOUND THEN
        INSERT INTO "DocumentLink" ("documentId", "ownerType", "ownerId", "role", "createdAt")
        VALUES (p_id, p_owner_type, p_owner_id, p_type, p_created_at);
      END IF;
      RETURN;
    END IF;
  END IF;
  INSERT INTO "Document" ("id", "kind", "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt",
                          "createdById", "retentionClass")
  VALUES (p_id, "document_kind_for_type"(p_type), p_file_name, p_content_type, p_size_bytes, p_sha256, p_storage_key, p_caption,
          p_created_at, p_created_by_id, "document_retention_class_for"(p_owner_type::text, p_type));
  INSERT INTO "DocumentLink" ("documentId", "ownerType", "ownerId", "role", "createdAt")
  VALUES (p_id, p_owner_type, p_owner_id, p_type, p_created_at);
END
$$;

-- THE FILL OF THE ROWS THAT EXIST. Only a document with EXACTLY ONE link (every mirrored row has one today; a later owner can add
-- more, and then no single link speaks for the document), only where the class is still empty, and only where the function gives a
-- class: a NULL answer leaves the row as it is.
UPDATE "Document" d
SET "retentionClass" = "document_retention_class_for"(l."ownerType"::text, l."role")
FROM "DocumentLink" l
WHERE l."documentId" = d."id"
  AND d."retentionClass" IS NULL
  AND "document_retention_class_for"(l."ownerType"::text, l."role") IS NOT NULL
  AND (SELECT count(*) FROM "DocumentLink" x WHERE x."documentId" = d."id") = 1;

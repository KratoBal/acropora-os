-- THE SHARED DOCUMENT STORE, STEP 1 (task t-20261204-dokumodell-tar; plan: docs/DOKUMENTUM-MODELL-JAVASLAT-2026-09-18.md in the
-- marveen repo, sections 4 and 5; Balazs 2026-12-04 22:09:36 UTC, Eldontendo thread, msg 1578533763049193649).
--
-- One "Document" row per stored file and one "DocumentLink" per owner. The rows of the three original tables
-- ("ServiceJobDocument", "WorksheetDocument", "AssetDocument") are copied over with the SAME id, and a trigger on each original
-- table keeps the copy in step from then on (insert, update, delete; the owner's ON DELETE CASCADE fires it too). The original
-- tables stay the read path until every caller has moved; nothing reads the new tables yet.
--
-- METADATA ONLY: "content" and "thumbnail" are not copied, so the run time follows the row count, not the bytes in the store.
--
-- Additive. Back: DROP TRIGGER the three "..._document_mirror" triggers, DROP FUNCTION the four functions below, DROP TABLE
-- "DocumentLink", "Document", DROP TYPE "DocumentOwnerType", "DocumentKind".

-- CreateEnum
CREATE TYPE "DocumentKind" AS ENUM ('PHOTO', 'GENERATED_SHEET', 'INCOMING', 'OTHER');

-- CreateEnum
CREATE TYPE "DocumentOwnerType" AS ENUM ('SERVICE_JOB', 'WORKSHEET', 'ASSET');

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" VARCHAR(64) NOT NULL,
    "storageKey" TEXT,
    "caption" VARCHAR(500),
    "retentionClass" VARCHAR(64),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentLink" (
    "documentId" TEXT NOT NULL,
    "ownerType" "DocumentOwnerType" NOT NULL,
    "ownerId" TEXT NOT NULL,
    "role" VARCHAR(40) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentLink_pkey" PRIMARY KEY ("documentId","ownerType","ownerId")
);

-- CreateIndex
CREATE INDEX "Document_sha256_idx" ON "Document"("sha256");

-- CreateIndex
CREATE INDEX "DocumentLink_ownerType_ownerId_createdAt_idx" ON "DocumentLink"("ownerType", "ownerId", "createdAt");

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentLink" ADD CONSTRAINT "DocumentLink_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- NO WRITE TO THE THREE TABLES BETWEEN THE COPY AND THE TRIGGERS: a row inserted after the copy's snapshot and before its table's
-- trigger exists would never be mirrored. The lock (it lets readers through) is held until the migration commits.
LOCK TABLE "ServiceJobDocument", "WorksheetDocument", "AssetDocument" IN SHARE ROW EXCLUSIVE MODE;

-- THE COARSE KIND OF AN ORIGINAL TYPE (plan section 4). An unknown value becomes OTHER rather than failing the upload that wrote
-- it; `document-kind-mapping.test.ts` fails the build when a value of the three type enums is missing here.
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
    WHEN 'OTHER' THEN 'OTHER'
    ELSE 'OTHER'
  END)::"DocumentKind"
$$;

-- THE COPY. Same id, so a later check pairs the two rows without a mapping table; a clash between the three tables' ids would
-- fail the primary key here, loudly.
INSERT INTO "Document" ("id", "kind", "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "createdById")
SELECT "id", "document_kind_for_type"("type"::text), "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "uploadedById"
FROM "ServiceJobDocument";
INSERT INTO "Document" ("id", "kind", "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "createdById")
SELECT "id", "document_kind_for_type"("type"::text), "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "uploadedById"
FROM "WorksheetDocument";
INSERT INTO "Document" ("id", "kind", "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "createdById")
SELECT "id", "document_kind_for_type"("type"::text), "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "uploadedById"
FROM "AssetDocument";

INSERT INTO "DocumentLink" ("documentId", "ownerType", "ownerId", "role", "createdAt")
SELECT "id", 'SERVICE_JOB', "serviceJobId", "type"::text, "createdAt" FROM "ServiceJobDocument";
INSERT INTO "DocumentLink" ("documentId", "ownerType", "ownerId", "role", "createdAt")
SELECT "id", 'WORKSHEET', "worksheetId", "type"::text, "createdAt" FROM "WorksheetDocument";
INSERT INTO "DocumentLink" ("documentId", "ownerType", "ownerId", "role", "createdAt")
SELECT "id", 'ASSET', "assetId", "type"::text, "createdAt" FROM "AssetDocument";

-- ONE WRITER FOR ALL THREE TRIGGERS. An insert writes both rows (a clash fails the original insert: no silent overwrite of another
-- table's copy). An update rewrites the copy and only THIS owner type's link, so a link added later for another owner (step 2)
-- survives; a missing copy is written again rather than skipped (the mirror check reports how that could have happened).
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
BEGIN
  IF NOT p_insert THEN
    UPDATE "Document"
    SET "kind" = "document_kind_for_type"(p_type), "fileName" = p_file_name, "contentType" = p_content_type,
        "sizeBytes" = p_size_bytes, "sha256" = p_sha256, "storageKey" = p_storage_key, "caption" = p_caption,
        "createdAt" = p_created_at, "createdById" = p_created_by_id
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
  INSERT INTO "Document" ("id", "kind", "fileName", "contentType", "sizeBytes", "sha256", "storageKey", "caption", "createdAt", "createdById")
  VALUES (p_id, "document_kind_for_type"(p_type), p_file_name, p_content_type, p_size_bytes, p_sha256, p_storage_key, p_caption,
          p_created_at, p_created_by_id);
  INSERT INTO "DocumentLink" ("documentId", "ownerType", "ownerId", "role", "createdAt")
  VALUES (p_id, p_owner_type, p_owner_id, p_type, p_created_at);
END
$$;

-- THE THREE TRIGGERS. A delete removes the copy, and its links go with it (FK cascade): the file lives on the original row.
CREATE OR REPLACE FUNCTION "service_job_document_mirror"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "Document" WHERE "id" = OLD."id";
    RETURN OLD;
  END IF;
  PERFORM "document_mirror_write"(TG_OP = 'INSERT', NEW."id", 'SERVICE_JOB', NEW."serviceJobId", NEW."type"::text,
    NEW."fileName", NEW."contentType", NEW."sizeBytes", NEW."sha256", NEW."storageKey", NEW."caption", NEW."createdAt",
    NEW."uploadedById");
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "worksheet_document_mirror"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "Document" WHERE "id" = OLD."id";
    RETURN OLD;
  END IF;
  PERFORM "document_mirror_write"(TG_OP = 'INSERT', NEW."id", 'WORKSHEET', NEW."worksheetId", NEW."type"::text,
    NEW."fileName", NEW."contentType", NEW."sizeBytes", NEW."sha256", NEW."storageKey", NEW."caption", NEW."createdAt",
    NEW."uploadedById");
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "asset_document_mirror"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "Document" WHERE "id" = OLD."id";
    RETURN OLD;
  END IF;
  PERFORM "document_mirror_write"(TG_OP = 'INSERT', NEW."id", 'ASSET', NEW."assetId", NEW."type"::text,
    NEW."fileName", NEW."contentType", NEW."sizeBytes", NEW."sha256", NEW."storageKey", NEW."caption", NEW."createdAt",
    NEW."uploadedById");
  RETURN NEW;
END
$$;

CREATE TRIGGER "ServiceJobDocument_document_mirror"
AFTER INSERT OR UPDATE OR DELETE ON "ServiceJobDocument"
FOR EACH ROW EXECUTE FUNCTION "service_job_document_mirror"();

CREATE TRIGGER "WorksheetDocument_document_mirror"
AFTER INSERT OR UPDATE OR DELETE ON "WorksheetDocument"
FOR EACH ROW EXECUTE FUNCTION "worksheet_document_mirror"();

CREATE TRIGGER "AssetDocument_document_mirror"
AFTER INSERT OR UPDATE OR DELETE ON "AssetDocument"
FOR EACH ROW EXECUTE FUNCTION "asset_document_mirror"();

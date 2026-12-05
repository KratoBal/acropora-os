-- THE STORE'S OWN DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the shared layer; plan: docs/DOKUMENTUM-MODELL-JAVASLAT-2026-09-18.md
-- in the marveen repo, section 5, step 2).
--
-- Until now every "Document" row was a mirror of an original table's row and held no bytes. From here a document can also be the
-- store's OWN: it belongs to an aquarium, a partner or a supplier (any number of them), and its bytes live with it,
-- inline in "content" or on the volume under the "document" owner.
--
-- "mirrored" tells the two apart, and the DATABASE sets it: a BEFORE INSERT trigger looks the id up in the three original tables.
-- The mirror trigger inserts the copy after the original row, so a mirror is found; an own document's id is a fresh one, so it
-- is not. The application never writes the column (a value it sends is overwritten), so an own document cannot pass for a mirror
-- or the other way round, and the quota, which counts only own rows, cannot be fooled by it. An update cannot change it either.
--
-- The new owner types are only added here; murena's partner and supplier migrations use PARTNER and SUPPLIER later (an enum
-- value added in a transaction cannot be used in the same one).
--
-- Additive. Back: DROP TRIGGER "Document_set_mirrored" ON "Document"; DROP FUNCTION "document_set_mirrored"(); ALTER TABLE
-- "Document" DROP CONSTRAINT "Document_own_has_bytes", DROP COLUMN "content", DROP COLUMN "thumbnail", DROP COLUMN "mirrored".
-- (Enum values cannot be dropped in Postgres; unused, they are harmless.)

ALTER TYPE "DocumentOwnerType" ADD VALUE IF NOT EXISTS 'AQUARIUM';
ALTER TYPE "DocumentOwnerType" ADD VALUE IF NOT EXISTS 'ORDER';
ALTER TYPE "DocumentOwnerType" ADD VALUE IF NOT EXISTS 'PARTNER';
ALTER TYPE "DocumentOwnerType" ADD VALUE IF NOT EXISTS 'SUPPLIER';

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "content" BYTEA,
ADD COLUMN     "mirrored" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "thumbnail" BYTEA;

-- CreateIndex
CREATE INDEX "Document_mirrored_idx" ON "Document"("mirrored");

-- Every row so far is a mirror (only the mirror triggers have written the table).
UPDATE "Document" SET "mirrored" = true;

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
    OR EXISTS (SELECT 1 FROM "AssetDocument" WHERE "id" = NEW."id");
  RETURN NEW;
END
$$;

CREATE TRIGGER "Document_set_mirrored"
BEFORE INSERT OR UPDATE ON "Document"
FOR EACH ROW EXECUTE FUNCTION "document_set_mirrored"();

-- AN OWN DOCUMENT HAS ITS BYTES IN EXACTLY ONE PLACE, inline or on the volume (barracuda 66312): the same rule as on the
-- original tables. A mirror has none here by design.
ALTER TABLE "Document" ADD CONSTRAINT "Document_own_has_bytes"
  CHECK ("mirrored" OR (("content" IS NULL) <> ("storageKey" IS NULL)));

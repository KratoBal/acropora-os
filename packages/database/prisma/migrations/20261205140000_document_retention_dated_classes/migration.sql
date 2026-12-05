-- THE DATED CLASS ACCOUNTING_8Y, AND ITS DATE (task t-20261205-dokumodell-torlo, the "c2" slice; Balázs's decisions of
-- 2026-12-05: 07:20:54 UTC, Eldöntendő thread, msg 1578672499582050316, memory 3007; and 07:22:38 UTC, msg 1578672937421115433,
-- memory 3008, word for word: "8 ev es az irat keltetol").
--
-- 1. THE CLASS. The documents that support an invoice keep eight years: the signed worksheet (WORKSHEET:SIGNED_SHEET), the partner
--    order's signed order form, completion certificate, signed completion certificate and invoice (ORDER:SIGNED_ORDER_FORM,
--    COMPLETION, SIGNED_COMPLETION, INVOICE), and the supplier's contract (SUPPLIER:CONTRACT). They were a decided NULL ("keep")
--    until now. The inquiry and the quote (ORDER:INQUIRY, QUOTE) stay NULL: nothing decided them. The function is replaced whole,
--    from its newest body (20261205120000), with those six lines changed and nothing else.
--
-- 2. THE DATE. The document's own date (its "kelte") is stored nowhere. The date used is THE DAY THE DOCUMENT WAS STORED
--    ("createdAt") plus eight years. A FELTÖLTÉSI NAP MINT KELT-HELYETTES AZÉRT JÓ, MERT CSAK HOSSZABB MEGŐRZÉS FELÉ TÉVEDHET: a
--    document is never stored before it was dated, so the expiry this gives is never earlier than the one its date would give. For
--    the signed worksheet the two are the same day: its PDF is stored in the signing transaction.
--    A BEFORE trigger on "Document" fills it, so the mirror writer and an own document's insert get the same date without each
--    computing it: a row whose class is ACCOUNTING_8Y and has no date gets createdAt + 8 years; a row whose class moves AWAY from a
--    dated class in an update, without a new date in that update, loses the old date (a date on a class that never expires is
--    refused by Document_retentionUntil_dated_class). A date set by hand on a dated class is kept.
--
-- 3. THE ROWS THAT ARE THERE. A row with a decided NULL whose (only) link now maps to ACCOUNTING_8Y gets the class, and through
--    the trigger its date; a row whose class someone set by hand is not touched, nor a row with more than one link (the same
--    rule as 20261205090000).
--
-- What this does NOT do: nothing removes anything. The cleanup (#3218) runs nowhere; the host deletions and the document-row
-- deletion (#3214, #3219) now refuse these rows for eight years, which is the point of the class.
--
-- Back: replace "document_retention_class_for" with the 20261205120000 body; DROP TRIGGER "Document_retention_until_fill" ON
-- "Document"; DROP FUNCTION "document_retention_until_fill"(); UPDATE "Document" SET "retentionClass" = NULL, "retentionUntil" = NULL
-- WHERE "retentionClass" = 'ACCOUNTING_8Y' (no other writer sets it today).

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
    WHEN 'WORKSHEET:SIGNED_SHEET' THEN 'ACCOUNTING_8Y'
    WHEN 'SERVICE_JOB:PHOTO' THEN 'HOST_LIFETIME'
    WHEN 'SERVICE_JOB:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:ICP_RESULT' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:LOG' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:PHOTO' THEN 'HOST_LIFETIME'
    WHEN 'AQUARIUM:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'ORDER:INQUIRY' THEN NULL
    WHEN 'ORDER:QUOTE' THEN NULL
    WHEN 'ORDER:SIGNED_ORDER_FORM' THEN 'ACCOUNTING_8Y'
    WHEN 'ORDER:COMPLETION' THEN 'ACCOUNTING_8Y'
    WHEN 'ORDER:SIGNED_COMPLETION' THEN 'ACCOUNTING_8Y'
    WHEN 'ORDER:INVOICE' THEN 'ACCOUNTING_8Y'
    WHEN 'ORDER:OTHER' THEN 'HOST_LIFETIME'
    WHEN 'SUPPLIER:CONTRACT' THEN 'ACCOUNTING_8Y'
    WHEN 'SUPPLIER:PRICE_LIST' THEN 'HOST_LIFETIME'
    WHEN 'SUPPLIER:OTHER' THEN 'HOST_LIFETIME'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION "document_retention_until_fill"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."retentionClass" = 'ACCOUNTING_8Y' AND NEW."retentionUntil" IS NULL THEN
    NEW."retentionUntil" := NEW."createdAt" + interval '8 years';
  ELSIF TG_OP = 'UPDATE'
    AND OLD."retentionClass" IN ('ACCOUNTING_8Y', 'CLAIM_5Y', 'TRANSIENT')
    AND NEW."retentionClass" IS DISTINCT FROM OLD."retentionClass"
    AND (NEW."retentionClass" IS NULL OR NEW."retentionClass" NOT IN ('ACCOUNTING_8Y', 'CLAIM_5Y', 'TRANSIENT'))
    AND NEW."retentionUntil" IS NOT DISTINCT FROM OLD."retentionUntil" THEN
    NEW."retentionUntil" := NULL;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "Document_retention_until_fill"
BEFORE INSERT OR UPDATE ON "Document"
FOR EACH ROW EXECUTE FUNCTION "document_retention_until_fill"();

-- the rows that are there: a decided NULL whose only link now maps to the dated class
UPDATE "Document" AS d
SET "retentionClass" = 'ACCOUNTING_8Y'
FROM "DocumentLink" AS l
WHERE l."documentId" = d."id"
  AND d."retentionClass" IS NULL
  AND "document_retention_class_for"(l."ownerType"::text, l."role") = 'ACCOUNTING_8Y'
  AND (SELECT count(*) FROM "DocumentLink" AS o WHERE o."documentId" = d."id") = 1;

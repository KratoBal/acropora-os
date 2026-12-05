-- THE SUPPLIER'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the supplier slice).
--
-- 1. The retention class of the supplier's roles: the contract is a DECIDED NULL ("keep": the accountant's eight years from the
--    document's date is the next slice's, ACCOUNTING_8Y, and the function hands out no dated class before the dates are filled), the
--    price list and "other" live with the supplier (HOST_LIFETIME). The function is replaced whole, from its newest body
--    (20261205104500), with the three supplier lines added; `document-retention-mapping.spec.ts` checks every role has a line.
-- 2. A link has no foreign key to its owner, so a supplier that still has documents must not be deleted behind their back. The
--    application never does it: the partner deletion plan counts the documents as a reason to KEEP the row (marked deleted, its
--    documents with it). The other paths that delete a supplier row (the partner migration, the demo-data cleaner) do not count
--    them, so this trigger is the backstop: it refuses, with a named error, as the aquarium's does (20261205103000).
--    THE FUNCTION RUNS WITH ITS OWNER'S RIGHTS, as the aquarium's: a trigger runs as the caller, and a role that deletes suppliers
--    need not have a right on "DocumentLink". The search path is fixed.
--
-- Back: replace the function with the 20261205104500 body; DROP TRIGGER "Supplier_document_links" ON "Supplier"; DROP FUNCTION
-- "supplier_document_links_guard"().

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
    WHEN 'SUPPLIER:CONTRACT' THEN NULL
    WHEN 'SUPPLIER:PRICE_LIST' THEN 'HOST_LIFETIME'
    WHEN 'SUPPLIER:OTHER' THEN 'HOST_LIFETIME'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION "supplier_document_links_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_links integer;
BEGIN
  SELECT count(*) INTO v_links FROM "DocumentLink" WHERE "ownerType" = 'SUPPLIER' AND "ownerId" = OLD."id";
  IF v_links > 0 THEN
    RAISE EXCEPTION 'supplier % still has % document link(s): remove its documents first, a deleted supplier would leave them pointing at nothing',
      OLD."id", v_links
      USING ERRCODE = 'check_violation'; -- not foreign_key_violation: Prisma turns that into its own P2003 and drops this text
  END IF;
  RETURN OLD;
END
$$;

REVOKE ALL ON FUNCTION "supplier_document_links_guard"() FROM PUBLIC;

CREATE TRIGGER "Supplier_document_links"
BEFORE DELETE ON "Supplier"
FOR EACH ROW EXECUTE FUNCTION "supplier_document_links_guard"();

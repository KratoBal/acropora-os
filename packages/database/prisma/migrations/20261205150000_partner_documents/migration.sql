-- THE PARTNER'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the partner slice). A partner here is the CUSTOMER row, the partner master
-- (the supplier profile has its own slice, 20261205120000).
--
-- 1. The retention class of the partner's roles: the contract is ACCOUNTING_8Y, like the supplier's (the accountant's eight years, c2:
--    20261205140000, which also fills the date from the day the document was stored), "other" lives with the partner (HOST_LIFETIME). The
--    function is replaced whole, from its newest body (20261205140000), with the two partner lines added and nothing else. THIS MIGRATION
--    CARRIES THE LATER TIMESTAMP ON PURPOSE: two migrations that replace the same function must not run in the wrong order on a database that
--    has already applied one of them, or the older body would write the other's lines away. `document-retention-mapping.spec.ts` checks every role
--    has a line and that the dated pair has its decision.
-- 2. A link has no foreign key to its owner, so a customer that still has documents must not be deleted behind their back. The application
--    keeps such a partner (the supplier's deletion plan counts the mirror row's links; the partner merge stops while the merged row has
--    documents). The paths that delete a customer row without asking (the partner migration's restore, the rental cleanup of a row made a
--    moment ago, the demo-data cleaner) do not count them, so this trigger is the backstop: it refuses, with a named error, as the aquarium's
--    and the supplier's do. THE FUNCTION RUNS WITH ITS OWNER'S RIGHTS: a trigger runs as the caller, and a role that deletes customers need not
--    have a right on "DocumentLink". The search path is fixed.
--
-- Back: replace the function with the 20261205140000 body; DROP TRIGGER "Customer_document_links" ON "Customer"; DROP FUNCTION
-- "customer_document_links_guard"().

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
    WHEN 'PARTNER:CONTRACT' THEN 'ACCOUNTING_8Y'
    WHEN 'PARTNER:OTHER' THEN 'HOST_LIFETIME'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION "customer_document_links_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_links integer;
BEGIN
  SELECT count(*) INTO v_links FROM "DocumentLink" WHERE "ownerType" = 'PARTNER' AND "ownerId" = OLD."id";
  IF v_links > 0 THEN
    RAISE EXCEPTION 'customer % still has % document link(s): remove its documents first, a deleted customer would leave them pointing at nothing',
      OLD."id", v_links
      USING ERRCODE = 'check_violation'; -- not foreign_key_violation: Prisma turns that into its own P2003 and drops this text
  END IF;
  RETURN OLD;
END
$$;

REVOKE ALL ON FUNCTION "customer_document_links_guard"() FROM PUBLIC;

CREATE TRIGGER "Customer_document_links"
BEFORE DELETE ON "Customer"
FOR EACH ROW EXECUTE FUNCTION "customer_document_links_guard"();

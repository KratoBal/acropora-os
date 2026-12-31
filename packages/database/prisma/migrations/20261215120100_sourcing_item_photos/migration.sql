-- THE PHOTOS OF A SOURCING REQUEST'S ITEM (task beszerzes-kep, card 269fab59): what the customer asked for, from the phone's
-- camera or gallery, or from the web. The photo belongs to the ITEM, not the request: a customer asks for several things, and a photo
-- shows one of them (acrobot 73726).
--
-- 1. The retention class: a photo lives with its item (HOST_LIFETIME). The function is replaced whole, from its newest body
--    (20261205150000), with the one line added and nothing else; `document-retention-mapping.spec.ts` checks every role has a line.
-- 2. A link has no foreign key to its owner, so an item that still has photos must not be deleted behind their back. The application
--    never deletes an item (there is no such route), and no route deletes a request; a request's delete would cascade to its items
--    (the demo-data cleaner, a manual delete). This trigger is the backstop: it refuses, with a named error, as the aquarium's, the
--    supplier's and the partner's do. THE FUNCTION RUNS WITH ITS OWNER'S RIGHTS: a trigger runs as the caller, and a role that deletes
--    items need not have a right on "DocumentLink". The search path is fixed.
--
-- Back: replace the function with the 20261205150000 body; DROP TRIGGER "SourcingRequestItem_document_links" ON "SourcingRequestItem";
-- DROP FUNCTION "sourcing_item_document_links_guard"().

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
    WHEN 'SOURCING_REQUEST_ITEM:PHOTO' THEN 'HOST_LIFETIME'
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION "sourcing_item_document_links_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_links integer;
BEGIN
  SELECT count(*) INTO v_links FROM "DocumentLink" WHERE "ownerType" = 'SOURCING_REQUEST_ITEM' AND "ownerId" = OLD."id";
  IF v_links > 0 THEN
    RAISE EXCEPTION 'sourcing request item % still has % document link(s): remove its photos first, a deleted item would leave them pointing at nothing',
      OLD."id", v_links
      USING ERRCODE = 'check_violation'; -- not foreign_key_violation: Prisma turns that into its own P2003 and drops this text
  END IF;
  RETURN OLD;
END
$$;

REVOKE ALL ON FUNCTION "sourcing_item_document_links_guard"() FROM PUBLIC;

CREATE TRIGGER "SourcingRequestItem_document_links"
BEFORE DELETE ON "SourcingRequestItem"
FOR EACH ROW EXECUTE FUNCTION "sourcing_item_document_links_guard"();

-- THE AQUARIUM'S DOCUMENTS (task t-20261204-dokumodell-tar, step 2, the aquarium slice).
--
-- 1. The retention class of the aquarium's roles: the ICP result, the aquarium log, a photo and "other" live with the aquarium
--    (HOST_LIFETIME), the same as an asset's photo and manual. The function is replaced whole, from the newest body (murena's
--    20261205090000), with the four aquarium lines added; `document-retention-mapping.spec.ts` checks every role has a line.
-- 2. A link has no foreign key to its owner, so an aquarium that still has documents is NOT deleted (barracuda 66339 (b): take
--    the links by the unlink rule, or refuse; acrobot 66342). Refusing is the choice, measured on 2026-12-05:
--      * the application never deletes an internal aquarium (it deactivates one), and the internal WRITE view, the only door to
--        an aquarium's documents, never includes a ReefClub aquarium; so the delete that does happen, a ReefClub customer
--        removing an own aquarium (reefclub-aquariums.service.ts `remove`), finds no link and goes through;
--      * taking the links instead would leave the documents without an owner, and the cleanup keeps HOST_LIFETIME rows for good
--        (document-retention.ts step 4), so they would never go; deleting them here would leave their volume files behind,
--        which SQL cannot remove.
--    THE FUNCTION RUNS WITH ITS OWNER'S RIGHTS: the ReefClub role deletes aquariums and has no right on "DocumentLink" (the
--    role file grants it none), and a trigger runs as the caller. Without SECURITY DEFINER every ReefClub aquarium delete would
--    fail on the count, links or not. The search path is fixed, as on "reefclub_redeem_link_code".
--
-- Back: replace the function with the 20261205090000 body; DROP TRIGGER "Aquarium_document_links" ON "Aquarium"; DROP FUNCTION
-- "aquarium_document_links_guard"().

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
    ELSE NULL
  END
$$;

CREATE OR REPLACE FUNCTION "aquarium_document_links_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_links integer;
BEGIN
  SELECT count(*) INTO v_links FROM "DocumentLink" WHERE "ownerType" = 'AQUARIUM' AND "ownerId" = OLD."id";
  IF v_links > 0 THEN
    RAISE EXCEPTION 'aquarium % still has % document link(s): remove its documents first, a deleted aquarium would leave them pointing at nothing',
      OLD."id", v_links
      USING ERRCODE = 'check_violation'; -- not foreign_key_violation: Prisma turns that into its own P2003 and drops this text
  END IF;
  RETURN OLD;
END
$$;

REVOKE ALL ON FUNCTION "aquarium_document_links_guard"() FROM PUBLIC;

CREATE TRIGGER "Aquarium_document_links"
BEFORE DELETE ON "Aquarium"
FOR EACH ROW EXECUTE FUNCTION "aquarium_document_links_guard"();

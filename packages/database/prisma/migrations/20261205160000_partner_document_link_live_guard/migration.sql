-- A PARTNER DOCUMENT LINK ONLY GOES ON A LIVE CUSTOMER ROW, AND LOCKS IT (task t-20261204-dokumodell-tar, the partner merge slice; barracuda 66445:
-- "the merge must not let an upload to the merged row slip through").
--
-- The partner merge moves the merged row's PARTNER links to the kept row and then ARCHIVES the merged row. A link inserted on the merged row after
-- the merge read its links (an upload in flight) would stay on the archived row, where nobody looks. The merge runs Serializable; the upload does
-- not, and a plain insert takes no lock on the customer, so nothing makes the two meet.
--
-- This BEFORE INSERT guard makes them meet: it WRITES the customer row (a no-op assignment of "updatedAt", which creates a new row version and locks
-- the row until the upload commits) and only for a LIVE row (not archived, not merged away). Both orders are safe:
--   * the merge first: the upload waits for the merge's lock, then finds the row archived and merged, and is refused with a named error;
--   * the upload first: the merge's own write to the customer row meets a row changed after its snapshot, fails with a serialization error, and is
--     retried on a fresh snapshot that sees the new link and moves it.
-- A plain row lock (FOR UPDATE / FOR SHARE) would not do the second: it does not create a new version, so the older snapshot would carry on and miss
-- the link. A link for an id that is no customer is not refused (the link has no foreign key to its owner, by design).
--
-- THE FUNCTION RUNS WITH ITS OWNER'S RIGHTS and a fixed search path, as the other document guards: an inserting role need not have a right on "Customer".
--
-- Back: DROP TRIGGER "DocumentLink_partner_live" ON "DocumentLink"; DROP FUNCTION "partner_document_link_live_guard"().

CREATE OR REPLACE FUNCTION "partner_document_link_live_guard"()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE "Customer" SET "updatedAt" = "updatedAt"
  WHERE "id" = NEW."ownerId" AND "archivedAt" IS NULL AND "mergedIntoId" IS NULL;
  IF NOT FOUND AND EXISTS (SELECT 1 FROM "Customer" WHERE "id" = NEW."ownerId") THEN
    RAISE EXCEPTION 'customer % is archived or merged away: a document cannot be linked to it', NEW."ownerId"
      USING ERRCODE = 'check_violation'; -- not foreign_key_violation: Prisma turns that into its own P2003 and drops this text
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION "partner_document_link_live_guard"() FROM PUBLIC;

CREATE TRIGGER "DocumentLink_partner_live"
BEFORE INSERT ON "DocumentLink"
FOR EACH ROW WHEN (NEW."ownerType" = 'PARTNER')
EXECUTE FUNCTION "partner_document_link_live_guard"();

-- MEDIATAR VIDEO PROJECTS, archive instead of delete (task mediatar-projekt-archivalas): the time a project was archived, null while it is active.
-- Additive: one nullable column; no row is changed (every project stays active). There is no delete route on purpose: the code is the NAS
-- folder's name, so a deleted and remade project would point at the same folder.
ALTER TABLE "MediaProject" ADD COLUMN "archivedAt" TIMESTAMP(3);

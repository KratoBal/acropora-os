-- MEDIATAR SHARE LINKS, ALBUMS (task os-mediatar-menu): an album link names the album (id and its name when made) instead of pictures.
-- Additive: nullable columns and one index; no existing row changes. The log rows copy the album the same way.
ALTER TABLE "MediaShareLink" ADD COLUMN     "albumId" TEXT,
ADD COLUMN     "albumName" TEXT;

ALTER TABLE "MediaShareEvent" ADD COLUMN     "albumId" TEXT,
ADD COLUMN     "albumName" TEXT;

CREATE INDEX "MediaShareLink_albumId_idx" ON "MediaShareLink"("albumId");

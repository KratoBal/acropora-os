-- MEDIATAR ALBUM LINKS: the sender acknowledged that an album link shows the album as it is while the link lives (acrobot 68231).
-- Additive: one boolean with a default on the link and on the log row; no existing row changes (every old row is false: no album link was made before this).
ALTER TABLE "MediaShareLink" ADD COLUMN     "liveAlbumAcknowledged" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MediaShareEvent" ADD COLUMN     "liveAlbumAcknowledged" BOOLEAN NOT NULL DEFAULT false;

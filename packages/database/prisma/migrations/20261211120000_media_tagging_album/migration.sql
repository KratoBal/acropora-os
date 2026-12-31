-- MEDIATAR TAGGING, A SWITCH PER ALBUM (task os-mediatar-cimkezes-albumok; Balázs 2026-12-11, OS thread, msg 1580890462011531275).
-- One new table (additive): no existing table is touched. It starts empty; until a person switches an album, the album of
-- MEDIA_TAGGING_ALBUM_ID counts as ON (the code's rule), so the tagging works exactly as before the deploy.
-- CreateTable
CREATE TABLE "MediaTaggingAlbum" (
    "albumId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "albumName" TEXT,
    "changedById" TEXT,
    "reason" TEXT NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaTaggingAlbum_pkey" PRIMARY KEY ("albumId")
);

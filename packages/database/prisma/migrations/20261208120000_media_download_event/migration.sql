-- MEDIATAR DOWNLOADS (card 39bb3232, task os-mediatar-letoltes): the log of every picture the OS handed out at its original size, who took it, when,
-- as which copy (the CLEANED one, with the GPS, the device, the author and the free text taken out, or the ORIGINAL with its metadata) and how big.
-- Additive: one enum, one table; no existing table is touched. It starts empty and is append-only: nothing here is ever updated.
CREATE TYPE "MediaDownloadVariant" AS ENUM ('CLEANED', 'ORIGINAL');

CREATE TABLE "MediaDownloadEvent" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "variant" "MediaDownloadVariant" NOT NULL,
    "size" TEXT NOT NULL DEFAULT 'original',
    "bytes" INTEGER NOT NULL,
    "actorId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaDownloadEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MediaDownloadEvent_assetId_at_idx" ON "MediaDownloadEvent"("assetId", "at");

CREATE INDEX "MediaDownloadEvent_at_idx" ON "MediaDownloadEvent"("at");

ALTER TABLE "MediaDownloadEvent" ADD CONSTRAINT "MediaDownloadEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

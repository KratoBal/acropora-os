-- MEDIATAR SHARE LINKS (task os-mediatar-menu): the links the OS made for library pictures and the append-only log of their making and revoking.
-- Additive: one enum, two tables; no existing table is touched. Both start empty.
CREATE TYPE "MediaShareEventKind" AS ENUM ('CREATED', 'REVOKED');

CREATE TABLE "MediaShareLink" (
    "id" TEXT NOT NULL,
    "immichLinkId" TEXT NOT NULL,
    "immichKey" TEXT NOT NULL,
    "assetIds" TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "allowDownload" BOOLEAN NOT NULL DEFAULT false,
    "hasPassword" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,

    CONSTRAINT "MediaShareLink_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MediaShareEvent" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "kind" "MediaShareEventKind" NOT NULL,
    "actorId" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assetIds" TEXT[],
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "MediaShareEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MediaShareLink_immichLinkId_key" ON "MediaShareLink"("immichLinkId");

CREATE INDEX "MediaShareLink_createdAt_idx" ON "MediaShareLink"("createdAt");

CREATE INDEX "MediaShareEvent_linkId_at_idx" ON "MediaShareEvent"("linkId", "at");

CREATE INDEX "MediaShareEvent_at_idx" ON "MediaShareEvent"("at");

ALTER TABLE "MediaShareLink" ADD CONSTRAINT "MediaShareLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MediaShareLink" ADD CONSTRAINT "MediaShareLink_revokedById_fkey" FOREIGN KEY ("revokedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MediaShareEvent" ADD CONSTRAINT "MediaShareEvent_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "MediaShareLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MediaShareEvent" ADD CONSTRAINT "MediaShareEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

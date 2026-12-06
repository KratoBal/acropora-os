-- TARTALOM MENUPONT, B ALAK, S2b (task tartalom-b-s2b): a tukor altal visszatartott Facebook-posztok javaslatai a sajat tetelekhez.
-- Csak egy uj enum es egy uj tabla (additiv): meglevo tablahoz nem nyul, adatot nem ir at. A tabla ures indul; a tukor tolti, ember dont.
CREATE TYPE "ContentPairingStatus" AS ENUM ('PENDING', 'DISMISSED');

CREATE TABLE "ContentPairingSuggestion" (
    "id" TEXT NOT NULL,
    "contentId" TEXT NOT NULL,
    "channel" "ContentChannel" NOT NULL,
    "externalPostId" TEXT NOT NULL,
    "externalUrl" TEXT,
    "postTitle" TEXT NOT NULL,
    "postState" "ContentState" NOT NULL,
    "postAt" TIMESTAMP(3) NOT NULL,
    "status" "ContentPairingStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContentPairingSuggestion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ContentPairingSuggestion_contentId_externalPostId_key" ON "ContentPairingSuggestion"("contentId", "externalPostId");
CREATE INDEX "ContentPairingSuggestion_channel_externalPostId_idx" ON "ContentPairingSuggestion"("channel", "externalPostId");
CREATE INDEX "ContentPairingSuggestion_contentId_status_idx" ON "ContentPairingSuggestion"("contentId", "status");

ALTER TABLE "ContentPairingSuggestion" ADD CONSTRAINT "ContentPairingSuggestion_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "ContentItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHARING A COLLECTION (card 93949ded): a link made from a collection is a snapshot of its pictures; it names the collection (copied) so the list and the log can say where it came from.
-- Additive: nullable columns, one index, one foreign key (SET NULL: the link stays when the collection is deleted). Existing rows stay as they are (no collection).
ALTER TABLE "MediaShareLink" ADD COLUMN "collectionId" TEXT;
ALTER TABLE "MediaShareLink" ADD COLUMN "collectionName" TEXT;
ALTER TABLE "MediaShareEvent" ADD COLUMN "collectionId" TEXT;
ALTER TABLE "MediaShareEvent" ADD COLUMN "collectionName" TEXT;

CREATE INDEX "MediaShareLink_collectionId_idx" ON "MediaShareLink"("collectionId");

ALTER TABLE "MediaShareLink" ADD CONSTRAINT "MediaShareLink_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "MediaCollection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

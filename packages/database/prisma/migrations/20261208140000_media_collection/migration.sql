-- MEDIATAR COLLECTIONS (card b4058c7e, task os-mediatar-gyujtemenyek): a virtual folder is a saved tag expression plus two hand lists (a picture put in, a picture taken out).
-- Additive: one enum, two tables; no existing table is touched. Both start empty.
CREATE TYPE "MediaCollectionMemberMode" AS ENUM ('INCLUDE', 'EXCLUDE');

CREATE TABLE "MediaCollection" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT,
    "expression" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaCollection_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MediaCollectionMember" (
    "collectionId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "mode" "MediaCollectionMemberMode" NOT NULL,
    "addedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaCollectionMember_pkey" PRIMARY KEY ("collectionId","assetId")
);

CREATE UNIQUE INDEX "MediaCollection_nameKey_key" ON "MediaCollection"("nameKey");

CREATE INDEX "MediaCollectionMember_assetId_idx" ON "MediaCollectionMember"("assetId");

ALTER TABLE "MediaCollection" ADD CONSTRAINT "MediaCollection_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MediaCollectionMember" ADD CONSTRAINT "MediaCollectionMember_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "MediaCollection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MediaCollectionMember" ADD CONSTRAINT "MediaCollectionMember_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

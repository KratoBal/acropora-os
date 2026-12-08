-- A Mediatar erasure request and its task source (task os-mediatar-eltunt-kepek, PR 3b). Additive.
ALTER TYPE "TaskSource" ADD VALUE 'MEDIATAR_ERASURE';

CREATE TABLE "MediaErasureRequest" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "assetIds" TEXT[],
    "requestedById" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL,
    "linksRevoked" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "linksFailed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "immichDoneAt" TIMESTAMP(3),
    "immichDoneById" TEXT,

    CONSTRAINT "MediaErasureRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MediaErasureRequest_requestedAt_idx" ON "MediaErasureRequest"("requestedAt");

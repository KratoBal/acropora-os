-- MEDIATAR VIDEO UPLOAD (card 3c51d89f, task os-mediatar-video-feltoltes; plan exchange-out/mediatar-video-feltoltes-terv.md v2/2): one row per chunked
-- video upload, with its owner, its states, its reservation and its heartbeat. Additive: one enum and one table, nothing existing is touched; it starts
-- empty. The chunks themselves are files on the API's disk (not in the database).
CREATE TYPE "MediaVideoUploadState" AS ENUM ('UPLOADING', 'PROCESSING', 'DONE', 'FAILED', 'ABORTED');

CREATE TABLE "MediaVideoUpload" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "chunkBytes" INTEGER NOT NULL,
    "chunkCount" INTEGER NOT NULL,
    "extension" TEXT NOT NULL,
    "lastModified" TIMESTAMP(3),
    "state" "MediaVideoUploadState" NOT NULL DEFAULT 'UPLOADING',
    "reservedBytes" BIGINT NOT NULL,
    "reservedOn" TEXT NOT NULL,
    "assetId" TEXT,
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processingStartedAt" TIMESTAMP(3),
    "heartbeatAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "MediaVideoUpload_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MediaVideoUpload_userId_reservedOn_idx" ON "MediaVideoUpload"("userId", "reservedOn");

CREATE INDEX "MediaVideoUpload_state_lastActivityAt_idx" ON "MediaVideoUpload"("state", "lastActivityAt");

CREATE INDEX "MediaVideoUpload_state_heartbeatAt_idx" ON "MediaVideoUpload"("state", "heartbeatAt");

-- At most ONE active upload per person, held by the database (a partial unique index: Prisma's schema cannot express it).
CREATE UNIQUE INDEX "MediaVideoUpload_one_active_per_user" ON "MediaVideoUpload"("userId") WHERE "state" IN ('UPLOADING', 'PROCESSING');

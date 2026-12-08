-- MEDIATAR VIDEO PROJECTS (task mediatar-projektek-s1): one video, one NAS folder; the OS keeps the code, the title, the state, the hand-set
-- "cut done" and the YouTube id. Additive: one enum, one table; no existing table is touched. It starts empty. Nothing is written to the NAS.
CREATE TYPE "MediaProjectStatus" AS ENUM ('PLANNING', 'SHOOTING', 'EDITING', 'DONE', 'PUBLISHED');

CREATE TABLE "MediaProject" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "MediaProjectStatus" NOT NULL DEFAULT 'PLANNING',
    "cutDoneAt" TIMESTAMP(3),
    "cutDoneById" TEXT,
    "youtubeVideoId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaProject_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MediaProject_code_key" ON "MediaProject"("code");

CREATE INDEX "MediaProject_createdAt_idx" ON "MediaProject"("createdAt");

ALTER TABLE "MediaProject" ADD CONSTRAINT "MediaProject_cutDoneById_fkey" FOREIGN KEY ("cutDoneById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "MediaProject" ADD CONSTRAINT "MediaProject_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

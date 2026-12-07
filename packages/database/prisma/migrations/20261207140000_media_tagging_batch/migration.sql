-- MEDIATAR TAGGING, THE SCHEDULED ROUNDS (task mediatar-ai-cimkezes, plan point 5): one row per round, counts only; and a failure
-- count on a tagging call, so the scheduled run stops retrying a picture that keeps failing (barracuda on #3280).
-- One new table and one new column with a default (additive): no data is rewritten. The table starts empty.
-- AlterTable
ALTER TABLE "MediaTaggingRun" ADD COLUMN     "failures" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "MediaTaggingBatch" (
    "id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "considered" INTEGER NOT NULL DEFAULT 0,
    "alreadyDone" INTEGER NOT NULL DEFAULT 0,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "done" INTEGER NOT NULL DEFAULT 0,
    "refused" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "stopReason" TEXT,

    CONSTRAINT "MediaTaggingBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MediaTaggingBatch_day_idx" ON "MediaTaggingBatch"("day");


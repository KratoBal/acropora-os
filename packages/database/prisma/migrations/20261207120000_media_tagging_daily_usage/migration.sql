-- MEDIATAR TAGGING, THE DAILY CEILING (task mediatar-ai-cimkezes; barracuda on #3274): the paid tagging calls of one Budapest day.
-- One new table (additive): no existing table is touched. It starts empty.
-- CreateTable
CREATE TABLE "MediaTaggingDailyUsage" (
    "day" TEXT NOT NULL,
    "calls" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MediaTaggingDailyUsage_pkey" PRIMARY KEY ("day")
);


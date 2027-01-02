-- How many times reading a GLS mail began without reaching its end (the process stopped meanwhile). 0 = done with it, as every row so far.
-- Undo: ALTER TABLE "GlsGmailMessage" DROP COLUMN "unfinishedReads";
ALTER TABLE "GlsGmailMessage" ADD COLUMN "unfinishedReads" INTEGER NOT NULL DEFAULT 0;

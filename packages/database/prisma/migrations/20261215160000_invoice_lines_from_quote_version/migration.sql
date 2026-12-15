-- A final invoice draft remembers which quote version its lines came from (task os-arajanlat-verziok, S2): an
-- amendment after that makes the draft stale, and the issue waits for the lines to be rebuilt. Nullable, additive;
-- older rows and drafts not tied to a quote keep NULL.
ALTER TABLE "Invoice" ADD COLUMN "linesFromQuoteVersionId" TEXT;

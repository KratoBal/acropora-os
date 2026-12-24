-- The laboratory's own colour mark beside an ICP result (card d9f9761f): additive and nullable, nothing is backfilled.
CREATE TYPE "IcpLabRating" AS ENUM ('GREEN', 'YELLOW', 'RED');
ALTER TABLE "IcpResult" ADD COLUMN "labRating" "IcpLabRating";

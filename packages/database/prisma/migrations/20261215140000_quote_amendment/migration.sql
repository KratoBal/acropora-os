-- An accepted quote can be amended until its final invoice (Balázs, 2026-12-15).
-- The acceptance carries over to the amended version as an AMENDMENT row, and the
-- chosen optional items follow their copies through copiedFromItemId.
ALTER TYPE "QuoteAcceptanceSource" ADD VALUE 'AMENDMENT';

ALTER TABLE "QuoteItem" ADD COLUMN "copiedFromItemId" TEXT;

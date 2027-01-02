-- Whether the sender of a supplier document's mail was verified: VERIFIED, NOT_VERIFIED or ACCEPTED (by a person). NULL: before this check, or not from a mail of this reader.
-- Undo: ALTER TABLE "IncomingSupplierDocument" DROP COLUMN "senderCheck";
ALTER TABLE "IncomingSupplierDocument" ADD COLUMN "senderCheck" TEXT;

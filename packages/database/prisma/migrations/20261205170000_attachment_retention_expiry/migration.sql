-- THE ATTACHMENTS OUTSIDE THE SHARED STORE GET AN EXPIRY MARK (task t-20261205-dokumodell-torlo, the "c2" slice B; Balázs's decision
-- of 2026-12-05 07:20:54 UTC, Eldöntendő thread, msg 1578672499582050316, memory 3007):
--
--   a decided service draft's attachment ("ServiceDraftAttachment")   90 days from the decision ("ServiceTicketDraft"."decidedAt")
--   an internal chat attachment ("MessageAttachment")                 180 days from the upload ("createdAt")
--
-- When the retention cleanup takes the file, the ROW STAYS with "expiredAt" set: a message whose only content was the attachment
-- would otherwise be an empty bubble, and a draft would not show that it had a file at all. The draft attachment's bytes live in the
-- row, so its "content" becomes nullable; a CHECK keeps the bytes and the mark together (exactly one of them). The chat attachment's
-- file is on the volume: its row keeps the storage key, the file goes after the commit.
--
-- Additive; nothing fills "expiredAt" until the cleanup runs, and the cleanup runs nowhere.
--
-- Back: ALTER TABLE "ServiceDraftAttachment" DROP CONSTRAINT "ServiceDraftAttachment_content_or_expired", DROP COLUMN "expiredAt";
-- ALTER TABLE "MessageAttachment" DROP COLUMN "expiredAt"; and, only if no row has expired (no NULL content),
-- ALTER TABLE "ServiceDraftAttachment" ALTER COLUMN "content" SET NOT NULL.

-- AlterTable
ALTER TABLE "MessageAttachment" ADD COLUMN     "expiredAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ServiceDraftAttachment" ADD COLUMN     "expiredAt" TIMESTAMP(3),
ALTER COLUMN "content" DROP NOT NULL;

ALTER TABLE "ServiceDraftAttachment" ADD CONSTRAINT "ServiceDraftAttachment_content_or_expired"
  CHECK (("content" IS NULL) = ("expiredAt" IS NOT NULL));

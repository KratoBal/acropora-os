-- THE DOWNLOAD LOG'S BYTE COUNT TO BIGINT (task os-mediatar-video-feltoltes, stage measurement 2026-12-09).
-- A video's playback start writes one row with the video's WHOLE size, and an original over 2 GiB (the video upload takes up to 4 GiB) did not fit
-- the 32-bit column: the row could not be written, and the playback (which stops when its log cannot be written) answered 500. Widening INT to
-- BIGINT keeps every value; the table is small and append-only, and the rewrite is one statement.
ALTER TABLE "MediaDownloadEvent" ALTER COLUMN "bytes" TYPE BIGINT;

-- A day's note on the attendance sheet (t-20261201-jelenleti-sajat-nap; Balázs 2026-12-01 06:00 UTC: "Biodom ügyelet").
-- A new table only; nothing existing is changed.

-- CreateTable
CREATE TABLE "AttendanceDayNote" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "note" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceDayNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AttendanceDayNote_userId_date_key" ON "AttendanceDayNote"("userId", "date");

-- AddForeignKey
ALTER TABLE "AttendanceDayNote" ADD CONSTRAINT "AttendanceDayNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One printed line, not empty, no line break (the sheet and its PDF print it in one cell). The API trims it and also caps
-- its length (`attendanceNoteProblem`); the length stays out of this check on purpose: the stage anonymization replaces
-- names and addresses in free text with pseudonyms that may be longer, and must not fail on a note.
ALTER TABLE "AttendanceDayNote" ADD CONSTRAINT "AttendanceDayNote_note_check"
  CHECK (length(btrim("note")) > 0 AND "note" !~ '[[:cntrl:]]');

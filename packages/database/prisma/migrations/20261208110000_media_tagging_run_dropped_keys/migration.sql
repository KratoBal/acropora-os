-- MEDIATAR TAGGING RUNS: WHICH keys the answer dropped and why (card ce7a1796, acrobot 2026-12-08). The run row kept only DROPPED_n, so a clear photo
-- that came back as its group could not be told from one whose species the model never named. Each entry is PART:REFUSAL:KEY in a closed form
-- (a key-shaped text or NOT_KEY_SHAPED, never the model's free text), at most 20 a run.
-- Additive: one list column with an empty default; no existing row changes (every old row has no entries).
ALTER TABLE "MediaTaggingRun" ADD COLUMN     "droppedKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];

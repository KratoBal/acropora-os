-- THE SIGN-IN OF ACROPORA ONDEMAND (card 3ed19766): a session that only opens the video projects, so OnDemand's server no longer
-- keeps sessions with a person's whole OS right. One new enum value; no row changes.
-- GOING BACK: the image before this one does not know the value and answers 500 where it reads such a row. Before starting it:
--   DELETE FROM "Session" WHERE "kind" = 'ONDEMAND';
-- (docs/AUTHENTICATION.md, "OnDemand-munkamenet"). The value itself may stay.
ALTER TYPE "SessionKind" ADD VALUE 'ONDEMAND';

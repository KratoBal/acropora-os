-- TARTALOM MENUPONT, B ALAK, S0 (task tartalom-b-s0): a tartalom eredete, `OWN` (mi gyartjuk) vagy `MIRROR` (a Drive-on vagy a Facebookon
-- mar meglevo anyag tukre, csak olvashato). Csak egy uj enum es egy uj oszlop allando alapertekkel: additiv. Meglevo sort nem ir at
-- (PostgreSQL 11 ota egy allando alapertekes oszlop hozzaadasa nem ujrairja a tablat), a regi kod az oszlopot nem ismeri es nem torik, a
-- regi sorok mind `OWN`. Ebben a korben `MIRROR` sor meg nem keletkezik: a behuzas a kovetkezo szeletekben jon.
CREATE TYPE "ContentOrigin" AS ENUM ('OWN', 'MIRROR');
ALTER TABLE "ContentItem" ADD COLUMN "origin" "ContentOrigin" NOT NULL DEFAULT 'OWN';

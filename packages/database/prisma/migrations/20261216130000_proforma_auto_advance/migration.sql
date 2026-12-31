-- A kifizetett díjbekérő automatikus előlegszámlája (kártya ac1ac9b8, Balázs döntése 2026-12-16 12:13 UTC).
CREATE TYPE "ProformaAutoAdvanceState" AS ENUM ('CLAIMED', 'ISSUED', 'FAILED');

CREATE TABLE "ProformaAutoAdvance" (
    "proformaId" TEXT NOT NULL,
    "state" "ProformaAutoAdvanceState" NOT NULL,
    "advanceId" TEXT,
    "paidOn" DATE NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProformaAutoAdvance_pkey" PRIMARY KEY ("proformaId")
);

CREATE INDEX "ProformaAutoAdvance_state_idx" ON "ProformaAutoAdvance"("state");

ALTER TABLE "ProformaAutoAdvance" ADD CONSTRAINT "ProformaAutoAdvance_proformaId_fkey"
  FOREIGN KEY ("proformaId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Az automatikus számlázás szereplője: jelszó nélkül (a jelszavas belépés jelszó-hash nélkül mindig elutasít), nem létező
-- tartományú címmel, a legkisebb szereppel. A kiállítás és a kiküldés belső hívás, szerepet nem ellenőriz; az auditnapló és a
-- készletmozgás ezt az azonosítót viszi.
INSERT INTO "User" ("id", "email", "displayName", "firstName", "lastName", "role", "isActive", "createdAt", "updatedAt")
VALUES ('system-auto-billing', 'automatikus-szamlazas@system.acropora.invalid', 'Automatikus számlázás', 'Automatikus', 'számlázás', 'VIEWER', true, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;

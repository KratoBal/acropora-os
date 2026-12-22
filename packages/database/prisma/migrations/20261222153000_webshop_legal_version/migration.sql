-- the legal versions the checkout can record, held in the OS: one active, a used one locked (acrobot 77794 / 77796, 2026-12-22)
-- CreateTable
CREATE TABLE "WebshopLegalVersion" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT false,
    "firstUsedAt" TIMESTAMP(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebshopLegalVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "WebshopLegalVersion_createdByUserId_idx" ON "WebshopLegalVersion"("createdByUserId");

-- AT MOST ONE ACTIVE VERSION, kept by the database and not only by the activation transaction: two parallel activations under READ COMMITTED could each
-- clear the other's not yet visible row and leave two (barracuda, #3634). Prisma cannot express a partial index, so it lives here only.
CREATE UNIQUE INDEX "WebshopLegalVersion_one_active_key" ON "WebshopLegalVersion"("active") WHERE "active";

-- AddForeignKey
ALTER TABLE "WebshopLegalVersion" ADD CONSTRAINT "WebshopLegalVersion_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- the three versions the code has named since #3632 (WEBSHOP_LEGAL_VERSIONS): the live one the checkout is meant to record is the active one;
-- none is used yet (no live confirmation has gone out), so none is locked
INSERT INTO "WebshopLegalVersion" ("id", "label", "active", "updatedAt") VALUES
  ('unas-shop-2026-09-29', 'a mai bolt feltételei (2026-09-29)', false, CURRENT_TIMESTAMP),
  ('fogyasztobarat-JPNFMVH0', 'a Fogyasztóbarát dokumentumai', true, CURRENT_TIMESTAMP),
  ('teszt-mod', 'teszt kirakat: a jogi dokumentumok az átálláskor a Fogyasztóbarátból jönnek', false, CURRENT_TIMESTAMP);

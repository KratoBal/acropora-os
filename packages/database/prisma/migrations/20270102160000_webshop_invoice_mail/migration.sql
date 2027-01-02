-- The guest's invoice by e-mail (card 485f2191): the requests, and the system user the sends are written under.
CREATE TYPE "WebshopInvoiceMailState" AS ENUM ('SENDING', 'SENT', 'UNCERTAIN', 'PARTIAL', 'FAILED');

CREATE TABLE "WebshopInvoiceMailRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "state" "WebshopInvoiceMailState" NOT NULL,
    "sentInvoiceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebshopInvoiceMailRequest_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "WebshopInvoiceMailRequest_orderId_createdAt_idx" ON "WebshopInvoiceMailRequest"("orderId", "createdAt");

-- No password (a password sign-in refuses without a hash), an address in a domain that does not exist, the smallest role: the send
-- is an internal call that checks no role; the delivery row and the audit log carry this id.
INSERT INTO "User" ("id", "email", "displayName", "firstName", "lastName", "role", "isActive", "createdAt", "updatedAt")
VALUES ('system-guest-invoice', 'vevoi-szamlakeres@system.acropora.invalid', 'Vevői számlakérés', 'Vevői', 'számlakérés', 'VIEWER', true, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;

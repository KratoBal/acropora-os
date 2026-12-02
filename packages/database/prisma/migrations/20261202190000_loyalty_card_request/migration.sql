-- A törzskártya kérése (kártya e295215d, task t-20261202-torzskartya-kapcsolat): a vevő kérte a kártyát, ki vette fel, mikor, melyik
-- címre. Új tábla, additív: semmi meglévő sor nem változik.
-- ROLLBACK: DROP TABLE "LoyaltyCardRequest";

-- CreateTable
CREATE TABLE "LoyaltyCardRequest" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "medusaCustomerId" TEXT,
    "requestedById" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoyaltyCardRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LoyaltyCardRequest_customerId_idx" ON "LoyaltyCardRequest"("customerId");

-- CreateIndex
CREATE INDEX "LoyaltyCardRequest_requestedById_idx" ON "LoyaltyCardRequest"("requestedById");

-- AddForeignKey
ALTER TABLE "LoyaltyCardRequest" ADD CONSTRAINT "LoyaltyCardRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LoyaltyCardRequest" ADD CONSTRAINT "LoyaltyCardRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


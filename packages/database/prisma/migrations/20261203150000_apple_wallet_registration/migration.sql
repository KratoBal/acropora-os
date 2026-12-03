-- Az Apple Wallet pass-ok eszköz-regisztrációi (kártya ec749b25): új, üres tábla, additív, SEMMI nem olvassa még.
-- ROLLBACK: DROP TABLE "AppleWalletRegistration";

-- CreateTable
CREATE TABLE "AppleWalletRegistration" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "deviceLibraryIdentifier" TEXT NOT NULL,
    "pushToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppleWalletRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AppleWalletRegistration_customerId_idx" ON "AppleWalletRegistration"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "AppleWalletRegistration_deviceLibraryIdentifier_customerId_key" ON "AppleWalletRegistration"("deviceLibraryIdentifier", "customerId");

-- AddForeignKey
ALTER TABLE "AppleWalletRegistration" ADD CONSTRAINT "AppleWalletRegistration_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

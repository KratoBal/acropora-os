-- CreateTable
CREATE TABLE "AquaWizConnectionSetting" (
    "id" TEXT NOT NULL,
    "username" TEXT,
    "serialNumber" TEXT,
    "aquariumId" TEXT,
    "encryptedCredentials" BYTEA,
    "encryptionIv" BYTEA,
    "authenticationTag" BYTEA,
    "keyVersion" TEXT,
    "credentialRevision" INTEGER NOT NULL DEFAULT 0,
    "credentialUpdatedAt" TIMESTAMP(3),
    "credentialUpdatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AquaWizConnectionSetting_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AquaWizConnectionSetting_singleton_check" CHECK ("id" = 'aquawiz'),
    CONSTRAINT "AquaWizConnectionSetting_credential_revision_check" CHECK ("credentialRevision" >= 0),
    -- The password envelope is all or nothing: a half-written envelope would decrypt to an error at the first sync.
    CONSTRAINT "AquaWizConnectionSetting_envelope_check" CHECK (
      (
        "encryptedCredentials" IS NOT NULL
        AND octet_length("encryptedCredentials") > 0
        AND "encryptionIv" IS NOT NULL
        AND octet_length("encryptionIv") = 12
        AND "authenticationTag" IS NOT NULL
        AND octet_length("authenticationTag") = 16
        AND "keyVersion" IS NOT NULL
      ) OR (
        "encryptedCredentials" IS NULL
        AND "encryptionIv" IS NULL
        AND "authenticationTag" IS NULL
        AND "keyVersion" IS NULL
      )
    )
);

-- CreateIndex
CREATE INDEX "AquaWizConnectionSetting_aquariumId_idx" ON "AquaWizConnectionSetting"("aquariumId");

-- CreateIndex
CREATE INDEX "AquaWizConnectionSetting_credentialUpdatedByUserId_idx" ON "AquaWizConnectionSetting"("credentialUpdatedByUserId");

-- AddForeignKey
ALTER TABLE "AquaWizConnectionSetting" ADD CONSTRAINT "AquaWizConnectionSetting_aquariumId_fkey" FOREIGN KEY ("aquariumId") REFERENCES "Aquarium"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquaWizConnectionSetting" ADD CONSTRAINT "AquaWizConnectionSetting_credentialUpdatedByUserId_fkey" FOREIGN KEY ("credentialUpdatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The single settings row. Nothing is configured and nothing syncs until an admin saves the account on the settings page.
INSERT INTO "AquaWizConnectionSetting" (
  "id",
  "updatedAt"
) VALUES (
  'aquawiz',
  CURRENT_TIMESTAMP
);

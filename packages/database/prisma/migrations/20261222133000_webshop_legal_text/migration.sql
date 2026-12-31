-- the order confirmation's legal texts, edited in the OS settings instead of the code (acrobot 77757, 2026-12-22)
-- CreateTable
CREATE TABLE "WebshopLegalText" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "blockId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "updatedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebshopLegalText_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebshopLegalText_version_blockId_key" ON "WebshopLegalText"("version", "blockId");

-- CreateIndex
CREATE INDEX "WebshopLegalText_updatedByUserId_idx" ON "WebshopLegalText"("updatedByUserId");

-- AddForeignKey
ALTER TABLE "WebshopLegalText" ADD CONSTRAINT "WebshopLegalText_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

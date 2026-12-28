-- THE MPL DAY'S CLOSE, KEPT (card 0588e52b): when, who, the parcels with the Posta's indicative price, and the handover lists (their PDF is
-- in the document store). Three new tables, no existing row changes. The image before this one does not know them and runs with them.
-- CreateTable
CREATE TABLE "MplDayClose" (
    "id" TEXT NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL,
    "closedByUserId" TEXT,
    "refused" INTEGER NOT NULL DEFAULT 0,
    "manifestCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MplDayClose_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MplDayCloseParcel" (
    "id" TEXT NOT NULL,
    "dayCloseId" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "priceHuf" DECIMAL(12,2),

    CONSTRAINT "MplDayCloseParcel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MplDayCloseManifest" (
    "id" TEXT NOT NULL,
    "dayCloseId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storageKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MplDayCloseManifest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MplDayClose_closedAt_idx" ON "MplDayClose"("closedAt");

-- CreateIndex
CREATE INDEX "MplDayCloseParcel_dayCloseId_idx" ON "MplDayCloseParcel"("dayCloseId");

-- CreateIndex
CREATE INDEX "MplDayCloseParcel_trackingNumber_idx" ON "MplDayCloseParcel"("trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "MplDayCloseManifest_dayCloseId_position_key" ON "MplDayCloseManifest"("dayCloseId", "position");

-- AddForeignKey
ALTER TABLE "MplDayClose" ADD CONSTRAINT "MplDayClose_closedByUserId_fkey" FOREIGN KEY ("closedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MplDayCloseParcel" ADD CONSTRAINT "MplDayCloseParcel_dayCloseId_fkey" FOREIGN KEY ("dayCloseId") REFERENCES "MplDayClose"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MplDayCloseManifest" ADD CONSTRAINT "MplDayCloseManifest_dayCloseId_fkey" FOREIGN KEY ("dayCloseId") REFERENCES "MplDayClose"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

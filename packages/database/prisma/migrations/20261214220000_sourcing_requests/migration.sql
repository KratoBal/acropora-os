-- Beszerzéstámogatás S1 (task beszerzes-s1, card 7fdeb4bb): customer sourcing requests, their items and an append-only log.
-- Additive: three new tables and four enums, nothing existing changes. The CHECKs below are the rules the API also keeps,
-- so a write that skips the API cannot store a request the screens could not show.

-- CreateEnum
CREATE TYPE "SourcingRequestChannel" AS ENUM ('EMAIL', 'MESSENGER_COMPANY', 'MESSENGER_PRIVATE', 'IN_STORE', 'PHONE', 'OTHER');

-- CreateEnum
CREATE TYPE "SourcingItemStatus" AS ENUM ('NEW', 'RESEARCHING', 'PRICE_GIVEN', 'ACCEPTED', 'ORDERED', 'ARRIVED', 'CUSTOMER_NOTIFIED', 'HANDED_OVER', 'LOST');

-- CreateEnum
CREATE TYPE "SourcingLostReason" AS ENUM ('TOO_EXPENSIVE', 'UNAVAILABLE', 'CHANGED_MIND', 'NO_ANSWER', 'OTHER');

-- CreateEnum
CREATE TYPE "SourcingRequestLogKind" AS ENUM ('CREATED', 'ITEM_ADDED', 'ITEM_UPDATED', 'STATUS_CHANGED', 'NOTE');

-- CreateTable
CREATE TABLE "SourcingRequest" (
    "id" TEXT NOT NULL,
    "customerId" TEXT,
    "contactName" TEXT NOT NULL,
    "contactPhone" TEXT,
    "contactEmail" TEXT,
    "channel" "SourcingRequestChannel" NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ownerId" TEXT,
    "createdById" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourcingRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcingRequestItem" (
    "id" TEXT NOT NULL,
    "sourcingRequestId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "productId" TEXT,
    "description" TEXT,
    "species" TEXT,
    "size" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "supplierId" TEXT,
    "supplierName" TEXT,
    "purchasePrice" DECIMAL(12,0),
    "quotedPrice" DECIMAL(12,0),
    "expectedArrivalOn" DATE,
    "status" "SourcingItemStatus" NOT NULL DEFAULT 'NEW',
    "statusChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lostReason" "SourcingLostReason",
    "lostNote" TEXT,

    CONSTRAINT "SourcingRequestItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcingRequestLog" (
    "id" TEXT NOT NULL,
    "sourcingRequestId" TEXT NOT NULL,
    "itemId" TEXT,
    "kind" "SourcingRequestLogKind" NOT NULL,
    "fromStatus" "SourcingItemStatus",
    "toStatus" "SourcingItemStatus",
    "channel" "SourcingRequestChannel",
    "text" TEXT,
    "payload" JSONB,
    "actorUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourcingRequestLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SourcingRequest_receivedAt_idx" ON "SourcingRequest"("receivedAt");

-- CreateIndex
CREATE INDEX "SourcingRequest_ownerId_receivedAt_idx" ON "SourcingRequest"("ownerId", "receivedAt");

-- CreateIndex
CREATE INDEX "SourcingRequest_customerId_idx" ON "SourcingRequest"("customerId");

-- CreateIndex
CREATE INDEX "SourcingRequestItem_status_expectedArrivalOn_idx" ON "SourcingRequestItem"("status", "expectedArrivalOn");

-- CreateIndex
CREATE INDEX "SourcingRequestItem_productId_idx" ON "SourcingRequestItem"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "SourcingRequestItem_sourcingRequestId_position_key" ON "SourcingRequestItem"("sourcingRequestId", "position");

-- CreateIndex
CREATE INDEX "SourcingRequestLog_sourcingRequestId_createdAt_idx" ON "SourcingRequestLog"("sourcingRequestId", "createdAt");

-- AddForeignKey
ALTER TABLE "SourcingRequest" ADD CONSTRAINT "SourcingRequest_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequest" ADD CONSTRAINT "SourcingRequest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequest" ADD CONSTRAINT "SourcingRequest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_sourcingRequestId_fkey" FOREIGN KEY ("sourcingRequestId") REFERENCES "SourcingRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequestLog" ADD CONSTRAINT "SourcingRequestLog_sourcingRequestId_fkey" FOREIGN KEY ("sourcingRequestId") REFERENCES "SourcingRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequestLog" ADD CONSTRAINT "SourcingRequestLog_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "SourcingRequestItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcingRequestLog" ADD CONSTRAINT "SourcingRequestLog_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- An item always says what was asked: a free-text description (for a catalogue product, its name at entry) or a species.
ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_has_subject"
  CHECK ("description" IS NOT NULL OR "species" IS NOT NULL);

ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_quantity_positive"
  CHECK ("quantity" > 0);

ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_prices_not_negative"
  CHECK (("purchasePrice" IS NULL OR "purchasePrice" >= 0) AND ("quotedPrice" IS NULL OR "quotedPrice" >= 0));

-- A lost item has its reason, and only a lost item has one (reopening clears it).
ALTER TABLE "SourcingRequestItem" ADD CONSTRAINT "SourcingRequestItem_lost_has_reason"
  CHECK (("status" = 'LOST') = ("lostReason" IS NOT NULL));

-- A status change always names where it went.
ALTER TABLE "SourcingRequestLog" ADD CONSTRAINT "SourcingRequestLog_status_change_has_to_status"
  CHECK ("kind" <> 'STATUS_CHANGED' OR "toStatus" IS NOT NULL);

-- The till return (card 0beddccf): a sale's lines, or a part of them, come back. Its own record on its own day; the sale itself does
-- not change. `PosSaleLineStock` is written by every new sale from now on: what one line took off the stock (no backfill, an older
-- sale is read by the narrower rule in pos-return.rules.ts).
-- Additive only: one enum value and four new tables.
-- AlterEnum
ALTER TYPE "UnasStockSyncSourceProcess" ADD VALUE 'POS_RETURN';

-- CreateTable
CREATE TABLE "PosSaleLineStock" (
    "id" TEXT NOT NULL,
    "salesOrderLineId" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "unit" TEXT NOT NULL,

    CONSTRAINT "PosSaleLineStock_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosReturn" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "performedById" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "refundMethod" "PosPaymentMethod" NOT NULL,
    "totalGross" DECIMAL(19,4) NOT NULL,
    "note" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PosReturn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosReturnLine" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "salesOrderLineId" TEXT NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "gross" DECIMAL(19,4) NOT NULL,
    "restock" BOOLEAN NOT NULL,

    CONSTRAINT "PosReturnLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PosReturnStock" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "returnLineId" TEXT,
    "variantId" TEXT NOT NULL,
    "quantity" DECIMAL(19,6) NOT NULL,
    "unit" TEXT NOT NULL,
    "restocked" BOOLEAN NOT NULL,

    CONSTRAINT "PosReturnStock_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PosSaleLineStock_variantId_idx" ON "PosSaleLineStock"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "PosSaleLineStock_salesOrderLineId_variantId_key" ON "PosSaleLineStock"("salesOrderLineId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "PosReturn_number_key" ON "PosReturn"("number");

-- CreateIndex
CREATE UNIQUE INDEX "PosReturn_requestKey_key" ON "PosReturn"("requestKey");

-- CreateIndex
CREATE INDEX "PosReturn_salesOrderId_idx" ON "PosReturn"("salesOrderId");

-- CreateIndex
CREATE INDEX "PosReturn_occurredAt_idx" ON "PosReturn"("occurredAt");

-- CreateIndex
CREATE INDEX "PosReturn_performedById_idx" ON "PosReturn"("performedById");

-- CreateIndex
CREATE INDEX "PosReturnLine_salesOrderLineId_idx" ON "PosReturnLine"("salesOrderLineId");

-- CreateIndex
CREATE UNIQUE INDEX "PosReturnLine_returnId_salesOrderLineId_key" ON "PosReturnLine"("returnId", "salesOrderLineId");

-- CreateIndex
CREATE INDEX "PosReturnStock_returnId_idx" ON "PosReturnStock"("returnId");

-- CreateIndex
CREATE INDEX "PosReturnStock_returnLineId_idx" ON "PosReturnStock"("returnLineId");

-- CreateIndex
CREATE INDEX "PosReturnStock_variantId_idx" ON "PosReturnStock"("variantId");

-- AddForeignKey
ALTER TABLE "PosSaleLineStock" ADD CONSTRAINT "PosSaleLineStock_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "SalesOrderLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosSaleLineStock" ADD CONSTRAINT "PosSaleLineStock_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturn" ADD CONSTRAINT "PosReturn_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturn" ADD CONSTRAINT "PosReturn_performedById_fkey" FOREIGN KEY ("performedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturnLine" ADD CONSTRAINT "PosReturnLine_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "PosReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturnLine" ADD CONSTRAINT "PosReturnLine_salesOrderLineId_fkey" FOREIGN KEY ("salesOrderLineId") REFERENCES "SalesOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturnStock" ADD CONSTRAINT "PosReturnStock_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "PosReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturnStock" ADD CONSTRAINT "PosReturnStock_returnLineId_fkey" FOREIGN KEY ("returnLineId") REFERENCES "PosReturnLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PosReturnStock" ADD CONSTRAINT "PosReturnStock_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


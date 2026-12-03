-- A bolti eladás hűségpont-jóváírása (e295215d, 3. szelet; Balázs 2026-12-02: a bolti és a webshop pont közös egyenleg). Új tábla és
-- enum, semmi meglévő nem változik. Egy sor minden vevővel rögzített POS eladáshoz: mit kell jóváírni, mennyit, és hol tart (a
-- főkönyv a webshopé), hogy egy kiesett webshop-kapcsolat után újra lehessen próbálni.
-- ROLLBACK: DROP TABLE "PosLoyaltyAccrual"; DROP TYPE "PosLoyaltyAccrualState";
-- CreateEnum
CREATE TYPE "PosLoyaltyAccrualState" AS ENUM ('PENDING', 'DONE', 'SKIPPED');

-- CreateTable
CREATE TABLE "PosLoyaltyAccrual" (
    "id" TEXT NOT NULL,
    "salesOrderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "basisGross" DECIMAL(19,4) NOT NULL,
    "percent" INTEGER NOT NULL,
    "points" INTEGER NOT NULL,
    "state" "PosLoyaltyAccrualState" NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "medusaCustomerId" TEXT,
    "entryId" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "accruedAt" TIMESTAMP(3),

    CONSTRAINT "PosLoyaltyAccrual_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PosLoyaltyAccrual_salesOrderId_key" ON "PosLoyaltyAccrual"("salesOrderId");

-- CreateIndex
CREATE INDEX "PosLoyaltyAccrual_state_updatedAt_idx" ON "PosLoyaltyAccrual"("state", "updatedAt");

-- AddForeignKey
ALTER TABLE "PosLoyaltyAccrual" ADD CONSTRAINT "PosLoyaltyAccrual_salesOrderId_fkey" FOREIGN KEY ("salesOrderId") REFERENCES "SalesOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


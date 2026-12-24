-- The laboratory's letter of an organic ICP report and its approved Hungarian summary (card d9f9761f).
-- CreateTable
CREATE TABLE "IcpLabLetter" (
    "reportId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "aiInput" TEXT,
    "aiDraft" TEXT,
    "aiModel" TEXT,
    "aiRequestedAt" TIMESTAMP(3),
    "draftText" TEXT,
    "approvedText" TEXT,
    "requestedById" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IcpLabLetter_pkey" PRIMARY KEY ("reportId")
);

-- AddForeignKey
ALTER TABLE "IcpLabLetter" ADD CONSTRAINT "IcpLabLetter_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "IcpReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IcpLabLetter" ADD CONSTRAINT "IcpLabLetter_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IcpLabLetter" ADD CONSTRAINT "IcpLabLetter_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

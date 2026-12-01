-- A kutatási kérdés (kártya 77f91576, R1). Bővítő: új tábla, és a felderítő futás egy NULL-ozható oszlopot kap; a meglévő futások
-- (a kérdés-modell előttiek) NULL-lal maradnak.

-- CreateTable
CREATE TABLE "KnowledgeResearchQuestion" (
    "id" TEXT NOT NULL,
    "question" VARCHAR(500) NOT NULL,
    "searchTerms" TEXT[],
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeResearchQuestion_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "KnowledgeDiscoveryRun" ADD COLUMN "questionId" TEXT;

-- CreateIndex
CREATE INDEX "KnowledgeResearchQuestion_createdById_idx" ON "KnowledgeResearchQuestion"("createdById");

-- CreateIndex
CREATE INDEX "KnowledgeResearchQuestion_createdAt_idx" ON "KnowledgeResearchQuestion"("createdAt");

-- CreateIndex
CREATE INDEX "KnowledgeDiscoveryRun_questionId_idx" ON "KnowledgeDiscoveryRun"("questionId");

-- AddForeignKey
ALTER TABLE "KnowledgeResearchQuestion" ADD CONSTRAINT "KnowledgeResearchQuestion_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeDiscoveryRun" ADD CONSTRAINT "KnowledgeDiscoveryRun_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "KnowledgeResearchQuestion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

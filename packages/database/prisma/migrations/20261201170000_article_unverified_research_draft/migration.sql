-- Unverified research draft as the origin of an article (card 77f91576, R3): additive column, written only on creation.
ALTER TABLE "ArticleBody" ADD COLUMN "unverifiedResearchDraftId" TEXT;

CREATE INDEX "ArticleBody_unverifiedResearchDraftId_idx" ON "ArticleBody"("unverifiedResearchDraftId");

ALTER TABLE "ArticleBody" ADD CONSTRAINT "ArticleBody_unverifiedResearchDraftId_fkey" FOREIGN KEY ("unverifiedResearchDraftId") REFERENCES "KnowledgeResearchDraft"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

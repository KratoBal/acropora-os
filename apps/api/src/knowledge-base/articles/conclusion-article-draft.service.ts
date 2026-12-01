import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { ClaimStoreRepository } from "../claims/claim-store.repository.js";
import { sentenceHash } from "./article-citation.js";
import {
  conclusionArticleDraft,
  DRAFT_FORMATS,
  draftFormat,
  draftTitle,
  type DraftFormat,
} from "./conclusion-article-draft.js";

/** A létrehozott vázlat: a tartalom-tétel, a címe, és hány mondat kapott hivatkozást. */
export interface ConclusionArticleDraftResult {
  contentId: string;
  title: string;
  citations: number;
}

export class DraftConclusionNotFound extends Error {}
export class DraftConclusionConflict extends Error {}

export interface ConclusionArticleDraftStore {
  create(
    conclusionId: string,
    userId: string,
    format?: DraftFormat,
  ): Promise<ConclusionArticleDraftResult>;
}

export const CONCLUSION_ARTICLE_DRAFT_STORE = Symbol(
  "CONCLUSION_ARTICLE_DRAFT_STORE",
);

/**
 * A VÁZLAT EGY TRANZAKCIÓBAN (kártya 77f91576, R2; a forgatókönyv R4): a tartalom-tétel (ARTICLE vagy VIDEO_SCRIPT, DRAFTING, a kérő a szerzője, mint a Tartalom kézi
 * „új” útján), a cikktörzs csatorna nélkül (a csatornát és a megfogalmazást a szerkesztő adja), a hivatkozások és egy audit-sor.
 * A következtetés állapotát és az állítások VERIFIED voltát a tranzakción BELÜL olvassa újra: egy közben visszavont következtetésből
 * vagy egy közben visszaminősített állításra nem készül hivatkozás. Az állítások címe a tudástár saját címe
 * (`ClaimStoreRepository.detail`), a tranzakció előtt olvasva (az csak megjelenítés; a hivatkozás joga a benti olvasáson múlik).
 */
export class PrismaConclusionArticleDraftStore implements ConclusionArticleDraftStore {
  private readonly claims = new ClaimStoreRepository();

  async create(
    conclusionId: string,
    userId: string,
    format: DraftFormat = "ARTICLE",
  ): Promise<ConclusionArticleDraftResult> {
    const before = await prisma.knowledgeConclusion.findUnique({
      where: { id: conclusionId },
      select: { claims: { select: { claimId: true } } },
    });
    if (!before)
      throw new DraftConclusionNotFound("Nincs ilyen következtetés.");
    const titles = new Map<string, string>();
    for (const { claimId } of before.claims) {
      const detail = await this.claims.detail(claimId).catch(() => null);
      if (detail) titles.set(claimId, detail.title);
    }

    return prisma.$transaction(async (tx) => {
      const conclusion = await tx.knowledgeConclusion.findUnique({
        where: { id: conclusionId },
        select: {
          id: true,
          text: true,
          reasoning: true,
          status: true,
          claims: {
            orderBy: { claimId: "asc" },
            select: { claim: { select: { id: true, status: true } } },
          },
        },
      });
      if (!conclusion)
        throw new DraftConclusionNotFound("Nincs ilyen következtetés.");
      if (conclusion.status !== "APPROVED")
        throw new DraftConclusionConflict(
          "Cikkvázlat csak jóváhagyott következtetésből készülhet.",
        );
      const claims = conclusion.claims
        .map((c) => c.claim)
        .filter((c) => c.status === "VERIFIED" && titles.has(c.id))
        .map((c) => ({ id: c.id, title: titles.get(c.id)! }));

      const item = await tx.contentItem.create({
        data: {
          title: draftTitle(conclusion.text),
          channel: format,
          state: "DRAFTING",
          authorId: userId,
        },
        select: { id: true },
      });
      const draft = conclusionArticleDraft({
        conclusion,
        claims,
        slugSuffix: item.id,
        format,
      });
      await tx.articleBody.create({
        data: {
          contentId: item.id,
          slug: draft.slug,
          excerpt: draft.excerpt,
          bodyHtml: draft.bodyHtml,
          channels: [],
          updatedById: userId,
          // the first citation makes it a knowledge article, for good (as `ArticleCitationRepository.add` does)
          knowledgeSince: draft.citations.length ? new Date() : null,
        },
      });
      if (draft.citations.length)
        await tx.articleCitation.createMany({
          data: draft.citations.map((c) => ({
            contentId: item.id,
            sentence: c.sentence,
            sentenceHash: sentenceHash(c.sentence),
            kind: c.kind,
            targetKey: c.targetId,
            claimId: c.kind === "CLAIM" ? c.targetId : null,
            conclusionId: c.kind === "CONCLUSION" ? c.targetId : null,
            createdById: userId,
          })),
        });
      await tx.auditLog.create({
        data: {
          userId,
          action: "ARTICLE_DRAFT_FROM_CONCLUSION",
          entityType: "ContentItem",
          entityId: item.id,
          metadata: {
            conclusionId,
            format,
            claimIds: claims.map((c) => c.id),
            citations: draft.citations.length,
          },
        },
      });
      return {
        contentId: item.id,
        title: draft.title,
        citations: draft.citations.length,
      };
    });
  }
}

@Injectable()
export class ConclusionArticleDraftService {
  private readonly store: ConclusionArticleDraftStore;

  constructor(
    @Optional()
    @Inject(CONCLUSION_ARTICLE_DRAFT_STORE)
    store: ConclusionArticleDraftStore | null = null,
  ) {
    this.store = store ?? new PrismaConclusionArticleDraftStore();
  }

  async create(
    conclusionId: string,
    user: AuthenticatedUser,
    requestedFormat?: unknown,
  ): Promise<ConclusionArticleDraftResult> {
    const format = draftFormat(requestedFormat);
    if (!format)
      throw new BadRequestException(
        `format: ${DRAFT_FORMATS.join(" vagy ")}, vagy elhagyva (cikk).`,
      );
    try {
      return await this.store.create(conclusionId, user.id, format);
    } catch (error) {
      if (error instanceof DraftConclusionNotFound)
        throw new NotFoundException(error.message);
      if (error instanceof DraftConclusionConflict)
        throw new ConflictException(error.message);
      throw error;
    }
  }
}

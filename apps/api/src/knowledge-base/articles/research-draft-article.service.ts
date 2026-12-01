import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { DISCOVERY_SWITCH_ENV } from "../discovery/discovery-run.js";
import { draftTitle } from "./conclusion-article-draft.js";
import {
  draftSourcesOf,
  unverifiedArticleDraft,
} from "./research-draft-article.js";

/** A létrehozott ellenőrizetlen vázlat: a tartalom-tétel és a címe. */
export interface UnverifiedArticleResult {
  contentId: string;
  title: string;
}

export class UnverifiedDraftNotFound extends Error {}
export class UnverifiedDraftConflict extends Error {}

export interface UnverifiedArticleStore {
  create(draftId: string, userId: string): Promise<UnverifiedArticleResult>;
}

export const UNVERIFIED_ARTICLE_STORE = Symbol("UNVERIFIED_ARTICLE_STORE");

/**
 * AZ ELLENŐRIZETLEN VÁZLAT EGY TRANZAKCIÓBAN (kártya 77f91576, R3): a tartalom-tétel (ARTICLE, DRAFTING, a kérő a szerzője),
 * a cikktörzs csatorna nélkül, TUDÁSCIKKKÉNT (`knowledgeSince`: a jóváhagyás tiszta hivatkozás-jelentést kér, a pilotban
 * nincs közzététel) és a forrás-vázlat jelölésével (`unverifiedResearchDraftId`, amit semmi nem vesz vissza), és egy
 * audit-sor. Hivatkozás nem készül: a vázlat egyetlen mondata sem áll ellenőrzött állításon. Csak kész (DRAFT) vázlatból,
 * aminek van összefoglalója; a vázlat állapotát a tranzakción belül olvassa.
 */
export class PrismaUnverifiedArticleStore implements UnverifiedArticleStore {
  async create(
    draftId: string,
    userId: string,
  ): Promise<UnverifiedArticleResult> {
    return prisma.$transaction(async (tx) => {
      const draft = await tx.knowledgeResearchDraft.findUnique({
        where: { id: draftId },
        select: {
          id: true,
          question: true,
          summary: true,
          sources: true,
          status: true,
        },
      });
      if (!draft)
        throw new UnverifiedDraftNotFound("Nincs ilyen kutatási vázlat.");
      if (draft.status !== "DRAFT" || !draft.summary?.trim())
        throw new UnverifiedDraftConflict(
          "Csak kész, összefoglalóval bíró kutatási vázlatból készülhet cikkvázlat.",
        );
      const item = await tx.contentItem.create({
        data: {
          title: draftTitle(draft.question),
          channel: "ARTICLE",
          state: "DRAFTING",
          authorId: userId,
        },
        select: { id: true },
      });
      const article = unverifiedArticleDraft({
        question: draft.question,
        summary: draft.summary,
        sources: draftSourcesOf(draft.sources),
        slugSuffix: item.id,
      });
      await tx.articleBody.create({
        data: {
          contentId: item.id,
          slug: article.slug,
          excerpt: article.excerpt,
          bodyHtml: article.bodyHtml,
          channels: [],
          updatedById: userId,
          // a knowledge article from the start: its approval asks for a clean citation report, and the pilot publishes none
          knowledgeSince: new Date(),
          unverifiedResearchDraftId: draft.id,
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          action: "ARTICLE_DRAFT_FROM_UNVERIFIED_RESEARCH",
          entityType: "ContentItem",
          entityId: item.id,
          metadata: { researchDraftId: draft.id },
        },
      });
      return { contentId: item.id, title: article.title };
    });
  }
}

@Injectable()
export class UnverifiedArticleService {
  private readonly store: UnverifiedArticleStore;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    @Optional()
    @Inject(UNVERIFIED_ARTICLE_STORE)
    store: UnverifiedArticleStore | null = null,
    @Optional()
    @Inject("UNVERIFIED_ARTICLE_ENV")
    env: NodeJS.ProcessEnv | null = null,
  ) {
    this.store = store ?? new PrismaUnverifiedArticleStore();
    this.env = env ?? process.env;
  }

  /** Csak ahol a kutatás kapcsolója be van (a teszten); élesben ki, ott 403, mint a vázlat indításánál. */
  async create(
    draftId: string,
    user: AuthenticatedUser,
  ): Promise<UnverifiedArticleResult> {
    if (this.env[DISCOVERY_SWITCH_ENV] !== "on")
      throw new ForbiddenException(
        "A kutatási vázlat a Tartalomba csak ott kerülhet, ahol a kutatás be van kapcsolva.",
      );
    try {
      return await this.store.create(draftId, user.id);
    } catch (error) {
      if (error instanceof UnverifiedDraftNotFound)
        throw new NotFoundException(error.message);
      if (error instanceof UnverifiedDraftConflict)
        throw new ConflictException(error.message);
      throw error;
    }
  }
}

import {
  BadRequestException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { KnowledgeDiscoveryService } from "../discovery/discovery-run.service.js";
import {
  discoveryInputFor,
  parseResearchQuestion,
  type ResearchQuestionInput,
} from "./research-question.js";

/** A lista sora: a kérdés, a kifejezései, és a legutóbbi felderítése, ha van. */
export interface ResearchQuestionRow {
  id: string;
  question: string;
  searchTerms: string[];
  createdAt: string;
  createdBy: string;
  latestRun: {
    id: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    sourcesCreated: number;
  } | null;
}

export interface ResearchQuestionStore {
  create(
    value: ResearchQuestionInput,
    createdById: string,
  ): Promise<{ id: string }>;
  find(id: string): Promise<ResearchQuestionInput | null>;
  list(limit: number): Promise<ResearchQuestionRow[]>;
}

export const RESEARCH_QUESTION_STORE = Symbol("RESEARCH_QUESTION_STORE");
export const QUESTION_LIST_LIMIT = 50;

export class PrismaResearchQuestionStore implements ResearchQuestionStore {
  async create(value: ResearchQuestionInput, createdById: string) {
    return prisma.knowledgeResearchQuestion.create({
      data: {
        question: value.question,
        searchTerms: value.searchTerms,
        createdById,
      },
      select: { id: true },
    });
  }

  async find(id: string) {
    return prisma.knowledgeResearchQuestion.findUnique({
      where: { id },
      select: { question: true, searchTerms: true },
    });
  }

  async list(limit: number): Promise<ResearchQuestionRow[]> {
    const rows = await prisma.knowledgeResearchQuestion.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
      select: {
        id: true,
        question: true,
        searchTerms: true,
        createdAt: true,
        createdBy: { select: { displayName: true } },
        discoveryRuns: {
          orderBy: [{ startedAt: "desc" }, { id: "desc" }],
          take: 1,
          select: {
            id: true,
            status: true,
            startedAt: true,
            finishedAt: true,
            sourcesCreated: true,
          },
        },
      },
    });
    return rows.map((row) => {
      const run = row.discoveryRuns[0];
      return {
        id: row.id,
        question: row.question,
        searchTerms: row.searchTerms,
        createdAt: row.createdAt.toISOString(),
        createdBy: row.createdBy.displayName,
        latestRun: run
          ? {
              id: run.id,
              status: run.status,
              startedAt: run.startedAt.toISOString(),
              finishedAt: run.finishedAt?.toISOString() ?? null,
              sourcesCreated: run.sourcesCreated,
            }
          : null,
      };
    });
  }
}

/** Mi lett a felderítéssel a kérdés felvételekor: elindult a futás azonosítójával, vagy nem, és miért nem. */
export type DiscoveryOutcome =
  { started: true; runId: string } | { started: false; reason: string };

/**
 * A KUTATÁSI KÉRDÉSEK (kártya 77f91576, R1). A felvétel a kérdést MINDIG eltárolja, és utána indítja a felderítést. Ha a felderítés
 * nem indulhat (a kapcsoló ki van kapcsolva, vagy már fut egy, vagy egy B módú tervezet fut: egyszerre egy), a kérdés NEM vész el:
 * a válasz kimondja az okot, és a kérdés listájából később indítható (`startDiscovery`). Egy kérdés-szöveg egy várakozó futás miatt
 * ne kelljen újra begépelni.
 */
@Injectable()
export class ResearchQuestionService {
  private readonly store: ResearchQuestionStore;

  constructor(
    private readonly discovery: KnowledgeDiscoveryService,
    @Optional()
    @Inject(RESEARCH_QUESTION_STORE)
    store: ResearchQuestionStore | null = null,
  ) {
    this.store = store ?? new PrismaResearchQuestionStore();
  }

  async create(
    body: unknown,
    user: AuthenticatedUser,
  ): Promise<{ id: string; discovery: DiscoveryOutcome }> {
    const parsed = parseResearchQuestion(body);
    if (!parsed.ok) throw new BadRequestException(parsed.problems);
    const { id } = await this.store.create(parsed.value, user.id);
    return { id, discovery: await this.tryStart(id, parsed.value, user) };
  }

  list(): Promise<ResearchQuestionRow[]> {
    return this.store.list(QUESTION_LIST_LIMIT);
  }

  /** Egy meglévő kérdés felderítése újra (vagy először, ha a felvételkor nem indulhatott); a hiba itt rendes HTTP-hiba. */
  async startDiscovery(
    id: string,
    user: AuthenticatedUser,
  ): Promise<{ id: string; status: "RUNNING" }> {
    const value = await this.store.find(id);
    if (!value) throw new NotFoundException("Nincs ilyen kutatási kérdés.");
    return this.discovery.start(discoveryInputFor(value), user, id);
  }

  private async tryStart(
    id: string,
    value: ResearchQuestionInput,
    user: AuthenticatedUser,
  ): Promise<DiscoveryOutcome> {
    try {
      const run = await this.discovery.start(
        discoveryInputFor(value),
        user,
        id,
      );
      return { started: true, runId: run.id };
    } catch (error) {
      // a felderítés saját, okot mondó elutasítása (kikapcsolva, már fut egy): a kérdés megmarad; minden más hiba fölfelé megy
      if (
        error instanceof HttpException &&
        [403, 409].includes(error.getStatus())
      )
        return { started: false, reason: String(error.message) };
      throw error;
    }
  }
}

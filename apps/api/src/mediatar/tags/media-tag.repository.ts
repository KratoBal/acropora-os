import { Injectable } from "@nestjs/common";
import { prisma, Prisma } from "@acropora/database";
import {
  mediaFileNameSortKey,
  mediaTaxonAncestors,
  type MediaLibrarySort,
  type MediaTagKind,
  type MediaTagMatch,
  type MediaTagView,
  type MediaTaxonLevel,
} from "@acropora/types";

import type { TaggerTag } from "./media-tagger.js";
import { withoutParentTaxa, unsureSpeciesAsGenus } from "./taxon-chain.js";

export interface MediaTagRow {
  id: string;
  assetId: string;
  kind: MediaTagKind;
  key: string;
  level: MediaTaxonLevel | null;
  confidence: MediaTagView["confidence"];
  source: MediaTagView["source"];
  rejectedAt: Date | null;
}

export interface MediaTaggingRunRow {
  assetId: string;
  model: string;
  promptVersion: string;
  imageSize: string;
  detail: string;
  status: "DONE" | "REFUSED" | "FAILED";
  errorCode: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  ms: number | null;
  answerKeys: string[];
  /** PART:REFUSAL:KEY of what the answer dropped, closed form, at most 20 (card ce7a1796). */
  droppedKeys?: string[];
  applied: boolean;
  createdById: string | null;
  updatedAt?: Date;
  /** Read back only: how many times this call failed. */
  failures?: number;
}

export interface MediaTaggingBatchRow {
  day: string;
  startedAt: Date;
  finishedAt: Date | null;
  considered: number;
  alreadyDone: number;
  sent: number;
  done: number;
  refused: number;
  failed: number;
  skipped: number;
  inputTokens: number;
  outputTokens: number;
  stopReason: string | null;
}

/** After this many failed calls a picture is not sent by the scheduled run any more (a person can still start one). */
export const MAX_FAILURES_PER_PICTURE = 3;
/** A failed picture waits this long before the scheduled run sends it again. */
export const FAILURE_BACKOFF_MS = 24 * 60 * 60_000;

const TAG_SELECT = {
  id: true,
  assetId: true,
  kind: true,
  key: true,
  level: true,
  confidence: true,
  source: true,
  rejectedAt: true,
} as const;

/** The quality key's axis: one AI value per axis. */

/**
 * THE DATABASE SIDE OF THE TAGS (mediatar-ai-cimkezes). The only place that touches `MediaAssetTag` and `MediaTaggingRun`, so the
 * service can be tested against a fake. A row holds the library's asset id and a list key, nothing of the picture.
 */
@Injectable()
export class MediaTagRepository {
  listByAsset(assetId: string): Promise<MediaTagRow[]> {
    return prisma.mediaAssetTag.findMany({
      where: { assetId },
      orderBy: [{ kind: "asc" }, { key: "asc" }, { source: "asc" }],
      select: TAG_SELECT,
    });
  }

  findById(id: string): Promise<MediaTagRow | null> {
    return prisma.mediaAssetTag.findUnique({
      where: { id },
      select: TAG_SELECT,
    });
  }

  /** A person's tag; the same key twice is one row, and `created` says whether this call made it. */
  async addHuman(input: {
    assetId: string;
    kind: MediaTagKind;
    key: string;
    level: MediaTaxonLevel | null;
    createdById: string;
  }): Promise<{ row: MediaTagRow; created: boolean }> {
    try {
      const row = await prisma.mediaAssetTag.create({
        data: { ...input, source: "HUMAN" },
        select: TAG_SELECT,
      });
      return { row, created: true };
    } catch (error) {
      if (!(
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ))
        throw error;
      const row = await prisma.mediaAssetTag.findUniqueOrThrow({
        where: {
          assetId_kind_key_source: {
            assetId: input.assetId,
            kind: input.kind,
            key: input.key,
            source: "HUMAN",
          },
        },
        select: TAG_SELECT,
      });
      return { row, created: false };
    }
  }

  setRejected(
    id: string,
    rejected: { at: Date; byId: string } | null,
  ): Promise<MediaTagRow> {
    return prisma.mediaAssetTag.update({
      where: { id },
      data: {
        rejectedAt: rejected?.at ?? null,
        rejectedById: rejected?.byId ?? null,
      },
      select: TAG_SELECT,
    });
  }

  /** Removes a person's tag; false when there was none. Never an AI tag: those are turned down, not deleted. */
  async removeHuman(id: string): Promise<boolean> {
    const done = await prisma.mediaAssetTag.deleteMany({
      where: { id, source: "HUMAN" },
    });
    return done.count > 0;
  }

  /**
   * THE PICTURES OF A TAG EXPRESSION (card 5fe0bd74), a page of ids and the exact total. A term is a kind and the keys it finds (a taxon
   * with everything under it: the service expands it). `any`: a picture with a tag of any term. `all`: a picture with a tag of EVERY
   * term, measured term by term (`bool_or` per term), so one tag that falls under two terms (a genus and its species asked together)
   * counts for both. Only a person's tag or an AI tag nobody turned down counts, as in the one-tag search.
   *
   * THE SCOPE (`TagExpressionScope`): `within` narrows everything to these pictures (an album's); a collection (card b4058c7e, murena
   * 68907) adds its pictures put in by hand (`alsoInclude`) and takes out the ones taken out by hand (`except`). The set is
   * (the expression's pictures OR alsoInclude) MINUS except, and the total is that set's.
   *
   * The order: by the date taken (newest or oldest first) or the file name from `MediaAssetFact`, a picture whose facts are not known
   * yet last; without one, the latest tagging first, as before, and a picture only put in by hand (no tagging) last. The asset id
   * breaks every tie, so the pages are stable.
   */
  async assetIdsMatching(
    expression: TagExpressionKeys,
    page: number,
    size: number,
    scope: TagExpressionScope = {},
    sort?: MediaLibrarySort,
  ): Promise<{ ids: string[]; total: number }> {
    const matched = memberSql(expression, scope);
    if (!matched) return { ids: [], total: 0 };
    const order =
      sort === "newest"
        ? Prisma.sql`f."takenAt" DESC NULLS LAST`
        : sort === "oldest"
          ? Prisma.sql`f."takenAt" ASC NULLS LAST`
          : sort === "name"
            ? // code point order ("C"), the same the library path compares the key in, whatever the database's collation
              Prisma.sql`f."fileNameKey" COLLATE "C" ASC NULLS LAST`
            : Prisma.sql`m."latest" DESC NULLS LAST`;
    const [rows, counted] = await Promise.all([
      prisma.$queryRaw<{ assetId: string }[]>(Prisma.sql`
        WITH m AS (${matched})
        SELECT m."assetId" FROM m LEFT JOIN "MediaAssetFact" f ON f."assetId" = m."assetId"
        ORDER BY ${order}, m."assetId" ASC
        LIMIT ${size} OFFSET ${(page - 1) * size}`),
      prisma.$queryRaw<{ total: bigint }[]>(Prisma.sql`
        WITH m AS (${matched}) SELECT COUNT(*) AS total FROM m`),
    ]);
    return {
      ids: rows.map((row) => row.assetId),
      total: Number(counted[0]?.total ?? 0),
    };
  }

  /** The pictures of an expression whose facts the OS does not know yet, at most `limit`: the search reads them from the library first. */
  async assetIdsWithoutFacts(
    expression: TagExpressionKeys,
    limit: number,
    scope: TagExpressionScope = {},
  ): Promise<string[]> {
    const matched = memberSql(expression, scope);
    if (!matched) return [];
    const rows = await prisma.$queryRaw<{ assetId: string }[]>(Prisma.sql`
      WITH m AS (${matched})
      SELECT m."assetId" FROM m LEFT JOIN "MediaAssetFact" f ON f."assetId" = m."assetId"
      WHERE f."assetId" IS NULL
      ORDER BY m."assetId" ASC
      LIMIT ${limit}`);
    return rows.map((row) => row.assetId);
  }

  /**
   * The pictures of an expression whose facts are OLDER than `olderThanMs` (the last time the library was read for them, `updatedAt`), oldest
   * first, at most `limit` (card 5fe0bd74, mediatar-teny-frissites): the ordered search reads them again, so a renamed or re-dated picture, or one the
   * library lost, does not keep its old name or date for ever. A picture with no facts at all is `assetIdsWithoutFacts`'s, not this one's.
   */
  async assetIdsWithStaleFacts(
    expression: TagExpressionKeys,
    limit: number,
    olderThanMs: number,
    scope: TagExpressionScope = {},
  ): Promise<string[]> {
    const matched = memberSql(expression, scope);
    if (!matched) return [];
    const rows = await prisma.$queryRaw<{ assetId: string }[]>(Prisma.sql`
      WITH m AS (${matched})
      SELECT m."assetId" FROM m JOIN "MediaAssetFact" f ON f."assetId" = m."assetId"
      -- the column is a UTC timestamp without a zone (Prisma writes it), so now() is taken in UTC too
      WHERE f."updatedAt" < (now() AT TIME ZONE 'UTC') - ${olderThanMs}::double precision * interval '1 millisecond'
      ORDER BY f."updatedAt" ASC, m."assetId" ASC
      LIMIT ${limit}`);
    return rows.map((row) => row.assetId);
  }

  /** The facts the OS holds of these pictures, by asset id (a picture with none is not in the map). */
  async factsOf(
    assetIds: readonly string[],
  ): Promise<Map<string, MediaAssetFactRow>> {
    if (assetIds.length === 0) return new Map();
    const rows = await prisma.mediaAssetFact.findMany({
      where: { assetId: { in: [...assetIds] } },
      select: { assetId: true, fileName: true, takenAt: true },
    });
    return new Map(rows.map((row) => [row.assetId, row]));
  }

  /** The library was read for these pictures and showed what the OS already holds: the facts are fresh again (`updatedAt` is the last reading). */
  async touchFacts(assetIds: readonly string[]): Promise<void> {
    if (assetIds.length === 0) return;
    await prisma.mediaAssetFact.updateMany({
      where: { assetId: { in: [...assetIds] } },
      data: { updatedAt: new Date() },
    });
  }

  /** What the library said of these pictures (a picture it did not have: no name, no date). A later reading overwrites an earlier one. */
  async saveFacts(facts: readonly MediaAssetFactRow[]): Promise<void> {
    if (facts.length === 0) return;
    await prisma.$transaction(
      facts.map((fact) =>
        prisma.mediaAssetFact.upsert({
          where: { assetId: fact.assetId },
          create: { ...fact, fileNameKey: nameKey(fact.fileName) },
          update: {
            fileName: fact.fileName,
            fileNameKey: nameKey(fact.fileName),
            takenAt: fact.takenAt,
          },
        }),
      ),
    );
  }

  /**
   * THE LIBRARY ANSWERED not_found FOR THESE PICTURES (see `MediaAssetMissing`): a new row starts at one sighting, a known one gets
   * the latest moment and one more. The moment is written here, in UTC like every Prisma date, so the search's window compares like
   * with like.
   */
  async recordMissing(assetIds: readonly string[]): Promise<void> {
    const ids = [...new Set(assetIds)];
    if (ids.length === 0) return;
    const at = new Date();
    await prisma.$transaction(
      ids.map((assetId) =>
        prisma.mediaAssetMissing.upsert({
          where: { assetId },
          create: { assetId, firstSeenAt: at, lastSeenAt: at, seenCount: 1 },
          update: { lastSeenAt: at, seenCount: { increment: 1 } },
        }),
      ),
    );
  }

  /**
   * The library showed these pictures: whatever was written of them as missing goes, and what a cleanup orphaned of them (a person's
   * tags, the links) is restored. A person's tag stays in the tag search while orphaned, so the search keeps asking for the picture and
   * finds it when it is back; the dry run asks the cleaned ones again too.
   */
  async clearMissing(assetIds: readonly string[]): Promise<void> {
    const ids = [...new Set(assetIds)];
    if (ids.length === 0) return;
    const { count } = await prisma.mediaAssetMissing.deleteMany({
      where: { assetId: { in: ids } },
    });
    // a picture a cleanup orphaned had a missing row (the cleanup keeps it), so without one there is nothing to restore
    if (count === 0) return;
    await prisma.$transaction([
      prisma.mediaAssetTag.updateMany({
        where: { assetId: { in: ids }, orphanedAt: { not: null } },
        data: { orphanedAt: null },
      }),
      prisma.mediaLink.updateMany({
        where: { assetId: { in: ids }, orphanedAt: { not: null } },
        data: { orphanedAt: null },
      }),
    ]);
  }

  /** Has this picture already been tagged in this size and detail (by any model): a run without `force` skips it. */
  async hasDoneRun(
    assetId: string,
    imageSize: string,
    detail: string,
  ): Promise<boolean> {
    const found = await prisma.mediaTaggingRun.findFirst({
      where: { assetId, imageSize, detail, status: "DONE" },
      select: { id: true },
    });
    return found !== null;
  }

  /** One row per picture, model, prompt version, size and detail: a rerun updates it. */
  async saveRun(run: MediaTaggingRunRow): Promise<void> {
    const { assetId, model, promptVersion, imageSize, detail, ...rest } = run;
    await prisma.mediaTaggingRun.upsert({
      where: {
        assetId_model_promptVersion_imageSize_detail: {
          assetId,
          model,
          promptVersion,
          imageSize,
          detail,
        },
      },
      // a failed call counts on its row: the scheduled run reads the count (MAX_FAILURES_PER_PICTURE)
      create: { ...run, failures: run.status === "FAILED" ? 1 : 0 },
      update: {
        ...rest,
        ...(run.status === "FAILED" ? { failures: { increment: 1 } } : {}),
      },
    });
  }

  /**
   * Counts one paid call against the day's ceiling, or says no. The row is made first, then one conditional increment: two runs at
   * the same moment are ordered by the row lock, so the ceiling is never passed.
   */
  async reserveCall(day: string, limit: number): Promise<boolean> {
    // the day's row, made once: two first calls of a day at the same moment both get past this (ON CONFLICT DO NOTHING), where an
    // upsert could leave one with a unique-key error (barracuda on #3276)
    await prisma.mediaTaggingDailyUsage.createMany({
      data: [{ day }],
      skipDuplicates: true,
    });
    const done = await prisma.mediaTaggingDailyUsage.updateMany({
      where: { day, calls: { lt: limit } },
      data: { calls: { increment: 1 } },
    });
    return done.count === 1;
  }

  /**
   * Gives back a call `reserveCall` counted that never reached a model (the AI service's per-minute limit, card 9fdd6c73): the day's
   * ceiling counts paid calls, and that one was not paid. Never below zero.
   */
  async releaseCall(day: string): Promise<void> {
    await prisma.mediaTaggingDailyUsage.updateMany({
      where: { day, calls: { gt: 0 } },
      data: { calls: { decrement: 1 } },
    });
  }

  async addUsage(
    day: string,
    inputTokens: number,
    outputTokens: number,
  ): Promise<void> {
    await prisma.mediaTaggingDailyUsage.update({
      where: { day },
      data: {
        inputTokens: { increment: inputTokens },
        outputTokens: { increment: outputTokens },
      },
    });
  }

  async usageOf(
    day: string,
  ): Promise<{ calls: number; inputTokens: number; outputTokens: number }> {
    const row = await prisma.mediaTaggingDailyUsage.findUnique({
      where: { day },
      select: { calls: true, inputTokens: true, outputTokens: true },
    });
    return row ?? { calls: 0, inputTokens: 0, outputTokens: 0 };
  }

  /**
   * Which of these pictures are already done for the scheduled run: tagged or refused by the AI (any model, size or detail), or
   * touched by a person (a tag added or an AI tag turned down). A FAILED call (the network, the AI service) is retried, but not
   * within a day of the last failure, and not after the third.
   */
  async processedAmong(
    assetIds: string[],
    now: Date = new Date(),
  ): Promise<Set<string>> {
    if (assetIds.length === 0) return new Set();
    const [runs, tags] = await Promise.all([
      prisma.mediaTaggingRun.findMany({
        where: {
          assetId: { in: assetIds },
          OR: [
            { status: { in: ["DONE", "REFUSED"] } },
            // a picture that keeps failing is parked, and one that failed lately waits a day: neither takes the day's budget
            // every hour (barracuda on #3280)
            { status: "FAILED", failures: { gte: MAX_FAILURES_PER_PICTURE } },
            {
              status: "FAILED",
              updatedAt: { gt: new Date(now.getTime() - FAILURE_BACKOFF_MS) },
            },
          ],
        },
        select: { assetId: true },
        distinct: ["assetId"],
      }),
      prisma.mediaAssetTag.findMany({
        where: { assetId: { in: assetIds } },
        select: { assetId: true },
        distinct: ["assetId"],
      }),
    ]);
    return new Set([...runs, ...tags].map((r) => r.assetId));
  }

  /** The pictures the scheduled rounds of one day already sent: the daily picture budget is counted against this. */
  /**
   * How many pictures the AI has finished with: a DONE or REFUSED run, of any size or detail (the progress's "processed"). Every run row
   * passed the album gate when it was made, so these are the album's pictures (or were, when they were sent).
   */
  async processedCount(): Promise<number> {
    const rows = await prisma.mediaTaggingRun.findMany({
      where: { status: { in: ["DONE", "REFUSED"] } },
      distinct: ["assetId"],
      select: { assetId: true },
    });
    return rows.length;
  }

  async batchSentOn(day: string): Promise<number> {
    const sum = await prisma.mediaTaggingBatch.aggregate({
      where: { day },
      _sum: { sent: true },
    });
    return sum._sum.sent ?? 0;
  }

  async saveBatch(batch: MediaTaggingBatchRow): Promise<void> {
    await prisma.mediaTaggingBatch.create({ data: batch });
  }

  latestBatches(take = 30): Promise<MediaTaggingBatchRow[]> {
    return prisma.mediaTaggingBatch.findMany({
      orderBy: { startedAt: "desc" },
      take,
      select: {
        day: true,
        startedAt: true,
        finishedAt: true,
        considered: true,
        alreadyDone: true,
        sent: true,
        done: true,
        refused: true,
        failed: true,
        skipped: true,
        inputTokens: true,
        outputTokens: true,
        stopReason: true,
      },
    });
  }

  runsOf(assetId: string): Promise<MediaTaggingRunRow[]> {
    return prisma.mediaTaggingRun.findMany({
      where: { assetId },
      orderBy: { updatedAt: "desc" },
      take: 50,
      select: {
        assetId: true,
        model: true,
        promptVersion: true,
        imageSize: true,
        detail: true,
        status: true,
        errorCode: true,
        inputTokens: true,
        outputTokens: true,
        ms: true,
        answerKeys: true,
        droppedKeys: true,
        applied: true,
        createdById: true,
        updatedAt: true,
        failures: true,
      },
    });
  }

  /**
   * Writes an answer's tags, and THE ANSWER REPLACES WHAT THE AI SAID BEFORE (card f29e1f81, acrobot's decision 2026-12-08). Every AI tag of the picture
   * that nobody turned down is deleted, then the answer's tags are written, in one transaction: a tag the new answer does not say is gone (a live
   * picture had a wrong species from an earlier run, and a re-run that names the right one must not leave it beside it), and a key the new answer says
   * again takes the NEW confidence (the old rule, `skipDuplicates` over a key already there, kept the first answer's). A person's tags are never
   * touched; a tag a person turned down stays turned down (its row stays, so the same key is not written again). And a taxon UNDER one a person turned
   * down is not written at all: "this is not an Acropora" stays true when a re-run names a species of it. And NO TAXON IS WRITTEN BESIDE ONE UNDER IT
   * (`withoutParentTaxa`): an answer that says a species and its genus keeps the species, and an answer's group or genus above a taxon a person put
   * on the picture is not written. And A SPECIES BELOW HIGH IS NOT WRITTEN (`unsureSpeciesAsGenus`, card ce7a1796): the picture gets its genus instead, only the sure species is a tag.
   */
  async applyAiTags(
    assetId: string,
    answered: TaggerTag[],
    model: string,
    promptVersion: string,
  ): Promise<void> {
    const turnedDown = new Set(
      (
        await prisma.mediaAssetTag.findMany({
          where: {
            assetId,
            kind: "TAXON",
            source: "AI",
            rejectedAt: { not: null },
          },
          select: { key: true },
        })
      ).map((r) => r.key),
    );
    // A taxon under one a person turned down is not written: "this is not an Acropora" stays true when a rerun names a species of it (the
    // search counts a genus's species, so the picture would be found again under the genus). A turned-down group shuts its whole branch.
    // A species the model is not sure of (below HIGH) is not written (card ce7a1796): the picture gets its genus instead, and the species stays a suggestion in the run item.
    const allowed = unsureSpeciesAsGenus(answered).filter(
      (t) =>
        t.kind !== "TAXON" ||
        !mediaTaxonAncestors(t.key).some((a) => turnedDown.has(a)),
    );
    // No group or genus beside a taxon under it (card f29e1f81): not within the answer, and not above a taxon a PERSON put on the picture
    // (a person's tag is never touched, so the AI's upper one is the one left out)
    const personsTaxa = (
      await prisma.mediaAssetTag.findMany({
        where: { assetId, kind: "TAXON", source: "HUMAN" },
        select: { key: true },
      })
    ).map((r) => r.key);
    const tags = withoutParentTaxa(allowed, personsTaxa);
    await prisma.$transaction([
      prisma.mediaAssetTag.deleteMany({
        where: { assetId, source: "AI", rejectedAt: null },
      }),
      prisma.mediaAssetTag.createMany({
        data: tags.map((t) => ({
          assetId,
          kind: t.kind,
          key: t.key,
          level: t.level,
          confidence: t.confidence,
          source: "AI" as const,
          model,
          promptVersion,
        })),
        // a turned-down AI row of the same key is still there (the delete leaves it): the key is not written again
        skipDuplicates: true,
      }),
    ]);
  }
}

/** A tag expression with every term's keys already found (the service expands a taxon): what the repository evaluates. */
export interface TagExpressionKeys {
  match: MediaTagMatch;
  terms: { kind: MediaTagKind; keys: string[] }[];
}

const nameKey = (fileName: string | null) =>
  fileName === null ? null : mediaFileNameSortKey(fileName);

/** Which pictures an expression's search is about, beside the tags: see `assetIdsMatching`. */
export interface TagExpressionScope {
  within?: readonly string[];
  alsoInclude?: readonly string[];
  except?: readonly string[];
  /**
   * Leave out the pictures the library answered not_found for within this many milliseconds (`MediaAssetMissing.lastSeenAt`), from
   * the count and the page alike. Without it no picture is left out for that.
   */
  skipMissingFor?: number;
}

/**
 * The set of a search as SQL, one row a picture with its latest tagging (null for a picture only put in by hand): the expression's
 * pictures and `alsoInclude`, both within `within`, without `except`. Null when the set is empty for sure.
 */
function memberSql(
  expression: TagExpressionKeys,
  scope: TagExpressionScope,
): Prisma.Sql | null {
  const { within } = scope;
  if (within?.length === 0) return null;
  const tagged = matchedSql(expression, within);
  // a Set, not `within.includes` per id: an album is up to 5000 pictures and a collection's hand list can be long
  const inside = within ? new Set(within) : null;
  const include = [...new Set(scope.alsoInclude ?? [])].filter(
    (id) => !inside || inside.has(id),
  );
  if (!tagged && include.length === 0) return null;
  const parts = [
    ...(tagged ? [tagged] : []),
    ...(include.length > 0
      ? [
          Prisma.sql`SELECT unnest(${include}::text[]) AS "assetId", NULL::timestamp(3) AS "latest"`,
        ]
      : []),
  ];
  const except = [...new Set(scope.except ?? [])];
  const conditions = [
    // a picture erased on a person's request never comes back through a tag (os-mediatar-eltunt-kepek PR 3a), whatever the scope
    Prisma.sql`NOT EXISTS (SELECT 1 FROM "MediaAssetErased" e WHERE e."assetId" = u."assetId")`,
    ...(except.length > 0
      ? [Prisma.sql`u."assetId" <> ALL(${except}::text[])`]
      : []),
    ...(scope.skipMissingFor !== undefined
      ? [
          // the column is a UTC timestamp without a zone (Prisma writes it), so now() is taken in UTC too, whatever the session's zone
          Prisma.sql`NOT EXISTS (
            SELECT 1 FROM "MediaAssetMissing" x
            WHERE x."assetId" = u."assetId"
              AND x."lastSeenAt" >= (now() AT TIME ZONE 'UTC') - ${scope.skipMissingFor}::double precision * interval '1 millisecond')`,
        ]
      : []),
  ];
  return Prisma.sql`
    SELECT u."assetId", MAX(u."latest") AS "latest"
    FROM (${Prisma.join(parts, " UNION ALL ")}) u
    WHERE ${Prisma.join(conditions, " AND ")}
    GROUP BY u."assetId"`;
}

export interface MediaAssetFactRow {
  assetId: string;
  fileName: string | null;
  takenAt: Date | null;
}

/**
 * The expression's pictures as SQL (one row a picture, with its latest tagging), or null when it can find nothing: under `all` a term
 * with no keys; under `any` every term without keys. An empty album finds nothing too.
 */
function matchedSql(
  expression: TagExpressionKeys,
  within?: readonly string[],
): Prisma.Sql | null {
  if (within?.length === 0) return null;
  const all = expression.match === "all";
  if (all && expression.terms.some((term) => term.keys.length === 0))
    return null;
  const terms = expression.terms.filter((term) => term.keys.length > 0);
  if (terms.length === 0) return null;
  const termSql = (term: { kind: MediaTagKind; keys: string[] }) =>
    Prisma.sql`(t."kind" = ${term.kind}::"MediaTagKind" AND t."key" = ANY(${term.keys}::text[]))`;
  return Prisma.sql`
    SELECT t."assetId", MAX(t."createdAt") AS "latest"
    FROM "MediaAssetTag" t
    WHERE (t."source" = 'HUMAN' OR t."rejectedAt" IS NULL)
      AND (${Prisma.join(terms.map(termSql), " OR ")})
      ${within ? Prisma.sql`AND t."assetId" = ANY(${[...within]}::text[])` : Prisma.empty}
    GROUP BY t."assetId"
    ${
      all && terms.length > 1
        ? Prisma.sql`HAVING ${Prisma.join(
            terms.map((term) => Prisma.sql`bool_or(${termSql(term)})`),
            " AND ",
          )}`
        : Prisma.empty
    }`;
}

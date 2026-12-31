import { createHash } from "node:crypto";

import { ConflictException, Injectable } from "@nestjs/common";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import { httpFor } from "../mediatar.service.js";
import { MediaTagService } from "../tags/media-tag.service.js";
import {
  MediaMissingRepository,
  type CleanupCounts,
  type MissingDetail,
} from "./media-missing.repository.js";

/** A picture is a cleanup candidate only after this many not_found answers... */
export const CLEANUP_MIN_SIGHTINGS = 3;
/** ...spread over at least this long (first to latest), so one bad day is never enough. */
export const CLEANUP_MIN_SPAN_MS = 72 * 60 * 60_000;
/** More candidates than this in one run is not a few deleted pictures but something wider: the run is blocked, a person looks. */
export const CLEANUP_MAX_CANDIDATES = 50;
/** When more than this share of an album's pictures are candidates in one run, it is the album's matter (a share taken back), not the pictures'. */
export const CLEANUP_MAX_ALBUM_SHARE = 0.5;
/** A missing picture last asked earlier than this is asked again by the dry run (at most REPROBE_LIMIT a run). */
const REPROBE_AFTER_MS = 12 * 60 * 60_000;
const REPROBE_LIMIT = 200;
/**
 * At most this many pictures with OS rows that no album showed are asked in one dry run (acrobot 69651): the ones not readable get
 * their first sighting. They are taken in a random order, so a picture readable outside every album (an own picture) never keeps the
 * others out for good.
 */
export const UNSEEN_PROBE_LIMIT = 200;
/** The most missing pictures one dry run looks at. */
const MISSING_LIMIT = 1000;
/** At most this many asks of the library at once. */
const LIBRARY_CONCURRENCY = 5;

/**
 * Where a missing picture stands. Only `candidate` may be cleaned (PR 2b, after a person read this list); every other state says why not.
 * - `waiting`: fewer than CLEANUP_MIN_SIGHTINGS answers, or over less than CLEANUP_MIN_SPAN_MS.
 * - `album_unknown`: no dry run ever saw it in an album (it went missing before the first one) AND a person's work hangs on it (a tag,
 *   a turned-down AI tag, a link): it stays. Without a person's work it is a `candidate` after the same sightings (task
 *   os-mediatar-arva-cimkek, acrobot 69648): only rebuildable rows go, so nothing is lost if it ever comes back.
 * - `album_not_visible`: its last album is not readable now: the album's matter (a share taken back), nothing of its pictures is cleaned.
 * - `album_unreadable`: the album is listed, but no other picture of it could be read in this run: no control, no cleanup.
 * - `album_matter`: more than CLEANUP_MAX_ALBUM_SHARE of its album's pictures are candidates at once.
 * - `cleaned`: a reviewed cleanup already ran on it (it is still asked again, and restored when it returns).
 */
export type MissingState =
  | "candidate"
  | "cleaned"
  | "waiting"
  | "album_unknown"
  | "album_not_visible"
  | "album_unreadable"
  | "album_matter";

export interface MissingPlanRow extends MissingDetail {
  state: MissingState;
  albumId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
}

/** THE DRY LIST of the missing-picture cleanup: nothing in it is deleted; `planHash` names exactly the candidates and what they hold. */
export interface MissingCleanupPlan {
  ranAt: string;
  albumsRead: number;
  picturesSeenInAlbums: number;
  reprobed: { asked: number; seenAgain: number; stillMissing: number };
  /** Pictures with OS rows no album showed and not missing yet: how many, how many asked (at most UNSEEN_PROBE_LIMIT), how many gone. */
  unseen: { found: number; asked: number; missing: number };
  /** True when the candidates are more than CLEANUP_MAX_CANDIDATES: no cleanup may run on this list. */
  blocked: boolean;
  counts: Record<MissingState, number>;
  /** What a cleanup of the candidates would do, table by table (PR 2b): delete the rebuildable rows, orphan a person's work. */
  wouldDelete: { facts: number; aiTags: number; runs: number };
  kept: { measurementRuns: number };
  wouldOrphan: { humanTags: number; rejectedAiTags: number; links: number };
  rows: MissingPlanRow[];
  planHash: string;
}

/**
 * THE MISSING-PICTURE CLEANUP'S DRY RUN (task os-mediatar-eltunt-kepek, PR 2; barracuda 68980 and 69002, acrobot 68982 and 69000).
 *
 * WHAT ONE not_found CANNOT PROVE (measured on stage 2026-12-08): with the OS's API key a picture deleted in Immich and one only taken
 * out of the shared album give the same answer, and the sync stream that would tell them apart refuses API keys. So nothing here claims
 * a picture was DELETED, only that the OS cannot reach it any more, and the cleanup it plans touches only what comes back on its own
 * (facts, AI tags, tagging runs); a person's tags and links are only marked orphaned, to be restored when the picture returns.
 *
 * THE CONTROL (barracuda's B): every dry run first reads every album the key sees and writes where each picture was seen (album id and
 * moment, no name). A missing picture is a candidate only if its last album is still readable now and ANOTHER picture of it reads in this
 * run; an album taken away as a whole is thus never mistaken for its pictures. And a run with too many candidates, or with more than half
 * of an album's pictures among them, goes to a person.
 *
 * What the dry run writes: the album memory, and the not_found answers of its re-asks (`MediaAssetMissing`), as the search does. It never
 * deletes and never touches a tag, a fact, a run or a link. Only `apply` does, and only for the list named by its hash.
 */
@Injectable()
export class MediaMissingCleanupService {
  constructor(
    private readonly client: ImmichClient,
    private readonly tags: MediaTagService,
    private readonly missing: MediaMissingRepository,
  ) {}

  /** The dry run in flight, if any: a second one asked meanwhile gets its answer instead of reading every album again (barracuda on #3327). */
  private running: Promise<MissingCleanupPlan> | null = null;
  /** Whether a cleanup is being applied: a second one at the same moment is refused. */
  private applying = false;
  /** The order the unseen pictures are asked in: random, so the cap does not ask the same ones every run (a test sets its own). */
  protected shuffle: (ids: string[]) => string[] = (ids) => {
    const out = [...ids];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  };

  /** THE DRY LIST (see the class). Only one runs at a time in this process; a call meanwhile shares it. */
  dryRun(now: Date = new Date()): Promise<MissingCleanupPlan> {
    if (this.running) return this.running;
    this.running = this.plan(now).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * THE CLEANUP (PR 2b): only for the list a person read, named by its hash. A fresh dry run is made first; when its hash is not the one
   * given (the list changed since it was read), when it is blocked, or while another cleanup runs, nothing is written (409, with the
   * fresh hash when it changed). Then the candidates' rebuildable rows are deleted and a person's work orphaned, in one transaction with
   * one audit row (`MediaMissingRepository.clean`).
   */
  async apply(
    planHash: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<{ planHash: string; assets: number } & CleanupCounts> {
    if (this.applying)
      throw new ConflictException({
        message: "a cleanup is running",
        code: "cleanup_running",
      });
    this.applying = true;
    try {
      const plan = await this.dryRun(now);
      if (plan.blocked)
        throw new ConflictException({
          message: `more than ${CLEANUP_MAX_CANDIDATES} candidates: a person looks first`,
          code: "plan_blocked",
        });
      if (plan.planHash !== planHash)
        throw new ConflictException({
          message: "the list changed since it was read: read the new one",
          code: "plan_changed",
          planHash: plan.planHash,
        });
      const ids = plan.rows
        .filter((row) => row.state === "candidate")
        .map((row) => row.assetId);
      if (ids.length === 0)
        return {
          planHash,
          assets: 0,
          facts: 0,
          aiTags: 0,
          runs: 0,
          humanTags: 0,
          rejectedAiTags: 0,
          links: 0,
        };
      const counts = await this.missing.clean(ids, now, { userId, planHash });
      return { planHash, assets: ids.length, ...counts };
    } finally {
      this.applying = false;
    }
  }

  private async plan(now: Date): Promise<MissingCleanupPlan> {
    // 1. the album memory: every album the key sees, every picture its list names
    const albums = await this.library(() => this.client.albums());
    const albumPictures = new Map<string, string[]>();
    for (const album of albums) {
      const ids = await this.albumPictureIds(album.id);
      albumPictures.set(album.id, ids);
      await this.missing.recordAlbumSeen(album.id, ids, now);
    }

    // 2. the missing pictures not asked lately are asked again: a picture back is cleared, one still gone gets one more sighting
    const stale = await this.missing.missingToReprobe(
      new Date(now.getTime() - REPROBE_AFTER_MS),
      REPROBE_LIMIT,
    );
    const answers = await this.readable(stale.map((row) => row.assetId));
    const back = stale.filter((row) => answers.get(row.assetId) === true);
    const gone = stale.filter((row) => answers.get(row.assetId) === false);
    await this.tags.clearMissing(back.map((row) => row.assetId));
    await this.tags.recordMissing(gone.map((row) => row.assetId));

    // 2b. the pictures with OS rows no album showed in this run and not missing yet (task os-mediatar-arva-cimkek): a picture deleted
    // before any dry run read its album is otherwise never sighted. At most UNSEEN_PROBE_LIMIT are asked; the gone ones get a first
    // sighting, and the same three sightings over 72 hours as any other stand before a cleanup.
    const seenNow = new Set([...albumPictures.values()].flat());
    const unseen = (await this.missing.withRowsNotMissing()).filter(
      (id) => !seenNow.has(id),
    );
    const unseenAsked = this.shuffle(unseen).slice(0, UNSEEN_PROBE_LIMIT);
    const unseenAnswers = await this.readable(unseenAsked);
    const unseenGone = unseenAsked.filter(
      (id) => unseenAnswers.get(id) === false,
    );
    await this.tags.recordMissing(unseenGone);

    // 3. each missing picture's state
    const rows = await this.missing.missing(MISSING_LIMIT);
    const lastAlbum = await this.missing.lastAlbums(
      rows.map((row) => row.assetId),
    );
    const details = await this.missing.details(rows.map((row) => row.assetId));
    const detailOf = new Map(details.map((detail) => [detail.assetId, detail]));
    const controlOf = new Map<string, boolean>();
    const states = new Map<string, MissingState>();
    for (const row of rows) {
      const albumId = lastAlbum.get(row.assetId) ?? null;
      const span = row.lastSeenAt.getTime() - row.firstSeenAt.getTime();
      if (row.cleanedAt !== null) states.set(row.assetId, "cleaned");
      else if (
        row.seenCount < CLEANUP_MIN_SIGHTINGS ||
        span < CLEANUP_MIN_SPAN_MS
      )
        states.set(row.assetId, "waiting");
      else if (albumId === null)
        states.set(
          row.assetId,
          onlyRebuildable(detailOf.get(row.assetId))
            ? "candidate"
            : "album_unknown",
        );
      else if (!albumPictures.has(albumId))
        states.set(row.assetId, "album_not_visible");
      else {
        if (!controlOf.has(albumId))
          controlOf.set(
            albumId,
            await this.anotherReadable(
              albumPictures.get(albumId)!,
              row.assetId,
            ),
          );
        states.set(
          row.assetId,
          controlOf.get(albumId) ? "candidate" : "album_unreadable",
        );
      }
    }

    // 4. more than half of an album at once is the album's matter
    const perAlbum = new Map<string, string[]>();
    for (const row of rows) {
      const albumId = lastAlbum.get(row.assetId);
      // a candidate never seen in an album has no album to be the matter of
      if (states.get(row.assetId) === "candidate" && albumId)
        perAlbum.set(albumId, [...(perAlbum.get(albumId) ?? []), row.assetId]);
    }
    for (const [albumId, ids] of perAlbum) {
      const whole = albumPictures.get(albumId)!.length + ids.length;
      if (ids.length / whole > CLEANUP_MAX_ALBUM_SHARE)
        for (const id of ids) states.set(id, "album_matter");
    }

    // 5. the list, with what each picture holds
    const planRows = rows.map((row, i): MissingPlanRow => ({
      ...details[i]!,
      state: states.get(row.assetId)!,
      albumId: lastAlbum.get(row.assetId) ?? null,
      firstSeenAt: row.firstSeenAt.toISOString(),
      lastSeenAt: row.lastSeenAt.toISOString(),
      seenCount: row.seenCount,
    }));
    return planOf(planRows, {
      ranAt: now.toISOString(),
      albumsRead: albums.length,
      picturesSeenInAlbums: new Set([...albumPictures.values()].flat()).size,
      reprobed: {
        asked: stale.length,
        seenAgain: back.length,
        stillMissing: gone.length,
      },
      unseen: {
        found: unseen.length,
        asked: unseenAsked.length,
        missing: unseenGone.length,
      },
    });
  }

  /** Every picture id of an album (the library's search, 200 a page). */
  private async albumPictureIds(albumId: string): Promise<string[]> {
    const ids: string[] = [];
    for (let page: number | null = 1; page !== null;) {
      const current: number = page;
      const result = await this.library(() =>
        this.client.search({ albumIds: [albumId], page: current, size: 200 }),
      );
      ids.push(...result.items.map((asset) => asset.id));
      page = result.items.length === 0 ? null : result.nextPage;
    }
    return ids;
  }

  /** Can ANOTHER picture of the album be read now: the first of its list other than the missing one, asked once. */
  private async anotherReadable(
    albumIds: readonly string[],
    missingId: string,
  ): Promise<boolean> {
    const other = albumIds.find((id) => id !== missingId);
    if (other === undefined) return false;
    return (await this.readable([other])).get(other) === true;
  }

  /** Whether each picture reads (true) or the library answers not_found (false); any other failure of the library fails the run. */
  private async readable(
    ids: readonly string[],
  ): Promise<Map<string, boolean>> {
    const answers = new Map<string, boolean>();
    for (let i = 0; i < ids.length; i += LIBRARY_CONCURRENCY) {
      const batch = ids.slice(i, i + LIBRARY_CONCURRENCY);
      const results = await Promise.all(
        batch.map(async (id) => {
          try {
            await this.library(() => this.client.asset(id), true);
            return true;
          } catch (error) {
            if (error instanceof NotFoundOfLibrary) return false;
            throw error;
          }
        }),
      );
      batch.forEach((id, j) => answers.set(id, results[j]!));
    }
    return answers;
  }

  /** A library call; its failure is the OS's HTTP answer, except a not_found when it is an answer (`notFoundIsAnswer`). */
  private async library<T>(
    call: () => Promise<T>,
    notFoundIsAnswer = false,
  ): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) {
        if (notFoundIsAnswer && error.code === "not_found")
          throw new NotFoundOfLibrary();
        throw httpFor(error);
      }
      throw error;
    }
  }
}

class NotFoundOfLibrary extends Error {}

/**
 * Only rows that come back on their own: no person's tag, turned-down AI tag or link. A measurement run (a person's `apply: false`
 * comparison) does not stop it, because the cleanup never deletes one (on either path; nautilus 69671, barracuda 69673, acrobot 69674).
 */
function onlyRebuildable(detail: MissingDetail | undefined): boolean {
  return (
    detail !== undefined &&
    detail.humanTags.length === 0 &&
    detail.rejectedAiTags.length === 0 &&
    detail.links.length === 0
  );
}

/** The plan of a list of rows: the counts, the totals of the candidates, the block, and the hash of what a cleanup would act on. */
export function planOf(
  rows: MissingPlanRow[],
  run: Pick<
    MissingCleanupPlan,
    "ranAt" | "albumsRead" | "picturesSeenInAlbums" | "reprobed" | "unseen"
  >,
): MissingCleanupPlan {
  const counts: Record<MissingState, number> = {
    candidate: 0,
    waiting: 0,
    album_unknown: 0,
    album_not_visible: 0,
    album_unreadable: 0,
    album_matter: 0,
    cleaned: 0,
  };
  for (const row of rows) counts[row.state]++;
  const candidates = rows
    .filter((row) => row.state === "candidate")
    .sort((a, b) => (a.assetId < b.assetId ? -1 : 1));
  const sum = (pick: (row: MissingPlanRow) => number) =>
    candidates.reduce((total, row) => total + pick(row), 0);
  const hashed = candidates.map((row) => ({
    assetId: row.assetId,
    fact: row.fact,
    aiTags: row.aiTags,
    // sorted here too, so the hash never hangs on the order the database answered in (barracuda on #3327)
    humanTags: [...row.humanTags].sort(),
    rejectedAiTags: [...row.rejectedAiTags].sort(),
    runs: row.runs,
    measurementRuns: row.measurementRuns,
    links: [...row.links].sort((a, b) =>
      `${a.subjectType}:${a.subjectId}` < `${b.subjectType}:${b.subjectId}`
        ? -1
        : 1,
    ),
  }));
  return {
    ...run,
    blocked: candidates.length > CLEANUP_MAX_CANDIDATES,
    counts,
    wouldDelete: {
      facts: sum((row) => (row.fact ? 1 : 0)),
      aiTags: sum((row) => row.aiTags),
      // a measurement run stays (acrobot 69674): only the others would go
      runs: sum((row) => row.runs - row.measurementRuns),
    },
    /** The measurement runs (a person's apply:false comparisons) of the candidates: shown, never deleted. */
    kept: { measurementRuns: sum((row) => row.measurementRuns) },
    wouldOrphan: {
      humanTags: sum((row) => row.humanTags.length),
      rejectedAiTags: sum((row) => row.rejectedAiTags.length),
      links: sum((row) => row.links.length),
    },
    rows,
    planHash: createHash("sha256").update(JSON.stringify(hashed)).digest("hex"),
  };
}

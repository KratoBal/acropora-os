import { createHash } from "node:crypto";

import type { MediaLibraryAsset } from "@acropora/types";
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichClient } from "../immich.client.js";
import { mapLimited } from "../map-limited.js";
import { MediaShareService } from "../media-share.service.js";
import { httpFor } from "../mediatar.service.js";
import { ErasedFilteringImmichClient } from "./erased-filtering-immich.client.js";
import { MediaErasedRegistry } from "./media-erased.registry.js";
import {
  MEDIA_ERASURE_NOTES,
  type ErasureNotes,
} from "./media-erasure.notes.js";
import {
  MediaErasureRepository,
  hasTraces,
  type ErasureCounts,
  type ErasureTraces,
  type ErasureRequestRow,
  type ErasureTask,
} from "./media-erasure.repository.js";

/** The person's step in Immich is due this long after the request; past it the task stands overdue on their list. */
export const ERASURE_IMMICH_STEP_MS = 72 * 60 * 60_000;
/** At most this many asks of the library at once. */
const LIBRARY_CONCURRENCY = 5;

/** At most this many requests the list shows. */
const LIST_LIMIT = 100;

/** A request as it stands (the list, one request, the done mark). */
export interface MediaErasureRecord {
  id: string;
  reference: string;
  assetIds: string[];
  requestedAt: string;
  immichStepDueAt: string;
  /** waiting_in_immich until a person deleted the pictures in Immich and the library showed none of them. */
  state: "waiting_in_immich" | "done";
  /** Waiting past the 72 hours. */
  overdue: boolean;
  immichDoneAt: string | null;
  linksPending: string[];
  linksRevoked: string[];
  linksFailed: string[];
  /** The answer to the person: the two sentences from the settings; `complete` only when both are set. */
  answer: {
    backupNote: string | null;
    aiNote: string | null;
    complete: boolean;
  };
}

/**
 * One picture as the preview shows it. `shown`: the library shows it, enough to recognise it (its thumbnail comes from the thumbnail route
 * by this id). Not shown: the library does not show it any more (deleted in Immich, or taken out of the shared albums), but the OS still
 * keeps traces of it (barracuda on #3349): the typical case of a person's request, and it must stay erasable.
 */
export type MediaErasurePreviewAsset =
  | {
      id: string;
      shown: true;
      fileName: string;
      type: MediaLibraryAsset["type"];
      takenAt: string;
    }
  | { id: string; shown: false; traces: ErasureTraces };

/** What the preview answers: the pictures, sorted by id, and the hash the request must carry back. */
export interface MediaErasurePreview {
  assets: MediaErasurePreviewAsset[];
  confirmHash: string;
}

/**
 * The hash of what the preview showed, in id order: a shown picture with its name and date, one the library does not show marked as such,
 * so the request goes for exactly the pictures the screen showed, in the state it showed them.
 */
export function erasureConfirmHash(
  assets: readonly MediaErasurePreviewAsset[],
): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        assets.map((a) =>
          a.shown ? [a.id, a.fileName, a.takenAt] : [a.id, "not_shown"],
        ),
      ),
    )
    .digest("hex");
}

/** What the request answers. */
export interface MediaErasureRequestView {
  id: string;
  reference: string;
  assetIds: string[];
  requestedAt: string;
  counts: ErasureCounts;
  linksRevoked: string[];
  linksFailed: string[];
  /** The step still a person's: deleting the pictures in Immich (force), by this moment. */
  immichStepDueAt: string;
}

/**
 * AN ERASURE REQUEST (task os-mediatar-eltunt-kepek, PR 3b; barracuda 69045, acrobot 69046 and 69051). A person asked for pictures of
 * them to be erased. At once, in the OS:
 * 1. The albums the pictures are in are read FIRST (after the erasure the gate answers none), so the album links can be found. A library
 *    that cannot answer stops the request before anything is written.
 * 2. One transaction (`MediaErasureRepository.erase`): the pictures on the erased list, everything the OS keeps of them deleted, the
 *    free text of the links that showed them emptied, one audit row. The library gate forgets its memory, so this process stops showing
 *    them at once (another one within ERASED_IDS_TTL_MS).
 * 3. Every live OS link that named a picture or showed an album one is in is REVOKED: the OS's key can neither take a picture out of
 *    an album nor out of a link (measured on stage, acrobot 69051), and a picture that went out cannot be taken back. Each link's maker
 *    gets a task saying why it is gone. A link the library would not revoke is written down and named on the requester's task.
 * 4. The requester gets the task that is still a person's: delete the pictures in Immich (force, past the trash), due in 72 hours.
 */
@Injectable()
export class MediaErasureService {
  constructor(
    private readonly client: ImmichClient,
    private readonly erased: MediaErasedRegistry,
    private readonly shares: MediaShareService,
    private readonly erasures: MediaErasureRepository,
    @Inject(MEDIA_ERASURE_NOTES) private readonly notes: ErasureNotes,
  ) {}

  /**
   * THE PREVIEW (card e3c2977b, barracuda 69298 and on #3349): every id is read through the library gate, as the person who erases sees the
   * library. An id the library does not show is looked up in the OS: with traces (a file name, a tag, a link to a record, ...) it is listed
   * as not shown, with them, because that is the picture a person's request is about; with none it is no picture the OS knows (a typo, one
   * already erased), and the whole preview is refused with 422 `unknown_assets`, naming those ids. Nothing is written.
   */
  async preview(input: {
    assetIds: readonly string[];
  }): Promise<MediaErasurePreview> {
    const assetIds = [...new Set(input.assetIds)].sort();
    const read = await this.library(() =>
      mapLimited(assetIds, LIBRARY_CONCURRENCY, async (id) => {
        try {
          return await this.client.asset(id);
        } catch (error) {
          // the library answers not_found both for a missing picture and one the key cannot read: either way it cannot be shown
          if (error instanceof ImmichApiError && error.code === "not_found")
            return null;
          throw error;
        }
      }),
    );
    const notShown = assetIds.filter((_, i) => read[i] === null);
    const traces =
      notShown.length > 0
        ? await this.erasures.tracesOf(notShown)
        : new Map<string, ErasureTraces>();
    const unknownAssetIds = notShown.filter((id) => {
      const found = traces.get(id);
      return !found || !hasTraces(found);
    });
    if (unknownAssetIds.length > 0)
      throw new UnprocessableEntityException({
        message:
          "neither the library nor the OS knows these pictures: a typed id, or one already erased",
        code: "unknown_assets",
        unknownAssetIds,
      });
    const assets = assetIds.map((id, i): MediaErasurePreviewAsset => {
      const asset = read[i];
      return asset
        ? {
            id,
            shown: true,
            fileName: asset.fileName,
            type: asset.type,
            takenAt: asset.takenAt,
          }
        : { id, shown: false, traces: traces.get(id)! };
    });
    return { assets, confirmHash: erasureConfirmHash(assets) };
  }

  async request(
    input: {
      assetIds: readonly string[];
      reference: string;
      confirmHash: string;
    },
    userId: string,
    now: Date = new Date(),
  ): Promise<MediaErasureRequestView> {
    // the preview again, right before anything is written: the same pictures, in the state the preview showed them
    const shown = await this.preview({ assetIds: input.assetIds });
    if (shown.confirmHash !== input.confirmHash)
      throw new ConflictException({
        message:
          "the pictures are not the ones the preview showed: ask the preview again and confirm what it shows",
        code: "preview_changed",
      });
    const assetIds = shown.assets.map((asset) => asset.id);
    const inLibrary = shown.assets
      .filter((asset) => asset.shown)
      .map((asset) => asset.id);
    const notInLibrary = shown.assets
      .filter((asset) => !asset.shown)
      .map((asset) => asset.id);
    // the library says the albums of a picture it shows; of one it does not show it cannot, so the OS's album memory says them
    const albumIds = [
      ...new Set([
        ...(
          await this.library(() =>
            mapLimited(inLibrary, LIBRARY_CONCURRENCY, (id) =>
              this.client.albumsOfAsset(id),
            ),
          )
        ).flat(),
        ...(await this.erasures.albumsSeenOf(notInLibrary)),
      ]),
    ];
    const { requestId, counts, linksToRevoke } = await this.erasures.erase({
      reference: input.reference,
      assetIds,
      albumIds,
      requestedById: userId,
      at: now,
    });
    this.erased.forget();

    const revoked: string[] = [];
    const failed: string[] = [];
    for (const link of linksToRevoke) {
      try {
        await this.shares.revoke(link.id, userId);
        revoked.push(link.id);
      } catch {
        // the library would not revoke it (down, not set up): the requester's task names it, and the link is tried again by hand
        failed.push(link.id);
      }
    }
    await this.erasures.recordLinks(requestId, revoked, failed);

    const due = new Date(now.getTime() + ERASURE_IMMICH_STEP_MS);
    const tasks: ErasureTask[] = [
      {
        title: `Mediatár törlési kérés (${input.reference}): ${assetIds.length} kép törlése az Immichben`,
        description: [
          `A kérésre (${input.reference}) a képeket az OS-ből már töröltük, és az OS többé nem mutatja őket. Ami még a te lépésed: töröld őket az Immichben is, véglegesen (a lomtáron túl, force).`,
          `Az Immich-azonosítók: ${assetIds.join(", ")}`,
          ...(failed.length > 0
            ? [
                `Ezeket a megosztó linkeket a könyvtár nem engedte visszavonni, vond vissza kézzel: ${failed.join(", ")}`,
              ]
            : []),
          "Ha kész, jelöld a kérést elvégzettnek: a rendszer visszaméri, hogy a képek tényleg eltűntek-e.",
          // barracuda on #3335: our key cannot tell a deleted picture from one only taken out of the shared album
          "Az „elvégezve” jelölés azt állítja, hogy a képeket az Immichben véglegesen (force) törölted, és ezt a jelölő vállalja: a rendszer csak azt tudja visszamérni, hogy az OS kulcsa már nem éri el őket, a törölt és a csak albumból kivett képet nem tudja megkülönböztetni.",
        ].join("\n\n"),
        sourceRef: `erasure:${requestId}`,
        assigneeId: userId,
        createdById: userId,
        dueAt: due,
      },
      ...linksToRevoke
        .filter((link) => revoked.includes(link.id) && link.createdById)
        .map((link): ErasureTask => ({
          title: "Egy megosztó linkedet visszavontuk (törlési kérés)",
          description:
            "A link egy olyan képet mutatott, amelyet egy személy kérésére töröltünk, ezért a linket visszavontuk. Ha a többi képet újra meg akarod osztani, készíts új linket.",
          sourceRef: `erasure-link:${link.id}`,
          assigneeId: link.createdById!,
          createdById: userId,
        })),
    ];
    await this.erasures.createTasks(tasks);
    return {
      id: requestId,
      reference: input.reference,
      assetIds,
      requestedAt: now.toISOString(),
      counts,
      linksRevoked: revoked,
      linksFailed: failed,
      immichStepDueAt: due.toISOString(),
    };
  }

  /** The requests, newest first. */
  async list(now: Date = new Date()): Promise<MediaErasureRecord[]> {
    return (await this.erasures.list(LIST_LIMIT)).map((row) =>
      this.record(row, now),
    );
  }

  async get(id: string, now: Date = new Date()): Promise<MediaErasureRecord> {
    return this.record(await this.row(id), now);
  }

  /**
   * THE IMMICH STEP DONE (PR 3c; barracuda 69045 and on #3333). A person says the pictures were deleted in Immich; it is marked only when
   * the library itself shows none of them any more (asked past the gate, `stillInLibrary`: a 200 is surely not done), no OS link that
   * named one is live (a link the library refused to revoke included), and no link is left pending (the process did not stop between
   * the request's transaction and its revocations). Otherwise 409, naming what is left. Marking closes the requester's task, with an
   * audit row. A request already marked answers as it is.
   */
  async immichDone(
    id: string,
    userId: string,
    now: Date = new Date(),
  ): Promise<MediaErasureRecord> {
    const row = await this.row(id);
    if (row.immichDoneAt) return this.record(row, now);
    if (row.linksPending.length > 0)
      throw new ConflictException({
        message:
          "the request still has share links to revoke: the process stopped before them",
        code: "links_pending",
        linksPending: row.linksPending,
      });
    if (!(this.client instanceof ErasedFilteringImmichClient))
      throw new Error("the erasure check needs the library gate");
    const gate = this.client;
    const shown = await this.library(() =>
      mapLimited(row.assetIds, LIBRARY_CONCURRENCY, (assetId) =>
        gate.stillInLibrary(assetId),
      ),
    );
    const stillInLibrary = row.assetIds.filter((_, i) => shown[i]);
    const liveLinks = await this.erasures.liveLinks(
      row.assetIds,
      row.linksFailed,
    );
    if (stillInLibrary.length > 0 || liveLinks.length > 0)
      throw new ConflictException({
        message:
          "not done: the library still shows a picture, or a share link that showed one is live",
        code: "not_done",
        stillInLibrary,
        liveLinks,
      });
    await this.erasures.markDone(id, userId, now);
    return this.record(await this.row(id), now);
  }

  private async row(id: string): Promise<ErasureRequestRow> {
    const row = await this.erasures.find(id);
    if (!row)
      throw new NotFoundException({
        message: "there is no such erasure request",
        code: "not_found",
      });
    return row;
  }

  private record(row: ErasureRequestRow, now: Date): MediaErasureRecord {
    const due = new Date(row.requestedAt.getTime() + ERASURE_IMMICH_STEP_MS);
    return {
      id: row.id,
      reference: row.reference,
      assetIds: row.assetIds,
      requestedAt: row.requestedAt.toISOString(),
      immichStepDueAt: due.toISOString(),
      state: row.immichDoneAt ? "done" : "waiting_in_immich",
      overdue: row.immichDoneAt === null && now.getTime() > due.getTime(),
      immichDoneAt: row.immichDoneAt?.toISOString() ?? null,
      linksPending: row.linksPending,
      linksRevoked: row.linksRevoked,
      linksFailed: row.linksFailed,
      answer: {
        backupNote: this.notes.backup,
        aiNote: this.notes.ai,
        complete: this.notes.backup !== null && this.notes.ai !== null,
      },
    };
  }

  private async library<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }
}

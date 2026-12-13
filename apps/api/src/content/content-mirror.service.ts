import { Injectable, Logger } from "@nestjs/common";

import {
  matchingOwn,
  planMirror,
  type ExistingMirrorRow,
  type IdentifiedOwnCandidate,
  vanishedScheduled,
  type MirrorChannel,
  type MirrorPostInput,
} from "./content-mirror.js";
import { isFreshCandidate, planImage } from "./content-mirror-image.js";
import { MirrorImageCopier } from "./content-mirror-image.copier.js";
import { ContentMirrorRepository } from "./content-mirror.repository.js";

const DAY_MS = 86_400_000;

export type MirrorOutcome =
  | "created"
  | "updated"
  | "unchanged"
  | "skipped_own"
  /** Egy azonosító nélküli saját tétel ugyanarra a napra esik: nem írtunk, ikret nem hoztunk létre (a párosítás külön szelet). */
  | "skipped_possible_own"
  | "failed";

export interface MirrorItemResult {
  externalPostId: string;
  outcome: MirrorOutcome;
}

/** The posts' images (os-friss-a-boltbol): copied into our store, cleared, or failed (the next apply tries a failed one again). */
export interface MirrorImageCounts {
  copied: number;
  cleared: number;
  failed: number;
}

export interface MirrorSyncResult {
  results: MirrorItemResult[];
  counts: Record<MirrorOutcome, number>;
  images: MirrorImageCounts;
}

/**
 * A TÜKÖR BEHÚZÁSA (task tartalom-b-s2): a flotta exportálójának beadott tételek létrehozása vagy frissítése, IDEMPOTENSEN a (csatorna,
 * külső azonosító) páron. Ugyanaz a lista kétszer: másodszor minden `unchanged`. A szabályok a `content-mirror.ts` tiszta függvényeiben.
 *
 * EGY TÉTEL HIBÁJA NEM ÁLLÍTJA MEG A TÖBBIT: a válasz tételenként mondja meg, mi lett (`failed` is), és a hívó a számokat látja, nem egy
 * elnyelt kivételt. Egy csendben kihagyott tétel pontosan olyan, mint egy ki nem küldött poszt.
 */
@Injectable()
export class ContentMirrorService {
  private readonly logger = new Logger(ContentMirrorService.name);

  constructor(
    private readonly repository: ContentMirrorRepository,
    private readonly copier: MirrorImageCopier,
  ) {}

  async sync(input: {
    channel: MirrorChannel;
    items: readonly MirrorPostInput[];
    actorUserId: string;
  }): Promise<MirrorSyncResult> {
    const ids = input.items.map((item) => item.externalPostId);
    const existing = await this.repository.existing(input.channel, ids);
    // az iker-szabály jelöltjei, EGY lekérdezéssel a csomag napjaira (csak ha van létrehozandó tétel)
    const toCreate = input.items.filter(
      (item) => !existing.has(item.externalPostId),
    );
    const own: IdentifiedOwnCandidate[] =
      toCreate.length === 0
        ? []
        : await this.repository.possibleOwn(
            input.channel,
            new Date(Math.min(...toCreate.map((i) => i.at.getTime())) - DAY_MS),
            new Date(Math.max(...toCreate.map((i) => i.at.getTime())) + DAY_MS),
          );
    const held = await this.heldPosts(input.channel, toCreate, own);
    const results: MirrorItemResult[] = [];
    const images: MirrorImageCounts = { copied: 0, cleared: 0, failed: 0 };
    const now = new Date();
    for (const item of input.items) {
      let outcome: MirrorOutcome;
      let row: ExistingMirrorRow | null = null;
      try {
        ({ outcome, row } = await this.one(
          input.channel,
          item,
          existing.get(item.externalPostId) ?? null,
          input.actorUserId,
          held.get(item.externalPostId) ?? null,
        ));
      } catch {
        outcome = "failed";
      }
      results.push({ externalPostId: item.externalPostId, outcome });
      if (row && row.origin === "MIRROR")
        await this.image(row, item, now, images);
    }
    const counts: Record<MirrorOutcome, number> = {
      created: 0,
      updated: 0,
      unchanged: 0,
      skipped_own: 0,
      skipped_possible_own: 0,
      failed: 0,
    };
    for (const result of results) counts[result.outcome] += 1;
    return { results, counts, images };
  }

  /**
   * THE POST'S IMAGE (os-friss-a-boltbol, `content-mirror-image.ts`): after the row is written, so a new row has its id. A failure never changes
   * the item's outcome (the row itself is right), it is counted and logged, and the stored key stays, so the next apply tries again.
   */
  private async image(
    row: ExistingMirrorRow,
    item: MirrorPostInput,
    now: Date,
    images: MirrorImageCounts,
  ): Promise<void> {
    const plan = planImage(
      {
        mirrorImageId: row.mirrorImageId ?? null,
        mirrorImageSource: row.mirrorImageSource ?? null,
      },
      item.imageUrl,
      isFreshCandidate(
        { state: item.state, body: item.body, at: item.at },
        now,
      ),
    );
    try {
      if (plan.kind === "clear") {
        if (
          await this.repository.setImage({
            id: row.id,
            mirrorImageId: null,
            mirrorImageSource: null,
          })
        )
          images.cleared += 1;
      } else if (plan.kind === "copy") {
        const imageId = await this.copier.copy(plan.url, row.id);
        if (
          !(await this.repository.setImage({
            id: row.id,
            mirrorImageId: imageId,
            mirrorImageSource: plan.source,
          }))
        )
          throw new Error("the mirrored row is gone");
        images.copied += 1;
      }
    } catch (error) {
      images.failed += 1;
      // the post's id only: the image address is signed, and the error text is not ours
      this.logger.warn(
        `a tükrözött poszt képe nem került át (${item.externalPostId}): ${error instanceof Error ? error.message.slice(0, 120) : "ismeretlen hiba"}`,
      );
    }
  }

  /**
   * MELY LÉTREHOZANDÓ POSZTOT KELL VISSZATARTANI (iker-szabály + S2b): az azonos napú, azonosító nélküli saját tételek közül azok, amiket
   * EMBER MÉG NEM UTASÍTOTT EL erre a posztra. Ha egy poszt MINDEN jelöltjét elutasították ("ez másik poszt"), a poszt idegen, és a tükör
   * létrehozza (nincs a visszatartott térképben). Egy lekérdezés a csomag posztjainak javaslataira.
   */
  private async heldPosts(
    channel: MirrorChannel,
    toCreate: readonly MirrorPostInput[],
    own: readonly IdentifiedOwnCandidate[],
  ): Promise<Map<string, string[]>> {
    const matches = new Map(
      toCreate.flatMap((item) => {
        const ids = matchingOwn(item.at, own);
        return ids.length > 0 ? [[item.externalPostId, ids] as const] : [];
      }),
    );
    const held = new Map<string, string[]>();
    if (matches.size === 0) return held;
    const decided = await this.repository.suggestionsFor(channel, [
      ...matches.keys(),
    ]);
    for (const [postId, ids] of matches) {
      const dismissed = new Set(
        decided
          .filter(
            (row) =>
              row.externalPostId === postId && row.status === "DISMISSED",
          )
          .map((row) => row.contentId),
      );
      const live = ids.filter((id) => !dismissed.has(id));
      if (live.length > 0) held.set(postId, live);
    }
    return held;
  }

  private async one(
    channel: MirrorChannel,
    item: MirrorPostInput,
    existing: ExistingMirrorRow | null,
    actorUserId: string,
    heldFor: readonly string[] | null,
  ): Promise<{ outcome: MirrorOutcome; row: ExistingMirrorRow | null }> {
    const outcome = (
      o: MirrorOutcome,
      row: ExistingMirrorRow | null = null,
    ) => ({ outcome: o, row });
    const plan = planMirror(existing, item);
    // iker-szabály: létrehozás ELŐTT, és csak a létrehozásra (egy meglévő tükör frissítése nem iker). A javaslat a döntésre vár (S2b).
    if (plan.kind === "create" && heldFor) {
      for (const contentId of heldFor)
        await this.repository.suggest({
          contentId,
          channel,
          externalPostId: item.externalPostId,
          externalUrl: item.externalUrl,
          postTitle: item.title.slice(0, 100),
          postState: item.state,
          postAt: item.at,
        });
      return outcome("skipped_possible_own");
    }
    switch (plan.kind) {
      case "skip-own":
        return outcome("skipped_own");
      case "unchanged":
        return outcome("unchanged", existing);
      case "update":
        return (await this.repository.update({
          id: existing!.id,
          data: plan.data,
          stateChange: plan.stateChange,
          actorUserId,
        }))
          ? outcome("updated", existing)
          : outcome("failed");
      case "create": {
        const id = await this.repository.create({
          channel,
          externalPostId: item.externalPostId,
          fields: plan.fields,
          actorUserId,
        });
        if (id)
          return outcome("created", {
            id,
            origin: "MIRROR",
            ...plan.fields,
            mirrorImageId: null,
            mirrorImageSource: null,
          });
        // two runs at once: the other one created it first; read again and treat it as an update of what is there
        const again = (
          await this.repository.existing(channel, [item.externalPostId])
        ).get(item.externalPostId);
        if (!again) return outcome("failed");
        const second = planMirror(again, item);
        if (second.kind === "skip-own") return outcome("skipped_own");
        if (second.kind === "unchanged") return outcome("unchanged", again);
        if (second.kind === "create") return outcome("failed");
        return (await this.repository.update({
          id: again.id,
          data: second.data,
          stateChange: second.stateChange,
          actorUserId,
        }))
          ? outcome("updated", again)
          : outcome("failed");
      }
    }
  }

  /**
   * AZ ELTŰNT ÜTEMEZETT POSZTOK ELVETÉSE, CSAK TELJES OLVASÁS UTÁN: a hívó kimondja (`complete`), hogy végigjárta a lapozót, és beadja az
   * összes azonosítót, amit látott (ütemezett ÉS kiküldött: egy közben megjelent poszt ne vesszen el). Hiányos olvasásra nem csinál semmit.
   */
  async reconcileScheduled(input: {
    channel: MirrorChannel;
    complete: boolean;
    seenIds: readonly string[];
    actorUserId: string;
  }): Promise<{ complete: boolean; discarded: number }> {
    if (!input.complete) return { complete: false, discarded: 0 };
    const ids = vanishedScheduled({
      complete: true,
      seenIds: new Set(input.seenIds),
      scheduledMirrors: (
        await this.repository.scheduledMirrors(input.channel)
      ).flatMap((row) =>
        row.externalPostId
          ? [{ id: row.id, externalPostId: row.externalPostId }]
          : [],
      ),
    });
    const discarded = await this.repository.discardVanished({
      ids,
      actorUserId: input.actorUserId,
    });
    return { complete: true, discarded };
  }
}

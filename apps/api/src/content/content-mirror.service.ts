import { Injectable } from "@nestjs/common";

import {
  matchingOwn,
  planMirror,
  type ExistingMirrorRow,
  type IdentifiedOwnCandidate,
  vanishedScheduled,
  type MirrorChannel,
  type MirrorPostInput,
} from "./content-mirror.js";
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

export interface MirrorSyncResult {
  results: MirrorItemResult[];
  counts: Record<MirrorOutcome, number>;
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
  constructor(private readonly repository: ContentMirrorRepository) {}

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
    for (const item of input.items) {
      let outcome: MirrorOutcome;
      try {
        outcome = await this.one(
          input.channel,
          item,
          existing.get(item.externalPostId) ?? null,
          input.actorUserId,
          held.get(item.externalPostId) ?? null,
        );
      } catch {
        outcome = "failed";
      }
      results.push({ externalPostId: item.externalPostId, outcome });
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
    return { results, counts };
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
  ): Promise<MirrorOutcome> {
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
      return "skipped_possible_own";
    }
    switch (plan.kind) {
      case "skip-own":
        return "skipped_own";
      case "unchanged":
        return "unchanged";
      case "update":
        return (await this.repository.update({
          id: existing!.id,
          data: plan.data,
          stateChange: plan.stateChange,
          actorUserId,
        }))
          ? "updated"
          : "failed";
      case "create": {
        const id = await this.repository.create({
          channel,
          externalPostId: item.externalPostId,
          fields: plan.fields,
          actorUserId,
        });
        if (id) return "created";
        // two runs at once: the other one created it first; read again and treat it as an update of what is there
        const again = (
          await this.repository.existing(channel, [item.externalPostId])
        ).get(item.externalPostId);
        if (!again) return "failed";
        const second = planMirror(again, item);
        if (second.kind === "skip-own") return "skipped_own";
        if (second.kind === "unchanged") return "unchanged";
        if (second.kind === "create") return "failed";
        return (await this.repository.update({
          id: again.id,
          data: second.data,
          stateChange: second.stateChange,
          actorUserId,
        }))
          ? "updated"
          : "failed";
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

import type { ContentChannel } from "@acropora/types";

import type { ContentState } from "./content-state.js";

/**
 * A FACEBOOK-TÜKÖR SZABÁLYAI (Tartalom menüpont, B alak, S2; task tartalom-b-s2). TISZTA FÜGGVÉNYEK, hogy a szabály azelőtt mérhető legyen,
 * hogy az írás megépülne (ugyanaz az elv, mint a `content-state.ts` és a `content-sent-reconciliation.ts`).
 *
 * A TÜKÖR A KÜLSŐ FELÜLET KÉPE, NEM A MIÉNK: amit a Facebook mond, az az igazság, mi csak követjük. Ezért egy tükrözött sor mezőit a behúzó
 * átírja, ha a forrásban mást lát, DE három dolgot soha:
 *   1. SAJÁT (`OWN`) tételhez nem nyúl, akkor sem, ha az `externalPostId` egyezik: egy általunk gyártott poszt, amit valaki kiküldött, a mi
 *      útunkon jelzi vissza magát (a `reconcileSent`), nem a tükrön át. A tükör ilyenkor kihagyja és megmondja.
 *   2. A SENT nem lép vissza SCHEDULED-be: egy kiküldött poszt egy régebbi olvasásból nem lesz megint ütemezett.
 *   3. Törölni nem töröl: ami a forrásból eltűnt, az `ütemezett` esetben elvetett lesz (KIMONDOTT okkal, és csak TELJES olvasás után), a
 *      kiküldött marad (egy tört lapozás hiányt mutat, nem törlést).
 */

/** Amit a tükör behúz: a Facebook posztjai és hirdetései. A cikk, az oktatóanyag és a forgatókönyv testét más tábla hordja: ott nincs tükör. */
export const MIRROR_CHANNELS = ["FACEBOOK_POST", "FACEBOOK_AD"] as const;
export type MirrorChannel = (typeof MIRROR_CHANNELS)[number];

/** Amiben egy tükrözött tétel lehet: kiküldött, ütemezett (a külső felületen), vagy elvetett (eltűnt az ütemezése). */
export const MIRROR_INPUT_STATES = ["SENT", "SCHEDULED"] as const;
export type MirrorInputState = (typeof MIRROR_INPUT_STATES)[number];

/** Amiért az eltűnt ütemezett posztot elvetjük; a naplóba és az elvetés okába megy. */
export const MIRROR_VANISHED_REASON =
  "A forrásból eltűnt: a Facebookon már nincs ütemezve (a tükör teljes olvasása nem találta).";

/** Egy tükrözendő tétel, ahogy a behúzó beadja. `at`: a kiküldés ideje (SENT) vagy az ütemezett idő (SCHEDULED). */
export interface MirrorPostInput {
  channel: MirrorChannel;
  externalPostId: string;
  externalUrl: string | null;
  title: string;
  body: string | null;
  state: MirrorInputState;
  at: Date;
}

/** A meglévő sor, amennyit a döntéshez tudni kell. */
export interface ExistingMirrorRow {
  id: string;
  origin: "OWN" | "MIRROR";
  state: ContentState;
  title: string;
  body: string | null;
  externalUrl: string | null;
  plannedFor: Date | null;
  scheduledFor: Date | null;
  sentAt: Date | null;
}

export interface MirrorFields {
  state: ContentState;
  title: string;
  body: string | null;
  externalUrl: string | null;
  plannedFor: Date;
  scheduledFor: Date | null;
  sentAt: Date | null;
}

export type MirrorPlan =
  | { kind: "create"; fields: MirrorFields }
  | { kind: "skip-own" }
  | { kind: "unchanged" }
  | {
      kind: "update";
      /** Csak a változott mezők. */
      data: Partial<MirrorFields>;
      stateChange: { from: ContentState; to: ContentState } | null;
    };

/** A forrás szerinti mezők: a SENT napja a kiküldés napja és nincs ütemezés; az SCHEDULED napja az ütemezett nap és nincs kiküldés. */
export function mirrorFields(input: MirrorPostInput): MirrorFields {
  return {
    state: input.state,
    title: input.title,
    body: input.body,
    externalUrl: input.externalUrl,
    plannedFor: input.at,
    scheduledFor: input.state === "SCHEDULED" ? input.at : null,
    sentAt: input.state === "SENT" ? input.at : null,
  };
}

const sameTime = (a: Date | null, b: Date | null) =>
  (a === null && b === null) ||
  (a !== null && b !== null && a.getTime() === b.getTime());

export function planMirror(
  existing: ExistingMirrorRow | null,
  input: MirrorPostInput,
): MirrorPlan {
  let wanted = mirrorFields(input);
  if (!existing) return { kind: "create", fields: wanted };
  if (existing.origin === "OWN") return { kind: "skip-own" };

  // 2. a kiküldött nem lép vissza: egy régebbi olvasás ütemezettnek látta, a sor a frissebbet tartja
  if (existing.state === "SENT" && input.state === "SCHEDULED")
    wanted = {
      ...wanted,
      state: "SENT",
      plannedFor: existing.plannedFor ?? wanted.plannedFor,
      scheduledFor: null,
      sentAt: existing.sentAt,
    };

  const data: Partial<MirrorFields> = {};
  if (existing.state !== wanted.state) data.state = wanted.state;
  if (existing.title !== wanted.title) data.title = wanted.title;
  if ((existing.body ?? null) !== wanted.body) data.body = wanted.body;
  if ((existing.externalUrl ?? null) !== wanted.externalUrl)
    data.externalUrl = wanted.externalUrl;
  if (!sameTime(existing.plannedFor, wanted.plannedFor))
    data.plannedFor = wanted.plannedFor;
  if (!sameTime(existing.scheduledFor, wanted.scheduledFor))
    data.scheduledFor = wanted.scheduledFor;
  if (!sameTime(existing.sentAt, wanted.sentAt)) data.sentAt = wanted.sentAt;

  if (Object.keys(data).length === 0) return { kind: "unchanged" };
  return {
    kind: "update",
    data,
    stateChange:
      data.state === undefined
        ? null
        : { from: existing.state, to: data.state },
  };
}

/**
 * MELY ÜTEMEZETT TÜKRÖZÖTT SORT KELL ELVETNI: amelyik a forrás TELJES olvasásában nem szerepel. Hiányos olvasásnál (a lapozó nem ért véget)
 * SOHA: egy tört olvasás pontosan úgy néz ki, mint egy törölt poszt, és a tábla nem lenne rosszabb attól, hogy nem dob el semmit.
 */
export function vanishedScheduled(input: {
  complete: boolean;
  seenIds: ReadonlySet<string>;
  scheduledMirrors: readonly { id: string; externalPostId: string }[];
}): string[] {
  if (!input.complete) return [];
  return input.scheduledMirrors
    .filter((row) => !input.seenIds.has(row.externalPostId))
    .map((row) => row.id);
}

export const isMirrorChannel = (
  channel: ContentChannel | string,
): channel is MirrorChannel =>
  (MIRROR_CHANNELS as readonly string[]).includes(channel);

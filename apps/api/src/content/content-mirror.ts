import type { ContentChannel } from "@acropora/types";

import { budapestDayKey } from "../dashboard/budapest-day.js";
import type { ContentState } from "./content-state.js";

/**
 * A FACEBOOK-TÜKÖR SZABÁLYAI (Tartalom menüpont, B alak, S2; task tartalom-b-s2). TISZTA FÜGGVÉNYEK, hogy a szabály azelőtt mérhető legyen,
 * hogy az írás megépülne (ugyanaz az elv, mint a `content-state.ts` és a `content-sent-reconciliation.ts`).
 *
 * A TÜKÖR A KÜLSŐ FELÜLET KÉPE, NEM A MIÉNK: amit a Facebook mond, az az igazság, mi csak követjük. Ezért egy tükrözött sor mezőit a behúzó
 * átírja, ha a forrásban mást lát, DE három dolgot soha:
 *   1. SAJÁT (`OWN`) tételhez nem nyúl, ha az `externalPostId` egyezik: a tükör ilyenkor kihagyja és megmondja. FIGYELEM, ez ma ritka eset:
 *      OWN sorra `externalPostId`-t semmi nem ír (a `reconcileSent`-nek a mainen nincs hívója, és az a pár, amit a hívó ad, nem szöveg vagy
 *      dátum alapján keresett). Az azonosító nélküli saját posztokat a 3. pont (iker-szabály) fogja meg, amíg a párosítás meg nem épül.
 *   2. A SENT nem lép vissza SCHEDULED-be: egy kiküldött poszt egy régebbi olvasásból nem lesz megint ütemezett.
 *   3. IKERT NEM HOZ LÉTRE A SAJÁT POSZTJAINKRÓL (barracuda, #3254): egy általunk gyártott, kézzel kitett poszt OWN sor, és `externalPostId`-t ma
 *      semmi nem ír rá (a `reconcileSent`-nek nincs hívója), tehát a Facebookról beolvasott párja NEM tűnik "saját sornak": az azonosító szerinti
 *      kihagyás (1.) nem fogja meg. Ezért a LÉTREHOZÁS előtt megnézzük, van-e ugyanazon a csatornán azonosító nélküli OWN tétel (SENT, SCHEDULED
 *      vagy READY_TO_SEND), aminek a kiküldése, ütemezése vagy tervezett napja UGYANARRA a budapesti napra esik: ha igen, a kimenet
 *      `skipped_possible_own`, NEM írunk semmit, és a darabszámot visszaadjuk. Nem találgatunk párt (szöveg vagy idő alapján nem párosítunk): a
 *      párosítás külön szelet, és utána ugyanaz a poszt tisztán `skipped_own` lesz. AMIT EZ DRÁGÁN FIZET: egy valóban idegen poszt, ami egy saját
 *      nappal esik egybe, kimarad a tükörből, amíg a párosítás meg nem épül; a kimenet ezt megmondja, nem hallgatja el.
 *   4. Törölni nem töröl: ami a forrásból eltűnt, az `ütemezett` esetben elvetett lesz (KIMONDOTT okkal, és csak TELJES olvasás után), a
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
  /**
   * A poszt képe (os-friss-a-boltbol, `content-mirror-image.ts`): `undefined`, ha a beküldő nem küldte (a kapcsolója ki van kapcsolva), és
   * akkor semmi nem változik; `null`, ha a postnak nincs használható képe.
   */
  imageUrl?: string | null;
}

/** Egy azonosító nélküli SAJÁT tétel három dátuma: az iker-szabály ezeket nézi. */
export interface OwnCandidate {
  sentAt: Date | null;
  scheduledFor: Date | null;
  plannedFor: Date | null;
}

/** Az iker-szabály állapotai: amiben egy saját poszt a Facebookon lehet vagy már ott van. */
export const POSSIBLE_OWN_STATES = [
  "SENT",
  "SCHEDULED",
  "READY_TO_SEND",
] as const satisfies readonly ContentState[];

/** A jelölt az azonosítójával: a visszatartott poszt javaslatai ezekhez a tételekhez íródnak (S2b). */
export interface IdentifiedOwnCandidate extends OwnCandidate {
  id: string;
}

/** Mely saját tételek lehetnek ez a poszt (az iker-szabály jelöltjei közül az azonos budapesti napúak azonosítói). */
export function matchingOwn(
  at: Date,
  candidates: readonly IdentifiedOwnCandidate[],
): string[] {
  const day = budapestDayKey(at);
  return candidates
    .filter((candidate) =>
      [candidate.sentAt, candidate.scheduledFor, candidate.plannedFor].some(
        (date) => date !== null && budapestDayKey(date) === day,
      ),
    )
    .map((candidate) => candidate.id);
}

/**
 * VAN-E SAJÁT TÉTEL, AMI EZ A POSZT LEHET (iker-szabály): a poszt budapesti napja egyezik a tétel bármelyik dátumának budapesti napjával. TISZTA
 * függvény, hogy a szabály azelőtt mérhető legyen, hogy a lekérdezés megépülne. A budapesti nap a tartalomnaptáré (`budapestDayKey`), nem az UTC-é.
 */
export function hasPossibleOwn(
  at: Date,
  candidates: readonly OwnCandidate[],
): boolean {
  const day = budapestDayKey(at);
  return candidates.some((candidate) =>
    [candidate.sentAt, candidate.scheduledFor, candidate.plannedFor].some(
      (date) => date !== null && budapestDayKey(date) === day,
    ),
  );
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
  /** A poszt képe az OS tárában és a forrásának kulcsa (os-friss-a-boltbol); a régi hívók nem adják. */
  mirrorImageId?: string | null;
  mirrorImageSource?: string | null;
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

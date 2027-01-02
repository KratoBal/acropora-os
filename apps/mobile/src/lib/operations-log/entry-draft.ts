// RELATÍV ÚT, NEM `@/`: a teszt-fordító nem ismeri az aliast (`tsconfig.test.json`-ban nincs `paths`).
import type { PickedFile } from "../api/picked-image";
import { ENTRY_LIMITS, type OperationsEntryForm } from "./entry-form";

/**
 * A FÉLBEHAGYOTT RÖGZÍTÉS PISZKOZATA (kártya: üzemeltetési napló kiléptetés, Balázs 2026-11-30 19:17 UTC, OS szál; acrobot 63711).
 *
 * MIT MÉRTÜNK: a rögzítő képernyő űrlapja csak React-állapot. A 15 perc háttérben töltött idő utáni ZÁROLÁS (`_layout.tsx`) a route
 * Stack HELYETT a zároló képernyőt rajzolja, tehát a képernyő megszűnik, és vele a mezők, a résztvevők, a „Kezdés” ideje és a
 * kiválasztott fotók. A visszamosás percekig tart: a telefon közben a zsebben van, és a „Kész” már üres űrlapra érkezik. Ugyanez
 * történik, ha a munkamenet elvész (kijelentkezés, helyi lejárat: a képernyő `/login`-ra irányít), vagy az operációs rendszer kilövi
 * a folyamatot. A szerver oldali munkamenet aktív használat alatt nem jár le (csúszó, web 8 óra, mobil 30 nap), tehát a szerveren
 * nincs mit javítani.
 *
 * A JAVÍTÁS: az űrlap a készülék adatbázisába mentődik, és a képernyő megnyitásakor visszatöltődik. A tiszta rész itt áll
 * (kulcs, sorosítás, frissesség), hogy `node --test` alatt mérhető legyen; a tárolás a `lib/offline/operations-draft-store.ts`.
 *
 * AMIT A PISZKOZAT NEM VÁLTOZTAT: a szerver oldali szabályok és a sorba állítás. A piszkozat az űrlap, nem a rögzítés: a rögzítés a
 * „Kész” után, a szokott úton (`saveOrQueue`) jön létre, és a sikeres mentés, a sorba tétel vagy a „Mégse” törli a piszkozatot.
 *
 * FELHASZNÁLÓRA KULCSOLVA: a készülék a következő kollégához is kerülhet; az ő rögzítése nem jelenhet meg egy másiknak. A
 * kijelentkezés NEM törli (egy kényszerű újra-belépés után a piszkozatnak éppen vissza kell jönnie), a 24 órás korhatár viszont
 * igen: a rögzítés felső időhatára is ennyi (`ENTRY_LIMITS.maxDurationMs`), régebbi „Kezdés” úgysem menthető.
 */
export const DRAFT_MAX_AGE_MS = ENTRY_LIMITS.maxDurationMs;

/** A piszkozat kulcsa: ki, melyik eszközön, melyik sablonnal. */
export function entryDraftKey(
  userId: string,
  assetId: string,
  templateId: string,
): string {
  return `operations-entry:${userId}:${assetId}:${templateId}`;
}

/** The SQL `LIKE` pattern of every draft key of one user. */
export function entryDraftKeyPrefix(userId: string): string {
  return `operations-entry:${userId}:%`;
}

/** A lemezen álló alak: a „Kezdés” ideje szövegként, a többi az űrlap mezője. */
interface StoredForm {
  version: 1;
  startedAt: string | null;
  values: Record<string, string | boolean>;
  participantIds: string[];
  anomaly: boolean;
  anomalyNote: string;
  internalNote: string;
  photos: Record<string, PickedFile[]>;
}

export function serializeEntryForm(form: OperationsEntryForm): string {
  const stored: StoredForm = {
    version: 1,
    startedAt: form.startedAt ? form.startedAt.toISOString() : null,
    values: form.values,
    participantIds: form.participantIds,
    anomaly: form.anomaly,
    anomalyNote: form.anomalyNote,
    internalNote: form.internalNote,
    photos: form.photos,
  };
  return JSON.stringify(stored);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function isPickedFile(value: unknown): value is PickedFile {
  return (
    isRecord(value) &&
    typeof value.uri === "string" &&
    typeof value.name === "string" &&
    typeof value.type === "string"
  );
}

/**
 * A lemezen álló szövegből űrlap, vagy `null`, ha nem értjük. Egy hibás vagy régi alakú sor NEM dobhat hibát és nem tölthet be
 * félig: a piszkozat kényelem, az üres űrlap a biztonságos válasz.
 */
export function parseEntryForm(json: string): OperationsEntryForm | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw.version !== 1) return null;
  const { startedAt, values, participantIds, photos } = raw;
  if (
    !isRecord(values) ||
    !Array.isArray(participantIds) ||
    !participantIds.every((id) => typeof id === "string") ||
    !isRecord(photos) ||
    typeof raw.anomaly !== "boolean" ||
    typeof raw.anomalyNote !== "string" ||
    typeof raw.internalNote !== "string"
  )
    return null;
  for (const value of Object.values(values))
    if (typeof value !== "string" && typeof value !== "boolean") return null;
  for (const files of Object.values(photos))
    if (!Array.isArray(files) || !files.every(isPickedFile)) return null;
  let started: Date | null = null;
  if (startedAt !== null) {
    if (typeof startedAt !== "string") return null;
    started = new Date(startedAt);
    if (Number.isNaN(started.getTime())) return null;
  }
  return {
    startedAt: started,
    values: values as Record<string, string | boolean>,
    participantIds: participantIds as string[],
    anomaly: raw.anomaly,
    anomalyNote: raw.anomalyNote,
    internalNote: raw.internalNote,
    photos: photos as Record<string, PickedFile[]>,
  };
}

/** Van-e az űrlapon bármi, amit a szerelő beírt vagy kiválasztott. Üres űrlapot nem mentünk (és a mentettet törli). */
export function entryFormHasContent(form: OperationsEntryForm): boolean {
  return (
    form.startedAt !== null ||
    Object.values(form.values).some(
      (value) => value !== "" && value !== false,
    ) ||
    form.participantIds.length > 0 ||
    form.anomaly ||
    form.anomalyNote.trim() !== "" ||
    form.internalNote.trim() !== "" ||
    Object.values(form.photos).some((files) => files.length > 0)
  );
}

/** A mentett piszkozat még visszatölthető-e. Érvénytelen vagy jövőbeli időt nem fogadunk el. */
export function draftIsFresh(savedAtIso: string, now: Date): boolean {
  const savedAt = new Date(savedAtIso).getTime();
  if (Number.isNaN(savedAt)) return false;
  const age = now.getTime() - savedAt;
  return age >= 0 && age < DRAFT_MAX_AGE_MS;
}

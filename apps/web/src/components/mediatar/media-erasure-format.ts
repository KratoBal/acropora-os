import { MEDIA_ERASURE_REFERENCE_PATTERN } from "@acropora/types";
import type {
  MediaErasureRecord,
  MediaErasureTraces,
} from "@/lib/api/mediatar-erasure";

/** Egy kérés legfeljebb ennyi képet töröl (a szerver is ennyit enged). */
export const ERASURE_MAX_ASSETS = 50;

/** A hivatkozás alakja: ügy- vagy dátumazonosító, sosem név. A szerverével azonos konstans (kártya 20c3dbe9). */
export const ERASURE_REFERENCE_PATTERN = MEDIA_ERASURE_REFERENCE_PATTERN;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A BEÍRT AZONOSÍTÓK: soronként, szóközzel, vesszővel vagy pontosvesszővel elválasztva; kisbetűre, ismétlés nélkül, a beírás
 * sorrendjében. Ami nem képazonosító alakú, az külön listába kerül, és a képernyő nem kér rá előnézetet.
 */
export function parseErasureIds(text: string): {
  ids: string[];
  invalid: string[];
  tooMany: boolean;
} {
  const ids: string[] = [];
  const invalid: string[] = [];
  for (const token of text.split(/[\s,;]+/).filter(Boolean)) {
    const id = token.toLowerCase();
    if (!UUID.test(id)) {
      if (!invalid.includes(token)) invalid.push(token);
    } else if (!ids.includes(id)) ids.push(id);
  }
  return { ids, invalid, tooMany: ids.length > ERASURE_MAX_ASSETS };
}

/** A kérés állapota a listában. */
export function erasureStateLabel(
  record: Pick<MediaErasureRecord, "state" | "overdue">,
): string {
  if (record.state === "done") return "Kész";
  return record.overdue
    ? "Lejárt: az Immich-lépés késik"
    : "Az Immich-lépésre vár";
}

/**
 * A törlési kérés hibakódja mondatban. Mindegyik más teendőt ad: új előnézet, egy link kézi visszavonása, vagy az Immich-lépés
 * befejezése.
 */
export function erasureErrorMessage(code: string | null | undefined): string {
  switch (code) {
    case "preview_changed":
      return "A képek változtak az előnézet óta. Kérj új előnézetet, és azt erősítsd meg.";
    case "unknown_assets":
      return "Egy kép már nem látszik a fotótárban. Kérj új előnézetet.";
    case "links_pending":
      return "A kérés megszakadt a linkek visszavonása előtt. Szólj a fejlesztőknek, a linkeket kézzel kell visszavonni.";
    case "not_done":
      return "Még nincs kész: a fotótár még mutat egy képet, vagy él egy link, amely mutatta. Töröld a képeket az Immichben (a lomtáron túl is), aztán próbáld újra.";
    case "not_found":
      return "Ez a kérés nem található.";
    default:
      return "A művelet most nem sikerült. Próbáld újra.";
  }
}

/**
 * Amit az OS még őriz egy képről, amelyet a fotótár már nem mutat: ezt is törli a kérés. A sorrend a vevő szemével fontos dolgoké
 * (címke, kapcsolat egy rekordhoz, megosztó link), a többi egy szóban.
 */
export function erasureTracesLabel(traces: MediaErasureTraces): string {
  const parts: string[] = [];
  if (traces.tags > 0) parts.push(`${traces.tags} címke`);
  if (traces.links > 0) parts.push(`${traces.links} kapcsolat rekordhoz`);
  if (traces.shareLinks > 0) parts.push(`${traces.shareLinks} megosztó link`);
  if (traces.facts + traces.runs + traces.albumSightings + traces.missing > 0)
    parts.push("adatok");
  return `Az OS-ben: ${parts.join(", ")}`;
}

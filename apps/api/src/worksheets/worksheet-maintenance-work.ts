import type { WorksheetPhotoPhase } from "@acropora/types";

/**
 * A KARBANTARTÁS A TELEFONON: KEZDÉS ELŐTTE FOTÓVAL, BEFEJEZÉS UTÁNA FOTÓVAL ÉS LEÍRÁSSAL (kártya 593d8014, Balázs 2026-11-30 21:22 UTC;
 * a döntések: acrobot 63878, murena 63875). Ez a modul a DÖNTÉSI rész, adatbázis nélkül; a szolgáltatás hívja.
 *
 * === AZ IDŐPONT A TELEFONÉ ===
 *
 * A gépterekben gyakran nincs térerő (acrobot 63878), ezért a kezdés és a befejezés a sorból percekkel vagy órákkal később is beérhet. A
 * szerver ideje ilyenkor a BEÉRKEZÉSÉ lenne, nem a munkáé. A telefon ideje viszont elcsúszhat előre: a jövőbe mutató időt a mostanira vágjuk,
 * nem utasítjuk el (egy elutasított sor-elem emberre várna, és a munka lezáratlan maradna, ami rosszabb). A befejezés nem lehet a kezdés előtt.
 *
 * === A FOTÓ KÖTELEZŐSÉGÉT A TELEFON KÉRI, NEM A SZERVER ===
 *
 * Az Előtte és az Utána fénykép kötelező (Balázs), de a szerver a kezdésnél és a befejezésnél NEM nézi, hogy fent van-e: a telefon sorából a
 * kezdés és a befejezés a képei ELŐTT is beérhet, és a döntés épp az, hogy a késve beérkező kép után a PDF újrarajzolódik (acrobot 63878). Egy
 * szerver-oldali fotókapu ezt a sort 409-cel emberre küldené. A kötelezőséget ezért a telefon képernyője tartja: Előtte kép nélkül nincs
 * Kezdés gomb, Utána kép nélkül nincs Befejezés. Ugyanezért a befejezés magával hozhatja a kezdés idejét (`startedAt`): ha a kezdés még
 * nem ért be, a befejezés tölti ki, és a sorrend nem számít.
 */
export function workStepTime(at: string | undefined, now: Date): Date {
  if (!at) return now;
  const parsed = new Date(at);
  if (Number.isNaN(parsed.getTime())) return now;
  return parsed.getTime() > now.getTime() ? now : parsed;
}

export function finishTime(
  at: string | undefined,
  startedAt: Date,
  now: Date,
): Date {
  const time = workStepTime(at, now);
  return time.getTime() < startedAt.getTime() ? startedAt : time;
}

/**
 * MELYIK ESZKÖZHÖZ KÖTŐDIK A KÉP (acrobot 63878, 3. pont). A választott eszköznek a lap eszközei között kell lennie (egy idegen eszköz
 * azonosítója nem kerülhet egy másik partner lapjára). Ha nincs választás: fázisos képnél, egyetlen eszközös lapon az az eszköz; különben
 * nincs kötés (több eszköznél a szerver nem találgat).
 */
export function photoAsset(
  worksheetAssetIds: readonly string[],
  requested: string | undefined,
  phase: WorksheetPhotoPhase | undefined,
): { ok: true; assetId: string | null } | { ok: false } {
  const wanted = requested?.trim();
  if (wanted) {
    return worksheetAssetIds.includes(wanted)
      ? { ok: true, assetId: wanted }
      : { ok: false };
  }
  if (phase && worksheetAssetIds.length === 1)
    return { ok: true, assetId: worksheetAssetIds[0]! };
  return { ok: true, assetId: null };
}

/**
 * A BEFEJEZÉS KAPUJA. A leírás a verzió `description` mezőjébe megy (acrobot 63878, 2. pont): ha a kérés hozza és a verzió még piszkozat,
 * az lesz az új leírás; különben a verzióban már meglévő kell. Egy lezárt verzió leírását a befejezés nem írja át (az a módosítás útja).
 */
export function finishDecision(input: {
  requestedDescription: string | undefined;
  version: {
    id: string;
    status: string;
    closedAt: string | null;
    description: string | null;
  };
}):
  | { ok: true; draftVersion: { id: string; description: string } | null }
  | { ok: false } {
  const requested = input.requestedDescription?.trim() || null;
  const writable =
    input.version.status === "DRAFT" && input.version.closedAt === null;
  if (requested && writable)
    return {
      ok: true,
      draftVersion: { id: input.version.id, description: requested },
    };
  if (input.version.description?.trim())
    return { ok: true, draftVersion: null };
  return { ok: false };
}

export const FINISH_NEEDS_DESCRIPTION =
  "A befejezéshez leírás kell: mit végeztél el.";

/**
 * KELL-E ÚJRARAJZOLNI A KIADOTT PDF-ET EGY KÉSVE BEÉRKEZETT FÁZISOS KÉP UTÁN (acrobot 63878, 1. pont: a Befejezés térerő nélkül is
 * lezárható, és a záráskori PDF újragenerálódik, amikor a késői fotó beért). Csak lezárt, még NEM aláírt verziónál: az aláírt végleges lapot
 * az ügyfél már aláírta, azt egy automatikus folyamat nem írja át (arra a kézi újragenerálás gombja való).
 */
export function redrawsIssuedSheet(
  phase: WorksheetPhotoPhase | undefined,
  version: { status: string; closedAt: Date | string | null },
): boolean {
  return (
    Boolean(phase) && version.closedAt !== null && version.status !== "SIGNED"
  );
}

import type { MediaShareLogEntry } from "@acropora/types";

/** A megosztások naplójának tiszta függvényei (mediatar-megosztas-naplo): a sor szövegei és a napok határa. */

export const SHARE_EVENT_LABELS: Record<MediaShareLogEntry["kind"], string> = {
  CREATED: "Megosztás",
  REVOKED: "Visszavonás",
};

/** Mit osztott meg a sor: „Album: <név>” vagy „3 kép”. */
export function shareLogSubject(entry: MediaShareLogEntry): string {
  if (entry.linkKind === "ALBUM")
    return `Album: ${entry.albumName ?? "(név nélkül)"}`;
  const n = entry.assetIds.length;
  const pictures = n === 1 ? "1 kép" : `${n} kép`;
  // a gyűjteményből készült link pillanatkép: a gyűjtemény neve, ahogy akkor hívták, és a kiment képek száma
  return entry.collectionName
    ? `Gyűjtemény: ${entry.collectionName}, ${pictures}`
    : pictures;
}

/**
 * Egy budapesti naptári nap kezdete ISO időként (a téli +01:00 és a nyári +02:00 is): a napló „ettől a naptól” szűrője így a budapesti
 * éjféltől számol, nem az UTC-étől. A „nap” ÉÉÉÉ-HH-NN alakú.
 */
export function budapestDayStartIso(day: string): string {
  const utcMidnight = new Date(`${day}T00:00:00Z`);
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Budapest",
      hour: "2-digit",
      hourCycle: "h23",
    }).format(utcMidnight),
  );
  // at UTC midnight Budapest shows 01 (winter) or 02 (summer): the day starts that many hours earlier in UTC
  return new Date(utcMidnight.getTime() - hour * 3_600_000).toISOString();
}

/** A „eddig a napig” szűrő vége: a KÖVETKEZŐ budapesti nap kezdete (a szerver a végét kizárólagosan érti). */
export function budapestDayEndIso(day: string): string {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return budapestDayStartIso(next.toISOString().slice(0, 10));
}

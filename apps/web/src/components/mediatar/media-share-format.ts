import {
  MEDIA_SHARE_DEFAULT_DAYS,
  MEDIA_SHARE_MAX_DAYS,
  type MediaShareState,
} from "@acropora/types";

/** A megosztási linkek tiszta függvényei (os-mediatar-menu; acrobot 68170): az állapotok, a lejárat választéka, a hibamondatok. */

export const MEDIA_SHARE_STATE_LABELS: Record<MediaShareState, string> = {
  ACTIVE: "Aktív",
  EXPIRED: "Lejárt",
  REVOKED: "Visszavonva",
};

/** A lejárat választéka napokban: az alapérték 7, a felső határ 30 (a szerver ugyanezt kényszeríti). */
export const MEDIA_SHARE_DAY_CHOICES: readonly number[] = [
  1,
  3,
  MEDIA_SHARE_DEFAULT_DAYS,
  14,
  MEDIA_SHARE_MAX_DAYS,
];

export const shareDaysLabel = (days: number): string =>
  days === 1 ? "1 nap" : `${days} nap`;

/** „2026. 12. 14. 11:00”: budapesti idő, az eszköz zónájától függetlenül (a lejárat a küldőnek és a fogadónak ugyanaz a pillanat). */
export function formatShareTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("hu-HU", {
    timeZone: "Europe/Budapest",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}. ${get("month")}. ${get("day")}. ${get("hour")}:${get("minute")}`;
}

/** Egy megosztás-művelet hibája mondatban: a szerver szövege angol, és nem a felhasználónak való. */
export function shareErrorMessage(
  status: number | null | undefined,
  code: string | null | undefined,
): string {
  if (code === "not_configured")
    return "A megosztási cím (a fotótár nyilvános https címe) még nincs beállítva ezen a környezeten, ezért link nem készíthető.";
  if (code === "acknowledgement_required")
    return "Az album linkjéhez a tudomásulvételt ki kell pipálni: az album linkje azt is mutatja, ami később kerül az albumba.";
  if (code === "collection_too_large")
    return "A gyűjteményben több kép van, mint amennyit egy link mutathat (legfeljebb 50). Szűkítsd a gyűjteményt, és próbáld újra.";
  if (code === "collection_empty")
    return "A gyűjteményben nincs megosztható kép.";
  if (status === 403) return "A képek megosztásához nincs jogod.";
  if (status === 404 && code === "not_found")
    return "Ez a kép vagy link már nincs meg.";
  if (status === 400)
    return "A megosztás adatai nem érvényesek (a lejárat 1 és 30 nap között lehet, a jelszó legalább 4 karakter).";
  if (status === 502 || status === 503)
    return "A fotótár most nem érhető el. Próbáld újra egy perc múlva.";
  return "A megosztás nem sikerült. Próbáld újra.";
}

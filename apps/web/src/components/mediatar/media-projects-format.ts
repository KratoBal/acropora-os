import {
  MEDIA_PROJECT_TITLE_MAX,
  mediaProjectTitleProblem,
  type MediaProjectNasFailure,
  type MediaProjectNasFolder,
  type MediaProjectStatus,
  type MediaProjectView,
} from "@acropora/types";

/** A videós projektek tiszta függvényei (mediatar-projektek-s2): a feliratok, a hibák mondatban, a hónap-választó, a Finder lépései. */

export const PROJECT_STATUS_LABELS: Record<MediaProjectStatus, string> = {
  PLANNING: "Tervezés",
  SHOOTING: "Forgatás",
  EDITING: "Vágás",
  DONE: "Kész",
  PUBLISHED: "Közzétéve",
};

const MONTH_NAMES = [
  "január",
  "február",
  "március",
  "április",
  "május",
  "június",
  "július",
  "augusztus",
  "szeptember",
  "október",
  "november",
  "december",
];

/** `2026-12` -> `2026. december`; ami nem hónap, azt változatlanul adja. */
export function monthLabel(month: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  return match ? `${match[1]}. ${MONTH_NAMES[Number(match[2]) - 1]}` : month;
}

/** A hónap-választó értékei: két hónappal korábbtól tíz hónappal későbbig (`ÉÉÉÉ-HH`), a mostani hónap köztük. */
export function monthChoices(now: Date): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (let offset = -2; offset <= 10; offset += 1) {
    const at = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const value = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}`;
    out.push({ value, label: monthLabel(value) });
  }
  return out;
}

export const currentMonth = (now: Date): string =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

/** A cím problémája magyarul (a types függvénye angolul mond okot, ez a felhasználónak való), vagy null. */
export function titleProblemText(title: string): string | null {
  if (title.trim() === "") return null;
  return mediaProjectTitleProblem(title) === null
    ? null
    : `A cím 1-${MEDIA_PROJECT_TITLE_MAX} karakter legyen, és legyen benne betű vagy szám (abból lesz a mappa neve).`;
}

/** Egy projekt-művelet hibája mondatban (a szerver szövege angol, és nem neki való). */
export function projectErrorMessage(
  status: number | null | undefined,
  code?: string,
): string {
  if (code === "invalid_title") return titleProblemText("!") ?? "A cím nem jó.";
  if (code === "invalid_month") return "A hónap ÉÉÉÉ-HH alakú legyen.";
  if (code === "invalid_status") return "Ez az állapot nem választható.";
  if (code === "invalid_youtube")
    return "Ez nem YouTube-azonosító és nem YouTube-link (youtube.com/watch?v=, youtu.be, shorts, live vagy embed).";
  if (code === "invalid_project") return "Nincs mit menteni.";
  if (code === "not_a_render_of_project")
    return "Ez a fájl nem ennek a projektnek a 08_render mappájában van, ezért nem jelölhető közzétett rendernek.";
  if (status === 403) return "Ehhez a művelethez nincs jogod.";
  if (status === 404) return "Ez a projekt már nincs meg.";
  return "A mentés nem sikerült. Próbáld újra.";
}

/**
 * A NAS gyökere a projekt útjából: a `smb://host/share` rész az év és a kód nélkül (ahová a Finderrel kapcsolódni kell). Null, ha az út nincs
 * (a gyökér nincs beállítva), vagy nem a relatív úttal végződik (akkor nem találgatunk).
 */
export function nasRootOf(project: MediaProjectView): string | null {
  const { nasUrl, relativePath } = project;
  if (!nasUrl || !nasUrl.endsWith(`/${relativePath}`)) return null;
  return nasUrl.slice(0, nasUrl.length - relativePath.length - 1);
}

/** A mappa kézi létrehozásának lépései (amíg az OS nem ír a NAS-ra): Finder, kapcsolódás, mappák. */
export function folderSteps(project: MediaProjectView): string[] {
  const root = nasRootOf(project);
  const year = project.relativePath.split("/")[0] ?? "";
  return [
    root
      ? `Finderben: Ugrás, Kapcsolódás szerverhez (⌘K), és írd be: ${root}`
      : "Finderben: Ugrás, Kapcsolódás szerverhez (⌘K), és írd be a NAS címét (a gyökér még nincs beállítva ezen a környezeten).",
    `Nyisd meg a(z) ${year} mappát (ha nincs, hozd létre).`,
    `Hozd létre benne a(z) ${project.code} mappát: pontosan ez a név, kisbetűvel.`,
    `A ${project.code} mappában hozd létre a ${project.folders.length} almappát (az alábbi lista soronként egy név).`,
  ];
}

/** Miért nem készült el a mappa a NAS-on, egy mondatban (a szerver okából, ac6f3a34). */
export const NAS_FAILURE_TEXT: Record<MediaProjectNasFailure, string> = {
  unreachable: "A NAS nem válaszolt (hálózat, vagy a gép nem elérhető).",
  login: "A NAS nem engedte be az OS NAS-felhasználóját.",
  host_key:
    "A NAS más azonosító kulccsal válaszolt, mint ami be van állítva, ezért az OS biztonsági okból nem lépett be.",
  root_missing: "A projektek megosztás nem található a NAS-on.",
  not_a_folder:
    "Egy mappa helyén fájl vagy hivatkozás áll a NAS-on: az OS ezt nem írja felül.",
  write_failed: "A NAS nem engedte létrehozni a mappát.",
};

/** Hány mappa hiányzik, magyarul (a projekt mappája maga is egy). */
export function nasMissingText(folder: MediaProjectNasFolder): string {
  const count = folder.missing.length;
  return folder.state === "missing"
    ? `A projekt mappája még nincs meg a NAS-on (${count} mappa hiányzik vele együtt).`
    : `A NAS-on ${count} almappa hiányzik.`;
}

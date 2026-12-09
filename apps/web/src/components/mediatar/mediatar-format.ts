import type {
  MediaLibraryAlbum,
  MediaLibraryAssetType,
  MediaLibrarySort,
  MediaLinkView,
  MediaTagMatch,
} from "@acropora/types";

/** A Mediatár szűrői és szövegei: tiszta függvények, hogy a képernyő döntései mérhetők legyenek. */

export const MEDIA_PAGE_SIZE = 48;

export const MEDIA_TYPE_CHOICES: readonly {
  value: "" | MediaLibraryAssetType;
  label: string;
}[] = [
  { value: "", label: "Fotó és videó" },
  { value: "IMAGE", label: "Csak fotók" },
  { value: "VIDEO", label: "Csak videók" },
];

/**
 * AZ ALBUM-VÁLASZTÓ "SAJÁT KÉPEK" ÉRTÉKE: a keresés album nélkül megy, vagyis a könyvtár-fiók SAJÁT képei között. Az éles üzleti fiók
 * nem tulajdonos (csak megosztott albumot lát), ott ez üres; a stage-en a fiók saját képei vannak. Egy album azonosítója UUID, ez
 * sosem az, tehát nem ütközhet.
 */
export const OWN_PICTURES = "own";

/**
 * Melyik albumon keres a képernyő: a választott (a címből), vagy ha nincs, az ELSŐ NEM ÜRES album, ha a könyvtárnak van; album nélkül
 * a saját képek. Album az alapértelmezés, mert a megosztott albumot csak az `albumIds` teszi láthatóvá (album nélkül a keresés a
 * fiók saját képeire szűkül, és egy nem tulajdonos fiókon üres). Az üreset át kell lépni: élesben az első album az OS feltöltő albuma
 * volt, nulla képpel, és a Mediatár üres rácson nyílt (2026-12-09). Ha minden album üres, az első marad, a találat úgyis üres.
 */
export function effectiveAlbum(
  chosen: string,
  albums: readonly Pick<MediaLibraryAlbum, "id" | "assetCount">[],
): string {
  if (chosen) return chosen;
  return (
    (albums.find((album) => album.assetCount > 0) ?? albums[0])?.id ??
    OWN_PICTURES
  );
}

export interface MediaFilters {
  text: string;
  type: "" | MediaLibraryAssetType;
  takenAfter: string;
  takenBefore: string;
  city: string;
  /** Az album azonosítója (a könyvtár saját UUID-ja): a keresés az album képeire szűkül, a többi szűrő mellett és a címkével együtt is működik. */
  album: string;
  /**
   * A címke-szűrő, egy vagy több címke vesszővel (`TAXON:ACROPORA,SCENE:AKVARIUM`, kártya 5fe0bd74): a szöveg, a fajta, a dátum és a
   * város mellett nem működik (a szerver a saját címke-halmazából ad találatot), az albummal igen.
   */
  tags: string;
  /** Több címkénél: mind rajta legyen (`all`, az alapértelmezés), vagy bármelyik (`any`). */
  match?: MediaTagMatch;
  /** A sorrend; üresen a könyvtár saját sorrendje. */
  sort?: "" | MediaLibrarySort;
}

/** A rendezés választója: az első a könyvtár saját sorrendje (újak elöl; címkénél a legutóbb címkézett elöl). */
export const MEDIA_SORT_CHOICES: readonly {
  value: "" | MediaLibrarySort;
  label: string;
}[] = [
  { value: "", label: "Alapértelmezett sorrend" },
  { value: "newest", label: "Legújabb elöl" },
  { value: "oldest", label: "Legrégebbi elöl" },
  { value: "name", label: "Fájlnév szerint (A–Z)" },
];

/** A keresés kérése. A szűrők üres értéke kimarad (nem üres szöveggel megy), a nap-határok a nap elejére és végére esnek. */
export function mediaSearchParams(
  filters: MediaFilters,
  page: number,
): URLSearchParams {
  const query = new URLSearchParams();
  query.set("page", String(page));
  query.set("size", String(MEDIA_PAGE_SIZE));
  // a címke a szöveggel, fajtával, dátummal és várossal nem kombinálható: azok ilyenkor nem mennek a kérésbe, hogy a találat és az
  // oldalszám ne hazudjon. Az albummal igen: a címke ilyenkor az album képein belül számol
  if (filters.sort) query.set("sort", filters.sort);
  const tags = filters.tags.trim();
  if (tags) {
    query.set("tags", tags);
    if (filters.match === "any" && tags.includes(","))
      query.set("match", "any");
    if (filters.album.trim() && filters.album.trim() !== OWN_PICTURES)
      query.set("albumId", filters.album.trim());
    return query;
  }
  if (filters.text.trim()) query.set("text", filters.text.trim());
  if (filters.type) query.set("type", filters.type);
  if (/^\d{4}-\d{2}-\d{2}$/.test(filters.takenAfter))
    query.set("takenAfter", `${filters.takenAfter}T00:00:00.000Z`);
  if (/^\d{4}-\d{2}-\d{2}$/.test(filters.takenBefore))
    query.set("takenBefore", `${filters.takenBefore}T23:59:59.999Z`);
  if (filters.city.trim()) query.set("city", filters.city.trim());
  if (filters.album.trim() && filters.album.trim() !== OWN_PICTURES)
    query.set("albumId", filters.album.trim());
  return query;
}

export function hasMediaFilters(filters: MediaFilters): boolean {
  return Boolean(
    filters.text.trim() ||
    filters.type ||
    filters.takenAfter ||
    filters.takenBefore ||
    filters.city.trim() ||
    filters.album.trim() ||
    filters.tags.trim(),
  );
}

/**
 * A fotótár hibakódja ember-olvasható mondatban. Mindegyik MÁS teendőt ad (egy beállítás, a kulcs, a hálózat), ezért nem
 * olvad egybe; a szerver saját szövege nem jelenik meg (angol, és a technikai részleteket a naplóba valók).
 */
export function mediaErrorMessage(code: string | null | undefined): string {
  switch (code) {
    case "not_configured":
      return "A fotótár kapcsolata még nincs beállítva ezen a környezeten.";
    case "unauthorized":
      return "A fotótár elutasította az OS kulcsát. Szólj a rendszergazdának.";
    case "forbidden":
      return "Az OS kulcsának hiányzik egy joga a fotótárban. Szólj a rendszergazdának.";
    case "unreachable":
    case "timeout":
      return "A fotótár most nem érhető el. Próbáld újra egy perc múlva.";
    case "upstream_error":
      return "A fotótár hibával válaszolt. Próbáld újra egy perc múlva.";
    case "bad_response":
      return "A fotótár válasza nem a várt alakú (verzióeltérés lehet). Jelezd a fejlesztőknek.";
    case "invalid_query":
      return "A keresés feltételei nem érvényesek.";
    case "not_found":
      return "Ez a kép már nincs a fotótárban.";
    case "album_not_found":
      return "Ez az album már nincs a fotótárban.";
    case "subject_not_found":
      return "Ez a termék már nincs az OS-ben.";
    default:
      return "A fotótár nem érhető el.";
  }
}

/** „2026. 06. 12. 10:15”: az Immich helyi időpontja (időzóna nélkül), szövegből, hogy az eszköz zónája ne tolja el. */
export function formatTaken(takenAt: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(takenAt);
  return m ? `${m[1]}. ${m[2]}. ${m[3]}. ${m[4]}:${m[5]}` : takenAt;
}

/**
 * FRISS FELTÖLTÉS-E A KÉP (56d7a410): az OS-ből feltöltött kép neve generált (`acropora-ÉÉÉÉHHNN-ÓÓPPMM-xxxxxx.jpg`, UTC), és az
 * Immich a bélyegképét a feltöltés után néhány másodperccel készíti el (a stage-en mérve 0,7-1,2 s, egy nagy fotónál több). Ha a
 * név ilyen, és az időpontja tíz percen belüli, a csempe nem hibát mutat a 404-re, hanem vár és újrakér. A névből, nem a
 * munkamenetből, hogy egy újratöltés vagy egy másik eszköz is ugyanígy lássa.
 */
export function isFreshUpload(fileName: string, now = Date.now()): boolean {
  const m =
    /^acropora-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{6}\.[a-z]+$/.exec(
      fileName,
    );
  if (!m) return false;
  const at = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!);
  return at <= now + 60_000 && now - at <= 10 * 60_000;
}

export function formatFileSize(bytes: number | null): string {
  if (bytes === null || bytes < 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toLocaleString("hu-HU", { maximumFractionDigits: 1 })} MB`;
}

/** „0:12”: egy videó hossza a milliszekundumból. */
export function formatDuration(ms: number | null): string {
  if (ms === null || ms < 0) return "";
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Hová mutat egy kapcsolat (az azonosító kódolva az útvonalban: egy `/` vagy `?` benne nem írja át az útvonalat), és mi áll a sorában: a termék, a hibajegy (a karbantartási lapot az útvonal maga irányítja át) és a munkalap. */
export function linkTarget(
  link: Pick<MediaLinkView, "subjectType" | "subjectId" | "subjectLabel">,
): {
  href: string;
  text: string;
  gone: boolean;
} {
  switch (link.subjectType) {
    case "PRODUCT":
      return {
        href: `/products/${encodeURIComponent(link.subjectId)}`,
        text: link.subjectLabel ?? "Törölt termék",
        gone: link.subjectLabel === null,
      };
    case "SERVICE_JOB":
      return {
        href: `/szerviz/hibajegyek/${encodeURIComponent(link.subjectId)}`,
        text: link.subjectLabel
          ? `Hibajegy: ${link.subjectLabel}`
          : "Törölt hibajegy",
        gone: link.subjectLabel === null,
      };
    case "WORKSHEET":
      return {
        href: `/szerviz/munkalapok/${encodeURIComponent(link.subjectId)}`,
        text: link.subjectLabel
          ? `Munkalap: ${link.subjectLabel}`
          : "Törölt munkalap",
        gone: link.subjectLabel === null,
      };
  }
}

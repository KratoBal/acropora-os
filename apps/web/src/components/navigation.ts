import type { IconName } from "@acropora/ui";

export interface AppNavigationItem {
  href: string;
  label: string;
  icon: IconName;
  /**
   * A KOZOS FORRAS TETELE (`@acropora/types` NAVIGATION_ENTRIES).
   *
   * KORABBAN ITT EGY JOGOSULTSAGI KULCS ALLT, es ez volt a ket felulet
   * elcsuszasanak a helye: a telefon ugyanezt a dontest a sajat tablaiban
   * tartotta, mas nevekkel. A lathatosagi szabaly mostantol EGY helyen all, itt
   * csak a MEGJELENES (utvonal, felirat, ikon) marad -- az felületenkent
   * kulonbozik, es jol van igy.
   *
   * Az azonosito nem az utvonal: az utvonal valtozhat, erre viszont a telefon a
   * sajat kepernyoit kepezi le.
   */
  entryId: string;
  exact?: boolean;
  /**
   * TOVÁBBI ÚTVONALAK, amiken a menüpont aktív. Az Elszámolások egy
   * gyűjtő-útvonalra visz, de a három fül a saját, régi útvonalán él
   * (könyvjelzők, levélben küldött linkek), és ott is az Elszámolások a
   * jelenlegi menüpont.
   */
  alsoActiveOn?: string[];
  /**
   * AZ ALCSOPORT FELIRATA a menücsoporton belül (csak a Beállításoknál): az
   * egymás utáni, azonos feliratú tételek egy kis címsor alá kerülnek. Csak
   * megjelenés: a jogosultság, az útvonal és a láthatóság nem függ tőle, és a
   * lista lapos marad (`navigationItems` ugyanúgy nyitja ki).
   */
  subgroup?: string;
}

/**
 * A menu heading that opens to reveal its own pages.
 *
 * A group carries no `href` on purpose: its heading opens and closes the
 * group, and a heading that both navigated and toggled would do one of the
 * two by accident on every click. Everything reachable is a child.
 *
 * Permission lives on the children, not here. A group is shown when at least
 * one of its children is, which keeps the rule in one place: if somebody may
 * not see any page under a heading, the heading is not there either.
 */
export interface AppNavigationGroup {
  label: string;
  icon: IconName;
  children: AppNavigationItem[];
  /**
   * With exactly one visible child, draw that child as a plain item instead
   * of a heading over a single page. Set where the group exists only for a
   * switch-gated page: while the switch is off, the menu looks as before.
   */
  flattenWhenAlone?: boolean;
  /** Alapból nyitva áll (az Áttekintés: a számlálói ott élnek). */
  defaultOpen?: boolean;
}

export type AppNavigationEntry = AppNavigationItem | AppNavigationGroup;

export function isNavigationGroup(
  entry: AppNavigationEntry,
): entry is AppNavigationGroup {
  return "children" in entry;
}

/**
 * Every page in a list, with the groups opened out.
 *
 * Anything that asks "which pages are there" wants this rather than the raw
 * list: a group is a heading, it has no `href` and no permission of its own,
 * so counting it as a page would leave the pages underneath it uncounted. The
 * user editor's permission preview is the one that would have gone quiet.
 */
export function navigationItems(
  entries: AppNavigationEntry[],
): AppNavigationItem[] {
  return entries.flatMap((entry) =>
    isNavigationGroup(entry) ? entry.children : [entry],
  );
}

/** Az Elszámolások gyűjtő-útvonala: az első olyan fülre visz, amihez van jog. */
/** A Hiányzó számlák hónaplistája; egy hónap: `${MISSING_INVOICES_PATH}/2026-08`. */
export const MISSING_INVOICES_PATH = "/penzugy/hianyzo-szamlak";

export const SETTLEMENTS_PATH = "/penzugy/elszamolasok";

/** A Lejáró számlák (Balázs, 2026-11-20): az átutalással fizetendő, még ki nem fizetett bejövő számlák. */
export const DUE_INVOICES_PATH = "/penzugy/lejaro-szamlak";

/** A katalógus adatminőség-nézete (JEV 5. fázis, Figma 394:316). */
export const PRODUCT_DATA_QUALITY_PATH = "/products/adatminoseg";

/**
 * AZ ELSZÁMOLÁSOK FÜLEI. Az útvonalak a régiek maradtak (könyvjelzők, levélben
 * küldött linkek); az `entryId` a fül saját láthatósági szabálya.
 */
export const SETTLEMENT_TABS: ReadonlyArray<{
  href: string;
  label: string;
  entryId: string;
}> = [
  { href: "/penzugy/foxpost", label: "Foxpost", entryId: "foxpost-settlement" },
  { href: "/penzugy/gls", label: "GLS", entryId: "gls-settlement" },
  {
    // Balázs, 2026-09-30: "kellene egy simple pay kimutatás is mint a
    // foxpostnál és a gls-nél"
    href: "/penzugy/simplepay",
    label: "SimplePay",
    entryId: "simplepay-settlement",
  },
  {
    // Balázs, 2026-11-18 20:16 UTC: "átállunk majd a stripera. Ilyen elszámolásunk nincs." (kártya 6339b04c)
    href: "/penzugy/stripe",
    label: "Stripe",
    entryId: "stripe-settlement",
  },
  {
    // Balázs, 2026-11-04: egy utalás négy számlára (kártya aeddb2c3)
    href: "/penzugy/atutalasok",
    label: "Banki átutalások",
    entryId: "bank-transfer-settlement",
  },
  {
    // Balázs, 2026-11-05: "szeretném a futtatás most gombot" (kártya e64540fd)
    href: "/penzugy/napi-jeloles",
    label: "Napi jelölés",
    entryId: "paid-marks-settlement",
  },
  {
    // Balázs, 2026-12-03 12:55 UTC: "a Hiányzó számláktól át kellene rakni a könyvelői csomagot az elszámolások menüpontba a
    // kimenő számlákkal együtt" (kártya 26596047). Két új fül; a jog finance.manage, mint a letöltésé (a Hiányzó számlák havi
    // oldalán ott a gomb helyén egy hivatkozás áll)
    href: "/penzugy/konyveloi-csomag",
    label: "Könyvelői csomag",
    entryId: "accountant-package-settlement",
  },
  {
    href: "/penzugy/kimeno-szamlak",
    label: "Kimenő számlák",
    entryId: "outgoing-invoices-settlement",
  },
];

/**
 * A KUTATÁSI TUDÁSTÁR (S4). A menüpont a modul kezdőlapjára, az Áttekintőre
 * (Figma 3:2) visz; az alatta álló oldalakon is aktív. A modul fülei a
 * `knowledge-base/knowledge-base-tabs.tsx` sorában állnak, csak a kész
 * képernyők (holt link nincs).
 */
export const KNOWLEDGE_BASE_PATH = "/tudasbazis";
export const KNOWLEDGE_SOURCES_PATH = "/tudasbazis/forrasok";
export const KNOWLEDGE_CLAIMS_PATH = "/tudasbazis/kiolvasas";
export const KNOWLEDGE_VOCABULARY_PATH = "/tudasbazis/szotar";
export const KNOWLEDGE_STORE_PATH = "/tudasbazis/allitasok";
export const KNOWLEDGE_CONCLUSIONS_PATH = "/tudasbazis/kovetkeztetesek";
export const KNOWLEDGE_RESEARCH_PATH = "/tudasbazis/ai-proba";
export const KNOWLEDGE_GOLD_SET_PATH = "/tudasbazis/arany-keszlet";

/*
  A KILENC FŐMENÜ (Balázs, 2026-10-26 16:48 UTC, "mehet", Acropora OS szál, msg
  1564319716133314735; feladat os-menu-kilenc-fomenu). EGY LISTA, EGY HELYEN:
  eddig a menü öt külön tömbből állt össze (primary, business, content,
  secondary, settings), és a keret kézzel fűzte őket össze.

  A JOGOSULTSÁG NEM VÁLTOZIK, csak a hely és a sorrend: minden menüpont a saját
  `entryId`-ját és útvonalát viszi, és a láthatóságát a közös forrás
  (`NAVIGATION_ENTRIES`) adja. Egy oldal pontosan egy helyen áll. Amit ez a
  lista tart, azt a `navigation.component.test.ts` rögzíti: a halmaz
  (útvonal, azonosító, felirat) a költözés előttivel megegyezik, a csoportok
  és a sorrend pedig Balázs listája.
*/
const mainNavigationGroups: AppNavigationGroup[] = [
  {
    // Az első menü alapból nyitva: a feladatok és az olvasatlan üzenetek
    // számlálója itt él, és egy összecsukott fejléc elrejtené.
    label: "Áttekintés",
    icon: "dashboard",
    defaultOpen: true,
    children: [
      {
        href: "/",
        label: "Dashboard",
        icon: "dashboard",
        entryId: "dashboard",
      },
      {
        href: "/feladataim",
        label: "Feladataim",
        icon: "clipboard",
        entryId: "my-tasks",
      },
      {
        href: "/uzenetek",
        label: "Üzenetek",
        icon: "message",
        entryId: "messages",
      },
    ],
  },
  {
    // Service was already a group on screen, wired by hand in the shell. The
    // QR-code printing page moved here from Beállítások (Balázs's list); its
    // entry, path and visibility (`settings.manage`: the service role does not
    // see it, "Nem kell hogy lássa", 2026-09-02 21:00:53) did not change.
    label: "Szerviz",
    icon: "service",
    children: [
      {
        // A LANC SORRENDJE, nem a felvetel sorrendje: hibajegy, munkalap,
        // teljesitesi igazolas, szamla (Balazs, 2026-09-02 08:08).
        href: "/szerviz/hibajegyek",
        label: "Hibajegyek",
        icon: "clipboard",
        entryId: "service-jobs",
      },
      {
        href: "/szerviz/munkalapok",
        label: "Munkalapok",
        icon: "clipboard",
        entryId: "worksheets",
      },
      {
        href: "/szerviz/karbantartas",
        label: "Karbantartás",
        icon: "clipboard",
        entryId: "maintenance",
      },
      {
        href: "/szerviz/piszkozatok",
        label: "Piszkozatok",
        icon: "clipboard",
        entryId: "service-drafts",
      },
      {
        href: "/szerviz/anyagigenyek",
        label: "Anyagigények",
        icon: "clipboard",
        entryId: "material-requests-pending",
      },
      {
        href: "/szerviz/eszkozok",
        label: "Eszköznyilvántartás",
        icon: "box",
        entryId: "service-assets",
      },
      {
        // Üzemeltetési napló, S4b (task os-uzemeltetesi-naplo): a havi kimutatás helyszínenként, PDF-letöltéssel
        href: "/szerviz/uzemeltetesi-naplo",
        label: "Üzemeltetési napló",
        icon: "clipboard",
        entryId: "operations-log",
      },
      {
        /**
         * A SOR VEGEN, mint a Beallitasokban volt: nem kulso rendszer kulcsa es
         * nem jogosultsag-kezeles, hanem sajat, uzemeltetesi tetel. A lathatosag
         * a kozos forrasban all (`asset-labels`), `SETTINGS_MANAGE` alatt.
         */
        href: "/beallitasok/matricak",
        label: "QR-kód nyomtatás",
        icon: "settings",
        entryId: "asset-labels",
      },
    ],
  },
  {
    label: "Értékesítés",
    icon: "credit-card",
    children: [
      {
        href: "/pos",
        label: "POS",
        icon: "credit-card",
        entryId: "pos",
      },
      {
        // Árajánlatok (#1582 P1): a Pénzügyből költözött ide (Balázs, 2026-10-26);
        // a `quotes` kapcsoló mögött, alapból rejtve.
        href: "/ajanlatok",
        label: "Árajánlatok",
        icon: "file-text",
        entryId: "quotes",
      },
      {
        // Megrendelések (Luca kérése, 2026-11-04): az elfogadott ajánlat folytatása; ugyanaz a
        // kapcsoló és jog, mint az Árajánlatoké.
        href: "/megrendelesek",
        label: "Megrendelések",
        icon: "clipboard",
        entryId: "partner-orders",
      },
      {
        // Eszközbérlés (task eszkozberles, S2): kiadás, és később a visszavétel
        href: "/berles",
        label: "Bérlés",
        icon: "clipboard",
        entryId: "rentals",
      },
      {
        href: "/partnerek",
        label: "Partnerek",
        icon: "truck",
        entryId: "partners",
      },
      {
        href: "/partnerek/szerzodesek",
        label: "Szerződések",
        icon: "clipboard",
        entryId: "contracts",
      },
    ],
  },
  {
    label: "Webshop",
    icon: "store",
    children: [
      {
        // The page behind /webshop is the order list, and that is what it is
        // called here. "Webshop" is the heading above it now.
        href: "/webshop",
        // Balázs, 2026-10-05 11:31 UTC: a mai lista UNAS-adat, csak megtekintő;
        // az új bolt rendeléseitől így különül el. Az útvonal nem változik.
        label: "UNAS megrendelések",
        icon: "cart",
        entryId: "webshop-orders",
      },
      {
        // Balázs, 2026-10-05: az új webshop rendelései (Medusa), feldolgozás,
        // számlázás és feladás egy helyen. A UNAS lista mellette változatlan.
        href: "/webshop/rendelesek",
        label: "Rendelések",
        icon: "cart",
        entryId: "webshop-medusa-orders",
        // the telephone order opens from this list, and becomes an order of the new shop
        alsoActiveOn: ["/webshop/telefonos-rendeles"],
      },
      {
        href: "/vevok",
        label: "Vevők",
        icon: "users",
        entryId: "webshop-customers",
      },
      {
        // The shop's own view of the catalogue. The full internal catalogue,
        // with the barcode editor, stays at /products under "Termékek".
        href: "/webshop/termekek",
        label: "Termékek a webshopban",
        icon: "package",
        entryId: "webshop-products",
      },
      {
        // the store's own category tree (card adf9ee85), between the shop's products and the home page
        href: "/admin/kategoriak",
        label: "Kategóriák",
        icon: "package",
        entryId: "store-categories",
      },
      /*
        MINDEN WEBSHOP-MENÜ EGY HELYEN (Balázs, 2026-10-26 13:05 UTC, msg
        1564263673932026020; acrobot döntése): a kezdőlap, a válogatások és a
        márkák is ide kerültek, a láthatóságuk a mai bejegyzéseké maradt.
      */
      {
        href: "/admin/kezdolap",
        label: "Kezdőlap",
        icon: "store",
        entryId: "homepage-content",
      },
      {
        href: "/admin/valogatasok",
        label: "Válogatások",
        icon: "package",
        entryId: "brands",
      },
      {
        href: "/admin/brands",
        label: "Márkák",
        icon: "package",
        entryId: "brands",
      },
      {
        // a gyűjtőoldal: UNAS és Medusa kapcsolat, szinkron, rendelés-
        // elavulás, webshop levélsablonok, kezdőlap
        href: "/webshop/beallitasok",
        label: "Webshop beállítások",
        icon: "settings",
        entryId: "webshop-settings",
        alsoActiveOn: [
          "/admin/integrations/unas",
          "/admin/integrations/medusa/connection",
          "/admin/integrations/medusa/price-stops",
          "/admin/integrations/medusa/redirect-plan",
          "/beallitasok/rendeles-elavulas",
          "/webshop/kuponok",
          "/webshop/egyedi-kedvezmenyek",
          "/webshop/szallitas-fizetes",
          "/webshop/arszabalyok",
          "/webshop/vevoi-szovegek",
          "/webshop/ajandekkartyak",
          "/webshop/fiok-torlese",
        ],
      },
    ],
  },
  {
    label: "Raktár és beszerzés",
    icon: "warehouse",
    children: [
      {
        href: "/products",
        label: "Termékek",
        icon: "package",
        entryId: "products",
      },
      {
        // JEV 5. fázis: csak ha a szerver kiadja (JEV_PRODUCT_ENRICHMENT nem
        // off, és products.view); a böngésző a változót nem olvassa.
        href: PRODUCT_DATA_QUALITY_PATH,
        label: "Adatminőség",
        icon: "shield",
        entryId: "product-data-quality",
      },
      {
        href: "/beszerzes",
        label: "Beszerzés",
        icon: "cart",
        entryId: "purchasing",
      },
      {
        // Várható beérkezések (Balázs, 2026-09-30): "a Beszerzés alatt".
        href: "/beszerzes/varhato",
        label: "Várható beérkezések",
        icon: "truck",
        entryId: "expected-arrivals",
      },
      {
        href: "/beszerzes/arlistak",
        label: "Beszállítói árlisták",
        icon: "file-text",
        entryId: "price-lists",
      },
      {
        // Beszerzéstámogatás (task beszerzes-s2): amit a vevő kért, és nincs raktáron
        href: "/beszerzes/vevoi-megkeresesek",
        label: "Vevői megkeresések",
        icon: "message",
        entryId: "sourcing-requests",
      },
      {
        // Ide KÖLTÖZÖTT a korábbi felső szintű "Raktár", és a lap tartalma
        // szerint kapta a nevét: készletleltárak indítása és korrekciója. Az
        // útvonal nem változott, csak a menüben elfoglalt helye és a felirata.
        href: "/raktar",
        label: "Leltár",
        icon: "warehouse",
        entryId: "inventory",
      },
      {
        href: "/keszlet-egyeztetes",
        label: "Készlet-egyeztetés",
        icon: "box",
        entryId: "inventory-reconciliation",
      },
      {
        href: "/keszlet-kimenosor",
        label: "Készlet-kimenősor",
        icon: "box",
        entryId: "stock-sync-outbox",
      },
    ],
  },
  {
    label: "Pénzügy",
    icon: "finance",
    children: [
      {
        // Számlázás (Balázs, 2026-09-30): "a Számlázás menüpont a Pénzügy
        // alá kerül", a lista a /penzugy/szamlazas-on, a bizonylat a
        // /penzugy/szamlazas/:id-n, a vázlat a .../szerkesztes-en.
        href: "/penzugy/szamlazas",
        label: "Számlázás",
        icon: "file-text",
        entryId: "billing",
      },
      {
        href: "/beszerzes/nav-szamlak",
        label: "NAV számla lekérés",
        icon: "download",
        entryId: "nav-invoices",
      },
      {
        // Hiányzó számlák (Balázs briefje, 2026-09-30): az Elszámolások
        // mellett. Egy hónap a /penzugy/hianyzo-szamlak/2026-08 alatt.
        href: MISSING_INVOICES_PATH,
        label: "Hiányzó számlák",
        icon: "alert",
        entryId: "missing-invoices",
      },
      {
        // Lejáró számlák (Balázs, 2026-11-20): a Hiányzó számlák mellett, ugyanazzal a joggal.
        href: DUE_INVOICES_PATH,
        label: "Lejáró számlák",
        icon: "calendar",
        entryId: "due-invoices",
      },
      {
        // Balázs, 2026-09-30 15:06 UTC: "Szintén a Pénzügyek alá készüljön
        // egy Elszámolások menüpont. Ez alá kerüljön be a Foxpost a GLS és a
        // Simple Pay elszámolás." A menü két szintű, ezért a három fül a
        // gyűjtő oldalon áll (`SETTLEMENT_TABS`), nem harmadik menüszinten.
        href: SETTLEMENTS_PATH,
        label: "Elszámolások",
        icon: "download",
        entryId: "settlements",
        alsoActiveOn: SETTLEMENT_TABS.map((tab) => tab.href),
      },
    ],
  },
  /*
    AZ AKVARISZTIKA EGY FŐ MENÜ ALATT (Balázs, 2026-10-26 13:09 UTC, msg
    1564264593444839436; a név acrobot munkaneve, ha Balázs mást mond, csak a
    felirat változik): akváriumok, kalkulátorok, ICP, elhullási napló.
  */
  {
    label: "Akvarisztika",
    icon: "aquarium",
    children: [
      {
        href: "/akvariumok",
        label: "Akváriumok",
        icon: "aquarium",
        entryId: "aquariums",
      },
      {
        href: "/kalkulatorok",
        label: "Kalkulátorok",
        icon: "droplet",
        entryId: "calculators",
      },
      {
        href: "/icp",
        label: "ICP",
        icon: "briefcase",
        entryId: "icp",
      },
      {
        href: "/elhullasi-naplo",
        label: "Elhullási napló",
        icon: "fish",
        entryId: "mortality",
      },
      {
        href: "/elo-allat-erkezesek",
        label: "Élő állat érkezések",
        icon: "package",
        entryId: "livestock-arrivals",
      },
    ],
  },
  {
    /**
     * A TARTALOM A SAJÁT FŐMENÜBEN ÁLL, a tudással együtt. A panasz, amiből a
     * Tartalom készült, épp az volt, hogy a dolgok sok felületen keletkeznek, és
     * nem látszik, mi vár kire. A két belső próbafelület (AI teszt, Tudásbázis)
     * ide költözött a korábbi külön blokkból; a jogosultságot ugyanúgy a közös
     * forrás adja (az AI teszt minden szerepkörnek, Balázs döntése, 2026-08-26).
     */
    label: "Tartalom és tudás",
    icon: "file-text",
    children: [
      {
        href: "/tartalom",
        label: "Tartalom",
        icon: "clipboard",
        entryId: "content",
      },
      {
        // az oktatóanyag-források (Picasso 3.17): eddig csak a Tartalom oldalról volt elérhető
        href: "/tartalom/oktatoanyagok",
        label: "Oktatóanyagok",
        icon: "file-text",
        entryId: "teaching-sources",
      },
      {
        // a karácsonyi nyereményjáték kezelése (kártya 31445d0f)
        href: "/tartalom/nyeremenyjatek",
        label: "Nyereményjáték",
        icon: "clipboard",
        entryId: "game",
      },
      {
        // a fotó- és videótár keresése (os-mediatar-menu); a fájlok az Immichben maradnak
        href: "/mediatar",
        label: "Mediatár",
        icon: "box",
        entryId: "mediatar",
      },
      {
        // a videós projektek (mediatar-projektek-s2): egy videó egy NAS-mappa, mindig ugyanazzal a 11 almappával
        href: "/mediatar/projektek",
        label: "Projektek",
        icon: "briefcase",
        entryId: "mediatar-projects",
      },
      {
        // a megosztások naplója (mediatar-megosztas-naplo): ki, mikor, mit osztott meg linkkel
        href: "/mediatar/megosztasok",
        label: "Megosztások naplója",
        icon: "clipboard",
        entryId: "mediatar-share-log",
      },
      {
        // a letöltések naplója (39bb3232): ki, melyik képet, mikor, melyik másolatban vitte el
        href: "/mediatar/letoltesek",
        label: "Letöltések naplója",
        icon: "clipboard",
        entryId: "mediatar-download-log",
      },
      {
        // a törlési kérések (e3c2977b): egy személy kérésére képek törlése az OS-ből, előnézettel és megerősítéssel
        href: "/mediatar/torlesi-keresek",
        label: "Törlési kérések",
        icon: "clipboard",
        entryId: "mediatar-erasure-requests",
      },
      {
        // belső szerkesztői modul a teszten (S4): a többi belső próbafelület mellett
        href: KNOWLEDGE_BASE_PATH,
        label: "Tudásbázis",
        icon: "file-text",
        entryId: "knowledge-base",
      },
      {
        // Belső próbafelület, nem üzemi oldal. A szűkítés a felhasználói
        // jogosultságok rendezésekor jön.
        href: "/ai-teszt",
        label: "AI teszt",
        icon: "activity",
        entryId: "ai-test",
      },
    ],
  },
  {
    // A Beállítások alcsoportokkal: az `subgroup` felirat a keretben egy kis
    // címsor a tételek fölött; az Általános és a Felhasználók nem tartozik
    // alcsoportba. Az UNAS és a Medusa beállításai a Webshop alatt állnak
    // (Balázs, 2026-10-26 13:05 UTC), itt nem duplázódnak.
    label: "Beállítások",
    icon: "settings",
    children: [
      {
        href: "/beallitasok",
        label: "Általános",
        icon: "settings",
        entryId: "settings-general",
      },
      {
        href: "/admin/users",
        label: "Felhasználók",
        icon: "shield",
        entryId: "users",
      },
      {
        // Jelenléti ív (os-jelenleti-iv, S2b): a saját jogán, a felhasználó-kezelés nélkül is
        href: "/admin/jelenleti-iv",
        label: "Jelenléti ív",
        icon: "clipboard",
        entryId: "attendance",
      },
      {
        subgroup: "Kapcsolatok",
        href: "/admin/integrations/nav",
        label: "NAV",
        icon: "finance",
        entryId: "nav-integration",
      },
      {
        // A karbantartási piszkozat-számla Agent Key-je (ADR-014, 4. szelet).
        subgroup: "Kapcsolatok",
        href: "/admin/integrations/szamlazz/connection",
        label: "Számlázz.hu kapcsolat",
        icon: "finance",
        entryId: "szamlazz-connection",
      },
      {
        // Az AquaWiz KH-vezérlő felhő-fiókja: óránkénti KH és pH a mérési naplóba (kártya af1c6852)
        subgroup: "Kapcsolatok",
        href: "/admin/integrations/aquawiz",
        label: "AquaWiz",
        icon: "droplet",
        entryId: "aquawiz-connection",
      },
      {
        /**
         * SAJAT MENUPONT, ES EZ BALAZS KERESE VOLT: a mertekegysegek torzsadatkent
         * allnak a Beallitasok alatt, nem egy masik lap belsejeben elrejtve.
         * A mertekegyseg, az eszkoz-kategoria es az eszkoz-funkcio ugyanaz a
         * fajta tetel: sajat, uzemeltetesi torzsadat, amit ember tart karban.
         */
        subgroup: "Törzsadatok",
        href: "/beallitasok/mertekegysegek",
        label: "Mértékegységek",
        icon: "settings",
        entryId: "units-of-measure",
      },
      {
        subgroup: "Törzsadatok",
        href: "/beallitasok/eszkoz-kategoriak",
        label: "Eszköz-kategóriák",
        icon: "settings",
        entryId: "asset-categories",
      },
      {
        // Üzemeltetési napló, S1b (task os-uzemeltetesi-naplo): a rendszeres feladatok sablonjai
        subgroup: "Törzsadatok",
        href: "/beallitasok/uzemeltetesi-naplo-sablonok",
        label: "Üzemeltetési napló sablonjai",
        icon: "settings",
        entryId: "operations-log-templates",
      },
      {
        // Balazs kerese, 2026-09-22 (kanban 68add892).
        subgroup: "Törzsadatok",
        href: "/beallitasok/eszkoz-funkciok",
        label: "Eszköz-funkciók",
        icon: "settings",
        entryId: "asset-functions",
      },
      {
        // Eszközbérlés, S1 (task eszkozberles): a bérelhető eszközök törzse
        subgroup: "Törzsadatok",
        href: "/beallitasok/berelheto-eszkozok",
        label: "Bérelhető eszközök",
        icon: "settings",
        entryId: "rental-equipment",
      },
      {
        // Eszközbérlés, S3: a szerződés szövege és a késedelmi számok
        subgroup: "Törzsadatok",
        href: "/beallitasok/berleti-szerzodes",
        label: "Bérleti szerződés",
        icon: "settings",
        entryId: "rental-contract",
      },
      {
        // Egy partnertörzs, 1. lépés (acrobot 42536): a duplikátum-lista, csak olvas.
        subgroup: "Törzsadatok",
        href: "/beallitasok/partner-duplikatumok",
        label: "Partner-duplikátumok",
        icon: "settings",
        entryId: "partner-duplicates",
      },
      {
        // AZ ELJÁRÁSOK (picasso leltár 3.24, acrobot döntése 2026-11-26): egyszer lefutó műveletek, nem törzsadat, ezért saját alcsoport;
        // a hely a menüben nem változik (Balázs sorrendje, 2026-10-26). Egy partnertörzs, egyszeri átvezetés: a partnerek terve, csak olvas.
        subgroup: "Eljárások",
        href: "/beallitasok/partner-atvezetes",
        label: "Partner-átvezetés",
        icon: "settings",
        entryId: "partner-migration",
      },
      {
        // a82ed229: a szállítási jelzők egyszeri feltöltése a UNAS-ból (próba, írás a lenyomattal)
        subgroup: "Eljárások",
        href: "/beallitasok/szallitasi-jelzok",
        label: "Szállítási jelzők feltöltése",
        icon: "settings",
        entryId: "shipping-fill",
      },
      {
        // AZ AJANLATI SZOVEGRESZLETEK (#1582 P1): a Figma 35-ben nincs sajat
        // kerete, ezert a Beallitasok tobbi listalapjanak mintajat koveti.
        subgroup: "Árajánlat",
        href: "/beallitasok/ajanlat-szovegreszletek",
        label: "Ajánlat szövegrészletek",
        icon: "settings",
        entryId: "quote-snippets",
      },
      {
        // AZ AJANLATSABLONOK (#1582; Figma 35 · Offers / Templates, 579:2243)
        subgroup: "Árajánlat",
        href: "/beallitasok/ajanlat-sablonok",
        label: "Ajánlatsablonok",
        icon: "settings",
        entryId: "quote-templates",
      },
      {
        // A HÁTRALÉKOS MEGRENDELÉS HATÁRA (Picasso 3.8): a Megrendelések lista tetejéről ide költözött; az ajánlat-láncé, ezért az Árajánlat alcsoportban áll
        subgroup: "Árajánlat",
        href: "/beallitasok/megrendeles-hatralek",
        label: "Hátralékos megrendelések",
        icon: "settings",
        entryId: "partner-order-backlog",
      },
    ],
  },
];

/** A felül rögzített főmenü: az Áttekintés a Kedvencek alatt, az ABC előtt áll. */
export const PINNED_NAVIGATION_LABEL = "Áttekintés";

/** A mindig utolsó főmenü (Balázs, 2026-10-28 19:44 UTC): az ABC-sorrendbe nem tartozik bele. */
export const LAST_NAVIGATION_LABEL = "Beállítások";

/** A Kedvencek menü felirata; az Áttekintés FÖLÖTT áll, és csak elemmel látszik. */
export const FAVORITES_NAVIGATION_LABEL = "Kedvencek";

/**
 * A FŐMENÜK ABC SORRENDBEN (Balázs, 2026-10-27, msg 1564543075383115838): az
 * Áttekintés felül marad, a többi magyar ábécé szerint (`localeCompare` "hu":
 * az ékezetes betű a párja mellett áll, nem a lista végén). A sorrendet ez a
 * függvény adja, nem a fenti tömb sora, így egy új főmenü sem kerülhet rossz
 * helyre. A Beállítások KIVÉTEL (Balázs, 2026-10-28 19:44 UTC): mindig az utolsó,
 * az ábécé szerinti helye helyett. Az almenük sorrendje NEM változik: az a munka menete (hibajegy,
 * munkalap, igazolás, számla), nem ábécé.
 */
export function inMainMenuOrder(
  groups: readonly AppNavigationGroup[],
): AppNavigationGroup[] {
  const pinned = groups.filter(
    (group) => group.label === PINNED_NAVIGATION_LABEL,
  );
  const last = groups.filter((group) => group.label === LAST_NAVIGATION_LABEL);
  const rest = groups
    .filter(
      (group) =>
        group.label !== PINNED_NAVIGATION_LABEL &&
        group.label !== LAST_NAVIGATION_LABEL,
    )
    .sort((a, b) => a.label.localeCompare(b.label, "hu"));
  return [...pinned, ...rest, ...last];
}

export const mainNavigation: AppNavigationGroup[] =
  inMainMenuOrder(mainNavigationGroups);

/**
 * A KEDVENCEK MENÜ: a felhasználó megjelölt útvonalai a megjelölés sorrendjében,
 * csak azok, amik ma menüpontok ÉS amiket a hívó látni enged (`canAccess`: ugyanaz
 * a láthatósági szabály, mint a főmenüé). Ami már nem menüpont vagy nem látható,
 * az nem jelenik meg, de a tárolt sor megmarad: ha a menüpont visszajön, a
 * kedvenc is.
 *
 * Üres lista esetén `null`: a menü csak akkor látszik, ha van benne elem. A
 * tételek UGYANAZOK az objektumok, mint a főmenüben, tehát a jelvény, az
 * aktív-jelölés és a jogosultság nem külön másolat.
 */
export function favoritesGroup(
  hrefs: readonly string[],
  canAccess: (item: AppNavigationItem) => boolean,
): AppNavigationGroup | null {
  const byHref = new Map(allNavigationPages.map((item) => [item.href, item]));
  const seen = new Set<string>();
  const children: AppNavigationItem[] = [];
  for (const href of hrefs) {
    const item = byHref.get(href);
    if (!item || seen.has(href) || !canAccess(item)) continue;
    seen.add(href);
    children.push(item);
  }
  if (children.length === 0) return null;
  return {
    label: FAVORITES_NAVIGATION_LABEL,
    icon: "star",
    defaultOpen: true,
    children,
  };
}

/**
 * Whether this entry is the one the reader is on.
 *
 * A page below an entry's path counts as that entry: a single order is still
 * "Megrendelések". But a path can sit below two entries at once, and then the
 * more specific one owns it - `/beszerzes/nav-szamlak` is the NAV invoices,
 * not purchasing, and `/webshop/termekek` is the webshop products, not the
 * order list. Without `others` the outer entry lights up as well, and two
 * headings in the same group look equally current.
 *
 * A path an entry lists in `alsoActiveOn` counts as that entry's own here
 * too, or the shorter entry above it lights up beside it.
 *
 * `exact` stays for the case the paths cannot express: an entry that owns its
 * own page and nothing underneath it.
 */
export function isNavigationItemActive(
  pathname: string,
  item: AppNavigationItem,
  others: AppNavigationItem[] = [],
) {
  if (pathname === item.href) return true;
  if (
    item.alsoActiveOn?.some(
      (path) => pathname === path || pathname.startsWith(`${path}/`),
    )
  )
    return true;
  if (item.exact) return false;
  if (!pathname.startsWith(`${item.href}/`)) return false;

  // an entry also owns the paths it lists in `alsoActiveOn`: /webshop/vevoi-szovegek is Webshop beállítások, not the UNAS order
  // list it starts with (picasso, f0b70dbd; seen on the test web 2026-12-03, where the favourite star took the order list too)
  return !others.some(
    (other) =>
      other !== item &&
      [other.href, ...(other.alsoActiveOn ?? [])].some(
        (path) =>
          path.length > item.href.length &&
          (pathname === path || pathname.startsWith(`${path}/`)),
      ),
  );
}

/**
 * MINDEN OLDAL, EGY HELYEN OSSZEFUZVE.
 *
 * MIERT EXPORT, ES MIERT NEM MINDENKI SAJAT MAGA FUZI OSSZE: 2026-09-02-ig
 * HAROM helyen allt ez az osszefuzes (a keret aktiv-elem szamolasa, a keret
 * rajzolasa, es a felhasznalo-szerkeszto "mely oldalakat eri el ez a szerep"
 * elonezete), es KETTO kozuluk el is csuszott egymastol: az elonezet kihagyta a
 * Tartalom oldalt, es duplan sorolta a ket szerviz-menupontot, mert a
 * `serviceNavigation`-t kulon is felvette, holott a `businessNavigation` mar
 * tartalmazza a Szerviz csoport gyermekeikent.
 *
 * A sorrend a menu sorrendje, es ez nem mindegy: a keret ebben a sorrendben
 * rajzol, tehat aki ezt a listat olvassa, ugyanazt a sorrendet latja.
 */
export const allNavigationPages: AppNavigationItem[] =
  navigationItems(mainNavigation);

/**
 * THE GREY LINE ABOVE A PAGE TITLE FOLLOWS THE MENU (Picasso's screen inventory 2026-11-25, R7; acrobot 62575). The lists said
 * "Szerviz / Munkatér" over three of their pages and "Pénzügy / Árajánlatok" over the quotes long after the quotes moved under
 * Értékesítés (Balázs, 2026-10-26): a hand-written line does not follow the menu when the menu moves. This one is the page's own
 * menu entry, "<menu group> / <menu item>", read from the menu itself (the same matching that marks the entry as current).
 * `null`: the path is under no menu entry.
 */
export function menuEyebrow(pathname: string): string | null {
  for (const group of mainNavigation)
    for (const item of group.children)
      if (isNavigationItemActive(pathname, item, allNavigationPages))
        return group.label === item.label
          ? group.label
          : `${group.label} / ${item.label}`;
  return null;
}

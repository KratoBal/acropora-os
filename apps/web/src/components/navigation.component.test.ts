import { describe, expect, it } from "vitest";
import {
  hasPermission,
  isNavigationEntryVisible,
  NAVIGATION_FEATURES,
  navigationEntry,
  USER_ROLES,
  type Permission,
  type UserRole,
} from "@acropora/types";

import {
  allNavigationPages,
  favoritesGroup,
  inMainMenuOrder,
  isNavigationItemActive,
  mainNavigation,
  navigationItems,
  SETTLEMENT_TABS,
  type AppNavigationGroup,
  type AppNavigationItem,
} from "./navigation";

/**
 * UGYANAZ A HAT LISTA, AMIT AZ APP-SHELL OSSZEFUZ, es ugyanaz a szuro,
 * amit hasznal (`hasPermission(session.user, item.permission)`).
 *
 * Ha ez a fuggveny csak nehanyat nezne kozuluk, egy allitas arrol, hogy "a
 * szervizes ezeket latja", SZUKEBB halmazt merne, mint amit a felhasznalo lat
 * -- es epp a kimaradt listaban allo tobbletet nem venne eszre. A hatos
 * felsorolas ezert masolat, nem valogatas.
 */
// A KERET SAJAT LISTAJA, nem egy ittani masolata: ha az osszefuzes elcsuszik,
// ennek a fajlnak MINDEN allitasa vele csuszik, tehat a halo nem hazudik.
const shellNavigationItems = () => allNavigationPages;

const ALL_FEATURES = new Set(NAVIGATION_FEATURES);

function visibleLabelsFor(role: UserRole): string[] {
  return allNavigationPages
    .filter((item) => isNavigationEntryVisible(item.entryId, { role: role }))
    .map((item) => item.label);
}

function group(label: string): AppNavigationGroup {
  const found = mainNavigation.find((entry) => entry.label === label);
  if (!found) throw new Error(`nincs "${label}" nevű menücsoport`);
  return found;
}

describe("navigation", () => {
  /**
   * The screen at /vevok holds webshop buyers, and the partners we work for
   * live under /partnerek. The menu is where that distinction is first made,
   * so it has to name them apart.
   *
   * Since 2026-10-26 (Balázs, msg 1564263673932026020; acrobot's list) the
   * label is "Vevők" again, and the distinction is made by the Webshop heading
   * above it rather than by the label. What turns this red: the buyers leave
   * the Webshop group, or the partners join it.
   */
  it("calls the webshop buyers what they are, apart from the partners", () => {
    const webshop = group("Webshop").children;
    expect(webshop.find((item) => item.href === "/vevok")?.label).toBe("Vevők");
    expect(webshop.map((item) => item.href)).not.toContain("/partnerek");

    const labels = new Map(
      navigationItems(mainNavigation).map((item) => [item.href, item.label]),
    );
    expect(labels.get("/partnerek")).toBe("Partnerek");
  });

  /*
    EVERY WEBSHOP MENU IN ONE PLACE (Balázs, 2026-10-26 13:05 UTC, msg
    1564263673932026020): the home page, the collections, the brands and the
    collecting settings page joined the orders, the buyers and the products.
  */
  it("puts every webshop page under one Webshop heading", () => {
    expect(
      group("Webshop").children.map((item) => [item.href, item.label]),
    ).toEqual([
      ["/webshop", "UNAS megrendelések"],
      // 2026-10-05: az új webshop rendelései, a UNAS lista mellett
      ["/webshop/rendelesek", "Rendelések"],
      ["/vevok", "Vevők"],
      ["/webshop/termekek", "Termékek a webshopban"],
      ["/admin/kategoriak", "Kategóriák"],
      ["/admin/kezdolap", "Kezdőlap"],
      ["/admin/valogatasok", "Válogatások"],
      ["/admin/brands", "Márkák"],
      ["/webshop/beallitasok", "Webshop beállítások"],
    ]);
  });

  /*
    THE AQUARISTICS GROUP (Balázs, 2026-10-26 13:09 UTC, msg
    1564264593444839436; "Akvarisztika" is acrobot's working name). The four
    pages keep their own entries, so their visibility does not change.
  */
  it("the ICP entry needs the ICP right AND the aquariums right: either alone is not enough", () => {
    expect(
      isNavigationEntryVisible("icp", {
        role: "OWNER",
        permissions: ["icp.view", "aquariums.view"],
      }),
    ).toBe(true);
    expect(
      isNavigationEntryVisible("icp", {
        role: "OWNER",
        permissions: ["icp.view"],
      }),
    ).toBe(false);
    expect(
      isNavigationEntryVisible("icp", {
        role: "OWNER",
        permissions: ["aquariums.view"],
      }),
    ).toBe(false);
  });

  it("puts the aquariums, the calculators, the ICP, the mortality log and the live animal arrivals under Akvarisztika", () => {
    expect(
      group("Akvarisztika").children.map((item) => [item.href, item.entryId]),
    ).toEqual([
      ["/akvariumok", "aquariums"],
      ["/kalkulatorok", "calculators"],
      ["/icp", "icp"],
      ["/elhullasi-naplo", "mortality"],
      ["/elo-allat-erkezesek", "livestock-arrivals"],
    ]);
  });

  /*
    THE SETTINGS PAGES THAT MOVED TO THE WEBSHOP SETTINGS PAGE are not in the
    sidebar twice: the UNAS group and the Medusa connection left Beállítások,
    and their paths light up the collecting entry instead.
  */
  it("keeps the UNAS and Medusa settings off the sidebar and lights the webshop settings entry on them", () => {
    const hrefs = allNavigationPages.map((item) => item.href);
    for (const href of [
      "/admin/integrations/unas",
      "/admin/integrations/unas/connection",
      "/admin/integrations/medusa/connection",
    ])
      expect(hrefs).not.toContain(href);

    const entry = group("Webshop").children.find(
      (item) => item.href === "/webshop/beallitasok",
    )!;
    for (const pathname of [
      "/webshop/beallitasok",
      "/admin/integrations/unas",
      "/admin/integrations/unas/connection",
      "/admin/integrations/medusa/connection",
      "/beallitasok/rendeles-elavulas",
    ])
      expect([pathname, isNavigationItemActive(pathname, entry)]).toEqual([
        pathname,
        true,
      ]);
    expect(isNavigationItemActive("/beallitasok", entry)).toBe(false);
  });

  /**
   * Two entries, two catalogues. /products is the full internal one with the
   * barcode editor; the webshop entry is the shop's own narrowed view. They
   * are separate destinations and neither replaces the other.
   */
  it("keeps the full catalogue where it was", () => {
    const labels = new Map(
      navigationItems(mainNavigation).map((item) => [item.href, item.label]),
    );

    expect(labels.get("/products")).toBe("Termékek");
    expect(labels.get("/webshop/termekek")).toBe("Termékek a webshopban");
  });

  /*
    A KILENC FŐMENÜ (Balázs, 2026-10-26 16:48 UTC, "mehet", msg
    1564319716133314735; feladat os-menu-kilenc-fomenu): a csoportok, a tagjaik
    és a sorrend pontosan az ő listája; a Beállítások KIVÉTEL, mindig utolsó
    (Balázs, 2026-10-28 19:44 UTC, feladat os-menu-beallitasok-utolso). Egy sor egy csoport: a csoport neve, utána
    a tételek feliratai sorrendben. MI PIROSÍT: bármelyik tétel más csoportba
    kerül, kimarad, vagy a sorrendje elmozdul. A jogosultság más állításokban áll
    (a halmaz-változatlanság, a szerepenkénti összevetés).
  */
  it("has the nine main menus in alphabetical order, Áttekintés first and Beállítások last, with their pages in the order Balázs listed", () => {
    expect(
      mainNavigation.map((entry) => [
        entry.label,
        entry.children.map((item) => item.label),
      ]),
    ).toEqual([
      ["Áttekintés", ["Dashboard", "Feladataim", "Üzenetek"]],
      [
        "Akvarisztika",
        [
          "Akváriumok",
          "Kalkulátorok",
          "ICP",
          "Elhullási napló",
          "Élő állat érkezések",
        ],
      ],
      [
        "Értékesítés",
        [
          "POS",
          "Árajánlatok",
          "Megrendelések",
          "Bérlés",
          "Partnerek",
          "Szerződések",
        ],
      ],
      [
        "Pénzügy",
        [
          "Számlázás",
          "NAV számla lekérés",
          "Hiányzó számlák",
          "Lejáró számlák",
          "Elszámolások",
        ],
      ],
      [
        "Raktár és beszerzés",
        [
          "Termékek",
          "Adatminőség",
          "Beszerzés",
          "Várható beérkezések",
          "Beszállítói árlisták",
          "Vevői megkeresések",
          "Leltár",
          "Készlet-egyeztetés",
          "Készlet-kimenősor",
        ],
      ],
      [
        "Szerviz",
        [
          "Hibajegyek",
          "Munkalapok",
          "Karbantartás",
          "Piszkozatok",
          "Anyagigények",
          "Eszköznyilvántartás",
          "Üzemeltetési napló",
          "QR-kód nyomtatás",
        ],
      ],
      [
        "Tartalom és tudás",
        [
          "Tartalom",
          "Oktatóanyagok",
          "Nyereményjáték",
          "Mediatár",
          "Projektek",
          "Megosztások naplója",
          "Letöltések naplója",
          "Törlési kérések",
          "Tudásbázis",
          "AI teszt",
        ],
      ],
      [
        "Webshop",
        [
          "UNAS megrendelések",
          "Rendelések",
          "Vevők",
          "Termékek a webshopban",
          "Kategóriák",
          "Kezdőlap",
          "Válogatások",
          "Márkák",
          "Webshop beállítások",
        ],
      ],
      [
        "Beállítások",
        [
          "Általános",
          "Felhasználók",
          "Jelenléti ív",
          "NAV",
          "Számlázz.hu kapcsolat",
          "AquaWiz",
          "Mértékegységek",
          "Eszköz-kategóriák",
          "Üzemeltetési napló sablonjai",
          "Eszköz-funkciók",
          "Bérelhető eszközök",
          "Bérleti szerződés",
          "Partner-duplikátumok",
          "Partner-átvezetés",
          "Szállítási jelzők feltöltése",
          "Ajánlat szövegrészletek",
          "Ajánlatsablonok",
          "Hátralékos megrendelések",
        ],
      ],
    ]);
  });

  /*
    A FŐMENÜK ABC SORRENDBEN (Balázs, 2026-10-27, msg 1564543075383115838): az
    Áttekintés felül, a többi a magyar ábécé szerint. A sorrendet a függvény adja,
    nem a tömb sora, ezért a másik két állítás kell: egy rossz sorrendben felvett
    új főmenü is a helyére kerül, és az ékezetes kezdőbetű (É, Á) nem a lista
    végére. MI PIROSÍT: a rendezés elmarad vagy nem magyar; az Áttekintés nem
    elöl áll; az almenük sorrendje is rendeződik (az a munka menete).
  */
  describe("main menu order", () => {
    const entry = (
      label: string,
      ...children: string[]
    ): AppNavigationGroup => ({
      label,
      icon: "box",
      children: children.map((child) => ({
        href: `/${child}`,
        label: child,
        icon: "box",
        entryId: child,
      })),
    });

    it("sorts by the Hungarian alphabet and keeps Áttekintés first", () => {
      const ordered = inMainMenuOrder([
        entry("Zeta"),
        entry("Értékesítés"),
        entry("Áttekintés"),
        entry("Eper"),
        entry("Alma"),
        entry("Ősz"),
        entry("Olaj"),
      ]);
      expect(ordered.map((group) => group.label)).toEqual([
        "Áttekintés",
        "Alma",
        "Eper",
        "Értékesítés",
        "Olaj",
        "Ősz",
        "Zeta",
      ]);
    });

    it("puts Beállítások last wherever it stands, the rest stays in ABC order", () => {
      for (const input of [
        ["Beállítások", "Zeta", "Alma", "Áttekintés"],
        ["Zeta", "Beállítások", "Alma", "Áttekintés"],
        ["Zeta", "Alma", "Áttekintés", "Beállítások"],
      ])
        expect(
          inMainMenuOrder(input.map((label) => entry(label))).map(
            (group) => group.label,
          ),
        ).toEqual(["Áttekintés", "Alma", "Zeta", "Beállítások"]);
    });

    it("works without Áttekintés or Beállítások in the list", () => {
      expect(
        inMainMenuOrder([entry("Zeta"), entry("Alma")]).map(
          (group) => group.label,
        ),
      ).toEqual(["Alma", "Zeta"]);
    });

    it("does not touch the order of the pages inside a menu", () => {
      const [only] = inMainMenuOrder([
        entry("Szerviz", "munka", "anyag", "hiba"),
      ]);
      expect(only?.children.map((item) => item.label)).toEqual([
        "munka",
        "anyag",
        "hiba",
      ]);
    });

    it("the real menu is already in that order (Áttekintés pinned, Beállítások last)", () => {
      const labels = mainNavigation.map((group) => group.label);
      expect(labels[0]).toBe("Áttekintés");
      expect(labels.at(-1)).toBe("Beállítások");
      const rest = labels.slice(1, -1);
      expect(rest).toEqual([...rest].sort((a, b) => a.localeCompare(b, "hu")));
    });
  });

  /*
    A KEDVENCEK MENÜ (Balázs, 2026-10-27): a megjelölt útvonalak a megjelölés
    sorrendjében, csak ami ma menüpont és látható. MI PIROSÍT: a sorrend a
    főmenüé lesz; egy ismeretlen vagy láthatatlan útvonal megjelenik; üres
    listánál is áll egy Kedvencek fejléc; kétszer szereplő útvonal duplán.
  */
  describe("favorites group", () => {
    const all = () => true;

    it("lists the marked pages in marking order, as the menu's own items", () => {
      const menu = favoritesGroup(["/uzenetek", "/pos", "/feladataim"], all);
      expect(menu?.label).toBe("Kedvencek");
      expect(menu?.children.map((item) => item.href)).toEqual([
        "/uzenetek",
        "/pos",
        "/feladataim",
      ]);
      const pos = allNavigationPages.find((item) => item.href === "/pos");
      expect(menu?.children[1]).toBe(pos);
    });

    it("leaves out what is no longer a menu page or is not in reach, and a repeat", () => {
      const menu = favoritesGroup(
        ["/nincs-ilyen", "/pos", "/pos", "/penzugy/szamlazas"],
        (item) => item.href !== "/penzugy/szamlazas",
      );
      expect(menu?.children.map((item) => item.href)).toEqual(["/pos"]);
    });

    it("is not there at all without an item", () => {
      expect(favoritesGroup([], all)).toBeNull();
      expect(favoritesGroup(["/nincs-ilyen"], all)).toBeNull();
      expect(favoritesGroup(["/pos"], () => false)).toBeNull();
    });
  });

  /*
    A BEÁLLÍTÁSOK ALCSOPORTJAI (Balázs listája): az Általános és a Felhasználók
    alcsoport nélkül áll elöl, utána Kapcsolatok, Törzsadatok és Árajánlat. Az
    alcsoport csak megjelenés: egy tételnek sincs más jogosultsága miatta.
  */
  it("keeps the settings subgroups together and in the listed order", () => {
    expect(
      group("Beállítások").children.map((item) => [
        item.subgroup ?? null,
        item.entryId,
      ]),
    ).toEqual([
      [null, "settings-general"],
      [null, "users"],
      [null, "attendance"],
      ["Kapcsolatok", "nav-integration"],
      ["Kapcsolatok", "szamlazz-connection"],
      ["Kapcsolatok", "aquawiz-connection"],
      ["Törzsadatok", "units-of-measure"],
      ["Törzsadatok", "asset-categories"],
      ["Törzsadatok", "operations-log-templates"],
      ["Törzsadatok", "asset-functions"],
      ["Törzsadatok", "rental-equipment"],
      ["Törzsadatok", "rental-contract"],
      ["Törzsadatok", "partner-duplicates"],
      ["Eljárások", "partner-migration"],
      ["Eljárások", "shipping-fill"],
      ["Árajánlat", "quote-snippets"],
      ["Árajánlat", "quote-templates"],
      ["Árajánlat", "partner-order-backlog"],
    ]);
    // egy alcsoport csak a Beállításokban él
    for (const entry of mainNavigation.filter(
      (candidate) => candidate.label !== "Beállítások",
    ))
      expect(entry.children.filter((item) => item.subgroup)).toEqual([]);
  });

  /*
    A MOZGÁS NEM VÁLTOZTAT SEMMIN, AMI NEM A HELY (Balázs: "Jogosultság nem
    változik, csak a hely"). Ez a lista a költözés ELŐTTI menü (a főág 862f2c7
    állapota): minden oldal útvonala, közös forrásbeli azonosítója és felirata.
    Az új menüből ugyanennek a halmaznak kell kijönnie, sorrendtől függetlenül:
    egy elveszett vagy kitalált oldal, egy átírt azonosító vagy felirat pirosít.
    A jog az azonosítón át jön a közös forrásból, tehát az azonos azonosító azonos
    jogot jelent; a szerepenkénti összevetés lejjebb külön áll.
  */
  const A_KOLTOZES_ELOTTI_HALMAZ: Array<[string, string, string]> = [
    ["/", "dashboard", "Dashboard"],
    ["/feladataim", "my-tasks", "Feladataim"],
    ["/uzenetek", "messages", "Üzenetek"],
    ["/pos", "pos", "POS"],
    ["/webshop", "webshop-orders", "UNAS megrendelések"],
    ["/webshop/rendelesek", "webshop-medusa-orders", "Rendelések"],
    ["/vevok", "webshop-customers", "Vevők"],
    ["/webshop/termekek", "webshop-products", "Termékek a webshopban"],
    ["/admin/kategoriak", "store-categories", "Kategóriák"],
    ["/admin/kezdolap", "homepage-content", "Kezdőlap"],
    ["/admin/valogatasok", "brands", "Válogatások"],
    ["/admin/brands", "brands", "Márkák"],
    ["/webshop/beallitasok", "webshop-settings", "Webshop beállítások"],
    ["/products", "products", "Termékek"],
    ["/products/adatminoseg", "product-data-quality", "Adatminőség"],
    ["/partnerek", "partners", "Partnerek"],
    ["/partnerek/szerzodesek", "contracts", "Szerződések"],
    ["/beszerzes", "purchasing", "Beszerzés"],
    ["/beszerzes/varhato", "expected-arrivals", "Várható beérkezések"],
    ["/beszerzes/nav-szamlak", "nav-invoices", "NAV számla lekérés"],
    ["/beszerzes/arlistak", "price-lists", "Beszállítói árlisták"],
    [
      "/beszerzes/vevoi-megkeresesek",
      "sourcing-requests",
      "Vevői megkeresések",
    ],
    ["/penzugy/szamlazas", "billing", "Számlázás"],
    ["/ajanlatok", "quotes", "Árajánlatok"],
    ["/megrendelesek", "partner-orders", "Megrendelések"],
    ["/berles", "rentals", "Bérlés"],
    ["/penzugy/elszamolasok", "settlements", "Elszámolások"],
    ["/penzugy/hianyzo-szamlak", "missing-invoices", "Hiányzó számlák"],
    ["/penzugy/lejaro-szamlak", "due-invoices", "Lejáró számlák"],
    ["/raktar", "inventory", "Leltár"],
    ["/keszlet-egyeztetes", "inventory-reconciliation", "Készlet-egyeztetés"],
    ["/keszlet-kimenosor", "stock-sync-outbox", "Készlet-kimenősor"],
    ["/akvariumok", "aquariums", "Akváriumok"],
    ["/kalkulatorok", "calculators", "Kalkulátorok"],
    ["/icp", "icp", "ICP"],
    ["/elhullasi-naplo", "mortality", "Elhullási napló"],
    ["/elo-allat-erkezesek", "livestock-arrivals", "Élő állat érkezések"],
    ["/szerviz/piszkozatok", "service-drafts", "Piszkozatok"],
    ["/szerviz/hibajegyek", "service-jobs", "Hibajegyek"],
    ["/szerviz/karbantartas", "maintenance", "Karbantartás"],
    ["/szerviz/munkalapok", "worksheets", "Munkalapok"],
    ["/szerviz/eszkozok", "service-assets", "Eszköznyilvántartás"],
    ["/szerviz/uzemeltetesi-naplo", "operations-log", "Üzemeltetési napló"],
    ["/szerviz/anyagigenyek", "material-requests-pending", "Anyagigények"],
    ["/tartalom", "content", "Tartalom"],
    ["/tartalom/oktatoanyagok", "teaching-sources", "Oktatóanyagok"],
    ["/tartalom/nyeremenyjatek", "game", "Nyereményjáték"],
    ["/mediatar", "mediatar", "Mediatár"],
    ["/mediatar/projektek", "mediatar-projects", "Projektek"],
    ["/mediatar/megosztasok", "mediatar-share-log", "Megosztások naplója"],
    ["/mediatar/letoltesek", "mediatar-download-log", "Letöltések naplója"],
    [
      "/mediatar/torlesi-keresek",
      "mediatar-erasure-requests",
      "Törlési kérések",
    ],
    ["/ai-teszt", "ai-test", "AI teszt"],
    ["/tudasbazis", "knowledge-base", "Tudásbázis"],
    ["/beallitasok", "settings-general", "Általános"],
    ["/admin/integrations/nav", "nav-integration", "NAV"],
    [
      "/admin/integrations/szamlazz/connection",
      "szamlazz-connection",
      "Számlázz.hu kapcsolat",
    ],
    ["/admin/integrations/aquawiz", "aquawiz-connection", "AquaWiz"],
    ["/admin/users", "users", "Felhasználók"],
    ["/admin/jelenleti-iv", "attendance", "Jelenléti ív"],
    ["/beallitasok/matricak", "asset-labels", "QR-kód nyomtatás"],
    ["/beallitasok/mertekegysegek", "units-of-measure", "Mértékegységek"],
    ["/beallitasok/eszkoz-kategoriak", "asset-categories", "Eszköz-kategóriák"],
    [
      "/beallitasok/uzemeltetesi-naplo-sablonok",
      "operations-log-templates",
      "Üzemeltetési napló sablonjai",
    ],
    ["/beallitasok/eszkoz-funkciok", "asset-functions", "Eszköz-funkciók"],
    [
      "/beallitasok/berelheto-eszkozok",
      "rental-equipment",
      "Bérelhető eszközök",
    ],
    ["/beallitasok/berleti-szerzodes", "rental-contract", "Bérleti szerződés"],
    [
      "/beallitasok/partner-duplikatumok",
      "partner-duplicates",
      "Partner-duplikátumok",
    ],
    [
      "/beallitasok/partner-atvezetes",
      "partner-migration",
      "Partner-átvezetés",
    ],
    [
      "/beallitasok/szallitasi-jelzok",
      "shipping-fill",
      "Szállítási jelzők feltöltése",
    ],
    [
      "/beallitasok/ajanlat-szovegreszletek",
      "quote-snippets",
      "Ajánlat szövegrészletek",
    ],
    ["/beallitasok/ajanlat-sablonok", "quote-templates", "Ajánlatsablonok"],
    [
      "/beallitasok/megrendeles-hatralek",
      "partner-order-backlog",
      "Hátralékos megrendelések",
    ],
  ];

  it("keeps exactly the same pages, entries and labels as before the move", () => {
    const key = (triple: readonly string[]) => triple.join(" | ");
    const mostani = navigationItems(mainNavigation)
      .map((item) => key([item.href, item.entryId, item.label]))
      .sort();
    expect(mostani).toEqual(A_KOLTOZES_ELOTTI_HALMAZ.map(key).sort());
  });

  /**
   * Egy oldal pontosan EGYSZER szerepelhet a menüben.
   *
   * E nélkül a "költözés" és a "másolás" megkülönböztethetetlen: aki a leltárt
   * beteszi a Pénzügy alá, de fentről elfelejti kivenni, két helyen kapja meg
   * ugyanazt az oldalt, és a csoport tartalmát állító teszt ettől még zöld
   * marad. A számot nem soroljuk fel: az útvonalakat számoljuk, és a duplikátum
   * NEVÉT írjuk ki, mert egy szám önmagában nem mondja meg, melyik.
   */
  it("shows every page in exactly one place", () => {
    const hrefs = navigationItems(mainNavigation).map((item) => item.href);

    const seen = new Set<string>();
    const duplicates = hrefs.filter((href) => {
      if (seen.has(href)) return true;
      seen.add(href);
      return false;
    });

    expect(duplicates).toEqual([]);
  });

  /**
   * /penzugy is not a page of its own: the route falls through to the shared
   * "modul előkészítve" placeholder. It was a menu entry before this heading
   * existed; keeping it would put a heading and a link with the same name next
   * to each other, one of which leads nowhere.
   */
  it("no longer offers the placeholder route as a destination", () => {
    expect(
      navigationItems(mainNavigation).map((item) => item.href),
    ).not.toContain("/penzugy");
  });

  /**
   * A heading carries no permission of its own, so anything that reads this
   * list as "the pages" has to open the groups out first. The user editor's
   * permission preview is the caller that would otherwise go quiet: it would
   * simply stop listing the pages that moved under a heading.
   */
  /**
   * Two entries can both sit above the same path. The specific one owns it,
   * and the outer one has to stay dark - otherwise two entries in the same
   * group look equally current, and the reader cannot tell which screen they
   * are on.
   *
   * The pages under an entry still belong to it: a single purchase order is
   * purchasing, and a single webshop order is the order list. That half is
   * asserted too, because the obvious fix for the first half - marking the
   * entry `exact` - would silently break it.
   */
  describe("active entry", () => {
    const items = navigationItems(mainNavigation);
    const item = (href: string): AppNavigationItem => {
      const found = items.find((entry) => entry.href === href);
      if (!found) throw new Error(`nincs "${href}" menüpont`);
      return found;
    };
    const active = (pathname: string, href: string) =>
      isNavigationItemActive(pathname, item(href), items);

    it("gives a nested page to the entry that owns it, not to the one above", () => {
      expect(active("/beszerzes/nav-szamlak", "/beszerzes/nav-szamlak")).toBe(
        true,
      );
      expect(active("/beszerzes/nav-szamlak", "/beszerzes")).toBe(false);
      expect(active("/beszerzes/nav-szamlak/42", "/beszerzes")).toBe(false);
    });

    it("keeps a detail page with its own list", () => {
      expect(active("/beszerzes/uj", "/beszerzes")).toBe(true);
      expect(active("/webshop/order-42", "/webshop")).toBe(true);
      expect(active("/vevok/uj", "/vevok")).toBe(true);
    });

    /**
     * The two live under the same path, and the order list is the one that
     * would have lit up by accident: /webshop/termekek starts with /webshop.
     */
    it("hands /webshop/termekek to the products entry, not to the order list", () => {
      expect(active("/webshop/termekek", "/webshop/termekek")).toBe(true);
      expect(active("/webshop/termekek", "/webshop")).toBe(false);
    });

    it("hands the new orders and their detail pages to Rendelések, not to the UNAS list", () => {
      expect(active("/webshop/rendelesek", "/webshop/rendelesek")).toBe(true);
      expect(active("/webshop/rendelesek/order_1", "/webshop/rendelesek")).toBe(
        true,
      );
      expect(active("/webshop/rendelesek/order_1", "/webshop")).toBe(false);
    });

    /**
     * THE SETTINGS PAGES UNDER /webshop (picasso, f0b70dbd; the test web, 2026-12-03): Webshop beállítások lists them in
     * `alsoActiveOn`, and the UNAS order list (/webshop) lit up beside it, so the favourite star took the order list. Every such
     * path from the real menu, so a new one is covered the day it is added; the UNAS order list keeps its own page and its detail.
     */
    it("hands the pages Webshop beállítások lists in alsoActiveOn to it alone, not to the UNAS order list", () => {
      const settings = item("/webshop/beallitasok");
      const owned = (settings.alsoActiveOn ?? []).filter((path) =>
        path.startsWith("/webshop/"),
      );
      expect(owned).toContain("/webshop/vevoi-szovegek");
      for (const path of owned) {
        expect([path, active(path, "/webshop/beallitasok")]).toEqual([
          path,
          true,
        ]);
        expect([path, active(path, "/webshop")]).toEqual([path, false]);
        expect([path, active(`${path}/x`, "/webshop")]).toEqual([path, false]);
      }
      expect(active("/webshop", "/webshop")).toBe(true);
      expect(active("/webshop/order-42", "/webshop")).toBe(true);
    });

    it("the telephone order lights up Rendelések alone, on its own cart too", () => {
      for (const path of [
        "/webshop/telefonos-rendeles",
        "/webshop/telefonos-rendeles/cart_1",
      ]) {
        expect([path, active(path, "/webshop/rendelesek")]).toEqual([
          path,
          true,
        ]);
        expect([path, active(path, "/webshop")]).toEqual([path, false]);
      }
    });
  });

  it("opens groups out into their pages, each resolving in the shared source", () => {
    const items = navigationItems(mainNavigation);

    expect(items.map((item) => item.href)).toContain("/szerviz/munkalapok");
    for (const item of items) {
      // ERŐSEBB ALLITAS, MINT A KORABBI "van jogosultsagi kulcsa": egy elgepelt
      // azonositora a keresés `undefined`-ot ad, es a menupont MINDENKI elol
      // eltunne (az `isNavigationEntryVisible` ismeretlen azonositora hamisat
      // ad). Ezt a hibat egy "truthy" ellenorzes nem fogta volna meg.
      expect(navigationEntry(item.entryId)).toBeDefined();
      expect(item.href.startsWith("/")).toBe(true);
    }
  });

  /**
   * A SZERVIZES MENUJE, BALAZS LISTAJA SZERINT. KET MONDAT, IDORENDBEN, es a
   * masodik BOVITI az elsot, nem cafolja:
   *
   *   2026-09-02 08:39, Discord: a lista TELJES, nem minimum -- "ezen kivul
   *   nem kell masnak latszania". A Hibajegyek akkor nem szerepelt rajta.
   *
   *   2026-09-02 12:33, Discord (Eldontendo dolgok szal): "igen legyen a
   *   hibajegy is elerheto nekik". A tobbi tetel valtozatlan.
   *
   * A REGI IDEZET AZERT MARAD ITT, mert enelkul a ket allitas kozul csak az
   * egyikrol latszana, honnan jott -- es a datum mondja meg, hogy nem mondanak
   * ellent egymasnak: az egyik 08:39-kor volt teljes, a masik 12:33-kor bovitette.
   *
   * AMIERT A TELJES HALMAZ ALL ITT, ES NEM AZ, HOGY "a hat tetel eltunt":
   * egy hianyra iranyulo allitas akkor is zold, ha kozben MAS jelent meg. Egy
   * uj menupont, ami `products.view` helyett `orders.view` jogot ker, egy
   * "nem latja a Termekeket" allitasnak nem mond ellent -- ennek igen.
   *
   * MI PIROSIT: barmi, ami megjelenik a szervizesnek a listan kivul, es barmi,
   * ami eltunik rola. A masodik iranyra kulon van szukseg: a jogok szukitese
   * konnyen visz el tobbet a kelletenel, es a hianyt senki nem jelenti.
   */
  it("shows the service role exactly the menu the owner listed", () => {
    // RENDEZVE, mert az allitas a HALMAZROL szol, nem a sorrendrol. A menu
    // sorrendje valos tulajdonsag, de nem ez a szabaly, es egy artalmatlan
    // atrendezes ugy pirositana, mintha valaki jogot mozditott volna.
    expect([...visibleLabelsFor("SERVICE")].sort()).toEqual(
      [
        "Dashboard",
        "Feladataim",
        // AZ UZENETEK MODUL (kartya 51d7aba0): minden belso emberi szerepkor
        // `messages.use` jogot kap (acrobot dontese, 26174).
        "Üzenetek",
        // A 12:33-as bovites, es a lanc elso eleme.
        "Hibajegyek",
        "Karbantartás",
        "Munkalapok",
        "Eszköznyilvántartás",
        // A BESZERZO SAJAT LISTAJA (2026-09-23): a SERVICE szerep `service.manage`
        // jogot kap, tehat latja a menupontot -- a lap tartalma kulon,
        // per-felhasznalo kepessegen all (lasd `navigation.ts` jegyzetet).
        "Anyagigények",
        "Partnerek",
        // AZ EGYETLEN TETEL, AMI NINCS BALAZS LISTAJAN. Nem feledekenyseg: az
        // akvarium a szerviz TARGYA, tehat lehet, hogy kell neki, es a kerdes
        // nala van (2026-09-02). Amig nem valaszol, ez a sor marad -- es ha
        // valaszol, EZ AZ EGY SOR valtozik, a `ROLE_PERMISSIONS.SERVICE`
        // akvarium-jogaival egyutt.
        "Akváriumok",
        // UGYANAZ A JOG ADJA, MINT AZ AKVARIUMOKAT (2026-09-25): a
        // "Kalkulatorok" a kozos `NAVIGATION_ENTRIES`-ben `AQUARIUMS_VIEW`-t
        // ker, tehat aki latja az Akvariumokat, ezt is latja -- nem kulon
        // dontes, hanem ugyanannak a sornak a kovetkezmenye.
        "Kalkulátorok",
        // AZ ELHULLÁSI NAPLÓ (kártya 115c9740): acrobot döntése (27141) a
        // SERVICE szerepnek megtekintést és rögzítést is ad.
        "Elhullási napló",
        // AZ ÜZEMELTETÉSI NAPLÓ HAVI KIMUTATÁSA (task os-uzemeltetesi-naplo, S4b): a SERVICE szerep `operations-log.view`
        // jogot kap (a szerelő rögzít és olvassa a naplót), a sablonok kezelése nem az övé (az nem ez a menüpont).
        "Üzemeltetési napló",
      ].sort(),
    );
  });

  /**
   * NEVSZERINT A HAT TETEL, amit ez a kor elvett. Kulon allitas, mert a fenti
   * egyenloseg egy sorban bukna el mindre, es a hibauzenetbol nem latszana,
   * MELYIK jott vissza. Nautilus merese ezt a hatot nevezte meg 2026-09-02-an.
   */
  it("keeps the six measured extras away from the service role", () => {
    const visible = visibleLabelsFor("SERVICE");

    for (const label of [
      "Vevők",
      "Termékek a webshopban",
      "Termékek",
      "Márkák",
      // a Szinkron 2026-10-26 óta a Webshop beállítások oldalon áll, ugyanazzal
      // a joggal (products.view), mint ez a menüpont
      "Webshop beállítások",
      "AI teszt",
    ])
      expect(visible).not.toContain(label);
  });

  /**
   * A KONTROLL A SZUROHOZ. A ket fenti allitas hianyt mer, es egy hianyt egy
   * elromlott szuro is eloallit: ha a `visibleLabelsFor` ures listat adna, mind
   * a ketto zold maradna. Ez a sor bizonyitja, hogy a szuro MEG TUDJA TALALNI
   * azt a hatot, amikor tenyleg latszik -- egy tulajdonosnak mind a hat ott van.
   */
  it("can see the six at all, so the absence above means something", () => {
    const owner = visibleLabelsFor("OWNER");

    for (const label of [
      "Vevők",
      "Termékek a webshopban",
      "Termékek",
      "Márkák",
      // a Szinkron 2026-10-26 óta a Webshop beállítások oldalon áll, ugyanazzal
      // a joggal (products.view), mint ez a menüpont
      "Webshop beállítások",
      "AI teszt",
    ])
      expect(owner).toContain(label);
  });

  /**
   * A HALO: A KOZOS FORRAS PONTOSAN A MAI VISELKEDEST ADJA, MINDEN SZEREPRE.
   *
   * Ez a tabla a menupontok jogosultsagi kulcsait tartalmazza UGY, AHOGY 2026-09-02-an
   * a `navigation.ts`-ben alltak, kozvetlenul a kozos forras bevezetese elott.
   * Merve, nem emlekezetbol: a fajlbol lettek kiolvasva.
   *
   * MIERT NEM KORKOROS: a varakozas itt LEIRT ADAT, nem a forrasbol szamolt
   * ertek. Ha a forras barmelyik tetel szabalyat maskepp irja le, mint ahogy a
   * jogosultsagi kulcs adta, ez a sor pirosodik -- barmelyik szerepnel.
   *
   * MIT NEM BIZONYIT: azt, hogy a mai viselkedes HELYES. Csak azt, hogy a
   * bevezetes nem valtoztatta meg. Ez az (1) lepes teljes igerete.
   *
   * A BEVEZETES UTAN FELVETT SOROK KULON JELOLVE ALLNAK, es NEM a pillanatkep
   * reszei. Rajuk a tabla mar nem "igy volt", hanem "ugyanaz a parositas all
   * ra is": az uj oldal jogosultsagi kulcsa es a kozos forras szabalya
   * egyezzen minden szerepnel. Jelolés nelkul a sor tortenetinek latszana, es
   * a tabla sajat leirasa valna hamissa.
   */
  const A_BEVEZETES_ELOTTI_JOGOK: Record<string, Permission> = {
    "/": "dashboard.view",
    "/feladataim": "tasks.view",
    "/uzenetek": "messages.use",
    // A BEVEZETES UTAN FELVETT SOR (2026-09-02 12:33-as dontes utan), nem a
    // pillanatkep resze. Azert kerul ide, mert a fenti kontroll a tablat es a
    // menut ugyanarra a halmazra koti: enelkul az uj oldal CSENDBEN kimaradna
    // az osszevetesbol, epp ott, ahol uj a kod.
    "/szerviz/hibajegyek": "service.view",
    "/szerviz/karbantartas": "service.view",
    "/szerviz/munkalapok": "service.view",
    "/szerviz/eszkozok": "service.view",
    // az üzemeltetési napló havi kimutatása (task os-uzemeltetesi-naplo, S4b): a nézet jog, a szerelő is látja
    "/szerviz/uzemeltetesi-naplo": "operations-log.view",
    // A BESZERZO SAJAT LISTAJA (2026-09-23) -- `service.manage`, nem
    // `service.view`: a lap tartalma a `MATERIAL_REQUEST_MARK_RECEIVED`
    // kepessegen all (per-felhasznalo jelolo), de a MENUPONT lathatosaga a
    // durvabb, jog-alapu szuron -- ugyanaz a ketreteg, mint az eszkoz-
    // kategoriaknal: aki csak nez, azt nem kell terhelni egy olyan
    // menuponttal, ami neki ugyis "nincs jogod" uzenetet adna.
    "/szerviz/anyagigenyek": "service.manage",
    // A Capasuli jegy-piszkozatok (2026-10-04), a bevezetes UTAN: a menupont
    // szerep-szabaly (OWNER, ADMIN), es a regi kulcsok kozul a
    // `settings.manage` adja pontosan ezt a ket szerepet.
    "/szerviz/piszkozatok": "settings.manage",
    "/tartalom": "content.view",
    // Picasso 3.17: az Oktatóanyagok menüpont; az olvasás ugyanaz a jog, mint a Tartalomé
    "/tartalom/oktatoanyagok": "content.view",
    "/tartalom/nyeremenyjatek": "game.view",
    // a webshop kezdolapja a Webshop csoportban (2026-10-26): ugyanaz a jog,
    // mint a Beallitasok kartyajae es az API vegpontjaie
    "/admin/kezdolap": "products.view",
    // a valogatasok a Webshop csoportban (2026-10-26), a markak bejegyzesevel
    "/admin/valogatasok": "products.view",
    // a Webshop beallitasok gyujtooldala (2026-10-26): a jog a kartyai mai
    // jogainak unioja, ami minden szerepre a products.view
    "/webshop/beallitasok": "products.view",
    "/pos": "orders.view",
    "/webshop": "orders.view",
    // Az új webshop rendelései (2026-10-05), a bevezetés UTÁN; a jog a UNAS
    // listáé (`orders.view`).
    "/webshop/rendelesek": "orders.view",
    "/vevok": "customers.view",
    "/webshop/termekek": "products.view",
    "/products": "products.view",
    // JEV 5. fázis (2026-10-02), a bevezetés UTÁN: a jog products.view; a
    // szerver-kapcsolót (JEV_PRODUCT_ENRICHMENT) lent, bekapcsolva méri.
    "/products/adatminoseg": "products.view",
    "/partnerek": "partners.view",
    "/partnerek/szerzodesek": "partners.manage",
    "/beszerzes": "purchasing.view",
    "/beszerzes/varhato": "purchasing.view",
    "/beszerzes/nav-szamlak": "purchasing.view",
    // A Beszállítói árlisták a bevezetés UTÁN jöttek; a jog a forrásé
    // (`price-lists`, purchasing.view)
    "/beszerzes/arlistak": "purchasing.view",
    // a Vevői megkeresések (beszerzes-s2) a bevezetés UTÁN jött; a jog a forrásé (sourcing.view, #3496)
    "/beszerzes/vevoi-megkeresesek": "sourcing.view",
    // Az Elszámolások menüpont 2026-09-30-án váltotta a három külön tételt;
    // a jog ugyanaz, mint a három fülé volt.
    // A Számlázás menüpontja 2026-09-30-án jött, a bevezetés UTÁN; a jog az,
    // amit a forrás kimond (`billing.view`, a #1276 óta).
    "/penzugy/szamlazas": "billing.view",
    // Az Árajánlatok (#1582 P1) a bevezetés UTÁN jött; a jog a forrásé
    // (`quotes.view`), a menüpontot ezen felül a `quotes` kapcsoló rejti.
    "/ajanlatok": "quotes.view",
    // Megrendelések (2026-11-04): ugyanaz a jog és kapcsoló, mint az ajánlatoké.
    "/megrendelesek": "quotes.view",
    // Eszközbérlés S2: a bérlési pult, ugyanaz a jog, mint az olvasó végpontoké
    "/berles": "rentals.view",
    "/penzugy/elszamolasok": "finance.view",
    // A Hiányzó számlák 2026-09-30-án jött, a bevezetés UTÁN; a jog az
    // Elszámolásoké (`finance.view`).
    "/penzugy/hianyzo-szamlak": "finance.view",
    // A Lejáró számlák 2026-11-20-án jött, a bevezetés UTÁN; a jog a Hiányzó számlákéval azonos (`finance.view`).
    "/penzugy/lejaro-szamlak": "finance.view",
    "/raktar": "inventory.view",
    "/keszlet-egyeztetes": "inventory.view",
    "/keszlet-kimenosor": "inventory.view",
    "/akvariumok": "aquariums.view",
    // A "KALKULATOROK" KOR (2026-09-25): a belso web sajat oldala, ugyanazzal
    // a joggal, mint az Akvariumok -- ld. a kozos `NAVIGATION_ENTRIES`
    // "calculators" tetelenek fejlecet (`packages/types/src/navigation.ts`).
    "/kalkulatorok": "aquariums.view",
    "/icp": "icp.view",
    "/elhullasi-naplo": "mortality.view",
    // az élő állat érkezések (kártya f4e4832b): a készletet vezetők, ugyanaz a jog, ami a végponté
    "/elo-allat-erkezesek": "inventory.view",
    "/ai-teszt": "ai-test.view",
    // a Mediatár (os-mediatar-menu): a fotótár keresése, a vezető a szerepéből látja
    "/mediatar": "mediatar.view",
    // a videós projektek (mediatar-projektek-s2): a Médiatár joga, ugyanaz, mint a végpontoké
    "/mediatar/projektek": "mediatar.view",
    // a megosztások naplója (mediatar-megosztas-naplo): a megosztás joga, OWNER és ADMIN
    "/mediatar/megosztasok": "mediatar.share",
    // a letöltések naplója (39bb3232): az eredeti letöltésének joga, OWNER és ADMIN
    "/mediatar/letoltesek": "mediatar.share",
    // a törlési kérések (e3c2977b): a megosztás joga, mint a szerver útvonalán (OWNER, ADMIN)
    "/mediatar/torlesi-keresek": "mediatar.share",
    // a kutatási tudástár (S4): a bevezetés után felvett sor, a menü joga az olvasásé
    "/tudasbazis": "knowledge.view",
    "/admin/brands": "products.view",
    // a bolti kategóriafa (kártya adf9ee85): a márkák joga, mint az API végpontjaié
    "/admin/kategoriak": "products.view",
    "/beallitasok": "settings.manage",
    "/admin/integrations/nav": "settings.manage",
    "/admin/integrations/szamlazz/connection": "settings.manage",
    "/admin/integrations/aquawiz": "settings.manage",
    "/admin/users": "users.manage",
    // Jelenléti ív (os-jelenleti-iv, S2b): a saját jogán, a felhasználó-kezelés nélkül is
    "/admin/jelenleti-iv": "attendance.manage",
    // A matricakiadas ugyanazt a jogot kapja, mint a tobbi Beallitasok-tetel,
    // amit a szervizes nem lat. Balazs, 2026-09-02 21:00:53: "Nem kell hogy
    // lassa".
    "/beallitasok/matricak": "settings.manage",
    // A mertekegyseg-torzsadat ugyanoda tartozik: a szerelo HASZNALJA a listat
    // (az eszkoz-szerkeszto legordulojet `service.view` olvassa), de nem IRJA.
    "/beallitasok/mertekegysegek": "settings.manage",
    // Egy partnertörzs, 1. lépés: ugyanaz a jog, mint a végponté
    "/beallitasok/partner-duplikatumok": "settings.manage",
    "/beallitasok/partner-atvezetes": "settings.manage",
    // a82ed229: a szállítási jelzők feltöltése, ugyanaz a jog, mint a végponté
    "/beallitasok/szallitasi-jelzok": "settings.manage",
    // Picasso 3.8: a hátralék-határ beállítása, ugyanaz a jog, mint a Megrendelések listáé
    "/beallitasok/megrendeles-hatralek": "quotes.view",
    // AZ ESZKOZ-KATEGORIAK UGYANAZ A FAJTA TETEL, es ugyanaz a bontas: a
    // szerelo HASZNALJA a listat (az eszkoz-szerkeszto legordulojet
    // `service.view` olvassa), de nem IRJA. Ha az iras is `service.view`
    // lenne, barmelyik felvivo felvehetne uj kategoriat -- es pont az allna
    // vissza, ami miatt a lista letrejott.
    "/beallitasok/eszkoz-kategoriak": "settings.manage",
    // Üzemeltetési napló sablonjai (task os-uzemeltetesi-naplo, S1b): a menedzser is kezeli (nincs settings.manage-je)
    "/beallitasok/uzemeltetesi-naplo-sablonok":
      "operations-log.templates.manage",
    // AZ ESZKOZ-FUNKCIOK UGYANAZ A FAJTA TETEL, ugyanaz a bontas -- kanban
    // 68add892, 2026-09-22.
    "/beallitasok/eszkoz-funkciok": "settings.manage",
    // Eszközbérlés S1: a bérelhető eszközök törzse, ugyanaz a jog, mint a végpontoké
    "/beallitasok/berelheto-eszkozok": "settings.manage",
    "/beallitasok/berleti-szerzodes": "settings.manage",
    // Az ajánlati szövegrészletek (#1582 P1): ugyanaz a jog, ami az írást védi.
    "/beallitasok/ajanlat-szovegreszletek": "quotes.templates.manage",
    // Az ajánlatsablonok (#1582): ugyanaz a jog, ami az írást védi.
    "/beallitasok/ajanlat-sablonok": "quotes.templates.manage",
  };

  it("reproduces, for every role, exactly what the hard-coded keys produced", () => {
    const items = shellNavigationItems();

    // A KONTROLL: a tabla ES a menu ugyanarrol a huszonhat oldalrol szoljon. Egy
    // uj menupont, amit senki nem vesz fel ide, kulonben CSENDBEN kimaradna az
    // osszevetesbol, es a halo pont ott lenne lyukas, ahol uj a kod.
    expect([...new Set(items.map((item) => item.href))].sort()).toEqual(
      Object.keys(A_BEVEZETES_ELOTTI_JOGOK).sort(),
    );

    for (const role of USER_ROLES) {
      // every server switch on: here only the role rule is compared
      const aForrasSzerint = items
        .filter((item) =>
          isNavigationEntryVisible(item.entryId, { role: role }, ALL_FEATURES),
        )
        .map((item) => item.href);
      const aRegiKulcsokSzerint = items
        .filter((item) =>
          hasPermission({ role: role }, A_BEVEZETES_ELOTTI_JOGOK[item.href]!),
        )
        .map((item) => item.href);

      expect([role, aForrasSzerint]).toEqual([role, aRegiKulcsokSzerint]);
    }
  });

  /**
   * A FELHASZNALO-SZERKESZTO ELONEZETE UGYANAZT A HAT LISTAT FUZI OSSZE, mint a
   * keret. Merve 2026-09-02, a bevezetes ELOTT: nem ugyanazt tette, es harom
   * ponton mondott mast -- kihagyta a Tartalom oldalt, es duplan sorolta a ket
   * szerviz-menupontot (26 kontra 27 tetel).
   *
   * MI PIROSIT: ha a ket lista barmelyike valtozik a masik nelkul. Ezert all
   * ITT, es nem a szerkeszto sajat tesztjeben: onnan csak az egyik oldal latszik.
   */
  it("previews the same pages the shell renders, with no duplicates", () => {
    const hrefs = shellNavigationItems().map((item) => item.href);

    expect(hrefs).toEqual([...new Set(hrefs)]);
    expect(hrefs).toContain("/tartalom");
  });

  /*
    THE HOME PAGE ADMIN IN THE SIDEBAR (acrobot, 2026-10-26): Balázs did not
    find it on the settings card alone; since 13:05 UTC (msg
    1564263673932026020) it sits under Webshop, not under Tartalom. What turns
    this red: the entry moved out of the group, or shown without the
    environment's switch (the production OS has no editable home page).
  */
  it("lists the home page admin under Webshop, behind the products right and the environment switch", () => {
    expect(group("Tartalom és tudás").children[0]?.href).toBe("/tartalom");
    const entry = group("Webshop").children.find(
      (item) => item.href === "/admin/kezdolap",
    );
    expect(entry).toMatchObject({
      label: "Kezdőlap",
      entryId: "homepage-content",
    });
    expect(
      isNavigationEntryVisible(
        "homepage-content",
        { role: "OWNER" },
        new Set(),
      ),
    ).toBe(false);
    expect(
      isNavigationEntryVisible(
        "homepage-content",
        { role: "OWNER" },
        new Set(["homepage-content"]),
      ),
    ).toBe(true);
    expect(
      isNavigationEntryVisible(
        "homepage-content",
        { role: "SERVICE" },
        new Set(["homepage-content"]),
      ),
    ).toBe(false);
  });
});

/*
  AZ ELSZÁMOLÁSOK MENÜPONTJA ÉS A FÜLEI UGYANAKKOR LÁTSZANAK (Balázs,
  2026-09-30): a menüpont annak jár, akinek legalább egy fülhöz van joga. Ma
  mindhárom fül és a menüpont is `finance.view`; ha valaha elválnak, ez a
  teszt pirosodik, és akkor a menüpont szabályát is meg kell nézni. MI
  PIROSÍT: ha a menüpont más jogra kerül, mint a fülek bármelyike.
*/
describe("Elszámolások", () => {
  it("the menu entry shows exactly when at least one tab does, for every role", () => {
    for (const role of USER_ROLES) {
      const anyTab = SETTLEMENT_TABS.some((tab) =>
        isNavigationEntryVisible(tab.entryId, { role: role }),
      );
      expect([
        role,
        isNavigationEntryVisible("settlements", { role: role }),
      ]).toEqual([role, anyTab]);
    }
  });

  it("is active on the collecting path and on each tab's own path, and nowhere else", () => {
    const entry = navigationItems(mainNavigation).find(
      (item) => item.entryId === "settlements",
    )!;
    for (const pathname of [
      "/penzugy/elszamolasok",
      "/penzugy/foxpost",
      "/penzugy/gls/2026-09",
      "/penzugy/simplepay",
      "/penzugy/stripe",
    ])
      expect([pathname, isNavigationItemActive(pathname, entry)]).toEqual([
        pathname,
        true,
      ]);
    expect(isNavigationItemActive("/penzugy/szamlazas/uj", entry)).toBe(false);
    expect(isNavigationItemActive("/penzugy/glsx", entry)).toBe(false);
  });
});

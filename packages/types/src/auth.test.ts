import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  effectivePermissions,
  hasAllPermissions,
  hasAnyPermission,
  hasPermission,
  HUMAN_ROLES,
  INTERNAL_ROLES,
  roleTemplateHasPermission,
  rolesWithPermission,
  MACHINE_ROLES,
  partnerMembership,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
} from "./auth.js";
import type { UserRole } from "./auth.js";

describe("role permission mapping", () => {
  it("defines a permission set for every role", () => {
    assert.deepEqual(
      Object.keys(ROLE_PERMISSIONS).sort(),
      [...USER_ROLES].sort(),
    );
  });

  it("grants every permission to owner and admin", () => {
    const permissionCount = Object.keys(PERMISSIONS).length;
    assert.equal(ROLE_PERMISSIONS.OWNER.length, permissionCount);
    assert.equal(ROLE_PERMISSIONS.ADMIN.length, permissionCount);
  });

  it("keeps closed-worksheet amendment away from the service role", () => {
    assert.ok(ROLE_PERMISSIONS.SERVICE.includes(PERMISSIONS.SERVICE_MANAGE));
    assert.ok(
      !ROLE_PERMISSIONS.SERVICE.includes(PERMISSIONS.SERVICE_WORKSHEET_AMEND),
    );
    assert.ok(
      !ROLE_PERMISSIONS.MANAGER.includes(PERMISSIONS.SERVICE_WORKSHEET_AMEND),
    );
    assert.ok(
      ROLE_PERMISSIONS.OWNER.includes(PERMISSIONS.SERVICE_WORKSHEET_AMEND),
    );

    /**
     * A LATHATOSAGI HOZZARENDELES UGYANEZ AZ ALAK, DE MAS OKBOL.
     *
     * A `service.worksheet.amend` egy VESZELYES MUVELET; ez viszont azt
     * szabalyozza, KI MIT LAT. A ket tevedes sulya is mas: egy rossz javitas a
     * naploban latszik, egy rossz hozzarendeles CSENDBEN tobb jegyet mutat.
     *
     * ES A KIZARAS AZERT KAP SAJAT ALLITAST, mert a MANAGER lista TILTOLISTA az
     * osszes jogkor felett: egy uj kulcs MAGATOL a MANAGER-hez kerul. Ha valaki
     * a kizarast kiveszi, semmi nem hibazik -- a vezetok csendben megkapjak a
     * jogot, es a lista tobb sort ad, ami helyes valasznak nez ki.
     */
    assert.ok(
      !ROLE_PERMISSIONS.MANAGER.includes(PERMISSIONS.SERVICE_VISIBILITY_ASSIGN),
      "a láthatósági hozzárendelés bekerült a MANAGER jogai közé -- " +
        "a tiltólistából kiesett, és ez csendben bővíti a vezetők látókörét",
    );
    assert.ok(
      ROLE_PERMISSIONS.OWNER.includes(PERMISSIONS.SERVICE_VISIBILITY_ASSIGN),
    );
  });

  it("lets the service role see partners without editing them", () => {
    assert.ok(ROLE_PERMISSIONS.SERVICE.includes(PERMISSIONS.PARTNERS_VIEW));
    assert.ok(!ROLE_PERMISSIONS.SERVICE.includes(PERMISSIONS.PARTNERS_MANAGE));
  });

  /**
   * AZ AQUARIUMS_VIEW/MANAGE SZÁNDÉKOSAN BEKERÜLT -- Balázs döntése,
   * 2026-09-25 (Partner Portál Akváriumok terv, emlék 1839). A teszt
   * korábban a HIÁNYÁT állította ugyanezzel az indoklással ("egy későbbi
   * bővítés különben csendben megnyitná..."); most a bővítés maga a
   * mérendő döntés, tehát az állítás megfordul, nem törlődik -- a
   * hatókör-szűrés (`aquariums.service.ts` `visibilityFor`) és a
   * belsős-only írási utak (`requireInternalWriter`) máshol tesztelve.
   *
   * AZ ESZKÖZ-AKVÁRIUM HOZZÁRENDELÉS (emlék 1843, 1847) SZÁNDÉKOSAN NINCS
   * ITT -- az felhasználónkénti `ServiceCapability` jelölő, nem szerep-
   * szintű jog, lásd `auth.ts` `PARTNER_SERVICE` fejlécét.
   */
  it("keeps the partner service role limited to the four service areas", () => {
    const permissions = ROLE_PERMISSIONS.PARTNER_SERVICE;

    // Ezek nem kovetkeztetett tiltások: nev szerint állnak itt, mert egy
    // későbbi bővítés különben csendben megnyitná a partner-fiók menüjét.
    assert.equal(
      permissions.includes(PERMISSIONS.DASHBOARD_VIEW),
      false,
      "PARTNER_SERVICE nem kaphat dashboard.view jogosultságot",
    );
    assert.equal(
      permissions.includes(PERMISSIONS.TASKS_VIEW),
      false,
      "PARTNER_SERVICE nem kaphat tasks.view jogosultságot",
    );
    assert.equal(
      permissions.includes(PERMISSIONS.PARTNERS_VIEW),
      false,
      "PARTNER_SERVICE nem kaphat partners.view jogosultságot",
    );
    assert.deepEqual([...permissions].sort(), [
      PERMISSIONS.AQUARIUMS_MANAGE,
      PERMISSIONS.AQUARIUMS_VIEW,
      // az üzemeltetési napló partner-nézete (os-uzemeltetesi-naplo, S5)
      PERMISSIONS.OPERATIONS_LOG_PARTNER_VIEW,
      PERMISSIONS.SERVICE_MANAGE,
      PERMISSIONS.SERVICE_VIEW,
    ]);
  });

  /**
   * Partner access used to hang off the purchasing permissions, and the
   * supplier endpoints were moved onto the new pair. Anyone who could reach
   * partners before must still reach them, otherwise the split quietly takes
   * away access that nobody decided to take away -- and the only symptom would
   * be a colleague locked out of a screen they used yesterday.
   */
  it("takes partner access away from nobody who had it", () => {
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      if (permissions.includes(PERMISSIONS.PURCHASING_VIEW)) {
        assert.ok(
          permissions.includes(PERMISSIONS.PARTNERS_VIEW),
          `${role} could see partners before and cannot now`,
        );
      }
      if (permissions.includes(PERMISSIONS.PURCHASING_MANAGE)) {
        assert.ok(
          permissions.includes(PERMISSIONS.PARTNERS_MANAGE),
          `${role} could edit partners before and cannot now`,
        );
      }
    }
  });

  it("keeps warehouse permissions scoped to warehouse work", () => {
    assert.ok(
      ROLE_PERMISSIONS.WAREHOUSE.includes(PERMISSIONS.INVENTORY_MANAGE),
    );
    assert.ok(!ROLE_PERMISSIONS.WAREHOUSE.includes(PERMISSIONS.FINANCE_MANAGE));
  });
});

describe("permission helpers", () => {
  it("checks one permission", () => {
    assert.equal(
      hasPermission({ role: "SERVICE" }, PERMISSIONS.SERVICE_MANAGE),
      true,
    );
    assert.equal(
      hasPermission({ role: "SERVICE" }, PERMISSIONS.USERS_MANAGE),
      false,
    );
  });

  it("checks whether any permission is available", () => {
    assert.equal(
      hasAnyPermission({ role: "SALES" }, [
        PERMISSIONS.SETTINGS_MANAGE,
        PERMISSIONS.ORDERS_MANAGE,
      ]),
      true,
    );
    assert.equal(
      hasAnyPermission({ role: "VIEWER" }, [
        PERMISSIONS.SETTINGS_MANAGE,
        PERMISSIONS.USERS_MANAGE,
      ]),
      false,
    );
  });

  it("checks whether every permission is available", () => {
    assert.equal(
      hasAllPermissions({ role: "WAREHOUSE" }, [
        PERMISSIONS.INVENTORY_VIEW,
        PERMISSIONS.INVENTORY_MANAGE,
      ]),
      true,
    );
    assert.equal(
      hasAllPermissions({ role: "WAREHOUSE" }, [
        PERMISSIONS.INVENTORY_MANAGE,
        PERMISSIONS.FINANCE_MANAGE,
      ]),
      false,
    );
  });
});

/**
 * A SZEREPEK, AMIKET A "mindenki" ALOL KIVETTUNK, ES MIERT.
 *
 * SERVICE -- Balazs 2026-09-02 08:39-i menu-listaja, ami TELJES lista, es az AI
 * teszt nincs rajta. Ez a 2026-08-26-i dontesben kimondott szukitesi feltetel
 * bekovetkezese, nem a felulirasa.
 * PARTNER_SERVICE -- partner-fiók csak a három szerviz-területet kaphatja;
 * egy belső AI-felület nem része ennek a munkának.
 */
const SZUKITETT: readonly UserRole[] = ["SERVICE", "PARTNER_SERVICE"];

describe("AI_TEST_VIEW", () => {
  it("is held by every role, because that is what was asked for", () => {
    /**
     * "Most kapja meg mindenki" (Balázs, 2026-08-26), és ez NEM ugyanaz, mint
     * nem tenni semmit.
     *
     * A MANAGER az összes jogot megkapja egy tiltólista kivételével, tehát egy
     * új kulcs magától az OWNER, ADMIN és MANAGER kezébe kerül - a többi
     * szerepkör tételes listát kap. Ha csak az alapértelmezésre hagyatkoznánk,
     * a "mindenki" csendben háromra szűkülne, és senki nem venné észre, mert
     * a menüpont ott is látszana, ahol nézzük.
     *
     * A szűkítés feltételét is ő mondta ki: amikor a felhasználói
     * jogosultságokat rendezzük.
     *
     * EZ A FELTÉTEL 2026-09-02-ÁN TELJESÜLT, A SERVICE SZEREPRE. Balázs aznap
     * megadta a szervizes teljes menü-listáját ("ezen kívül nem kell másnak
     * látszania"), és az AI teszt nincs rajta. Ezért a SERVICE kikerült a
     * szabály alól -- nem a döntés felülírása, hanem a benne kimondott
     * feltétel bekövetkezése.
     *
     * A GÉPI SZEREPEK ugyanígy kivételt képeznek (`MACHINE_ROLES`): a mondat a
     * kollégákról szólt, gépi fiók akkor még nem létezett.
     *
     * AMIÉRT A KIVÉTEL-LISTA MELLÉ ÁLLÍTÁS IS KELL: egy kivétel-lista magától
     * nem tud elbukni, tehát egy odaírt szerep csendben kivenne bárkit. Ezért
     * az alsó állítás megköveteli, hogy a listán CSAK olyan szerep álljon, ami
     * tényleg nem kapja meg a jogot -- egy elavult vagy indokolatlan bejegyzés
     * így pirosít.
     */
    // A "MINDENKI" EMBERI SZEREPET JELENT, es ez most mar kiirva all
    // (`MACHINE_ROLES`), nem ennek a ciklusnak a belsejeben. A dontes 2026-08-26-an
    // szuletett, amikor gepi szerep meg nem letezett; egy agens-fiok, ami magatol
    // kap egy feluletet, csendben tagabb lenne, mint amiert letrehoztuk.
    //
    // A DARABSZAM ALLITAS NEM DISZ: enelkul egy elszabadult `MACHINE_ROLES`
    // kiuritene a ciklust, es az ures ciklus ZOLD. Igy viszont az a hiba is
    // pirosit, ami eppen a merest kapcsolna ki.
    assert.equal(HUMAN_ROLES.length, USER_ROLES.length - MACHINE_ROLES.length);
    assert.ok(HUMAN_ROLES.length > 0);

    const vart = HUMAN_ROLES.filter((role) => !SZUKITETT.includes(role));
    assert.ok(
      vart.length >= 4,
      `Csak ${vart.length} szerepre maradt allitas. Ez a kivetel-lista hibaja.`,
    );

    for (const role of vart) {
      assert.equal(
        hasPermission({ role: role }, PERMISSIONS.AI_TEST_VIEW),
        true,
        `${role} nem kapta meg az AI teszt-felület jogát`,
      );
    }

    // A KIVETEL-LISTA SEM AVULHAT EL: ha egy szerep ott all, de KAPJA a jogot,
    // akkor a bejegyzes indokolatlan, es a kovetkezo olvaso azt hinne, hogy
    // valaki szandekosan vette ki. (Ugyanaz az alak, mint a mobil tukornel a
    // bennragadt megfeleltetes.)
    const bennragadt = SZUKITETT.filter((role) =>
      hasPermission({ role: role }, PERMISSIONS.AI_TEST_VIEW),
    );
    assert.deepEqual(
      bennragadt,
      [],
      "Ezek a szerepek a szukitesi listan allnak, de MEGKAPJAK a jogot: " +
        bennragadt.join(", "),
    );
  });
});

/**
 * Minden teszthez oda van irva, MI PIROSITANA. Enelkul egy zold sor csak annyit
 * mond, hogy a kod lefutott -- nem azt, hogy megfog valamit. Ahol a hiba iranya
 * szamit, az is ki van irva: a "szeles" irany az, ami tobb sort engedne at.
 */
describe("partnerMembership", () => {
  it("a sajat kollegank egyik partnerhez sem tartozik", () => {
    // PIROSIT: ha a fuggveny egy hianyzo azonositot partner-hovatartozasnak
    // olvasna, vagy ha a ket NULL-t ketertelmunek nezne.
    assert.deepEqual(
      partnerMembership({ customerId: null, supplierId: null }),
      { kind: "internal" },
    );
  });

  it("a vevo-oldali fiok a vevo azonositojat viszi tovabb", () => {
    // PIROSIT: ha az azonosito elveszne az uton, vagy ha a masik oszlopot
    // olvasna. Az azonositora azert allitunk, es nem csak a kind-ra, mert a
    // szuro EZT az erteket fogja hasznalni.
    assert.deepEqual(
      partnerMembership({ customerId: "cus_1", supplierId: null }),
      { kind: "customer", customerId: "cus_1" },
    );
  });

  it("a partner-oldali fiok a partner azonositojat viszi tovabb", () => {
    // PIROSIT: ha a supplier ag atesne az internal agra. Ez a SZELES irany:
    // egy partner-fiok igy a mi kollegankent viselkedne.
    assert.deepEqual(
      partnerMembership({ customerId: null, supplierId: "sup_1" }),
      { kind: "supplier", supplierId: "sup_1" },
    );
  });

  it("mindket oszlop kitoltve: ketertelmu, es NEM valaszt egyet sem", () => {
    // PIROSIT: ha a fuggveny csendben valasztana az egyiket, vagy ha
    // internal-ra esne. Az adatbazis CHECK constraintje ezt az allapotot
    // tiltja, tehat ide jutni annyit tesz, hogy a megszoritas nincs meg vagy
    // az ertek nem az adatbazisbol jott -- es ilyenkor a legrosszabb valasz
    // az internal, mert egy torott sorbol a legszelesebb hozzaferest csinalna.
    assert.deepEqual(
      partnerMembership({ customerId: "cus_1", supplierId: "sup_1" }),
      { kind: "ambiguous" },
    );
  });

  it("az ures azonosito NEM olvasodik hianynak", () => {
    // PIROSIT: ha a fuggveny igazsagertek szerint dontene (`if (id)`), mert
    // akkor az ures sztring hianynak latszana, a hianyzo hovatartozas pedig a
    // mi kollegankat jelenti -- vagyis a legszelesebb hozzaferest. Jelenletre
    // vizsgalva olyan hovatartozas lesz belole, amire egy partner sem
    // illeszkedik, tehat a szuro semmit nem ad vissza. Mindket olvasat teved
    // az ertekrol; csak az egyik teved a BIZTONSAGOS iranyba.
    assert.deepEqual(partnerMembership({ customerId: "", supplierId: null }), {
      kind: "customer",
      customerId: "",
    });
  });

  it("a hianyzo mezo (undefined) hianynak szamit", () => {
    // PIROSIT: ha egy JSON-hataron atjott, mezo nelkuli objektum kivetelt
    // dobna, vagy ha a ket hianyzo mezot ketertelmunek nezne. A tipus nem
    // engedi az undefined-et, a futasido viszont talalkozhat vele.
    assert.deepEqual(
      partnerMembership({
        customerId: undefined,
        supplierId: undefined,
      } as unknown as { customerId: string | null; supplierId: string | null }),
      { kind: "internal" },
    );
  });
});

describe("a MANAGER jogkör-készlete rögzítve van", () => {
  /**
   * ALLAPOT, NEM SZABALY -- ES EZ SZANDEKOS.
   *
   * A kezenfekvo alak egy szabaly lett volna: "minden SZUK jogkor legyen kizarva
   * a MANAGER listabol". A baj vele, hogy a "szuk" fogalom A KODBAN NEM LETEZIK,
   * tehat egy ilyen allitas egy KEZZEL TARTOTT listat olvasna arrol, mi szamit
   * szuknek -- es akkor ugyanaz a hiba all elo egy szinttel feljebb: a kovetkezo
   * ember felvesz egy szuk jogkort, elfelejti felvenni a "szuk" listara, es az
   * allitas CSENDBEN atengedi.
   *
   * Egy orzo, ami kezzel tartott listat olvas, pontosan azt a hibat nem fogja
   * meg, ami letrehozta. (acrobot erve, 2026-09-03, es jobb, mint az enyem volt.)
   *
   * EZ HELYETTE A TENYLEGES KESZLETET rogziti, nev szerint. Egy UJ jogkor
   * felvetele ezt a sort PIROSRA donti -- barmelyik iranyba --, es a fejlesztonek
   * VALASZTANIA kell: felveszi ide, vagy kizarja a MANAGER listajabol.
   *
   * AZ ARA, KIMONDVA: minden jogkor-felvetelnel piros lesz ez a teszt. Ez nem
   * zaj, hanem a kikenyszeritett dontes -- es ha valaki zajnak erzi, az azt
   * jelenti, hogy ugy vesz fel jogkort, hogy nem gondolja vegig, ki kapja meg.
   *
   * ES A DIFFBEN IS LATSZIK: aki a listat bovíti, az a MANAGER korét bovíti, es
   * az atnezo ezt egy sorbol latja.
   */
  it("pontosan ezeket a jogokat tartalmazza, se többet, se kevesebbet", () => {
    assert.deepEqual(
      [...ROLE_PERMISSIONS.MANAGER].sort(),
      [
        "ai-test.view",
        "aquariums.manage",
        "aquariums.view",
        // a Számlázás négy joga (acrobot 25175): a MANAGER-nek van
        // finance.manage joga, tehát mind a négyet megkapja
        "billing.create",
        "billing.issue",
        "billing.resend",
        "billing.view",
        "content.manage",
        "content.view",
        "customers.manage",
        "customers.view",
        "dashboard.view",
        "finance.manage",
        "finance.view",
        "game.manage",
        "game.view",
        "icp.manage",
        "icp.view",
        "inventory.manage",
        "inventory.view",
        // a kutatási tudástár olvasása (S4): a vezető látja, a szakmai döntés
        // (knowledge.manage) és az indítás (knowledge.research.run) nem az övé
        "knowledge.view",
        // a Mediatár (os-mediatar-menu): a fotótár keresése; a vezető a szerepköréből látja, mást egyenként lehet
        // a Mediatár címkézése (mediatar-ai-cimkezes): akinek products.manage jár, annak ez is
        "mediatar.tag",
        // a Mediatár feltöltése (56d7a410): a vezető is a szerepköréből (acrobot 68818), egyenként elvehető
        "mediatar.upload",
        "mediatar.view",
        // az Üzenetek modul: minden belső emberi szerepkör (acrobot 26174)
        "messages.use",
        // az Elhullási napló (kártya 115c9740, acrobot 27141): a MANAGER mindkettőt
        "mortality.manage",
        "mortality.view",
        // az Üzemeltetési napló (task os-uzemeltetesi-naplo): a vezető a sablonokat is kezeli
        "operations-log.record",
        "operations-log.templates.manage",
        "operations-log.view",
        "orders.manage",
        "orders.view",
        "partners.manage",
        "partners.view",
        "products.manage",
        "products.view",
        "purchasing.manage",
        "purchasing.view",
        // Árajánlat P0: a vezető a költség- és fedezetadatokat is láthatja.
        "quotes.acceptance.record",
        "quotes.acceptance_link.manage",
        "quotes.costs.view",
        "quotes.handoff",
        "quotes.manage",
        "quotes.publish",
        "quotes.send",
        "quotes.templates.manage",
        "quotes.view",
        // eszközbérlés (task eszkozberles): a vezető is rögzít bérlést (acrobot 44216)
        "rentals.manage",
        "rentals.view",
        "service.manage",
        "service.view",
        // Beszerzéstámogatás (beszerzes-s1): Luca MANAGER fiókja mindkettőt a sablonból kapja (acrobot 72356)
        "sourcing.manage",
        "sourcing.view",
        "tasks.view",
      ],
      "a MANAGER jogkör-készlete elmozdult -- ha új jogkör került be, döntsd el, " +
        "hogy a vezetők megkapják-e, és vezesd át itt VAGY a tiltólistán",
    );
  });
});

/**
 * A SZÁMLÁZÁS JOGAI (acrobot 25175): aki ma látja a Pénzügyet, a Számlázást is
 * látja, és aki nem, az nem; aki ma a Pénzügyben írhat, a Számlázásban
 * kiállíthat és újraküldhet, és aki nem, az nem. Minden szerepkörre, a gépi és
 * a partner-szerepkörökkel együtt: egy új szerepkör nem kerülheti meg.
 */
describe("billing permissions follow the finance permissions", () => {
  it("gives billing.view exactly to the roles that see finance, and the three write rights exactly to those that manage it", () => {
    for (const [role, permissions] of Object.entries(ROLE_PERMISSIONS)) {
      const has = (permission: string) =>
        (permissions as readonly string[]).includes(permission);
      assert.equal(
        has(PERMISSIONS.BILLING_VIEW),
        has(PERMISSIONS.FINANCE_VIEW),
        `${role}: billing.view`,
      );
      for (const write of [
        PERMISSIONS.BILLING_CREATE,
        PERMISSIONS.BILLING_ISSUE,
        PERMISSIONS.BILLING_RESEND,
      ])
        assert.equal(
          has(write),
          // the one named exception: SALES issues invoices without managing
          // finance (Balázs, 2026-10-08; sales-billing-permissions.test.ts)
          has(PERMISSIONS.FINANCE_MANAGE) || role === "SALES",
          `${role}: ${write}`,
        );
    }
  });

  it("maps the roles we know as today's finance rights do", () => {
    const billing = (role: keyof typeof ROLE_PERMISSIONS) =>
      ROLE_PERMISSIONS[role].filter((permission) =>
        permission.startsWith("billing."),
      );
    const all = [
      PERMISSIONS.BILLING_VIEW,
      PERMISSIONS.BILLING_CREATE,
      PERMISSIONS.BILLING_ISSUE,
      PERMISSIONS.BILLING_RESEND,
    ];
    for (const role of ["OWNER", "ADMIN", "MANAGER"] as const)
      assert.deepEqual([...billing(role)].sort(), [...all].sort(), role);
    assert.deepEqual([...billing("SALES")].sort(), [...all].sort());
    assert.deepEqual(billing("VIEWER"), [PERMISSIONS.BILLING_VIEW]);
    assert.deepEqual(billing("WAREHOUSE"), []);
    assert.deepEqual(billing("PARTNER_SERVICE"), []);
  });

  it("takes nothing else away: every role keeps each right it had besides billing", () => {
    // a derivation only adds billing rights; a role's other rights are its own
    for (const permissions of Object.values(ROLE_PERMISSIONS))
      assert.equal(new Set(permissions).size, permissions.length);
    assert.ok(ROLE_PERMISSIONS.OWNER.includes(PERMISSIONS.SETTINGS_MANAGE));
    assert.ok(!ROLE_PERMISSIONS.MANAGER.includes(PERMISSIONS.SETTINGS_MANAGE));
    assert.ok(ROLE_PERMISSIONS.SALES.includes(PERMISSIONS.ORDERS_MANAGE));
  });
});

/**
 * A SZEMÉLY ÉS A SABLON KÜLÖN KÉRDÉS (2026-10-06, a felhasználónkénti eltérés
 * előkészítése). Ma a kettő mindig egyenlő; ezek az állítások azt rögzítik,
 * hogy ha a szerver a személy saját listáját küldi, AZ dönt, nem a szerepe.
 *
 * MI PIROSÍT: ha a `hasPermission` újra a szerepből olvasna, és a lista
 * csak díszlet lenne a felhasználón.
 */
describe("a személy jogai és a szerep sablonja", () => {
  it("lista nélkül a szerep sablonja", () => {
    assert.deepEqual(
      effectivePermissions({ role: "SERVICE" }),
      ROLE_PERMISSIONS.SERVICE,
    );
  });

  it("a személy saját listája dönt, szűkítésben és bővítésben is", () => {
    const szukitett = {
      role: "OWNER" as const,
      permissions: [PERMISSIONS.DASHBOARD_VIEW],
    };
    assert.equal(hasPermission(szukitett, PERMISSIONS.USERS_MANAGE), false);
    assert.equal(hasPermission(szukitett, PERMISSIONS.DASHBOARD_VIEW), true);
    const bovitett = {
      role: "VIEWER" as const,
      permissions: [...ROLE_PERMISSIONS.VIEWER, PERMISSIONS.SERVICE_MANAGE],
    };
    assert.equal(hasPermission(bovitett, PERMISSIONS.SERVICE_MANAGE), true);
    assert.equal(
      hasAllPermissions(bovitett, [
        PERMISSIONS.SERVICE_MANAGE,
        PERMISSIONS.DASHBOARD_VIEW,
      ]),
      true,
    );
    assert.equal(
      hasAnyPermission(szukitett, [PERMISSIONS.USERS_MANAGE]),
      false,
    );
  });

  it("a sablon-kérdés a szerepet nézi, a személyt nem", () => {
    assert.equal(
      roleTemplateHasPermission("SERVICE", PERMISSIONS.SERVICE_MANAGE),
      true,
    );
    assert.equal(
      roleTemplateHasPermission("VIEWER", PERMISSIONS.SERVICE_MANAGE),
      false,
    );
  });

  it("a szerepek, akiknek a sablonja hordozza a jogot", () => {
    assert.deepEqual(
      rolesWithPermission(PERMISSIONS.USERS_MANAGE, INTERNAL_ROLES),
      INTERNAL_ROLES.filter((role) =>
        ROLE_PERMISSIONS[role].includes(PERMISSIONS.USERS_MANAGE),
      ),
    );
    assert.ok(
      !rolesWithPermission(PERMISSIONS.SERVICE_MANAGE).includes("VIEWER"),
    );
    assert.ok(
      rolesWithPermission(PERMISSIONS.SERVICE_MANAGE).includes("SERVICE"),
    );
  });
});

describe("a Mediatár megosztási linkje (os-mediatar-menu, acrobot 68170)", () => {
  it("a mediatar.share jogot az OWNER és az ADMIN kapja a szerepköréből, a MANAGER nem, és másnak sem jár magától", () => {
    assert.ok(ROLE_PERMISSIONS.OWNER.includes(PERMISSIONS.MEDIATAR_SHARE));
    assert.ok(ROLE_PERMISSIONS.ADMIN.includes(PERMISSIONS.MEDIATAR_SHARE));
    for (const role of Object.keys(ROLE_PERMISSIONS) as Array<
      keyof typeof ROLE_PERMISSIONS
    >)
      if (role !== "OWNER" && role !== "ADMIN")
        assert.ok(
          !ROLE_PERMISSIONS[role].includes(PERMISSIONS.MEDIATAR_SHARE),
          role,
        );
    // a címkézés és a nézés viszont a vezetőé is: a megosztás szűkebb kör
    assert.ok(ROLE_PERMISSIONS.MANAGER.includes(PERMISSIONS.MEDIATAR_TAG));
  });
});

describe("a Mediatár feltöltése (56d7a410, acrobot 68818)", () => {
  it("a mediatar.upload jogot az OWNER, az ADMIN és a MANAGER kapja a szerepköréből, más nem", () => {
    for (const role of Object.keys(ROLE_PERMISSIONS) as Array<
      keyof typeof ROLE_PERMISSIONS
    >)
      assert.equal(
        ROLE_PERMISSIONS[role].includes(PERMISSIONS.MEDIATAR_UPLOAD),
        role === "OWNER" || role === "ADMIN" || role === "MANAGER",
        role,
      );
  });
});

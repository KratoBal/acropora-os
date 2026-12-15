import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, test } from "node:test";

import ts from "typescript";
import {
  HUMAN_ROLES,
  NAVIGATION_ENTRIES,
  navigationIdsFor,
  PERMISSIONS,
  ROLE_PERMISSIONS,
} from "@acropora/types";
import type { UserRole } from "@acropora/types";

/**
 * A TÜKÖR NEVEI EGYEZNEK. AZ ÉRTÉKEI NEM VOLTAK MÉRVE.
 *
 * A szomszédos `mobile-capability-mirror.spec.ts` azt őrzi, hogy a mobil tükör
 * minden KULCSA olyan jogot nevez meg, ami a szerveren létezik. Ez szükséges,
 * és nem elég: egy létező jog nevét szerepenként ROSSZ értékkel is le lehet
 * írni.
 *
 * Ma egy `SALES: { purchasingView: true }` sor a tükörben mindhárom ottani
 * állításon átmenne, miközben a szerver a SALES szerepnek nem ad
 * `purchasing.view` jogot. A telefon mutatna egy csempét, amit utána minden
 * hívás elutasít -- és a fordítottja rosszabb: egy hamisan `false` érték némán
 * elrejt valamit, amit a felhasználó használhatna, és arról senki nem kap
 * hibaüzenetet.
 *
 * MÉRVE 2026-08-27: ma NINCS ilyen eltérés, 7 szerep és 84 összevetett pár
 * mellett (a szám a munkalap két kulcsával nőtt 70-ről). Ez a fájl tehát nem javít semmit, hanem megőrzi ezt az állapotot.
 *
 * MIÉRT NEM A FÁJL SZÖVEGÉT NÉZI. A webshop-oldali táblát még ki lehetne
 * olvasni mintával, de a szolgáltatás-oldali képességeket egy FÜGGVÉNY számolja
 * (`getServiceCapabilities`), szerep-felsorolásokkal a törzsében. Egy szöveges
 * minta ott vagy törékeny, vagy hazudik. Ezért a tükör itt LEFORDUL és
 * LEFUT: a mérés a valódi két függvényt hívja meg minden szerepre.
 */

const MIRROR = "../mobile/src/lib/auth/webshop-authorization.ts";

/** A tükör kulcsa -> a szerver joga. `null`: szándékosan nem jogosultság. */
const SERVER_PAIR: Record<string, string | null> = {
  workspace: null,
  ordersView: PERMISSIONS.ORDERS_VIEW,
  ordersManage: PERMISSIONS.ORDERS_MANAGE,
  purchasingView: PERMISSIONS.PURCHASING_VIEW,
  purchasingManage: PERMISSIONS.PURCHASING_MANAGE,
  productsView: PERMISSIONS.PRODUCTS_VIEW,
  productsManage: PERMISSIONS.PRODUCTS_MANAGE,
  partnersView: PERMISSIONS.PARTNERS_VIEW,
  partnersManage: PERMISSIONS.PARTNERS_MANAGE,
  assetsView: PERMISSIONS.SERVICE_VIEW,
  assetsManage: PERMISSIONS.SERVICE_MANAGE,
  // Ugyanaz a két szerver-jog, mint az eszközöké: a szerviz modult a szerver
  // egyetlen jogosultság-párral védi, a telefonon viszont két csempe áll rajta.
  worksheetsView: PERMISSIONS.SERVICE_VIEW,
  worksheetsManage: PERMISSIONS.SERVICE_MANAGE,
  // Az akvárium saját jogpárt kap a szerveren, nem a szerviz kettőjét
  // (2026-09-24, murena).
  aquariumsView: PERMISSIONS.AQUARIUMS_VIEW,
  aquariumsManage: PERMISSIONS.AQUARIUMS_MANAGE,
  // Az üzemeltetési napló rögzítése (task os-uzemeltetesi-naplo, S2c).
  operationsLogRecord: PERMISSIONS.OPERATIONS_LOG_RECORD,
  // A Vevői megkeresések (task beszerzes-s3, 2026-12-15): a csempe, az írások és a gyors felvétel vevő-ajánlata.
  sourcingView: PERMISSIONS.SOURCING_VIEW,
  sourcingManage: PERMISSIONS.SOURCING_MANAGE,
  customersView: PERMISSIONS.CUSTOMERS_VIEW,
};

interface MirrorSubject {
  role: UserRole;
  permissions?: readonly string[];
}
interface Mirror {
  getWebshopCapabilities(subject: MirrorSubject): Record<string, boolean>;
  getServiceCapabilities(subject: MirrorSubject): Record<string, boolean>;
  getBillingCapabilities(subject: MirrorSubject): Record<string, boolean>;
  getSourcingCapabilities(subject: MirrorSubject): Record<string, boolean>;
}

/**
 * A tükör betöltése futtatható alakban.
 *
 * A fájl csak típust importál (`import type { UserRole }`), amit a fordítás
 * eltávolít, tehát a maradék önmagában futtatható. Ha egy nap VALÓDI importot
 * kap, ez a betöltés elhasal -- az piros teszt, nem csendes kihagyás, és
 * pontosan ez a kívánt viselkedés.
 */
function subjectFor(role: UserRole, path: "table" | "list"): MirrorSubject {
  return path === "list"
    ? { role, permissions: [...ROLE_PERMISSIONS[role]] }
    : { role };
}

async function loadMirror(): Promise<Mirror> {
  const source = readFileSync(MIRROR, "utf8");
  const javascript = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
    },
  }).outputText;
  const encoded = Buffer.from(javascript, "utf8").toString("base64");
  return (await import(
    `data:text/javascript;base64,${encoded}`
  )) as unknown as Mirror;
}

/**
 * Minden (szerep, kulcs) pár, ami jogot hordoz.
 *
 * CSAK EMBERI SZEREPEKRE, NEM Object.keys(ROLE_PERMISSIONS)-re -- a szomszéd
 * `mobile-capability-mirror.spec.ts` saját, explicit szabálya szerint a
 * mobil UserRole unió KIZÁRÓLAG `HUMAN_ROLES`-t tartalmazhat, egyetlen gépi
 * szerep sem kerülhet bele. Egy gépi szerepre hívni a mobil tükör
 * függvényeit tehát nem egy hiányzó mezőt mér, hanem egy fogalmat, ami a
 * mobil oldalon SOSEM létezhet -- a gépi fiók nem nyit telefont.
 *
 * MÉRVE, 2026-09-23: a `CONTENT_AGENT` idáig véletlenül nem bukott el ezen,
 * mert a jogai (content.*) nem fedik egyik itt vizsgált kulcsot sem, tehát a
 * tükör hiányzó (csendben `false`-ra eső) válasza épp egybeesett a szerver
 * saját `false`-ával. Az `ASSET_IMPORT_AGENT` (`service.view`+
 * `service.manage`) ezt a véletlen egybeesést törte meg: a szerver `true`-t
 * mond, a tükör -- mert a szerepet nem is ismeri -- `false`-ot. Ez NEM a
 * tükör hibája, hanem azé, hogy ezt a párost egyáltalán összevetettük.
 */
/**
 * KÉT ÚT, UGYANAZ A VÁRT ÉRTÉK (2026-10-06, felhasználónkénti jogok): a telefon
 * a szerver által küldött jog-listából számol (`list`), és csak régebbi szerver
 * ellen a saját szerep-táblájából (`table`). Ha a lista a szerep sablonja, a
 * két útnak ugyanazt kell mondania, és mindkettőnek a szervert.
 */
function comparisons(mirror: Mirror, path: "table" | "list" = "table") {
  const rows: Array<{
    role: string;
    key: string;
    client: boolean;
    server: boolean;
    permission: string;
  }> = [];

  for (const role of HUMAN_ROLES) {
    const capabilities = {
      ...mirror.getWebshopCapabilities(subjectFor(role as UserRole, path)),
      ...mirror.getServiceCapabilities(subjectFor(role as UserRole, path)),
      ...mirror.getBillingCapabilities(subjectFor(role as UserRole, path)),
      ...mirror.getSourcingCapabilities(subjectFor(role as UserRole, path)),
    };
    for (const [key, client] of Object.entries(capabilities)) {
      const permission = SERVER_PAIR[key];
      // A nem nevesített kulcs nem ennek a fájlnak a dolga: a szomszédos spec
      // az, ami pirosra vált tőle. Itt kihagyni helyes, elhallgatni nem az --
      // ezért az alábbi darabszám-őrző.
      if (permission === null || permission === undefined) continue;
      rows.push({
        role,
        key,
        client,
        server: (
          ROLE_PERMISSIONS[role as UserRole] as readonly string[]
        ).includes(permission),
        permission,
      });
    }
  }
  return rows;
}

describe("a mobil tükör ÉRTÉKEI", () => {
  it("minden szerepre ugyanazt mondja, mint a szerver", async () => {
    const rows = comparisons(await loadMirror());

    // ÜRES SÖPRÉS NE LÁTSZÓDJON ZÖLDNEK. Hét szerep és tizenkét jog-hordozó
    // kulcs nyolcvannégy párt ad; ha ennél sokkal kevesebb jön ki, a betöltés
    // vagy a megfeleltetés romlott el, nem a tükör lett hibátlan.
    assert.ok(
      rows.length >= 60,
      `Csak ${rows.length} párt tudtam összevetni. Ez a mérés hibája, nem a tüköré.`,
    );

    const divergent = rows
      .filter((row) => row.client !== row.server)
      .map(
        (row) =>
          `${row.role}.${row.key}: a telefon ${row.client}, a szerver ${row.server} (${row.permission})`,
      );

    assert.deepEqual(
      divergent,
      [],
      "A telefon mást állít a felhasználó jogairól, mint a szerver. A `true` " +
        "oldalon egy csempe jelenik meg, amit minden hívás elutasít; a `false` " +
        "oldalon némán eltűnik valami, amit használhatna: " +
        divergent.join("; "),
    );
  });

  /**
   * A FALSZIFIKÁCIÓ. A fenti állítás akkor is zöld lenne, ha az összevetés
   * semmit nem tudna megtalálni. Ez a sor egy szándékosan hazudó tükröt ad
   * neki, és megköveteli, hogy pontosan egy eltérést jelentsen.
   */
  it("a szerver-küldte listából is ugyanazt mondja, minden szerepre", async () => {
    const rows = comparisons(await loadMirror(), "list");
    assert.ok(rows.length >= 60, `Csak ${rows.length} pár.`);
    assert.deepEqual(
      rows
        .filter((row) => row.client !== row.server)
        .map((row) => `${row.role}.${row.key}`),
      [],
    );
  });

  /**
   * A KÉT ÚT A TELJES OBJEKTUMRA EGYEZIK, a szerver-pár nélküli kulcsokra is
   * (`workspace`). A fenti összevetés ezeket kihagyja, mert nincs szerver-jog,
   * amihez mérje; itt a régi szerep-tábla a mérce, ami a sablonnal egyenlő
   * listára ugyanazt kell adja. MI PIROSÍT: a munkaterület-szabály eltérése
   * (pl. ha a partner-lista egymagában megnyitná a webshopot).
   */
  it("a lista és a szerep-tábla minden kulcsra ugyanazt adja", async () => {
    const mirror = await loadMirror();
    for (const role of HUMAN_ROLES as readonly UserRole[]) {
      const list = subjectFor(role, "list");
      assert.deepEqual(
        mirror.getWebshopCapabilities(list),
        mirror.getWebshopCapabilities({ role }),
        `${role} webshop`,
      );
      assert.deepEqual(
        mirror.getServiceCapabilities(list),
        mirror.getServiceCapabilities({ role }),
        `${role} szerviz`,
      );
      assert.deepEqual(
        mirror.getBillingCapabilities(list),
        mirror.getBillingCapabilities({ role }),
        `${role} számlák`,
      );
      assert.deepEqual(
        mirror.getSourcingCapabilities(list),
        mirror.getSourcingCapabilities({ role }),
        `${role} vevői megkeresések`,
      );
    }
  });

  /**
   * A LISTA DÖNT, NEM A SZEREP: egy OWNER, akitől egyénileg elvették a
   * szervizt, a telefonon sem kap szerviz-csempét. MI PIROSÍT: ha a telefon
   * a lista mellett is a szerep táblájából számolna.
   */
  it("a személy szűkített listája a szerep fölött dönt", async () => {
    const mirror = await loadMirror();
    const permissions = ROLE_PERMISSIONS.OWNER.filter(
      (permission) =>
        permission !== PERMISSIONS.SERVICE_VIEW &&
        permission !== PERMISSIONS.SERVICE_MANAGE &&
        permission !== PERMISSIONS.ORDERS_MANAGE,
    );
    const service = mirror.getServiceCapabilities({
      role: "OWNER",
      permissions,
    });
    const webshop = mirror.getWebshopCapabilities({
      role: "OWNER",
      permissions,
    });
    assert.equal(service.workspace, false);
    assert.equal(service.serviceJobsView, false);
    assert.equal(webshop.ordersView, true);
    assert.equal(webshop.ordersManage, false);
  });

  it("észreveszi, ha a tükör többet állít a szervernél", async () => {
    const mirror = await loadMirror();
    const lying: Mirror = {
      getServiceCapabilities: (subject) =>
        mirror.getServiceCapabilities(subject),
      getBillingCapabilities: (subject) =>
        mirror.getBillingCapabilities(subject),
      getSourcingCapabilities: (subject) =>
        mirror.getSourcingCapabilities(subject),
      getWebshopCapabilities: (subject) => ({
        ...mirror.getWebshopCapabilities(subject),
        // A SALES szerepnek a szerver nem ad purchasing.view jogot.
        ...(subject.role === "SALES" ? { purchasingView: true } : {}),
      }),
    };

    const divergent = comparisons(lying).filter(
      (row) => row.client !== row.server,
    );

    assert.equal(divergent.length, 1);
    assert.equal(divergent[0]?.role, "SALES");
    assert.equal(divergent[0]?.key, "purchasingView");
  });
});

/**
 * A HALO A KOZOS FORRAS BEVEZETESEHEZ: A FORRAS UGYANAZT A HET CSEMPET ADJA,
 * MINT A TELEFON MAI TABLAI. Hat csempe a kepesseg-tablakbol jon, a hetedik
 * (NAV) a kepernyo sajat szerep-listajabol -- ezert all ket allitasban.
 *
 * A `@acropora/types` NAVIGATION_ENTRIES 2026-09-02 ota egy helyen irja le,
 * mit lat egy szerep. A telefon MEG NEM olvassa: a sajat tablaibol dolgozik. Ez
 * az allitas a ket oldalt veti ossze, es addig all itt, amig a telefon at nem
 * all -- akkor a targya megszunik, mert nem lesz ket oldal.
 *
 * MIERT ITT: ugyanabbol az okbol, amiert a fajl tobbi allitasa. Csak innen
 * latszik mind a ketto -- a szerver forrasa importtal, a telefon tukre pedig
 * betoltve. Es a betoltot NEM irom ujra: a `loadMirror` mar itt all, es egy
 * masodik, kicsit maskepp irt betolto elobb-utobb massal jonne ki.
 *
 * A KEPZES a csempek `code` ertekei es a forras azonositoi kozott KEZZEL irt,
 * mert nem gepies -- ugyanaz az indok, mint a SERVER_PAIR tablanal fentebb.
 */
const TILE_ENTRY: Record<string, string> = {
  assetsView: "service-assets",
  worksheetsView: "worksheets",
  ordersView: "webshop-orders",
  purchasingView: "purchasing",
  productsView: "products",
  partnersView: "partners",
  billingView: "billing",
  sourcingView: "sourcing-requests",
};

/**
 * A NAV-CSEMPE SZEREPLISTA-TUKRE MEGSZUNT, ES EZERT NINCS RA ALLITAS.
 *
 * 2026-09-02-ig itt allt egy allitas, ami a telefon `NAV_TILE_ROLES`
 * felsorolasat vetette ossze a kozos forras szerep-listas agaval. Az ADR-012
 * negyedik lepeseben a telefon oldali felsorolas TOROLVE lett: a csempek
 * kizarolag a kiadott menubol jonnek, tehat nincs ket lista, ami elcsuszhatna.
 *
 * NEM POTOLTUK MASSAL, es ez nem hezag: egy tukor-allitasnak KET oldal kell. A
 * szabaly maga a `packages/types/src/navigation.ts` fajlban all, kotelezo
 * `retiredBy` mezovel, es azt a sajat csomagja tesztje orzi.
 *
 * AMI VISZONT MEGMARADT ES ITT ALL: a csempe-kepzes ket iranyu ellenorzese
 * (lentebb) -- az a ket oldal ma is letezik.
 */

describe("a mobil csempek es a kozos menu-forras", () => {
  it("ugyanazt a hat kepesseg-alapu csempet adjak minden szerepre", async () => {
    const mirror = await loadMirror();
    const eltero: string[] = [];
    let osszevetes = 0;

    // CSAK EMBERI SZEREPEKRE, ugyanazert, mint a `comparisons()`-ban fent:
    // egy gepi szerepnek nincs "mobil" navigacioja, tehat a hozza tartozo
    // csempe-osszevetes nem hianyt mer, hanem egy nem letezo fogalmat kerdez.
    for (const role of HUMAN_ROLES as readonly UserRole[]) {
      const forras = new Set(navigationIdsFor({ role: role }, "mobile"));
      const webshop = mirror.getWebshopCapabilities({ role });
      const service = mirror.getServiceCapabilities({ role });
      const billing = mirror.getBillingCapabilities({ role });
      const sourcing = mirror.getSourcingCapabilities({ role });
      const telefon: Record<string, boolean> = {
        ...webshop,
        ...service,
        ...billing,
        ...sourcing,
      };

      for (const [key, entryId] of Object.entries(TILE_ENTRY)) {
        osszevetes += 1;
        const aTelefonon = telefon[key] === true;
        const aForrasban = forras.has(entryId);
        if (aTelefonon !== aForrasban)
          eltero.push(
            `${role}.${key}: a telefon ${aTelefonon}, a forras ${aForrasban} (${entryId})`,
          );
      }
    }

    // KONTROLL: hat kulcs es het szerep negyvenket part ad. Egy elromlott
    // betoltes vagy egy ures kepzes nulla osszevetest adna, ami zold.
    assert.ok(
      osszevetes >= 40,
      `Csak ${osszevetes} párt tudtam összevetni. Ez a mérés hibája, nem a forrásé.`,
    );
    assert.deepEqual(
      eltero,
      [],
      "A közös forrás mást mond a telefon csempéiről, mint a telefon mai " +
        "táblái. A bevezetés ígérete az, hogy semmi nem változik: " +
        eltero.join("; "),
    );
  });
});

/**
 * A TELEFON CSEMPE-KEPZESE CSAK LETEZO MENUTETELEKRE MUTATHAT.
 *
 * A (3) lepes ota a kezdokepernyo csempeit a SZERVER altal kiadott menu donti
 * el, a `TILE_ENTRY` kepzesen keresztul (`apps/mobile/src/app/index.tsx`). A
 * kepzes kezzel irt, mert nem gepies -- es epp ezert tud elcsuszni.
 *
 * MI TORTENNE NELKULE: egy elgepelt vagy atnevezett azonosito SOHA nem lenne
 * benne a kiadott listaban, tehat az a csempe MINDENKINEK eltunne. Nem hibazna
 * semmi: a telefon egy tetelt keres, nem talalja, es kihagyja -- pontosan ugy,
 * ahogy egy ismeretlen tetelnel HELYES viselkedni. A ket eset a kliens oldalan
 * megkulonboztethetetlen, ezert kell ITT merni, ahol mind a ketto latszik.
 *
 * MIERT SZOVEGBOL: a mobil csomag nem huzhato be ide (sajat lockfile, a
 * pnpm-workspace kizarja), tehat importalni nem lehet. A szomszed allitasok
 * ugyanezt teszik a szerep-unioval es a kepesseg-tablakkal.
 */
const TILE_MAP = "../mobile/src/lib/auth/tile-visibility.ts";

test("every tile the phone maps names an entry the source actually has", () => {
  const source = readFileSync(TILE_MAP, "utf8");
  const match = /const TILE_ENTRY = \{([\s\S]*?)\} as const;/.exec(source);
  assert.ok(match, "Nem találtam a telefon TILE_ENTRY képzését.");

  const parok = [...match![1]!.matchAll(/(\w+):\s*"([^"]+)"/g)].map((hit) => ({
    csempe: hit[1]!,
    tetel: hit[2]!,
  }));

  // KONTROLL A KERESESRE, NEM DARABSZAM-ALLITAS. Ha a par-minta osszemegy, ez a
  // sor all meg elsonek, es MEGNEVEZI az okot: a kereses romlott el, nem a
  // kepernyo.
  //
  // MERVE, a par-mintat szandekosan elrontva: e korlat nelkul a teszt
  // ATTOL LESZ piros, hogy a lenti MASODIK allitas het tetelt sorol fel, aminek
  // "nincs csempeje". Igaz allitas, hamis diagnozis -- a csempek megvannak, csak
  // a kereses nem latja oket. A korlat tehat nem a pirosat adja hozza, hanem a
  // HELYES OKOT.
  //
  // A SZAM CSAK ITT ALL, AZ ALLITASBAN, SZANDEKOSAN. Kommentbe irva egy nyolcadik
  // csempe felvetele utan csendben hazudna, mert a futas zold maradna.
  assert.ok(
    parok.length >= 7,
    `Csak ${parok.length} csempe-képzést találtam. Ez a keresés hibája, nem a képernyőé.`,
  );

  const ismertek = new Set(NAVIGATION_ENTRIES.map((entry) => entry.id));
  const ismeretlenek = parok
    .filter((par) => !ismertek.has(par.tetel))
    .map((par) => `${par.csempe} -> ${par.tetel}`);

  assert.deepEqual(
    ismeretlenek,
    [],
    "Ezek a csempék olyan menütételre mutatnak, ami a közös forrásban nem " +
      "létezik, tehát SOHA nem jelennének meg -- és a telefonon ez pontosan " +
      "úgy néz ki, mint egy szabályos kihagyás: " +
      ismeretlenek.join(", "),
  );

  // ES A MASIK IRANY: minden MOBIL feluletu tetelnek legyen csempeje. Enelkul a
  // szerver kiadna valamit, amit a telefon sosem rajzol ki -- az a szakadas
  // masik fele, es ugyanolyan nema.
  const kepzettek = new Set(parok.map((par) => par.tetel));
  const kirajzolatlanok = NAVIGATION_ENTRIES.filter(
    (entry) => entry.surfaces.includes("mobile") && !kepzettek.has(entry.id),
  ).map((entry) => entry.id);

  assert.deepEqual(
    kirajzolatlanok,
    [],
    "A közös forrás ezeket mobil tételként adja ki, de a telefonnak nincs rájuk " +
      "csempéje: " +
      kirajzolatlanok.join(", "),
  );
});

/**
 * A SCREEN-BACKED TILE'S ENTRY MUST BE SERVED TO THE PHONE (acrobot 56224, the Karbantartás tile).
 *
 * A tile that opens a screen names a menu entry (`TILE_ENTRY`), and the server serves the phone only the entries with the `mobile` surface. An entry left on `["web"]` makes
 * the tile vanish for EVERYONE, with no error anywhere: the phone looks the entry up, does not find it, and skips it, exactly like a legitimate omission. The two directions
 * above do not see it (the entry exists, and the tile exists). Tiles with no screen (`route: null`: Beszerzés, Termékek, NAV) are never drawn, so their entries may stay web-only.
 */
test("every tile that opens a screen names an entry with the mobile surface", () => {
  const modulok = readFileSync("../mobile/src/lib/home/modules.ts", "utf8");
  const tabla = /export const HOME_MODULES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(
    modulok,
  );
  assert.ok(tabla, "Nem találtam a HOME_MODULES táblát.");
  const kepernyosek = [
    ...tabla![1]!.matchAll(/\n  (\w+): \{[\s\S]*?route: ("[^"]*"|null),/g),
  ]
    .filter((hit) => hit[2] !== "null")
    .map((hit) => hit[1]!);
  // A KERESÉS KONTROLLJA: ha a minta elromlik, ez az állítás áll meg elsőnek, és a keresést nevezi meg.
  assert.ok(
    kepernyosek.length >= 9,
    `Csak ${kepernyosek.length} képernyős csempét találtam. Ez a keresés hibája.`,
  );

  const source = readFileSync(TILE_MAP, "utf8");
  const match = /const TILE_ENTRY = \{([\s\S]*?)\} as const;/.exec(source);
  assert.ok(match, "Nem találtam a telefon TILE_ENTRY képzését.");
  const tetelOf = new Map(
    [...match![1]!.matchAll(/(\w+):\s*"([^"]+)"/g)].map((hit) => [
      hit[1]!,
      hit[2]!,
    ]),
  );
  const webOnly = kepernyosek
    .map((kod) => ({ kod, tetel: tetelOf.get(kod) }))
    .filter(
      ({ tetel }) =>
        !NAVIGATION_ENTRIES.some(
          (entry) => entry.id === tetel && entry.surfaces.includes("mobile"),
        ),
    )
    .map(({ kod, tetel }) => `${kod} -> ${tetel}`);
  assert.deepEqual(
    webOnly,
    [],
    "Ezek a csempék képernyőre vezetnek, de a menütételük nem mobil felületű, tehát a szerver nem adja ki a telefonnak, és a csempe mindenkinek eltűnik: " +
      webOnly.join(", "),
  );
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * A MOBIL VÁLASZ-TÍPUSAI EGYEZZENEK A KÖZÖS CSOMAG TÍPUSAIVAL.
 *
 * === A MÉRT HIBA, 2026-09-16 ===
 *
 * A hibajegy adatlapja a telefonon MEG SEM NYÍLT volna: a képernyő
 * `detail.worksheets`-et olvasott, a szerver válaszában viszont olyan kulcs
 * NINCS -- a munkalapok a `timeline` bejegyzésein át jönnek. `undefined.length`,
 * vagyis kivétel, nem hiányos lista.
 *
 * A két link-típus mezőnevei szintén eltértek: a munkalapé HÁROMBÓL HÁROM,
 * az eszközé egy (`name` a `assetName` helyett).
 *
 * === ÉS AMIÉRT A TYPECHECK ZÖLD VOLT ===
 *
 * Az Expo app nem húzhatja be a munkatér csomagjait, tehát a válasz típusait
 * MÁSOLJA. A másolat ÖNMAGÁVAL konzisztens: a fordító azt ellenőrzi, hogy a
 * képernyő a saját deklarációmat helyesen olvassa -- azt nem, hogy a
 * deklarációm igaz-e a szerverre. Ezt egy typecheck SZERKEZETILEG nem láthatja.
 *
 * A képességeknél már van ilyen összevetés (`mobile-capability-mirror.spec.ts`),
 * a VÁLASZ-MEZŐKRE nem volt. Ez a fájl az.
 *
 * === A HATÁRA, KIMONDVA ===
 *
 * A MEZŐNEVEKET veti össze, nem a típusokat: egy `string` kontra `number`
 * eltérés átcsúszik rajta. Ez PADLÓ, nem garancia -- de a mai három csúszásból
 * hármat megfogott volna, mert mind a három NÉV volt.
 */
const KOZOS = "../../packages/types/src/service-job-management.ts";
const MOBIL = "../mobile/src/lib/service-jobs/types.ts";
/*
  A MASODIK PAR: AZ ESZKOZ-TUKOR. Kulon fajlpar, mert a ket valasz ket kulon
  modulban all -- egy kozos utvonal azt allitana, hogy egyszerre valtoznak.
*/
const KOZOS_ESZKOZ = "../../packages/types/src/asset-management.ts";
const MOBIL_ESZKOZ = "../mobile/src/lib/api/assets.ts";
/*
  A HARMADIK PAR: AZ UZENETEK (2026-10-05, a 2. fazis). A mobil masolat fejlece
  eddig is ezt a fajlt nevezte meg orzonek, de par nem allt itt: a csatolmany,
  a valasz es a reakcio mezoi ezert most kerulnek ala.
*/
const KOZOS_UZENET = "../../packages/types/src/messages.ts";
const MOBIL_UZENET = "../mobile/src/lib/messages/types.ts";

function forras(ut: string): string {
  const s = readFileSync(ut, "utf8");
  // POZITIV KONTROLL A BEOLVASASRA: rossz útvonalnál a lenti állítások két
  // ÜRES halmazt vetnének össze -- zölden.
  assert.ok(s.length > 1000, `${ut}: üres vagy gyanúsan rövid`);
  return s;
}

/** Egy `interface` mezőneveinek halmaza, ahogy a fájlban áll. */
function mezok(s: string, nev: string): Set<string> {
  const start = s.indexOf(`export interface ${nev} `);
  assert.notEqual(start, -1, `nem találtam: ${nev}`);
  const veg = s.indexOf("\n}", start);
  assert.notEqual(veg, -1, `nem találtam a végét: ${nev}`);
  const torzs = s.slice(start, veg);
  return new Set(
    [...torzs.matchAll(/^\s{2}([A-Za-z_][\w]*)\??\s*:/gm)].map((m) => m[1]!),
  );
}

describe("a mobil válasz-típusai a közös csomaghoz mérve", () => {
  it("POZITÍV KONTROLL: a kiolvasás nem üres halmazt ad", () => {
    const mezoink = mezok(forras(KOZOS), "ServiceJobWorksheetLink");
    assert.ok(
      mezoink.size >= 4,
      `gyanúsan kevés mezőt olvastam ki: ${[...mezoink].join(", ")}`,
    );
  });

  for (const nev of ["ServiceJobWorksheetLink", "ServiceJobAssetLink"]) {
    it(`a(z) ${nev} mezőnevei egyeznek`, () => {
      assert.deepEqual(
        [...mezok(forras(MOBIL), nev)].sort(),
        [...mezok(forras(KOZOS), nev)].sort(),
        `a mobil másolata eltér a szervertől: a képernyőn "undefined" jelenne meg, vagy a lap el sem indulna`,
      );
    });
  }

  /**
   * A CSATOLMÁNY-ÖSSZEFOGLALÓ IS RÉSZHALMAZ, ÉS 2026-09-17-IG SEHOL NEM VOLT MÉRVE.
   *
   * A telefon másolata SZŰKEBB (a szerver `type` és `sha256` mezőt is küld),
   * tehát itt sem egyezést mérünk, hanem azt, hogy minden mezője LÉTEZIK a
   * közösben.
   *
   * EZ A FELSOROLÁS 2026-09-18-IG HÁROM ELEMŰ VOLT, és a harmadik a `caption`.
   * Az íráskor igaz volt; azóta a telefon TÜKRÖZI, tehát a mondat kettőre
   * szűkült. Nem stílus: úgy, ahogy állt, azt tanította a következő olvasónak,
   * hogy a `caption` SZÁNDÉKOSAN marad ki -- vagyis épp az ellenkezőjét annak,
   * ami történt. Egy komment, ami egy azóta betöltött hiányt ír le, rosszabb a
   * semminél: egy már bezárt lyukat őriz.
   *
   * MIÉRT KELL, HA A SZŰKÍTÉS SZÁNDÉKOS: mert a másik irány NEM szándékos. A
   * `caption` hónapokig hiányozhatott volna úgy, hogy a fordító zöld -- az
   * irodában írt felirat a telefonon egyszerűen nincs sehol. A hiány nem
   * hibázik; ez az állítás azt fogja meg, ha a telefon olyat OLVAS, amit a
   * szerver nem küld.
   */
  it("a mobil ServiceJobDocumentSummary minden mezője létezik a közösben", () => {
    const kozosMezok = mezok(forras(KOZOS), "ServiceJobDocumentSummary");
    const mobilMezok = mezok(forras(MOBIL), "ServiceJobDocumentSummary");
    // POZITIV KONTROLL: ket ures halmaz osszevetese zolden allna.
    assert.ok(
      mobilMezok.size >= 4 && kozosMezok.size >= 5,
      `gyanúsan kevés mező: mobil ${mobilMezok.size}, közös ${kozosMezok.size}`,
    );
    const idegen = [...mobilMezok].filter((mezo) => !kozosMezok.has(mezo));
    assert.deepEqual(
      idegen,
      [],
      `a telefon olyan csatolmány-mezőt olvas, ami a válaszban nincs: ${idegen.join(", ")}`,
    );
  });

  /**
   * AZ ESZKÖZ-TÜKÖR: UGYANEZ A MÉRÉS A MÁSIK PÁRON.
   *
   * === MIÉRT KERÜLT IDE, ÉS MIT FOG MEG ===
   *
   * A `caption` 2026-09-18-ig hiányzott a mobil `AssetDocumentSummary`-ből,
   * miközben a szerver küldte és a webes lap használta. Minden kapu zöld volt:
   * a fordító a másolat és a képernyő viszonyát nézi, nem a másolat és a
   * szerver viszonyát, és EZ a fájl addig egyetlen fájlpárra szólt (a
   * hibajegyére). A hiány tehát nem átcsúszott egy őrzőn -- NEM VOLT ŐRZŐ.
   *
   * === ÉS AMIÉRT A DOKUMENTUM-ÖSSZEFOGLALÓNÁL TELJES EGYEZÉST MÉRÜNK ===
   *
   * A szomszéd, hibajegy-oldali állítás RÉSZHALMAZT mér, mert ott a telefon
   * másolata szándékosan szűkebb. Az eszköz-oldalon ma NEM az: mérve
   * 2026-09-18-án, mind a kilenc mező mindkét oldalon áll, nulla eltéréssel
   * MINDKÉT IRÁNYBAN.
   *
   * A teljes egyezés ezért nem szigorítás, hanem a MAI állapot rögzítése -- és
   * ez az egyetlen alak, ami a MOST JAVÍTOTT hibát meg is fogná: egy új
   * szerver-mező, amit senki nem tükröz, részhalmaz-méréssel CSENDBEN átmegy.
   * Ha egyszer valaki szándékosan szűkíteni akarja a telefon másolatát, az
   * DÖNTÉS, és ez az állítás kikényszeríti, hogy ki is mondja.
   */
  it("a mobil AssetDocumentSummary mezői PONTOSAN egyeznek a közössel", () => {
    const kozosMezok = mezok(forras(KOZOS_ESZKOZ), "AssetDocumentSummary");
    const mobilMezok = mezok(forras(MOBIL_ESZKOZ), "AssetDocumentSummary");
    // POZITIV KONTROLL: ket ures halmaz osszevetese zolden allna.
    assert.ok(
      kozosMezok.size >= 8,
      `gyanúsan kevés mező a közösben: ${kozosMezok.size}`,
    );
    assert.deepEqual(
      [...mobilMezok].sort(),
      [...kozosMezok].sort(),
      "az eszköz-csatolmány tükre eltér a szervertől: vagy a telefon olvas nem létező mezőt, vagy a szerver küld olyat, amit a telefon nem tükröz",
    );
  });

  /**
   * AZ ESZKÖZ ADATLAPJA VISZONT SZŰKEBB, ÉS AZ SZÁNDÉK.
   *
   * Mérve 2026-09-18: a telefon a teljes láncból (`AssetDetail` +
   * `AssetListItem` + `AssetHierarchyItem`) KETTŐT nem tükröz, az
   * `archivedAt`-ot és a `purchasedAt`-ot. Ezért itt RÉSZHALMAZT mérünk, mint a
   * hibajegynél.
   *
   * A LÁNCOT EGYBEN KELL VENNI, ÉS EZ NEM RÉSZLET: a `labelCode` a
   * `AssetListItem`-en áll, a `AssetDetail` csak örökli. Az első mérésem CSAK a
   * saját törzseket nézte, és ettől a `labelCode` "idegen mezőnek" látszott --
   * egy hamis piros, ami az első futáson kikapcsolta volna ezt az őrzőt.
   */
  it("a mobil AssetDetail minden mezője létezik a közösben", () => {
    const lanc = ["AssetDetail", "AssetListItem", "AssetHierarchyItem"];
    const kozosMezok = new Set(
      lanc.flatMap((nev) => [...mezok(forras(KOZOS_ESZKOZ), nev)]),
    );
    const mobilMezok = new Set(
      lanc.flatMap((nev) => [...mezok(forras(MOBIL_ESZKOZ), nev)]),
    );
    assert.ok(
      kozosMezok.size >= 20,
      `gyanúsan kevés mező a közösben: ${kozosMezok.size}`,
    );
    const idegen = [...mobilMezok].filter((mezo) => !kozosMezok.has(mezo));
    assert.deepEqual(
      idegen,
      [],
      `a telefon olyan eszköz-mezőt olvas, ami a válaszban nincs: ${idegen.join(", ")}`,
    );
  });

  /**
   * A LEGSÚLYOSABB ESET: EGY MEZŐ, AMI A VÁLASZBAN NINCS.
   *
   * A mobil `ServiceJobDetail` SZŰKEBB, mint a közösé (csak azt sorolja, amit a
   * telefon használ), ezért itt nem az EGYEZÉST mérjük, hanem azt, hogy minden
   * mezője LÉTEZIK a közösben. A `worksheets` pontosan ezen bukott volna el.
   */
  it("a mobil ServiceJobDetail minden mezője létezik a közösben", () => {
    const kozos = forras(KOZOS);
    const kozosMezok = new Set([
      ...mezok(kozos, "ServiceJobDetail"),
      ...mezok(kozos, "ServiceJobListItem"),
    ]);
    const idegen = [...mezok(forras(MOBIL), "ServiceJobDetail")].filter(
      (mezo) => !kozosMezok.has(mezo),
    );
    assert.deepEqual(
      idegen,
      [],
      `a telefon olyan mezőt olvas, ami a válaszban nincs: ${idegen.join(", ")}`,
    );
  });
});

/**
 * ANYAGIGÉNY V2 ON THE PHONE (2026-10-02): the same check on the V2 copies.
 *
 * The phone's `MaterialRequestSummary` is written flat, while the shared one
 * extends `MaterialRequestDetail`; it is compared with the union of the two.
 * Full equality, both ways: the copies were written from the shared file on
 * the day, so a new server field that nobody mirrors turns this red.
 */
const KOZOS_ANYAGIGENY =
  "../../packages/types/src/material-request-management.ts";
const MOBIL_ANYAGIGENY = "../mobile/src/lib/material-requests/types.ts";

describe("az anyagigény V2 mobil típusai a közös csomaghoz mérve", () => {
  const kozos = () => forras(KOZOS_ANYAGIGENY);
  const mobil = () => forras(MOBIL_ANYAGIGENY);
  const egyezzen = (mobilNev: string, kozosMezok: Set<string>) => {
    const mobilMezok = mezok(mobil(), mobilNev);
    // POZITIV KONTROLL: ket ures halmaz osszevetese zolden allna.
    assert.ok(mobilMezok.size >= 2, `gyanúsan kevés mező: ${mobilNev}`);
    assert.deepEqual(
      [...mobilMezok].sort(),
      [...kozosMezok].sort(),
      `a telefon ${mobilNev} másolata eltér a szervertől`,
    );
  };

  it("a tétel (MaterialRequestV2Item ↔ MaterialRequestItem)", () =>
    egyezzen("MaterialRequestV2Item", mezok(kozos(), "MaterialRequestItem")));

  it("a lista sora (a közösben a Detail és a Summary együtt)", () =>
    egyezzen(
      "MaterialRequestSummary",
      new Set([
        ...mezok(kozos(), "MaterialRequestDetail"),
        ...mezok(kozos(), "MaterialRequestSummary"),
      ]),
    ));

  for (const nev of [
    "MaterialRequestFullDetail",
    "MaterialRequestPage",
    "MaterialRequestStatusCounts",
    "MaterialRequestEventEntry",
    "MaterialRequestCommentEntry",
    "MaterialRequestActions",
    "MaterialRequestHandlerOption",
  ])
    it(`a(z) ${nev} mezőnevei egyeznek`, () =>
      egyezzen(nev, mezok(kozos(), nev)));
});

describe("az üzenetek mobil típusai a közös csomaghoz mérve", () => {
  /**
   * AZ ÜZENETEK TÜKRE: TELJES EGYEZÉS, mert a telefon ma minden mezőt tükröz
   * (mérve 2026-10-05). Egy új szerver-mező, amit senki nem tükröz, így nem
   * csúszhat át csendben; egy szándékos szűkítést ki kell mondani.
   */
  for (const nev of [
    "MessageItem",
    "MessageAttachmentItem",
    "MessageReactionSummary",
    "MessageReplyPreview",
    "ConversationPerson",
  ]) {
    it(`az üzenetek ${nev} mezői PONTOSAN egyeznek a közössel`, () => {
      const kozosMezok = mezok(forras(KOZOS_UZENET), nev);
      // POZITIV KONTROLL: ket ures halmaz osszevetese zolden allna.
      assert.ok(kozosMezok.size >= 3, `gyanúsan kevés mező: ${nev}`);
      assert.deepEqual(
        [...mezok(forras(MOBIL_UZENET), nev)].sort(),
        [...kozosMezok].sort(),
        `a telefon ${nev} másolata eltér a szervertől`,
      );
    });
  }
});

/*
  THE MENU NUMBERS' MIRROR (card 4a6813db). The shared type is a `Record` over
  the counter ids, not an interface, so its "fields" are the ids: the phone's
  union must name exactly the shared ones. A new counter the phone does not
  know would never show a badge, and nothing else would turn red.
*/
const MOBIL_SZAMLALO = "../mobile/src/lib/navigation/counters.ts";

describe("a menü-számlálók mobil típusa a közös csomaghoz mérve", () => {
  it("a telefon pontosan a közös számláló-azonosítókat ismeri", async () => {
    const { NAVIGATION_COUNTER_IDS } = await import("@acropora/types");
    const forras = readFileSync(MOBIL_SZAMLALO, "utf8");
    const unio = /export type NavigationCounterId =([^;]+);/.exec(forras)?.[1];
    assert.ok(unio, "a NavigationCounterId típus nem olvasható ki");
    const mobil = [...unio.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual([...mobil].sort(), [...NAVIGATION_COUNTER_IDS].sort());
  });
});

/*
  THE INVOICES' MIRROR (card 050e138b, 2026-11-03): the phone's billing types are a SUBSET of the shared ones, on purpose
  (a read-only list and detail need a handful of fields of a large detail). So the check is one way: every field the
  phone reads must exist in the shared type. A field misspelt or renamed on the server would be `undefined` on the
  screen, and nothing else would say so (the failure this spec was written for, 2026-09-16). An `extends` is folded in.
*/
const KOZOS_SZAMLA_OLVASO = "../../packages/types/src/billing-document-read.ts";
const KOZOS_SZAMLA_VAZLAT =
  "../../packages/types/src/billing-document-draft.ts";
const KOZOS_SZAMLA_OSSZEG =
  "../../packages/types/src/billing-document-amounts.ts";
const KOZOS_SZAMLA_BEJOVO = "../../packages/types/src/billing-incoming.ts";
const MOBIL_SZAMLA = "../mobile/src/lib/billing/types.ts";

describe("a számlák mobil típusai a közös csomag részhalmazai", () => {
  const kozos = (fajl: string, ...nevek: string[]) =>
    new Set(nevek.flatMap((nev) => [...mezok(forras(fajl), nev)]));
  const parok: [string, () => Set<string>][] = [
    [
      "OutgoingDocumentListItem",
      () => kozos(KOZOS_SZAMLA_OLVASO, "BillingDocumentListItem"),
    ],
    [
      "OutgoingDocumentListResponse",
      () => kozos(KOZOS_SZAMLA_OLVASO, "BillingDocumentListResponse"),
    ],
    [
      "OwnDocumentDetail",
      () => kozos(KOZOS_SZAMLA_VAZLAT, "BillingDocumentDetail"),
    ],
    [
      "OwnDocumentLine",
      () =>
        new Set([
          ...kozos(KOZOS_SZAMLA_VAZLAT, "BillingDocumentLine"),
          ...kozos(KOZOS_SZAMLA_OSSZEG, "BillingAmounts"),
        ]),
    ],
    [
      "OwnDocumentCustomer",
      () => kozos(KOZOS_SZAMLA_VAZLAT, "BillingDocumentCustomer"),
    ],
    [
      "ExternalDocumentDetail",
      () => kozos(KOZOS_SZAMLA_OLVASO, "BillingExternalDocumentDetail"),
    ],
    [
      "ExternalDocumentLine",
      () => kozos(KOZOS_SZAMLA_OLVASO, "BillingExternalDocumentLine"),
    ],
    [
      "IncomingDocumentListItem",
      () => kozos(KOZOS_SZAMLA_BEJOVO, "IncomingDocumentListItem"),
    ],
    [
      "IncomingDocumentListResponse",
      () => kozos(KOZOS_SZAMLA_BEJOVO, "IncomingDocumentListResponse"),
    ],
    [
      "IncomingDocumentDetail",
      () =>
        kozos(
          KOZOS_SZAMLA_BEJOVO,
          "IncomingDocumentDetail",
          "IncomingDocumentListItem",
        ),
    ],
    [
      "IncomingDocumentLine",
      () => kozos(KOZOS_SZAMLA_BEJOVO, "IncomingDocumentLine"),
    ],
  ];

  for (const [mobilNev, kozosMezok] of parok)
    it(`a telefon ${mobilNev} minden mezője létezik a szerver típusában`, () => {
      const mobilMezok = mezok(forras(MOBIL_SZAMLA), mobilNev);
      // POZITIV KONTROLL: egy üres halmaz minden részhalmaz-állítást zölden adna.
      assert.ok(mobilMezok.size >= 2, `gyanúsan kevés mező: ${mobilNev}`);
      const kozosHalmaz = kozosMezok();
      assert.ok(
        kozosHalmaz.size >= 2,
        `gyanúsan kevés közös mező: ${mobilNev}`,
      );
      assert.deepEqual(
        [...mobilMezok].filter((mezo) => !kozosHalmaz.has(mezo)),
        [],
        `a telefon ${mobilNev} olyan mezőt olvas, ami a szerveren nincs`,
      );
    });
});

/*
  VEVŐI MEGKERESÉSEK (task beszerzes-s3, 2026-12-15): the phone copies the answers WHOLE (list, detail, log), so here the
  field names must be EQUAL, both ways: a field the server added and the phone does not copy is as much a drift as one
  the phone reads and the server does not send. The shared detail `extends` the summary; the phone writes it out, so the
  shared side is folded. The customer suggestion is a SUBSET of `CustomerSummary` (a few fields of a large row).
*/
const KOZOS_BESZERZES = "../../packages/types/src/sourcing-requests.ts";
const MOBIL_BESZERZES = "../mobile/src/lib/sourcing/types.ts";
const KOZOS_VEVO = "../../packages/types/src/customer-management.ts";

describe("a vevői megkeresések mobil típusai a közös csomaghoz mérve", () => {
  const kozos = (...nevek: string[]) =>
    new Set(nevek.flatMap((nev) => [...mezok(forras(KOZOS_BESZERZES), nev)]));
  const parok: [string, () => Set<string>][] = [
    ["SourcingPerson", () => kozos("SourcingPerson")],
    ["SourcingRequestItemView", () => kozos("SourcingRequestItemView")],
    ["SourcingRequestLogEntry", () => kozos("SourcingRequestLogEntry")],
    ["SourcingRequestSummary", () => kozos("SourcingRequestSummary")],
    [
      "SourcingRequestDetail",
      () => kozos("SourcingRequestDetail", "SourcingRequestSummary"),
    ],
    ["SourcingRequestPage", () => kozos("SourcingRequestPage")],
  ];

  for (const [nev, kozosMezok] of parok)
    it(`a telefon ${nev} mezőnevei egyeznek a szerverével`, () => {
      const mobilMezok = mezok(forras(MOBIL_BESZERZES), nev);
      // POZITIV KONTROLL: két üres halmaz egyezése zölden állna.
      assert.ok(mobilMezok.size >= 2, `gyanúsan kevés mező: ${nev}`);
      assert.deepEqual(
        [...mobilMezok].sort(),
        [...kozosMezok()].sort(),
        `a telefon ${nev} másolata eltér a szervertől`,
      );
    });

  it("a vevő-ajánlat minden mezője létezik a CustomerSummary-ben", () => {
    const mobilMezok = mezok(forras(MOBIL_BESZERZES), "SourcingCustomerMatch");
    const kozosMezok = mezok(forras(KOZOS_VEVO), "CustomerSummary");
    assert.ok(mobilMezok.size >= 2 && kozosMezok.size >= 10);
    assert.deepEqual(
      [...mobilMezok].filter((mezo) => !kozosMezok.has(mezo)),
      [],
      "a telefon olyan vevő-mezőt olvas, ami a szerveren nincs",
    );
  });

  // the items' photos (beszerzes-kep): the shared `SourcingItemPhoto` extends `OwnedDocumentSummary`; the phone writes it out
  it("a telefon SourcingItemPhoto mezőnevei egyeznek a szerverével", () => {
    const kozosDok = forras("../../packages/types/src/owned-document.ts");
    const kozosMezok = new Set([
      ...mezok(kozosDok, "SourcingItemPhoto"),
      ...mezok(kozosDok, "OwnedDocumentSummary"),
    ]);
    const mobilMezok = mezok(forras(MOBIL_BESZERZES), "SourcingItemPhoto");
    assert.ok(mobilMezok.size >= 5, "gyanúsan kevés mező: SourcingItemPhoto");
    assert.deepEqual(
      [...mobilMezok].sort(),
      [...kozosMezok].sort(),
      "a telefon SourcingItemPhoto másolata eltér a szervertől",
    );
  });
});

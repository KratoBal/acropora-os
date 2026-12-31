import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import {
  describePriceSource,
  isSaleActive,
  resolvePriceSource,
  type MirrorPriceRow,
  mirrorSalesProjected,
} from "./medusa-price-source.js";

/**
 * A MÉRCE: EGY ÁR SE MENJEN ÁT ROSSZ FORRÁSBÓL, ÉS EGY HIÁNY SE LEGYEN NÉMA.
 *
 * A két drága tévedés nem egyforma, és mindkettőre külön állítás van:
 *  - a befagyott tükör-árat a saját, friss ár helyett publikálni (a gazdaság
 *    már a miénk),
 *  - a listaárat publikálni egy AKTÍV akció mellett (a vevő többet fizet).
 */

const forint = (value: string) => new Prisma.Decimal(value);

/*
  A TUKOR-SOR ALAPERTELMEZESE PENZNEM NELKUL ALL, MERT A VALODI SOR IS OLYAN.

  Az elso valtozat "HUF" erteket tett ide, es ezzel a fixture olyan mezot
  toltott ki, amit a VALODI iro SOHA nem tolt ki: a
  unas-product-sync.repository.ts sehol nem ir currency mezot a pillanatkepbe,
  es a UNAS forras nem is kuld penznemet (a Prices blokk kulcsai 1893 termeken
  csak Appearance, Price es Vat).

  Emiatt a tesztek zoldek voltak, kozben az eles agon MINDEN termek megallt
  volna. A fixture hazudott, nem a kod.
*/
const tukor = (over: Partial<MirrorPriceRow> = {}): MirrorPriceRow => ({
  grossPrice: forint("7800"),
  currency: null,
  saleGrossPrice: null,
  saleStartsAt: null,
  saleEndsAt: null,
  ...over,
});

const sajat = {
  sellingGrossPrice: forint("9900"),
  sellingPriceCurrency: "HUF",
};
const nincsSajat = { sellingGrossPrice: null, sellingPriceCurrency: null };
const most = new Date("2026-09-04T12:00:00Z");

describe("honnan jön az ár", () => {
  it("UNAS gazdánál a TÜKÖR ára megy", () => {
    /*
      EZ A (b) UT MAGA (Balazs dontese, 2026-09-04). A koltozes arral egyutt
      megy, tehat egy UNAS-gazdaju termek ara a tukorbol jon -- senkinek nem
      kell 1905 valtozaton feltoltenie a sajat mezot.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor(),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok, true);
    assert.equal(d.ok && d.source, "mirror");
    assert.equal(d.ok && d.price.sellingGrossPrice?.toString(), "7800");
  });

  it("ACROPORA gazdánál a SAJÁT ár megy, akkor is, ha a tükör-sor ott van", () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A FAJLBAN.

      A tukor-sor a gazdasag atvetele utan is OTT MARAD, es a LEGUTOLSO UNAS
      allapotot orzi. Egy "van tukor-sor, olvassuk azt" szabaly mellett a sajat,
      frissebb arunk helyett egy befagyott regit publikalnank -- es semmi nem
      szolna rola.

      MI PIROSIT: ha a dontes a tukor-sor MEGLETEBOL indulna, nem a gazdabol.
    */
    const d = resolvePriceSource({
      authority: "ACROPORA",
      mirror: tukor({ grossPrice: forint("7800") }),
      own: sajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok && d.source, "own");
    assert.equal(d.ok && d.price.sellingGrossPrice?.toString(), "9900");
  });

  it("a hiányzó pénznem FORINT, különben egyetlen ár sem menne ki", () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A FAJLBAN, ES EGY MERT VAK FOLTOT KOT LE.

      A tukor penzneme MINDIG ures: se az import nem irja, se a forras nem kuldi.
      Ha valtozatlanul adnank tovabb, a policy `currency-missing` okkal allna meg
      MIND az 1894 UNAS-gazdaju termeken -- rendezett jelentes, nulla publikalt
      ar, es az egesz szelet no-op lenne.

      MI PIROSIT: a `?? SUPPORTED_CURRENCY` visszavetele pass-through alakra.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor(),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok && d.price.sellingPriceCurrency, "HUF");
  });

  it("de a MEGADOTT pénznemet NEM írjuk felül", () => {
    /*
      TESTVER-KONTROLL: a vedelem nem veszett el, csak nem a hianyra szol. Ha a
      mezo valaha erteket kap, egy idegen penznem a policy neven nevezett
      megallasara fut -- egy beegetett HUF ezt csendben forintta tenne.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ currency: "EUR" }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok && d.price.sellingPriceCurrency, "EUR");
  });

  it("ISMERETLEN gazdánál egyik sem: megáll", () => {
    /*
      A `catalogAuthority` NULLAZHATO, es a null nem "mienk" es nem "ovek". Egy
      `!== "UNAS"` alaku feltetel mellett csendben a sajatunknak vennenk.
    */
    const d = resolvePriceSource({
      authority: null,
      mirror: tukor(),
      own: sajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok, false);
    assert.equal(!d.ok && d.reason, "authority-unknown");
  });
});

describe("a három hiány három külön néven", () => {
  it("UNAS gazda, NINCS tükör-sor", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: null,
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(!d.ok && d.reason, "mirror-row-missing");
    assert.match(!d.ok ? d.details : "", /import fusson le/);
  });

  it("van tükör-sor, de NINCS benne ár", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ grossPrice: null }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(!d.ok && d.reason, "mirror-price-missing");
  });

  it("ACROPORA gazda, üres saját ár", () => {
    const d = resolvePriceSource({
      authority: "ACROPORA",
      mirror: tukor(),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(!d.ok && d.reason, "own-price-missing");
  });

  it("a három ok SZÖVEGE is különbözik, nem csak a neve", () => {
    /*
      A NEV a kodnak szol, a SZOVEG az embernek, es a teendo mindharomnal MAS:
      az elsot egy import oldja meg, a masodikat a bolt, a harmadikat mi. Egy
      kozos mondat mindharmat ugyanoda kuldene.

      MI PIROSIT: a harom ag osszevonasa egy kozos "nincs ar" szovegre. Figyeld
      meg, hogy erre a hibara a `reason` allitasa VAK.
    */
    const uzenet = (d: ReturnType<typeof resolvePriceSource>) =>
      d.ok ? "" : d.details;
    const a = uzenet(
      resolvePriceSource({
        authority: "UNAS",
        mirror: null,
        own: nincsSajat,
        ownSale: null,
        variantSurcharge: null,
        now: most,
      }),
    );
    const b = uzenet(
      resolvePriceSource({
        authority: "UNAS",
        mirror: tukor({ grossPrice: null }),
        own: nincsSajat,
        ownSale: null,
        variantSurcharge: null,
        now: most,
      }),
    );
    const c = uzenet(
      resolvePriceSource({
        authority: "ACROPORA",
        mirror: tukor(),
        own: nincsSajat,
        ownSale: null,
        variantSurcharge: null,
        now: most,
      }),
    );

    assert.equal(new Set([a, b, c]).size, 3);
  });
});

describe("az aktív akció ára megy ki", () => {
  it("aktív akciós árnál AZ AKCIOS ar megy, nem a listaar", () => {
    /*
      A DONTES: Balazs, 2026-09-04, a migracios szalon, szo szerint
      "viszi az akciokat".

      EZ AZ ALLITAS MEGFORDULT. Korabban azt merte, hogy az ag MEGALL -- es
      helyesen, mert akkor a dontes nem volt meg, es a ket tevedes ara nem
      egyforma: a listaar vetitese egy akcios termekre azt jelentette volna,
      hogy a vevo TOBBET fizet, es semmi nem szol rola.

      A megallas tehat nem hiba volt, hanem egy meg nem hozott dontes helye.
      Most a dontes megvan, es az allitas azt meri, ami helyette all.

      MI PIROSIT: ha a listaar (7800) menne ki az akcios (3500) helyett.

      A FORRAS NEVE MAR NEM ITT ALL, hanem a kovetkezo allitasban. Eredetileg
      ide is bekerult (`source === "mirror"`), es az a sor a KETFORRASOS
      vilagbol jott: amikor az akcios agnak meg nem volt sajat neve. Amint
      kapott egyet, ez a fel HAMISSA valt volna -- ezert kulon allitas meri, es
      itt csak az OSSZEG all.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("3500") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok, true);
    assert.equal(d.ok ? d.price.sellingGrossPrice?.toString() : null, "3500");
  });

  /*
    AZ UNAS TUKOR AKCIOJA NEM MEGY A BOLTBA (Balazs, 2026-12-16 08:14 UTC: az uj shopban minden akcio lekerul; az elesites utan havi akcio-menetrend, OS akcio).
    MI PIROSIT: ha a `projectMirrorSale: false` mellett az akcios ar kimegy; ha a listaar helyett mas ar megy; ha a SAJAT akcio is elmarad; ha a
    kapcsolo nelkul (alap) a hivo mas, a regi viselkedest kapja; ha a kapcsolo nem pontosan `true`-ra all.
  */
  it("projectMirrorSale false: a tukor akcios ara NEM megy ki, a listaar igen, forrasa a tukor", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("3500") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
      projectMirrorSale: false,
    });
    assert.equal(d.ok && d.source, "mirror");
    assert.equal(
      d.ok ? d.price.sellingGrossPrice?.toString() : null,
      d.ok ? tukor({}).grossPrice?.toString() : null,
    );
    assert.equal(d.ok ? d.sale : "x", null);
  });

  it("alapbol (nincs megadva) a regi viselkedes: az akcios ar megy ki", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("3500") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });
    assert.equal(d.ok && d.source, "mirror-sale");
  });

  it("a kapcsolo csak a pontos `true` ertekre ven be", () => {
    assert.equal(mirrorSalesProjected({}), false);
    for (const v of ["1", "TRUE", "yes", "", " true"])
      assert.equal(
        mirrorSalesProjected({ MEDUSA_PROJECT_UNAS_SALES: v }),
        false,
        v,
      );
    assert.equal(
      mirrorSalesProjected({ MEDUSA_PROJECT_UNAS_SALES: "true" }),
      true,
    );
  });

  it("az akciós ág a FORRÁSÁT is megnevezi, nem listaárnak látszik", () => {
    /*
      ACROBOT KIKOTESE, 2026-09-04: a kimenet nevezze meg, AKCIOS arat kuldott-e
      vagy listaarat. Enelkul egy kesobbi olvaso nem tudja eldonteni, MIERT
      alacsonyabb egy ar, mint amit vart -- ugyanaz az indok, mint a forras
      megnevezesenel.

      MI PIROSIT: ha az akcios ag a listaar forras-erteket adja vissza. Akkor a
      jelentes ugyanazt mondana ket kulonbozo arrol.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("3500") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok && d.source, "mirror-sale");
  });

  it("az akciós ág is FORINTTAL megy, ha a tükör nem mond pénznemet", () => {
    /*
      EZ A LEGFONTOSABB ALLITAS EBBEN A SZAKASZBAN, ES EGY MAR EGYSZER LEZART
      HIBA VISSZATERESET KOTI LE.

      A tukor SOHA nem hordoz penznemet (merve a #557-ben, ket iranybol). A
      listaar aga ezert forintra esik vissza -- az akcios ag viszont KULON
      visszateres, es a tartalek kimaradt belole.

      Kovetkezmeny: MINDEN aktiv akcios termek `currency-missing` okkal allt
      volna meg. Nem hibazik, nem tor el semmit, csak nulla arat publikal --
      ugyanaz a nema no-op, amit a #557 mar lezart, csak az uj agon ujra
      eloallt.

      MI PIROSIT: a tartalek elhagyasa az akcios agrol. A listaar agara irt
      allitas erre VAK, mert az mas visszateres.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("3500") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok && d.price.sellingPriceCurrency, "HUF");
  });

  it("ISMERT POZITÍV: LEJÁRT akció mellett a listaár megy", () => {
    /*
      E NELKUL a fenti allitas semmit nem mondana: egy fuggveny, ami MINDEN
      akcios sorra megall, ugyanugy atmenne rajta -- es akkor egy evekkel
      ezelotti akcio orokre feltartana a termeket.
    */
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({
        saleGrossPrice: forint("3500"),
        saleEndsAt: new Date("2026-08-01T00:00:00Z"),
      }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok && d.source, "mirror");
    assert.equal(d.ok && d.price.sellingGrossPrice?.toString(), "7800");
  });

  it("a HIÁNYZÓ dátum NYITOTT határ, nem inaktív akció", () => {
    /*
      A UNAS oldalan egy kezdo- vagy vegdatum nelkuli akcios ar ERVENYES. Ha a
      hianyt "nem aktiv"-nak vennenk, epp a leggyakoribb alak (allando akcios
      ar) menne at csendben, listaarral.
    */
    assert.equal(
      isSaleActive(tukor({ saleGrossPrice: forint("1") }), most),
      true,
    );
    assert.equal(
      isSaleActive(
        tukor({
          saleGrossPrice: forint("1"),
          saleStartsAt: new Date("2026-09-10T00:00:00Z"),
        }),
        most,
      ),
      false,
    );
  });
});

describe("a jelentés megnevezi a forrást", () => {
  it("MIND A HÁROM forrás más mondatot kap", () => {
    /*
      acrobot kikotese: enelkul egy kesobbi olvaso nem tudja eldonteni, MIERT
      regi egy ar. Egy befagyott tukor-ar es egy elavult sajat ar a jelentesben
      ugyanugy nez ki.
    */
    const nevek = [
      describePriceSource("mirror"),
      describePriceSource("mirror-sale"),
      describePriceSource("own"),
      describePriceSource("own-sale"),
    ];
    /*
      HAROM KULONBOZO MONDAT. Egy kozos szoveg epp azt venne el, amiert a mezo
      letezik -- es az akcios ag korabban PONTOSAN a listaar mondatat kapta meg.
    */
    assert.equal(new Set(nevek).size, 4);
    assert.match(nevek[0]!, /UnasProductSnapshot/);
    assert.match(nevek[1]!, /AKCIÓS/);
    assert.match(nevek[1]!, /saleGrossPrice/);
    assert.match(nevek[2]!, /sellingGrossPrice/);
    assert.match(nevek[3]!, /AKCIÓS/);
    assert.match(nevek[3]!, /sellingSaleGrossPrice/);
  });
});

/**
 * A SAJÁT AKCIÓ (T4.1-D3, akció 2. szelet). MI PIROSÍT: futó saját akciónál a
 * rendes ár megy ki (a vevő többet fizet); a kezdés pillanatában még a rendes,
 * a vég pillanatában még az akciós (a félig nyitott ablak elcsúszik); a saját
 * akció UNAS gazdánál számít; vagy a felár rákerül.
 */
describe("a futó saját akció ára megy ki", () => {
  const KEZD = new Date("2026-11-10T00:00:00Z");
  const VEG = new Date("2026-11-17T00:00:00Z");
  const akcio = {
    sellingSaleGrossPrice: forint("7900"),
    sellingSaleStartsAt: KEZD,
    sellingSaleEndsAt: VEG,
  };
  const dontes = (now: Date, authority: "ACROPORA" | "UNAS" = "ACROPORA") =>
    resolvePriceSource({
      authority,
      mirror: tukor(),
      own: sajat,
      ownSale: akcio,
      variantSurcharge: forint("150"),
      now,
    });

  it("az ablakban az akciós ár megy, a saját pénznemmel, felár nélkül", () => {
    const d = dontes(new Date("2026-11-12T10:00:00Z"));
    assert.ok(d.ok);
    assert.equal(d.source, "own-sale");
    assert.equal(d.price.sellingGrossPrice?.toString(), "7900");
    assert.equal(d.price.sellingPriceCurrency, "HUF");
    assert.equal(d.surcharge, null);
  });

  it("a kezdés pillanatában már az akció, a vég pillanatában már a rendes ár", () => {
    const kezdet = dontes(KEZD);
    const veg = dontes(VEG);
    const elotte = dontes(new Date(KEZD.getTime() - 1));
    assert.ok(kezdet.ok && veg.ok && elotte.ok);
    assert.equal(kezdet.source, "own-sale");
    assert.equal(veg.source, "own");
    assert.equal(veg.price.sellingGrossPrice?.toString(), "9900");
    assert.equal(elotte.source, "own");
  });

  it("UNAS gazdánál a saját akció nem számít: a tükör ára megy", () => {
    const d = dontes(new Date("2026-11-12T10:00:00Z"), "UNAS");
    assert.ok(d.ok);
    assert.equal(d.source, "mirror");
  });

  it("hiányos akció-mezőnél nincs akció (nincs nyitott határ, mint a tükörnél)", () => {
    const d = resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: sajat,
      ownSale: { ...akcio, sellingSaleEndsAt: null },
      variantSurcharge: null,
      now: new Date("2026-11-12T10:00:00Z"),
    });
    assert.ok(d.ok);
    assert.equal(d.source, "own");
  });
});

/**
 * A VALTOZAT FELARA: A TUKOR ARA TERMEK-SZINTU, A FELAR VALTOZAT-SZINTU.
 *
 * A KET TEVEDES MINDKETTEJE NEMA, ES EPP EZERT KELL MINDKETTORE NEV SZERINTI
 * ALLITAS:
 *
 *   a tukornel NEM adni hozza  ->  a vevo KEVESEBBET fizet, es semmi nem szol
 *   a sajat arhoz hozzaadni    ->  a vevo TOBBET fizet (a felar ketszer szamol)
 *
 * Egy allitas, ami csak az elsot meri, a masodikat szabadon hagyja -- es a
 * masodik a dragabb, mert azt a VEVO panasza deriti ki, nem egy jelentes.
 *
 * ISMERT POZITIV, ES NEM KITALALT: a 150 forintos felar a `5902026731119cs`
 * termek "Flakon" ertekerol jon, a 2026-09-03-i exportbol. Ez az EGYETLEN felar
 * az egesz katalogusban.
 */
describe("a változat felára a termék-szintű tükör-ár tetejére kerül", () => {
  it("a tükör LISTAÁRÁHOZ hozzáadódik", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor(),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: forint("150"),
      now: most,
    });

    assert.equal(d.ok, true);
    if (!d.ok) return;
    assert.equal(d.source, "mirror");
    assert.equal(d.price.sellingGrossPrice?.toString(), "7950");
    assert.equal(d.surcharge?.toString(), "150");
  });

  it("a tükör AKCIÓS árához is hozzáadódik", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("6000") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: forint("150"),
      now: most,
    });

    assert.equal(d.ok, true);
    if (!d.ok) return;
    assert.equal(d.source, "mirror-sale");
    assert.equal(d.price.sellingGrossPrice?.toString(), "6150");
    assert.equal(d.surcharge?.toString(), "150");
  });

  /**
   * ES EZ AZ ELLENKEZO IRANY, KULON ALLITASSAL.
   *
   * A `sellingGrossPrice` VALTOZAT-szintu mezo: ha egy valtozat dragabb, az mar
   * benne van. Ha ide is hozzaadnank a felarat, a vevo ketszer fizetne meg --
   * es ez ugyanolyan nema, mint a kimarado felar, csak a masik iranyban.
   */
  it("a SAJÁT árunkhoz NEM adódik hozzá, mert az már változat-szintű", () => {
    const d = resolvePriceSource({
      authority: "ACROPORA",
      mirror: tukor(),
      own: sajat,
      ownSale: null,
      variantSurcharge: forint("150"),
      now: most,
    });

    assert.equal(d.ok, true);
    if (!d.ok) return;
    assert.equal(d.source, "own");
    assert.equal(d.price.sellingGrossPrice?.toString(), "9900");
    assert.equal(d.surcharge, null);
  });

  /**
   * A FELAR NEM POTOLJA A HIANYZO ARAT.
   *
   * Egy hianyzo tukor-ar melle tett felar azt allitana, hogy a felar MAGA az
   * ar: a vevo 150 forintert vinne el egy terméket. A nevesitett megallas
   * marad, es a felar nem irja felul.
   */
  it("hiányzó tükör-ár mellett a felár nem lesz ár", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ grossPrice: null }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: forint("150"),
      now: most,
    });

    assert.equal(d.ok, false);
    if (d.ok) return;
    assert.equal(d.reason, "mirror-price-missing");
  });

  it("felár nélkül a tükör ára változatlanul megy", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor(),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });

    assert.equal(d.ok, true);
    if (!d.ok) return;
    assert.equal(d.price.sellingGrossPrice?.toString(), "7800");
    assert.equal(d.surcharge, null);
  });
});

/*
  A FUTÓ AKCIÓ MINT ÁRLISTA-JELÖLT (kártya 54bb3779). MI PIROSÍT: az akció mellett a rendes ár nem jön vissza (a bolt nem
  tud áthúzni); a felár az akciós árról elmarad a tükörnél (a vevő kevesebbet fizetne), vagy a saját ágon ráragad;
  egy ugyanakkora vagy magasabb "akciós" ár árlistának megy (nem kedvezmény: a `price` marad az akciós ár, ahogy eddig);
  egy tükör-sor csak akciós árral (nincs rendes ár) árlistát kap; akció nélkül `sale` van; a nyitott határ elvész.
*/
describe("a futó akció árlistának", () => {
  const KEZD = new Date("2026-11-10T00:00:00Z");
  const VEG = new Date("2026-11-17T00:00:00Z");
  const belul = new Date("2026-11-12T10:00:00Z");
  const sajatAkcio = (ar: string) => ({
    sellingSaleGrossPrice: forint(ar),
    sellingSaleStartsAt: KEZD,
    sellingSaleEndsAt: VEG,
  });

  it("saját akció: a rendes ár a saját ár, az akciós ár az akció, a határokkal; a price az akciós ár marad", () => {
    const d = resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: sajat,
      ownSale: sajatAkcio("7900"),
      variantSurcharge: forint("150"),
      now: belul,
    });
    assert.ok(d.ok);
    assert.equal(d.source, "own-sale");
    assert.equal(d.price.sellingGrossPrice?.toString(), "7900");
    assert.ok(d.sale);
    assert.equal(d.sale.regular.sellingGrossPrice?.toString(), "9900");
    assert.equal(d.sale.regular.sellingPriceCurrency, "HUF");
    assert.equal(d.sale.amount.toString(), "7900");
    assert.deepEqual(d.sale.startsAt, KEZD);
    assert.deepEqual(d.sale.endsAt, VEG);
  });

  it("tükör akció: a rendes és az akciós ár is a felárral, a nyitott határ null marad, a pénznem tartaléka forint", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ saleGrossPrice: forint("6000") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: forint("150"),
      now: most,
    });
    assert.ok(d.ok);
    assert.equal(d.source, "mirror-sale");
    assert.ok(d.sale);
    assert.equal(d.sale.regular.sellingGrossPrice?.toString(), "7950");
    assert.equal(d.sale.regular.sellingPriceCurrency, "HUF");
    assert.equal(d.sale.amount.toString(), "6150");
    assert.equal(d.sale.startsAt, null);
    assert.equal(d.sale.endsAt, null);
  });

  it("nem kedvezmény az ugyanakkora vagy magasabb akciós ár: nincs sale, a price az akciós ár marad", () => {
    for (const ar of ["9900", "12000"]) {
      const d = resolvePriceSource({
        authority: "ACROPORA",
        mirror: null,
        own: sajat,
        ownSale: sajatAkcio(ar),
        variantSurcharge: null,
        now: belul,
      });
      assert.ok(d.ok, ar);
      assert.equal(d.source, "own-sale", ar);
      assert.equal(d.sale ?? null, null, ar);
      assert.equal(d.price.sellingGrossPrice?.toString(), ar, ar);
    }
  });

  it("tükör-sor rendes ár nélkül (csak akciós ár): nincs sale, a price az akciós ár (ahogy eddig)", () => {
    const d = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor({ grossPrice: null, saleGrossPrice: forint("6000") }),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });
    assert.ok(d.ok);
    assert.equal(d.source, "mirror-sale");
    assert.equal(d.sale ?? null, null);
    assert.equal(d.price.sellingGrossPrice?.toString(), "6000");
  });

  it("akció nélkül nincs sale, sem a sajátnál, sem a tükörnél", () => {
    const own = resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: sajat,
      ownSale: null,
      variantSurcharge: null,
      now: belul,
    });
    const mirror = resolvePriceSource({
      authority: "UNAS",
      mirror: tukor(),
      own: nincsSajat,
      ownSale: null,
      variantSurcharge: null,
      now: most,
    });
    assert.ok(own.ok && mirror.ok);
    assert.equal(own.sale ?? null, null);
    assert.equal(mirror.sale ?? null, null);
  });

  it("a lejárt akció már nem sale: a vég pillanatában a rendes ár", () => {
    const d = resolvePriceSource({
      authority: "ACROPORA",
      mirror: null,
      own: sajat,
      ownSale: sajatAkcio("7900"),
      variantSurcharge: null,
      now: VEG,
    });
    assert.ok(d.ok);
    assert.equal(d.source, "own");
    assert.equal(d.sale ?? null, null);
  });
});

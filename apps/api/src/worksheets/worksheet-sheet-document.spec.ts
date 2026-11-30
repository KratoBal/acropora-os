import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { readPdfTextLines } from "../documents/pdf/pdf-text-readback.js";

import {
  worksheetSheetLayout,
  type WorksheetSheetInput,
} from "./worksheet-sheet-content.js";
import {
  hideSupersededIssuedSheets,
  requireClosedSheetLabel,
  signedSheetFileName,
  worksheetSheetDocument,
  worksheetSheetFileName,
} from "./worksheet-sheet-document.js";
import { WorksheetsService } from "./worksheets.service.js";
import type { WorksheetsRepository } from "./worksheets.repository.js";
import {
  entryAuthorName,
  sheetAssigneeNames,
  toVersionSummary,
  type WorksheetDetailRow,
  type WorksheetVersionRow,
} from "./worksheets.types.js";

/**
 * A SZÓKÖZ NORMALIZÁLÁSA AZ ÖSSZEVETÉSHEZ.
 *
 * Nem kényelmi lépés: a `pdfjs` a bevezető és a halmozott szóközt elnyeli, tehát
 * a visszaolvasás azt SZERKEZETILEG nem tudja visszaadni. A mérés részletei a
 * használat helyén állnak.
 */
function szokozNelkul(sor: string): string {
  return sor.replace(/\s+/g, " ").trim();
}

function bemenet(
  overrides: Partial<WorksheetSheetInput> = {},
): WorksheetSheetInput {
  return {
    label: "BIO-2026-001/1",
    status: "SIGNED",
    customerName: "Fánk Kft.",
    customerNumber: "VEVO-A",
    departmentName: "Biodóm",
    departmentCode: "BIO",
    subject: "Kompresszorok bevizsgálása",
    description: null,
    issueDate: "2026-08-27",
    fulfillmentDate: "2026-08-27",
    createdByName: "Szerelő Sándor",
    closedAt: "2026-09-17T20:00:00.000Z",
    assigneeNames: ["Kovács Anna"],
    entries: ["Szivattyú zajos."],
    lines: [
      {
        position: 1,
        description: "Kompresszor bevizsgálás",
        detail: null,
        assetNumber: "ESZK-000123",
        partnerInternalCode: "UGYFEL-42",
        quantity: "2",
        unit: "óra",
        kind: "LABOR",
        workerCount: 1,
        laborHours: "2",
      },
    ],
    laborHours: "2",
    signature: null,
    continuesLabel: null,
    ...overrides,
  };
}

describe("a lap bemenetéből tárolható fájl lesz", () => {
  it("többoldalas munkalapon egyetlen tartalmi szövegdoboz sem metszi a fejlécsávot", async () => {
    const photo = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const manyEntries = Array.from({ length: 110 }, (_, index) => ({
      body: `MUNKALAP-FOLYTATÁS-${index}`,
      authorName: index === 0 ? "Kovács Anna" : null,
    }));
    const withPhotos = await worksheetSheetDocument(
      bemenet({
        entries: manyEntries,
        photos: [
          { thumbnail: photo, caption: "bal fénykép" },
          { thumbnail: photo, caption: "jobb fénykép" },
        ],
      }),
    );
    const rows = await readPdfTextLines(withPhotos.content);
    assert.ok(
      rows
        .filter(
          (row) =>
            row.pageNumber > 1 && row.text.includes("MUNKALAP-FOLYTATÁS-"),
        )
        .every((row) => (row.top ?? 0) >= 84),
      "a munkalap folytató tartalma nem érhet a fejlécsávba",
    );
    assert.ok(
      rows.some((row) => row.text.includes("Kovács Anna")),
      "a napló a hivatalos nevet írja ki",
    );
  });

  it("a munkalapfotók két oszlopban állnak, fotó nélkül pedig nincs üres szakasz", async () => {
    const photo = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const withPhotos = await worksheetSheetDocument(
      bemenet({
        photos: [
          { thumbnail: photo, caption: "bal fénykép" },
          { thumbnail: photo, caption: "jobb fénykép" },
        ],
      }),
    );
    const rows = await readPdfTextLines(withPhotos.content);
    assert.ok(
      rows.some(
        (row) =>
          row.text.includes("bal fénykép") &&
          row.text.includes("jobb fénykép") &&
          (row.width ?? 0) > 200,
      ),
      "két munkalapfénykép egy sor két oszlopába kerül",
    );
    const withoutPhotos = await worksheetSheetDocument(bemenet());
    assert.equal(
      (await readPdfTextLines(withoutPhotos.content)).some((row) =>
        row.text.includes("FÉNYKÉPEK"),
      ),
      false,
      "fénykép nélkül nincs üres fényképszakasz",
    );
  });
  it("a bájtok VALÓDI PDF-et adnak, és a típus a felismerésből jön", async () => {
    /*
      MI PIROSÍT: ha a rajzoló valaha nem PDF-et adna vissza, vagy ha a
      tartalom-típust beírnánk a felismerés helyett. A generált lap ugyanabba a
      táblába kerül, mint a feltöltések, és ÉPP ŐT nevezzük hitelesnek -- tehát
      nem kaphat lazább mércét annál, amit bárki feltöltése kap.
    */
    const doc = await worksheetSheetDocument(bemenet());

    assert.equal(doc.contentType, "application/pdf");
    assert.equal(doc.content.subarray(0, 5).toString("latin1"), "%PDF-");
  });

  it("a sha256 a TARTALOMRA megy, nem valami másra", async () => {
    /*
      MI PIROSÍT: bármi, ami nem a kiadott bájtokat hasheli (a sorok szövege, a
      fájlnév, egy üres puffer). Ez a mező az EGYETLEN, amiből utólag kiderül,
      hogy a tárolt fájl azonos-e azzal, amit kiadtunk -- és ha rossz forrásból
      jön, pontosan akkor hallgat, amikor kérdeznénk tőle.
    */
    const doc = await worksheetSheetDocument(bemenet());

    assert.equal(
      doc.sha256,
      createHash("sha256").update(doc.content).digest("hex"),
    );
    assert.equal(doc.sha256.length, 64);
  });

  it("a sizeBytes a tényleges hossz, nem egy külön számolt érték", async () => {
    /*
      MI PIROSÍT: egy beégetett szám, vagy a sorok hosszából számolt méret. A
      `WorksheetDocument.sizeBytes` a keret-számításban is szerepel: egy rossz
      érték ott NEM hibázik, csak félreszámol.
    */
    const doc = await worksheetSheetDocument(bemenet());
    assert.equal(doc.sizeBytes, doc.content.length);
  });

  it("a lap SZÖVEGE visszaolvasható a bájtokból", async () => {
    /*
      EZ AZ EGYETLEN ÁLLÍTÁS, AMI A TELJES LÁNCOT JÁRJA BE: bemenet, sorok,
      beágyazott betű, PDF-bájtok, és vissza. A fentiek mind a BURKOLATRÓL
      szólnak (típus, hash, méret) -- egy üres lap mindegyiken átmenne.

      A `useSystemFonts: false` miatt a visszaolvasás a mi beágyazott betűnket
      olvassa, nem a gépét: egy hiányzó betű így nem tud elrejtőzni.

      === MIÉRT NORMALIZÁLT A SZÓKÖZ, ÉS MIÉRT NEM A KÓD HIBÁJA ===

      A lap behúzással tagol (a tétel alatt három szóközzel áll az eszköz és a
      leltári szám), és a visszaolvasás ezt NEM adja vissza. Lemérve, mielőtt az
      állítást igazítottam volna -- mert két különböző dolog ad ugyanilyen képet:

        ugyanaz a sor behúzással és anélkül   5814 kontra 5812 bájt, ELTÉR
        ugyanezek visszaolvasva               betűre AZONOS
        kontroll: két valóban más szöveg      eltér, tehát a mérés tud bontani

      Vagyis a behúzás ELJUT a PDF-be; a `pdfjs` normalizálja a bevezető és a
      halmozott szóközt. A visszaolvasó tehát SZÖVEGET mér, nem ELRENDEZÉST --
      és ez a helyes hatóköre, mert a rajzoló (`minimal-pdf.ts`) saját fejléce
      is kimondja, hogy elrendezést szándékosan nem tartalmaz.

      AMIT EZ AZ ÁLLÍTÁS NEM FOG MEG, KIMONDVA: ha a behúzás eltűnne a sorokból,
      ez zöld maradna. Azt a tartalom-modul saját állításai mérik, a sorok
      szövegén -- ott a szóköz még nem ment át semmilyen normalizáláson.
    */
    const input = bemenet();
    const doc = await worksheetSheetDocument(input);

    const vissza = await readPdfTextLines(doc.content);
    // 2026-11-18 (Luca, t-20261118-munkalap-pdf) óta a lap ELRENDEZETT: a mező címkéje és értéke külön sorban, a tételek táblázatban.
    // A mérce ugyanaz: az elrendezés MINDEN darabja visszaolvasható -- a szám, minden címke és érték, a tételek, a mennyiség, a
    // munkaóra, a napló és az aláírás.
    const egyben = szokozNelkul(vissza.map((sor) => sor.text).join(" "));
    const layout = worksheetSheetLayout(input);
    const hianyzo = [
      layout.number,
      ...[...layout.left, ...layout.right].flatMap((f) => [
        f.label.toUpperCase(),
        f.value,
      ]),
      ...layout.items.flatMap((i) => [i.description, ...i.notes, i.amount]),
      ...(layout.laborTotal !== null
        ? ["Összes munkaóra", layout.laborTotal]
        : []),
      ...layout.entries,
      ...layout.signature,
    ]
      .map(szokozNelkul)
      .filter((darab) => !egyben.includes(darab));

    assert.deepEqual(hianyzo, [], "a visszaolvasott lapból sor hiányzik");
    // ISMERT POZITÍV KONTROLL: a nulla eltérés nem egy ÜRES visszaolvasásról
    // szól. Ha a lap nem készülne el, itt nulla sor állna.
    assert.ok(vissza.length > 5, `gyanúsan kevés sor: ${vissza.length}`);
  });
});

describe("a fájl neve a munkalapszámból", () => {
  it("a PERJEL nem marad benne, mert az könyvtárat jelent", () => {
    /*
      MI PIROSÍT: a nyers behelyettesítés. A `BIO-2026-001/1` névből
      `munkalap-BIO-2026-001/1.pdf` lenne, és az egy KÖNYVTÁR plusz egy fájl --
      a hiba a letöltésnél vagy a tároló-kulcsnál jönne elő, a rajzolástól távol.
    */
    assert.equal(
      worksheetSheetFileName("BIO-2026-001/1"),
      "munkalap-BIO-2026-001-1.pdf",
    );
    assert.equal(worksheetSheetFileName("BIO-2026-001/1").includes("/"), false);
  });

  it("szám nélkül piszkozat-nevet kap, nem a `null` szót", () => {
    /*
      A munkalapszámot a LEZÁRÁS foglalja le, piszkozat viszont szintén kap lapot
      (a séma is ezt mondja ki). MI PIROSÍT: a `${null}` behelyettesítés, ami
      „munkalap-null.pdf"-et adna a vevő kezébe, és az üres név is, amit a
      böngésző kitalált névvel pótolna.
    */
    assert.equal(worksheetSheetFileName(null), "munkalap-piszkozat.pdf");
    assert.equal(worksheetSheetFileName("   "), "munkalap-piszkozat.pdf");
    assert.equal(worksheetSheetFileName(null).includes("null"), false);
  });

  it("vezérlőkarakter nem marad a névben", () => {
    /*
      MI PIROSÍT: ha a szűrés csak a perjelre szólna. A munkalapszám ma gépi, de
      a név a vevő fájlrendszerébe kerül -- és ez a függvény a fájlnév EGYETLEN
      őrzője.
    */
    /*
      A VEZERLOKARAKTEREKET FUTASIDOBEN ALLITJUK ELO, NEM A FORRASBA IRJUK.

      Merve: a forrasba irt escape a szerkesztesi lancon LITERALIS bajtta valt
      (NUL es 0x1f allt a fajlban). Az allitas ugy is mert, csak epp
      LATHATATLANUL -- egy ilyen sor a kovetkezo olvasonak elgepelesnek latszik,
      es barmelyik eszkoz csendben elviheti.
    */
    const vezerlo = String.fromCharCode(0) + "2026" + String.fromCharCode(31);
    const nev = worksheetSheetFileName(`BIO${vezerlo}001`);
    assert.equal(/\p{Cc}/u.test(nev), false);
    // ISMERT POZITÍV KONTROLL: a törzs megmaradt, nem az egészet dobtuk el.
    assert.ok(nev.includes("BIO"));
  });

  it("a fájl neve a dokumentumba is a szám szerint kerül", async () => {
    /*
      MI PIROSÍT: ha a `worksheetSheetDocument` nem a névadót hívná, hanem
      beírna egy állandó nevet. A fenti három állítás a NÉVADÓT méri; ez a
      BEKÖTÉST -- és az a hely, ami külön tud kimaradni.
    */
    const doc = await worksheetSheetDocument(
      bemenet({ label: "BIO-2026-009/2" }),
    );
    assert.equal(doc.fileName, "munkalap-BIO-2026-009-2.pdf");
  });
});

/**
 * A LEZÁRÁSI ÚT UTÓFELTÉTELE -- ÉS AMIÉRT KÜLÖN `describe` A NÉVADÓ MELLETT.
 *
 * A FÖLÖTTE ÁLLÓ készlet azt méri, hogy szám nélkül `munkalap-piszkozat.pdf`
 * lesz a név, és az HELYES: a piszkozat is kap lapot. Ez a kettő tehát
 * SZÁNDÉKOSAN ellentmond egymásnak, csak más úton -- és ha valaki a kettőt egy
 * szabállyá vonja össze, az egyik út elromlik. A komment ezért áll itt.
 */
describe("a lezáráskor keletkező lapnak számozottnak kell lennie", () => {
  it("szám nélkül MEGÁLL, nem ad piszkozat-nevet a lezárt lapnak", () => {
    /*
      MI PIROSÍT: ha az őrző kikerül a lezárási útból, vagy ha `null` címkét is
      átenged. Ez a NÉMA hiba: enélkül a fájl elkészülne, a lezárás sikerülne,
      és a vevő piszkozat nevű dokumentumot kapna egy számozott munkalapról.
    */
    assert.throws(
      () => requireClosedSheetLabel(null, "worksheet-1"),
      /worksheet-1/,
      "szám nélkül nem szabad lapot előállítani a lezárási úton",
    );
  });

  it("üres szöveg ugyanúgy megáll, mint a hiányzó szám", () => {
    // A `worksheetSheetFileName` az ÜRES címkére is piszkozat-nevet ad (a
    // `trim()` után), tehát a két bemenet ugyanazt a néma hibát adná.
    assert.throws(() => requireClosedSheetLabel("", "worksheet-2"));
  });

  it("A LEGKÖZELEBBI HELYES ESET ÁTMEGY, és változatlanul adja vissza", () => {
    /*
      POZITÍV KONTROLL, és szándékosan nem egy „nyilvánvalóan jó" érték: a
      perjeles alak az, ami a valódi lezárásból jön (`BIO-2026-001/1`). Egy túl
      szigorú őrző -- például ami a perjelet is kifogásolná -- pontosan ezen az
      egy soron bukna el, és e nélkül a kontroll nélkül minden zöld maradna.
    */
    assert.equal(
      requireClosedSheetLabel("BIO-2026-001/1", "worksheet-3"),
      "BIO-2026-001/1",
    );
  });

  it("a munkalap láblécén a szervizes szám áll (acrobot 28093)", async () => {
    const text = (
      await readPdfTextLines((await worksheetSheetDocument(bemenet())).content)
    )
      .map((row) => row.text)
      .join("\n");
    assert.deepEqual(
      [text.includes("+36-30-982-3634"), text.includes("+36-20-2676801")],
      [true, false],
      "FOOTER-WORKSHEET-SERVICE",
    );
  });
});

/*
  A KIADOTT LAP BÁJTJAI AZONOS BEMENETRE AZONOSAK, HA A KÉSZÍTÉS IDEJE RÖGZÍTETT (újragenerálás, acrobot 56321): az újragenerálás gomb a már tárolt bájtokkal veti össze az újat, és ha egyeznek, nem ír archívumot. A lezáráskori út ezt NEM kapja meg (a
  `creationDate` elhagyva marad, ahogy volt). MI PIROSÍT: ha a rögzített idejű két előállítás hashe eltér; ha az idő elhagyva ugyanazt a hasht adná (akkor a rögzítés nem tenne semmit, a mérés díszlet).
*/
describe("a lap rögzített készítési idővel", () => {
  const at = new Date("2026-09-20T10:00:00.000Z");

  it("azonos bemenetre azonos bájtokat és hasht ad", async () => {
    const a = await worksheetSheetDocument(bemenet(), { creationDate: at });
    const b = await worksheetSheetDocument(bemenet(), { creationDate: at });
    assert.equal(a.sha256, b.sha256);
    assert.deepEqual(a.content, b.content);
  });

  it("KONTROLL: másik idővel a hash más (a rögzítés valóban az időt rögzíti)", async () => {
    const a = await worksheetSheetDocument(bemenet(), { creationDate: at });
    const b = await worksheetSheetDocument(bemenet(), {
      creationDate: new Date("2026-11-18T20:00:00.000Z"),
    });
    assert.notEqual(a.sha256, b.sha256);
  });

  it("más tartalomra a hash más (a mérés nem mindenre azonos)", async () => {
    const a = await worksheetSheetDocument(bemenet(), { creationDate: at });
    const b = await worksheetSheetDocument(bemenet({ subject: "Más tárgy" }), {
      creationDate: at,
    });
    assert.notEqual(a.sha256, b.sha256);
  });
});

/*
  A "FELVETTE" NEV A LEZARAS PILLANATABOL JON (card f450672c). Az ujragenerald gomb a tarolt bajtokkal veti ossze az ujat, ezert a lap nem kovetheti a fiok MOSTANI nevet: egy atnevezes vagy egy torolt fiok (SetNull) nem hozhat mas bajtokat.
  MI PIROSIT: ha a rogzitett nev elol jaras megszunik (a leképezés visszaall az elo nevre), akkor az atnevezett fiokos eset hasht valtoztat. A kontroll: a rogzites nelkuli (piszkozat) sor az elo nevet adja, tehat a teszt nem mindenre azonos.
*/
describe("a Felvette nev a lezaraskori rogzitett nev", () => {
  const at = new Date("2026-09-20T10:00:00.000Z");

  function sor(
    frozen: string | null,
    live: string | null,
  ): WorksheetVersionRow {
    return {
      id: "version-1",
      worksheetId: "worksheet-1",
      version: 1,
      status: "AWAITING_SIGNATURE",
      changeReason: null,
      createdByNameAtClose: frozen,
      createdBy: live === null ? null : { displayName: live },
      createdAt: new Date("2026-09-17T08:00:00.000Z"),
      closedAt: new Date("2026-09-17T20:00:00.000Z"),
      closedBy: null,
      sentForSignatureAt: null,
      sentForSignatureTo: null,
      netAmount: new Prisma.Decimal(0),
      vatAmount: new Prisma.Decimal(0),
      grossAmount: new Prisma.Decimal(0),
      lines: [],
      signature: null,
    } as unknown as WorksheetVersionRow;
  }

  async function hash(createdByName: string | null): Promise<string> {
    return (
      await worksheetSheetDocument(bemenet({ createdByName }), {
        creationDate: at,
      })
    ).sha256;
  }

  it("atnevezett fiok utan is a rogzitett nev all a lapon, azonos bajtokkal", async () => {
    const closeIdoben = toVersionSummary(
      sor("Szerelő Sándor", "Szerelő Sándor"),
      "BIO-2026-001",
    );
    const atnevezes = toVersionSummary(
      sor("Szerelő Sándor", "Kovács Béla"),
      "BIO-2026-001",
    );
    assert.equal(atnevezes.createdByName, "Szerelő Sándor");
    assert.equal(
      await hash(atnevezes.createdByName),
      await hash(closeIdoben.createdByName),
    );
  });

  it("torolt fiok (a kapcsolat null) utan is a rogzitett nev all", () => {
    const summary = toVersionSummary(
      sor("Szerelő Sándor", null),
      "BIO-2026-001",
    );
    assert.equal(summary.createdByName, "Szerelő Sándor");
  });

  it("KONTROLL: rogzites nelkul az elo nev szolgal, es a hash kovetne az atnevezest", async () => {
    const elo = toVersionSummary(sor(null, "Kovács Béla"), "BIO-2026-001");
    assert.equal(elo.createdByName, "Kovács Béla");
    assert.notEqual(
      await hash(elo.createdByName),
      await hash("Szerelő Sándor"),
    );
  });
});

/*
  A "DOLGOZOTT RAJTA" NEVEK ES A NAPLO SZERZOI IS ROGZITETTEK (card f450672c, masodik resz). MI PIROSIT: ha a lezart verzio a ELO kiosztast olvassa, egy atnevezett vagy levett felelos hasht valtoztat; ha a rogzitett lista ures, de a leker az elo nevekhez nyul, az ures lista is bukik. KONTROLL: piszkozatnal az elo nev szolgal.
*/
describe("a Dolgozott rajta nevek es a naplo szerzoi a rogzitett nevek", () => {
  const at = new Date("2026-09-20T10:00:00.000Z");

  function lap(
    closedAt: Date | null,
    frozen: string[],
    live: string[],
  ): WorksheetDetailRow {
    return {
      versions: [{ closedAt, assigneeNamesAtClose: frozen }],
      assignees: live.map((displayName, index) => ({
        userId: `user-${index}`,
        assignedAt: new Date("2026-09-17T08:00:00.000Z"),
        user: { displayName, nickname: null },
      })),
    } as unknown as WorksheetDetailRow;
  }

  const lezaras = new Date("2026-09-17T20:00:00.000Z");

  async function hash(assigneeNames: string[]): Promise<string> {
    return (
      await worksheetSheetDocument(bemenet({ assigneeNames }), {
        creationDate: at,
      })
    ).sha256;
  }

  it("lezart verzional a rogzitett lista all, atnevezes utan is, azonos bajtokkal", async () => {
    const closeIdoben = sheetAssigneeNames(
      lap(lezaras, ["Kovács Anna"], ["Kovács Anna"]),
    );
    const atnevezes = sheetAssigneeNames(
      lap(lezaras, ["Kovács Anna"], ["Nagy Anna"]),
    );
    assert.deepEqual(atnevezes, ["Kovács Anna"]);
    assert.equal(await hash(atnevezes), await hash(closeIdoben));
  });

  it("lezart verzional az URES rogzitett lista is iranyado (a levett felelos nem kerul vissza)", () => {
    assert.deepEqual(sheetAssigneeNames(lap(lezaras, [], ["Nagy Anna"])), []);
  });

  it("KONTROLL: piszkozatnal az elo kiosztas nevei szolgalnak, es a hash kovetne az atnevezest", async () => {
    const elo = sheetAssigneeNames(lap(null, [], ["Nagy Anna"]));
    assert.deepEqual(elo, ["Nagy Anna"]);
    assert.notEqual(await hash(elo), await hash(["Kovács Anna"]));
  });

  it("a naplo szerzoje az iraskor rogzitett nev, a kapcsolat csak a rogzites nelkuli sorra marad", () => {
    assert.equal(
      entryAuthorName({
        authorName: "Szerelő Sándor",
        author: { displayName: "Átnevezett Sándor" },
      }),
      "Szerelő Sándor",
    );
    assert.equal(
      entryAuthorName({ authorName: "Szerelő Sándor", author: null }),
      "Szerelő Sándor",
    );
    assert.equal(
      entryAuthorName({
        authorName: null,
        author: { displayName: "Élő Sándor" },
      }),
      "Élő Sándor",
    );
    assert.equal(entryAuthorName({ authorName: null, author: null }), null);
  });
});

/*
  A KÉT KIADOTT LAP KÖZÜL CSAK A VÉGLEGES LÁTSZIK (Balázs 2026-11-30 19:42 UTC: a munkalap-VAR-2026-019.pdf kétszer állt a Fényképei és
  fájljai blokkban, több munkalapnál is; acrobot döntése). MI PIROSIT: ha az aláírt mellett a lezáráskori is listázódik (a hiba maga); ha
  a rejtés nem verziónként áll (egy régebbi verzió aláírt lapja elrejti az újabb verzió lezáráskori lapját, vagy fordítva); ha a feltöltött
  fájl vagy az archív példány is elrejtődik; ha az aláírás előtti lezáráskori lap eltűnik; ha a verzió azonosítója kiszivárog a válaszba;
  ha az aláírt lap neve nem kap `-alairt` utótagot, vagy kettőt kap.
*/
describe("az aláírt lap fájlneve", () => {
  it("`-alairt` utótagot kap a `.pdf` elé, és másodikat nem", () => {
    assert.equal(
      signedSheetFileName("munkalap-VAR-2026-019.pdf"),
      "munkalap-VAR-2026-019-alairt.pdf",
    );
    assert.equal(
      signedSheetFileName("munkalap-VAR-2026-019-alairt.pdf"),
      "munkalap-VAR-2026-019-alairt.pdf",
    );
    assert.equal(
      signedSheetFileName(worksheetSheetFileName(null)),
      "munkalap-piszkozat-alairt.pdf",
    );
  });
});

describe("a fájlok között csak a végleges lap látszik", () => {
  const doc = (
    id: string,
    type: string,
    worksheetVersionId: string | null,
  ) => ({ id, type, worksheetVersionId, fileName: `${id}.pdf` });
  const ids = (items: readonly { id: string }[]) => items.map((i) => i.id);

  it("az aláírt lap mellett a lezáráskori nem listázódik; nélküle igen", () => {
    const both = [
      doc("g1", "GENERATED_SHEET", "v1"),
      doc("s1", "SIGNED_SHEET", "v1"),
    ];
    assert.deepEqual(ids(hideSupersededIssuedSheets(both)), ["s1"]);
    // ISMERT POZITÍV KONTROLL: aláírás előtt a lezáráskori lap látszik
    assert.deepEqual(
      ids(hideSupersededIssuedSheets([doc("g1", "GENERATED_SHEET", "v1")])),
      ["g1"],
    );
  });

  it("verziónként áll: egy másik verzió lapja nem rejt, nem rejtődik", () => {
    const items = [
      doc("g1", "GENERATED_SHEET", "v1"),
      doc("s1", "SIGNED_SHEET", "v1"),
      doc("g2", "GENERATED_SHEET", "v2"),
    ];
    // az első verzió aláírt, a második még nem: a második lezáráskori lapja marad
    assert.deepEqual(ids(hideSupersededIssuedSheets(items)), ["s1", "g2"]);
  });

  it("a feltöltött fájl, az archív példány és a verzió nélküli sor érintetlen, a sorrend marad", () => {
    const items = [
      doc("photo", "PHOTO", null),
      doc("g1", "GENERATED_SHEET", "v1"),
      doc("archive", "OTHER", null),
      doc("s1", "SIGNED_SHEET", "v1"),
      doc("loose", "GENERATED_SHEET", null),
    ];
    assert.deepEqual(ids(hideSupersededIssuedSheets(items)), [
      "photo",
      "archive",
      "s1",
      "loose",
    ]);
    // a bemenetet nem módosítja
    assert.equal(items.length, 5);
  });
});

describe("a munkalap fájllistája (szolgáltatás)", () => {
  const stored = [
    {
      id: "g1",
      worksheetVersionId: "v1",
      type: "GENERATED_SHEET",
      fileName: "munkalap-VAR-2026-019.pdf",
      contentType: "application/pdf",
      sizeBytes: 10,
      sha256: "a",
      caption: null,
      createdAt: new Date("2026-11-20T10:00:00Z"),
    },
    {
      id: "s1",
      worksheetVersionId: "v1",
      type: "SIGNED_SHEET",
      fileName: "munkalap-VAR-2026-019-alairt.pdf",
      contentType: "application/pdf",
      sizeBytes: 11,
      sha256: "b",
      caption: null,
      createdAt: new Date("2026-11-21T10:00:00Z"),
    },
  ];
  const service = () =>
    new WorksheetsService({
      detail: async () => ({ id: "ws-1" }),
      documents: async () => stored,
    } as unknown as WorksheetsRepository);

  it("belsős és partner kérőnek is csak az aláírt lap jön, a verzió azonosítója nélkül", async () => {
    for (const scope of [
      { kind: "internal" },
      { kind: "customer", customerId: "customer-1" },
    ] as const) {
      const out = await service().documents("ws-1", scope);
      assert.deepEqual(
        out.items.map((item) => item.id),
        ["s1"],
        scope.kind,
      );
      assert.ok(!("worksheetVersionId" in out.items[0]!), scope.kind);
    }
  });
});

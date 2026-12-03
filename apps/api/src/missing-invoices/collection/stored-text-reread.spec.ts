import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { InvoiceTextReading } from "./invoice-text.js";
import { parseSelector } from "./stored-text-reread.cli.js";
import {
  rereadReport,
  rereadStoredText,
  type StoredTextDocument,
} from "./stored-text-reread.js";

/**
 * A TÁROLT OLVASAT ÚJRA (acrobot 26153, FleetCor). A sorok a PDF-olvasó valódi
 * kimenetének alakja, a dokumentum tartalma helyett a teszt adja őket.
 *
 * MI PIROSÍT: ha a hibás ügyfél-azonosító marad számlaszámnak; ha a száraz
 * futás ír; ha a szállítói illesztő olvasata felülíródik; ha a banki
 * hivatkozás elveszik; ha egy szám nélküli újraolvasás egy jó régi számot
 * töröl.
 */
const FLEETCOR = [
  "Ügyfélazonosító szám | HU00008659 | ACROPORA KFT. | Számla - Eredeti példány",
  "Számla száma | E0401374511 | 1106 BUDAPEST | Számla kiállító",
  "Dózsa György út 84/B H-1068 Budapest | Adószám | 25103272-2-42",
];

const OLD: InvoiceTextReading = {
  invoiceNumber: "HU00008659",
  numberFrom: "FILE_NAME",
  supplierTaxNumber: "HU00008659",
  bankReference: "HU00008659",
};

function deps(
  documents: (Partial<StoredTextDocument> & { lines: string[] })[],
) {
  const saved: {
    id: string;
    reading: InvoiceTextReading;
    kind?: string | null;
  }[] = [];
  const byContent = new Map<Uint8Array, string[]>();
  const rows: StoredTextDocument[] = documents.map((d, i) => {
    const content = new Uint8Array([i]);
    byContent.set(content, d.lines);
    return {
      id: d.id ?? `doc-${i + 1}`,
      fileName: d.fileName ?? "1349963_HU0000865961171_2026.pdf",
      subject:
        d.subject ??
        "Az Ön üzemanyagkártya számlája elkészült, ügyfélazonosítószám: HU00008659",
      content,
      textReading: d.textReading === undefined ? OLD : d.textReading,
      importResult: d.importResult ?? null,
      kind: d.kind === undefined ? "INVOICE" : d.kind,
      origin: d.origin ?? "COLLECTED_MAIL",
    };
  });
  return {
    saved,
    deps: {
      documents: async () => rows,
      lines: async (content: Uint8Array) => byContent.get(content)!,
      navNumbers: async (base: string) =>
        base === "25103272" ? ["E0401374511"] : [],
      save: async (
        id: string,
        reading: InvoiceTextReading,
        kind: string | null,
      ) =>
        void saved.push({
          id,
          reading,
          ...(kind !== "INVOICE" ? { kind } : {}),
        }),
    },
  };
}

const SELECT = { ids: [], number: "HU00008659" };

describe("re-reading a stored document's text", () => {
  it("the FleetCor document gets its NAV number and tax number; the bank reference stays", async () => {
    const { deps: d, saved } = deps([{ lines: FLEETCOR }]);
    const rows = await rereadStoredText(d, SELECT, true);
    assert.deepEqual(rows[0]!.after, {
      invoiceNumber: "E0401374511",
      numberFrom: "NAV",
      supplierTaxNumber: "25103272-2-42",
      kind: "INVOICE",
    });
    assert.equal(rows[0]!.changed, true);
    assert.deepEqual(saved, [
      {
        id: "doc-1",
        reading: {
          invoiceNumber: "E0401374511",
          numberFrom: "NAV",
          supplierTaxNumber: "25103272-2-42",
          bankReference: "HU00008659",
        },
      },
    ]);
  });

  /*
    kártya 37b8643d: a tárolt olvasat bruttó és név nélkül állt. MI PIROSÍT: ha
    az újraolvasás nem írja be a címkés végösszeget (a változás nem is
    látszik); ha a Számlázz.hu bruttóját, pénznemét vagy nevét eldobja.
  */
  it("adds the labelled total where the stored reading had none, and shows it in the report", async () => {
    const reading = {
      invoiceNumber: "E0401374511",
      numberFrom: "NAV" as const,
      supplierTaxNumber: "25103272-2-42",
    };
    const { deps: d, saved } = deps([
      {
        lines: [...FLEETCOR, "Fizetendő: | -76.096 | Ft"],
        textReading: reading,
      },
    ]);
    const rows = await rereadStoredText(d, SELECT, true);
    assert.equal(rows[0]!.changed, true);
    assert.deepEqual(rows[0]!.amount, { before: null, after: "-76096 HUF" });
    assert.deepEqual(saved[0]!.reading, {
      ...reading,
      gross: "-76096",
      currency: "HUF",
    });
    assert.match(rereadReport(rows, true), /bruttó - -> -76096 HUF/);
  });

  it("keeps the gross, currency and name the stored reading already had", async () => {
    // a régi szám hibás (az ügyfél-azonosító), tehát a sor íródik
    const reading = {
      ...OLD,
      gross: "13000",
      currency: "EUR",
      supplierName: "Szállító Kft.",
    };
    const { deps: d, saved } = deps([
      {
        lines: [...FLEETCOR, "Fizetendő: | 12 700 | Ft"],
        textReading: reading,
      },
    ]);
    const rows = await rereadStoredText(d, SELECT, true);
    assert.deepEqual(rows[0]!.amount, {
      before: "13000 EUR",
      after: "13000 EUR",
    });
    assert.deepEqual(
      [
        saved[0]!.reading.invoiceNumber,
        saved[0]!.reading.gross,
        saved[0]!.reading.currency,
        saved[0]!.reading.supplierName,
      ],
      ["E0401374511", "13000", "EUR", "Szállító Kft."],
    );
  });

  it("dry by default: reports, writes nothing", async () => {
    const { deps: d, saved } = deps([{ lines: FLEETCOR }]);
    const rows = await rereadStoredText(d, SELECT, false);
    assert.equal(rows[0]!.changed, true);
    assert.deepEqual(saved, []);
  });

  it("an adapter-read document is left alone; an unchanged one is not written", async () => {
    const same: InvoiceTextReading = {
      invoiceNumber: "E0401374511",
      numberFrom: "NAV",
      supplierTaxNumber: "25103272-2-42",
    };
    const { deps: d, saved } = deps([
      { lines: FLEETCOR, importResult: { invoiceNumber: "X" } },
      { lines: FLEETCOR, textReading: same },
    ]);
    const rows = await rereadStoredText(d, SELECT, true);
    assert.deepEqual(
      rows.map((r) => [r.skipped, r.changed]),
      [
        ["ADAPTER_READ", false],
        [null, false],
      ],
    );
    assert.deepEqual(saved, []);
  });

  it("no number found: a good old number stays, a customer id does not", async () => {
    const noLabel = FLEETCOR.filter((l) => !l.startsWith("Számla száma"));
    const { deps: d } = deps([
      {
        lines: noLabel,
        textReading: { ...OLD, invoiceNumber: "F2602896", numberFrom: "BANK" },
      },
      { lines: noLabel },
    ]);
    const rows = await rereadStoredText(d, SELECT, false);
    assert.deepEqual(
      rows.map((r) => [r.after!.invoiceNumber, r.after!.numberFrom]),
      [
        ["F2602896", "BANK"],
        [null, null],
      ],
    );
  });

  /*
    acrobot 26157: a FleetCor SZAMLA-ATTEKINTES (info@, PDF_1307442_...) a
    tarolt BANK:HU00008659 olvasatot uresre irta volna a szaraz korben. MI
    PIROSIT: ha egy meglevo szam engedely nelkul uresre irodik, vagy ha az
    engedellyel sem.
  */
  it("a number is never cleared without --allow-clear (FleetCor overview)", async () => {
    const overview = [
      "Hivatkozási szám | E0401328435 | Fizetési határidő | 08.06.2026 | Számla kiállító | FleetCor Hungary Kft.",
      "Ügyfélazonosító szám | HU00008659 | ACROPORA KFT. | Számlaáttekintés",
      "Dokumentumszám | 1307442 | 1106 BUDAPEST",
    ];
    const bank = { ...OLD, numberFrom: "BANK" as const };
    const held = deps([{ lines: overview, textReading: bank }]);
    const rows = await rereadStoredText(held.deps, SELECT, true);
    assert.equal(rows[0]!.skipped, "WOULD_CLEAR");
    assert.deepEqual(rows[0]!.after, {
      invoiceNumber: null,
      numberFrom: null,
      supplierTaxNumber: null,
      kind: "INVOICE",
    });
    assert.deepEqual(held.saved, []);

    const allowed = deps([{ lines: overview, textReading: bank }]);
    await rereadStoredText(allowed.deps, SELECT, true, true);
    assert.deepEqual(allowed.saved, [
      {
        id: "doc-1",
        reading: {
          invoiceNumber: null,
          numberFrom: null,
          supplierTaxNumber: null,
          sellerName: "FleetCor Hungary Kft.",
          bankReference: "HU00008659",
        },
      },
    ]);
  });

  /*
    acrobot 26158: az UNAS havi dijbekeroje a VEVO (sajat) adoszamat kapta
    szamnak a banki agon, es szamlakent allhat. A sorok a PDF-olvaso valodi
    kimenete (exchange, 054517_2026-08-17.pdf). MI PIROSIT: ha a sajat
    adoszam szam vagy banki hivatkozas marad, vagy ha a dijbekero fajtaja nem
    lesz PROFORMA.
  */
  it("an UNAS pro forma gets its Sorszám, PROFORMA, and loses our tax number", async () => {
    const unas = [
      "Díjbekérő",
      "Sorszám: | DN-1853781",
      "Eladó: | Vevő:",
      "UNAS Online Kft. | Acropora Kft.",
      "Adószám: | 14114113-2-08 | Adószám: | 23916229-2-42",
      "Kelt | Fizetési határidő | Oldal | Ügyfélazonosító",
      "2026.08.17 | 2026.08.31 | 1/1 | 054517",
    ];
    const ours: InvoiceTextReading = {
      invoiceNumber: "23916229-2-42",
      numberFrom: "BANK",
      supplierTaxNumber: "14114113-2-08",
      bankReference: "23916229-2-42",
    };
    const { deps: d, saved } = deps([
      { lines: unas, textReading: ours, fileName: "054517_2026-08-17.pdf" },
    ]);
    const rows = await rereadStoredText(d, SELECT, true);
    assert.deepEqual(rows[0]!.after, {
      invoiceNumber: "DN-1853781",
      numberFrom: "LABEL",
      supplierTaxNumber: "14114113-2-08",
      kind: "PROFORMA",
    });
    assert.deepEqual(saved, [
      {
        id: "doc-1",
        reading: {
          invoiceNumber: "DN-1853781",
          numberFrom: "LABEL",
          supplierTaxNumber: "14114113-2-08",
          sellerName: "UNAS Online Kft.",
        },
        kind: "PROFORMA",
      },
    ]);
  });

  it("an upload's kind is never changed, and a pro forma never goes back", async () => {
    const lines = ["Díjbekérő", "Sorszám: | DN-1", "Adószám: | 14114113-2-08"];
    const { deps: d } = deps([
      { lines, origin: "UPLOAD", textReading: null },
      {
        lines: ["Számla", "Számla száma: | X-12345"],
        kind: "PROFORMA",
        textReading: null,
      },
    ]);
    const rows = await rereadStoredText(d, SELECT, false);
    assert.deepEqual(
      rows.map((r) => r.after!.kind),
      ["INVOICE", "PROFORMA"],
    );
  });

  // acrobot 26885: the stored Tisza 97 document after release, the same rule
  // as the collection (`withKnownNumber`)
  it("Tisza 97: the file-name number becomes the known number with its supplier", async () => {
    const { deps: d, saved } = deps([
      {
        id: "tisza",
        fileName: "U26_03861-SZ_Acropora Kereskedelm.pdf",
        subject: "számla",
        lines: [
          "Számla",
          "BUDAPEST BANK 10104167-11770300-01004002 | Adószám: | 23916229-2-42",
          "Átutalás 8 nap | 2026.10.05 | 2026.10.05 | 2026.10.13 | U26/03861-SZ",
        ],
        textReading: {
          numberFrom: "FILE_NAME",
          bankReference: "03861-SZ",
          invoiceNumber: "03861-SZ",
          supplierTaxNumber: null,
        },
      },
    ]);
    const rows = await rereadStoredText(
      {
        ...d,
        knownNumbers: async () => [
          { number: "U26/03861-SZ", supplierTaxNumber: "14880568-2-43" },
        ],
      },
      SELECT,
      true,
    );
    assert.deepEqual(rows[0]!.after, {
      invoiceNumber: "U26/03861-SZ",
      numberFrom: "NAV",
      supplierTaxNumber: "14880568-2-43",
      kind: "INVOICE",
    });
    assert.equal(saved[0]!.reading.bankReference, "03861-SZ");
  });

  /*
    A FAILED FELTÖLTÉSEK A FELTÖLTÉS LÁNCÁN (acrobot 34581). Élesben az Amblard
    számla feltöltése 2026-10-21 előtt szám nélkül tárolódott: a feltöltés nem
    nézte a saját terhelése közleményét. MI PIROSÍT: ha az újraolvasás a
    feltöltésnél nem a párosított terhelés közleményét használja, vagy ha egy
    nem feltöltött dokumentumot is így olvas.
  */
  const AMBLARD = [
    "AMBLARD SAS",
    "TVA intracommunautaire: FR61393374657",
    "Client: Acropora Kft., HU23916229",
    "Référence F2602896",
    "Montant total 180,00 EUR",
  ];
  const AMBLARD_OLD: InvoiceTextReading = {
    invoiceNumber: null,
    numberFrom: null,
    supplierTaxNumber: "FR61393374657",
    gross: "180",
    currency: "EUR",
  };
  const amblard = (origin: string, narrative: string) => {
    const { deps: d, saved } = deps([
      {
        lines: AMBLARD,
        fileName: "HUAAB[30].PDF",
        subject: null,
        textReading: AMBLARD_OLD,
        origin,
      },
    ]);
    const asked: string[] = [];
    return {
      saved,
      asked,
      deps: {
        ...d,
        knownNumbers: async () => [],
        narratives: async (id: string) => (asked.push(id), [narrative]),
      },
    };
  };

  it("a FAILED upload takes its number from its OWN debit's narrative, and the report shows the reference", async () => {
    const {
      deps: d,
      saved,
      asked,
    } = amblard("UPLOAD", "AMBLARD SAS F2602896 KARTYAS VASARLAS");
    const rows = await rereadStoredText(d, SELECT, true);
    assert.deepEqual(asked, ["doc-1"]);
    assert.deepEqual(
      [
        saved[0]?.reading.invoiceNumber,
        saved[0]?.reading.numberFrom,
        saved[0]?.reading.bankReference,
        saved[0]?.reading.gross,
      ],
      ["F2602896", "BANK", "F2602896", "180"],
    );
    assert.match(
      rereadReport(rows, false),
      /-:- \(FR61393374657\) \[INVOICE\] -> BANK:F2602896 \(FR61393374657\) \[INVOICE\] \| banki hivatkozás - -> F2602896\n/,
    );
  });

  it("an older bank reference is kept, and the report shows the fresh one beside it (barracuda, #1787)", async () => {
    const { deps: d, saved } = amblard(
      "UPLOAD",
      "AMBLARD SAS F2602896 KARTYAS VASARLAS",
    );
    const documents = await d.documents();
    documents[0]!.textReading = { ...AMBLARD_OLD, bankReference: "REGI-77123" };
    const rows = await rereadStoredText(
      { ...d, documents: async () => documents },
      SELECT,
      false,
    );
    assert.equal(saved.length, 0);
    assert.match(
      rereadReport(rows, false),
      / \| banki hivatkozás megtartva REGI-77123, friss F2602896\n/,
    );
  });

  it("the control: a debit that does not name it leaves the upload without a number, unchanged", async () => {
    const { deps: d, saved } = amblard("UPLOAD", "AMBLARD SAS");
    const rows = await rereadStoredText(d, SELECT, true);
    assert.equal(saved.length, 0);
    assert.equal(rows[0]!.changed, false);
  });

  it("a collected document is not read on the upload's chain, even with a narrative at hand", async () => {
    const { deps: d, asked } = amblard(
      "COLLECTED_MAIL",
      "AMBLARD SAS F2602896 KARTYAS VASARLAS",
    );
    const rows = await rereadStoredText(d, SELECT, false);
    assert.deepEqual(asked, []);
    assert.equal(rows[0]!.after?.invoiceNumber, null);
  });

  it("the command needs an explicit selection", () => {
    assert.equal(parseSelector(["--apply"]), null);
    assert.deepEqual(parseSelector(["--ids", "a, b", "--apply"]), {
      ids: ["a", "b"],
      number: null,
    });
    assert.deepEqual(parseSelector(["--number", "HU00008659"]), {
      ids: [],
      number: "HU00008659",
    });
    // a Javasolt számlák minden sora, az új olvasott mezőhöz (t-20261202-javasolt-67-atnezes)
    assert.deepEqual(parseSelector(["--pending", "--apply"]), {
      ids: [],
      number: null,
      pending: true,
    });
    // a Javasolt számlák bruttó nélküli sorai, azonosító-lista nélkül (t-20261202-osszeg-nem-olvashato)
    assert.deepEqual(parseSelector(["--pending-without-amount"]), {
      ids: [],
      number: null,
      pendingWithoutAmount: true,
    });
    // a 2026-10-05 előtti olvasatlan feltöltések pótlása (barracuda mérése: 19)
    assert.deepEqual(parseSelector(["--unread-uploads", "--apply"]), {
      ids: [],
      number: null,
      unreadUploads: true,
    });
    // a FAILED feltöltések, a nap budapesti éjfelétől (2026-10-01 00:00 CEST)
    assert.deepEqual(
      parseSelector(["--failed-uploads", "--since", "2026-10-01"]),
      {
        ids: [],
        number: null,
        failedUploads: { since: new Date("2026-09-30T22:00:00.000Z") },
      },
    );
    assert.deepEqual(parseSelector(["--failed-uploads"]), {
      ids: [],
      number: null,
      failedUploads: { since: null },
    });
    // egy elírt nap vagy egy magában álló --since nem fut le csendben mindenre
    assert.equal(
      parseSelector(["--failed-uploads", "--since", "2026-10-32"]),
      null,
    );
    assert.equal(parseSelector(["--failed-uploads", "--since", "10-01"]), null);
    assert.equal(parseSelector(["--failed-uploads", "--since"]), null);
    assert.equal(parseSelector(["--ids", "a", "--since", "2026-10-01"]), null);
  });
});

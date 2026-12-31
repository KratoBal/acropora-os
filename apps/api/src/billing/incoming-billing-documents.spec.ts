import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma, type IncomingBillingDocument } from "@acropora/database";
import {
  incomingBankMatchLabel,
  type IncomingDocumentListItem,
} from "@acropora/types";

import {
  candidateDocument,
  documentPairing,
  incomingBillingDocument,
} from "../testing/billing-documents.fixture.js";
import type { DocumentPairing } from "../missing-invoices/missing-invoices.service.js";
import {
  bankMatchOf,
  filterIncoming,
  incomingListResponse,
  sortIncoming,
  pairingOfRow,
  incomingPaymentOf,
  mailboxOnlyPaidItems,
  pairingNumberKey,
  pairingNumberKeys,
  pairingTaxKey,
  paymentStateOf,
  toIncomingDetail,
  toIncomingListItem,
} from "./incoming-billing-documents.js";
import { supplierTaxBase } from "./billing-duplicates.js";
import { setOffKeyOf } from "./incoming-set-off.js";
import { incomingListItems } from "./purchase-incoming.js";
import { identityTaxNumber, invoiceIdentity } from "./invoice-identity.js";

const D = (value: string | number) => new Prisma.Decimal(value);
const day = (value: string) => new Date(`${value}T00:00:00Z`);

const row = (
  over: Partial<IncomingBillingDocument> = {},
): IncomingBillingDocument =>
  incomingBillingDocument({
    versionCount: 2,
    documentNumber: "KI-2026/77",
    supplierName: "Korall Import Kft.",
    ...over,
  });

const debit = { bookingDate: "2026-09-30", amount: "12700", currency: "HUF" };
const candidate = (
  over: Partial<DocumentPairing["document"]> = {},
): DocumentPairing["document"] =>
  candidateDocument({
    id: "doc-1",
    source: "NAV",
    number: "KI-2026/77",
    date: "2026-09-28",
    supplierName: "Korall Import Kft.",
    hasOriginal: true,
    ...over,
  });
const pairing = (over: Partial<DocumentPairing> = {}): DocumentPairing =>
  documentPairing({ document: candidate(), ...over });

// MI PIROSÍT: ha a hiányzó kifizetés-adat „nincs fizetve” lenne; ha a kerekítés
// egy forint alatti maradékkal részlegesnek, vagy egy cent hiánnyal fizetettnek
// mondana egy számlát; ha a sztornó (negatív bruttó) sosem lehetne fizetett.
// A számítás közös a kimenő listával (`@acropora/types` paymentStateOf).
describe("paymentStateOf", () => {
  const state = (paid: string, gross: string, currency = "HUF", known = true) =>
    paymentStateOf({
      paymentsKnown: known,
      paidAmount: D(paid),
      grossAmount: D(gross),
      currency,
    });

  it("without payment data the state is unknown, even at zero paid", () => {
    assert.equal(state("0", "12700", "HUF", false), "UNKNOWN");
  });

  it("measures the paid sum against the gross, within the currency's rounding", () => {
    assert.deepEqual(
      [
        state("12700", "12700"),
        state("12699.6", "12700"),
        // a forint tűrése 2 Ft (az 5 forintos készpénz-kerekítés): a részleges
        // eset ezért 3 Ft hiánnyal mér (murena kérése, 25902)
        state("12697", "12700"),
        state("0", "12700"),
        state("99.99", "100", "EUR"),
        state("99.996", "100", "EUR"),
        state("-12700", "-12700"),
        state("13000", "12700"),
      ],
      ["PAID", "PAID", "PARTIAL", "UNPAID", "PARTIAL", "PAID", "PAID", "PAID"],
    );
  });
});

// MI PIROSÍT: ha a „nem párosítandó” a két döntött eseten (acrobot 25879) kívül
// is megjelenne, vagy valamelyikükön nem; ha egy párosított terhelés a nem a
// cégre szóló számlán is párosítottnak mutatná.
describe("bankMatchOf", () => {
  const match = (
    sourceDocumentId: string | null,
    kindCode: string,
    found?: DocumentPairing,
  ) =>
    bankMatchOf(
      { sourceDocumentId, kindCode, grossAmount: D(12700) },
      new Map(found ? [["doc-1", found]] : []),
    );

  it("not to pair only for a bill to someone else or a proforma", () => {
    assert.deepEqual(
      [
        match("doc-1", "SZ", pairing({ payee: "NOT_COMPANY" })),
        match("doc-1", "d", pairing({ debits: [] })),
        match("doc-1", "SZ", pairing({ kind: "PROFORMA", debits: [] })),
      ],
      [
        { state: "NOT_TO_PAIR", reason: "NOT_COMPANY", debits: [] },
        { state: "NOT_TO_PAIR", reason: "PROFORMA", debits: [] },
        { state: "NOT_TO_PAIR", reason: "PROFORMA", debits: [] },
      ],
    );
  });

  // „Nem könyvelendő” (Balázs, 2026-10-26): kézi jelölés, nyer minden más ok előtt,
  // a párosított terhelés sem látszik rajta
  it("a hand-marked not-bookable invoice is not to pair, before any other reason, even with a pairing", () => {
    const marked = (
      found?: DocumentPairing,
      kindCode = "SZ",
      grossAmount = D(12700),
    ) =>
      bankMatchOf(
        { sourceDocumentId: "doc-1", kindCode, grossAmount, notBookable: true },
        new Map(found ? [["doc-1", found]] : []),
      );
    const expected = {
      state: "NOT_TO_PAIR",
      reason: "NOT_BOOKABLE",
      debits: [],
    };
    assert.deepEqual(
      [
        marked(),
        marked(pairing({ debits: [debit] })),
        marked(pairing({ payee: "NOT_COMPANY" })),
        marked(undefined, "D"),
        marked(undefined, "SZ", D(0)),
      ],
      [expected, expected, expected, expected, expected],
    );
    // the same invoice without the mark is paired again
    assert.equal(
      bankMatchOf(
        { sourceDocumentId: "doc-1", kindCode: "SZ", grossAmount: D(12700) },
        new Map([["doc-1", pairing({ debits: [debit] })]]),
      ).state,
      "PAIRED",
    );
  });

  it("the list item carries the mark, and a row never marked says false", () => {
    const marked = toIncomingListItem(
      row({ notBookable: true }),
      new Map([["doc-1", pairing({ debits: [debit] })]]),
    );
    assert.deepEqual(
      [marked.notBookable, marked.bankMatch.reason],
      [true, "NOT_BOOKABLE"],
    );
    assert.equal(toIncomingListItem(row(), new Map()).notBookable, false);
  });

  // „Papíron megvan” (Balázs, 2026-11-02). MI PIROSÍT: ha a soron álló jelölés
  // nem látszana; ha a párosított terhelésen álló (Hiányzó számlák) jelölést a
  // sor nem örökölné; ha a terheléstől örökölt jelölés „itt jelöltnek” látszana
  // (azt itt nem lehet visszavonni); ha jelölés nélkül is igaz lenne.
  it("paper-original: the row's own mark, or the paired debit's, and only the first is marked here", () => {
    const own = toIncomingListItem(
      row({ paperOriginalAt: new Date("2026-11-02T20:00:00Z") }),
      new Map(),
    );
    assert.deepEqual(
      [own.paperOriginal, own.paperOriginalMarkedHere],
      [true, true],
    );
    const fromDebit = toIncomingListItem(
      row(),
      new Map([["doc-1", pairing({ paperOriginal: true })]]),
    );
    assert.deepEqual(
      [fromDebit.paperOriginal, fromDebit.paperOriginalMarkedHere],
      [true, false],
    );
    const none = toIncomingListItem(
      row(),
      new Map([["doc-1", pairing({ paperOriginal: false })]]),
    );
    assert.deepEqual(
      [none.paperOriginal, none.paperOriginalMarkedHere],
      [false, false],
    );
  });

  // MMXH két számlája (Balázs, 2026-11-03 00:03 UTC): a terhelés a postafiókos
  // példányhoz van párosítva (más azonosító, ugyanaz a szám). MI PIROSÍT: ha a
  // jelölés csak a forrás-azonosító szerint érne a sorhoz; ha a számot nem
  // egyeznénk (szóköz, per jel, kisbetű); ha egy MÁS számú terhelés jelölése
  // átszivárogna; ha a hamis jelölés (false) igazzá válna; ha egy MÁS
  // SZÁLLÍTÓ ugyanazon tömörített számú terhelésének jelölése átszivárogna
  // (barracuda, #2013 review: 2026/0001 és 2026-0001).
  it("paper-original by number AND supplier: the debit's mark reaches the row when the paired copy has another id", () => {
    const byNumber = (
      paperOriginal: boolean,
      number = "KI 2026/77",
      supplier = "Korall Import Kft.",
    ) =>
      new Map([
        ["mailbox-copy", pairing({ paperOriginal })],
        [pairingNumberKey(number, supplier)!, pairing({ paperOriginal })],
      ]);
    assert.equal(toIncomingListItem(row(), byNumber(true)).paperOriginal, true);
    assert.equal(
      toIncomingListItem(row(), byNumber(false)).paperOriginal,
      false,
    );
    assert.equal(
      toIncomingListItem(row(), byNumber(true, "KI-2026/99")).paperOriginal,
      false,
      "another invoice's number does not carry the mark",
    );
    assert.equal(
      toIncomingListItem(row(), byNumber(true, "KI 2026/77", "Másik Kft."))
        .paperOriginal,
      false,
      "the same compacted number at ANOTHER supplier does not carry the mark",
    );
    assert.equal(
      toIncomingListItem(row(), byNumber(true)).paperOriginalMarkedHere,
      false,
    );
  });

  /*
    A SZÁM ÉS AZ ADÓSZÁM SZERINTI KULCS (kártya 9ccd7769, Balázs 2026-11-03). A név-kulcs
    nem találja meg ugyanazt a szállítót elgépelt vagy megváltozott névvel; az adószám
    törzse igen. MI PIROSÍT: ha az adószámos kulcs nem működne név nélkül (más név, ugyanaz
    az adószám és szám: a jelölés átmegy); ha a régi név-kulcs elveszne (adószám nélküli
    oldal, ugyanaz a név: átmegy, mint eddig); ha egy MÁS adóalany ugyanazon tömörített
    számú és MÁS nevű számlájának jelölése átszivárogna (a #2013 eset marad zárva); ha az
    adószám formátuma (kötőjelek, szóköz) számítana; ha a szám formátuma számítana.
  */
  it("paper-original by number AND tax number: the same taxpayer under another spelling of its name still gets the mark", () => {
    const marks = (number: string, supplier: string, tax: string | null) =>
      new Map(
        pairingNumberKeys(number, supplier, tax).map((key) => [
          key,
          pairing({ paperOriginal: true }),
        ]),
      );
    const rowOf = (over: Partial<IncomingBillingDocument>) =>
      toIncomingListItem(
        row({ sourceDocumentId: null, ...over }),
        marks("KI 2026/77", "Korall Import", "12345678-2-41"),
      ).paperOriginal;
    // a név máshogy van írva (a „Kft.” elmaradt), az adószám és a szám ugyanaz: átmegy
    assert.equal(
      rowOf({
        supplierName: "Korall Import Kft.",
        supplierTaxNumber: "12345678-2-41",
      }),
      true,
    );
    // az adószám formátuma nem számít (törzs, kötőjel nélkül, szóközzel)
    assert.equal(
      rowOf({
        supplierName: "Korall Imp.",
        supplierTaxNumber: "12345678 2 41",
      }),
      true,
    );
    // ugyanaz a név, de a sor adószáma nincs: a régi név-kulcs viszi át, mint eddig
    assert.equal(
      rowOf({ supplierName: "Korall Import", supplierTaxNumber: null }),
      true,
    );
    // MÁS adóalany, más név, ugyanaz a tömörített szám (2026/77 és 2026-77): NEM megy át
    assert.equal(
      rowOf({
        documentNumber: "KI-2026-77",
        supplierName: "Másik Kft.",
        supplierTaxNumber: "87654321-2-41",
      }),
      false,
      "another taxpayer's invoice with the same compacted number does not carry the mark",
    );
    // ugyanaz az adószám, MÁS számlaszám: NEM megy át
    assert.equal(
      rowOf({
        documentNumber: "KI 2026/78",
        supplierName: "Korall Import",
        supplierTaxNumber: "12345678-2-41",
      }),
      false,
    );
  });

  /*
    A SAJÁT ADÓSZÁMUNK ÉS A KÜLFÖLDI AZONOSÍTÓ NEM SZÁLLÍTÓI KULCS (barracuda, #2093 review;
    ugyanaz a hibacsalád, mint a #2013: egy hamis „papíron megvan” elrejt egy hiányzó
    számlát). MI PIROSÍT: ha a vevő (mi) adószáma szállítói kulccsá válna (a kiolvasás egy
    számlán a vevőét is látja); ha két külföldi cég azonos nyolc számjegye ugyanazt a kulcsot
    adná (DE123456789 és ATU12345678); ha a magyar alak (8 vagy 11 jegy, HU előtaggal) nem
    menne át.
  */
  it("our own tax number and a foreign identifier are not a supplier key", () => {
    assert.equal(
      supplierTaxBase("23916229-2-42"),
      null,
      "the buyer's own number",
    );
    assert.equal(supplierTaxBase("23916229"), null);
    assert.equal(supplierTaxBase("DE123456789"), null);
    assert.equal(supplierTaxBase("ATU12345678"), null);
    assert.equal(supplierTaxBase("12345678"), "12345678");
    assert.equal(supplierTaxBase("12345678-2-41"), "12345678");
    assert.equal(supplierTaxBase("HU12345678"), "12345678");
    assert.equal(supplierTaxBase(null), null);
    assert.equal(pairingTaxKey("KI 1", "23916229-2-42"), null);
    assert.equal(pairingTaxKey("KI 1", "DE123456789"), null);
  });

  it("two different suppliers with the same number, both read with OUR tax number, do not share a mark", () => {
    const marks = new Map(
      pairingNumberKeys("KI 2026/77", "Első Kft.", "23916229-2-42").map(
        (key) => [key, pairing({ paperOriginal: true })],
      ),
    );
    const second = toIncomingListItem(
      row({
        sourceDocumentId: null,
        documentNumber: "KI-2026-77",
        supplierName: "Második Kft.",
        supplierTaxNumber: "23916229-2-42",
      }),
      marks,
    );
    assert.equal(second.paperOriginal, false);
    // ugyanaz a szállító (a név egyezik) a nev-kulcson továbbra is megtalálja
    const same = toIncomingListItem(
      row({
        sourceDocumentId: null,
        documentNumber: "KI-2026-77",
        supplierName: "Első Kft.",
        supplierTaxNumber: "23916229-2-42",
      }),
      marks,
    );
    assert.equal(same.paperOriginal, true);
  });

  it("the keys: the tax-number key first, the name key after, only what the data allows", () => {
    assert.deepEqual(
      pairingNumberKeys("KI 2026/77", "Korall Import Kft.", "12345678-2-41"),
      [
        "number:ki202677|tax:12345678",
        pairingNumberKey("KI 2026/77", "Korall Import Kft.")!,
      ],
    );
    // adószám nélkül csak a név-kulcs (a régi viselkedés)
    assert.deepEqual(
      pairingNumberKeys("KI 2026/77", "Korall Import Kft.", null),
      [pairingNumberKey("KI 2026/77", "Korall Import Kft.")!],
    );
    // szám nélkül egyik sem; név nélkül csak az adószámos
    assert.deepEqual(pairingNumberKeys("", "Korall", "12345678"), []);
    assert.deepEqual(pairingNumberKeys("KI 1", "", "12345678"), [
      "number:ki1|tax:12345678",
    ]);
    assert.equal(pairingTaxKey("KI 1", "nem szám"), null);
    // a tömörített szám formátum-független: 2026/0001 és 2026-0001 ugyanaz, szállítónként
    assert.equal(
      pairingTaxKey("2026/0001", "12345678-2-41"),
      pairingTaxKey("2026-0001", "12345678"),
    );
  });

  it("paired with the debits, otherwise unpaired", () => {
    assert.deepEqual(
      [
        match("doc-1", "SZ", pairing()),
        match("doc-1", "SZ", pairing({ debits: [] })),
        match("doc-1", "SZ"),
        match(null, "SZ"),
        match(
          "doc-1",
          "SZ",
          pairing({ payee: "UNKNOWN", kind: "PREMIUM_NOTICE" }),
        ),
      ].map((m) => [m.state, m.debits.length]),
      [
        ["PAIRED", 1],
        ["UNPAIRED", 0],
        ["UNPAIRED", 0],
        ["UNPAIRED", 0],
        ["PAIRED", 1],
      ],
    );
  });
});

// MI PIROSÍT: ha egy összeg rossz tizedesre kerekedne (forint egészre, deviza
// két tizedesre); ha a kifizetés banki tranzakció-azonosítója kiszivárogna az
// adatlapra; ha az e-számla jelölés vagy a párosítás nem a sorból jönne.
/*
  A KIFIZETETTSÉG A FEEDBŐL ÉS A BANKI PÁROSÍTÁSBÓL (acrobot 25988). MI PIROSÍT:
  ha a Számlázz.hu kifizetése nem nyerne a párosítás fölött; ha a részben
  fizetett feed és a párosítás eltérése nem lenne jelölve; ha egy fizetés
  nélküli, de párosított számla nem lenne nálunk fizetett, a legutolsó terhelés
  napjával; ha egy nem párosítandó (díjbekérő, nem a cégre szóló) számla a
  párosítás miatt fizetettnek látszana.
*/
describe("incomingPaymentOf", () => {
  const paired = bankMatchOf(
    row(),
    new Map([
      [
        "doc-1",
        pairing({
          debits: [debit, { ...debit, bookingDate: "2026-10-02", amount: "0" }],
        }),
      ],
    ]),
  );
  const unpaired = bankMatchOf(row(), new Map());
  const result = (
    over: Partial<IncomingBillingDocument>,
    match = paired,
    paidInFull = true,
  ) => {
    const r = incomingPaymentOf(row(over), match, paidInFull);
    return [
      r.paymentState,
      r.paymentSource,
      r.paidAmount,
      r.lastPaymentDate,
      r.paymentConflict,
    ];
  };

  it("the feed's payment wins; a part payment against a full pairing is flagged", () => {
    assert.deepEqual(
      result({ paidAmount: D(12700), lastPaymentDate: day("2026-09-29") }),
      ["PAID", "SZAMLAZZ", "12700", "2026-09-29", false],
    );
    assert.deepEqual(
      result({ paidAmount: D(5000), lastPaymentDate: day("2026-09-29") }),
      ["PARTIAL", "SZAMLAZZ", "5000", "2026-09-29", true],
    );
    assert.deepEqual(
      result(
        { paidAmount: D(5000), lastPaymentDate: day("2026-09-29") },
        unpaired,
      ),
      ["PARTIAL", "SZAMLAZZ", "5000", "2026-09-29", false],
    );
  });

  it("no payment in the feed, paired: paid with us, the gross, the latest debit's day", () => {
    assert.deepEqual(result({}), [
      "PAID",
      "BANK_PAIRING",
      "12700",
      "2026-10-02",
      false,
    ]);
    // a feed version without payments at all is the same
    assert.deepEqual(result({ paymentsKnown: false }), [
      "PAID",
      "BANK_PAIRING",
      "12700",
      "2026-10-02",
      false,
    ]);
  });

  it("a pairing that is not a full payment (an amount difference, paid twice, a refund) is not paid", () => {
    assert.deepEqual(result({}, paired, false), [
      "UNPAID",
      null,
      "0",
      null,
      false,
    ]);
    // nor does it raise a conflict against a part payment in the feed
    assert.deepEqual(
      result(
        { paidAmount: D(5000), lastPaymentDate: day("2026-09-29") },
        paired,
        false,
      ),
      ["PARTIAL", "SZAMLAZZ", "5000", "2026-09-29", false],
    );
  });

  it("neither: the feed's state, no source; not to pair is not paired", () => {
    assert.deepEqual(result({}, unpaired), ["UNPAID", null, "0", null, false]);
    assert.deepEqual(result({ paymentsKnown: false }, unpaired), [
      "UNKNOWN",
      null,
      "0",
      null,
      false,
    ]);
    const proforma = bankMatchOf(
      row({ kindCode: "D" }),
      new Map([["doc-1", pairing()]]),
    );
    assert.deepEqual(result({ kindCode: "D" }, proforma)[0], "UNPAID");
  });
});

/*
  A NULLA VÉGÖSSZEGŰ SZÁMLA (kártya 847bca33). MI PIROSÍT: ha banki párt vár
  (UNPAIRED); ha egy kézi párosítást felülír.
*/
describe("a zero-total invoice is not to be paired", () => {
  it("unpaired: NOT_TO_PAIR with its reason; paired by hand: PAIRED", () => {
    assert.deepEqual(bankMatchOf(row({ grossAmount: D(0) }), new Map()), {
      state: "NOT_TO_PAIR",
      reason: "ZERO_TOTAL",
      debits: [],
    });
    assert.equal(
      bankMatchOf(row({ grossAmount: D(0) }), new Map([["doc-1", pairing()]]))
        .state,
      "PAIRED",
    );
  });
});

/*
  A KÉSZPÉNZES SZÁMLA (Balázs 2026-12-03, kártya c25b21bf; a KROKIGLAS 2026-11-26-i papír számlája). MI PIROSÍT: ha a készpénzes
  számla banki párt vár (UNPAIRED, „Nincs banki pár”); ha az utánvét vagy az üres mód is készpénzesnek számít; ha egy mégis megtalált
  banki pár elveszne; ha a lista felirata nem a rövid „Készpénzes”.
*/
describe("a cash invoice is not to be paired", () => {
  it("készpénz: NOT_TO_PAIR / CASH, labelled Készpénzes; a bank pair still wins", () => {
    for (const paymentMethod of ["Készpénz", "készpénz", "KESZPENZ", "Cash"]) {
      const match = bankMatchOf(row({ paymentMethod }), new Map());
      assert.deepEqual(
        match,
        { state: "NOT_TO_PAIR", reason: "CASH", debits: [] },
        paymentMethod,
      );
      assert.equal(incomingBankMatchLabel(match), "Készpénzes");
    }
    assert.equal(
      bankMatchOf(
        row({ paymentMethod: "Készpénz" }),
        new Map([["doc-1", pairing({ debits: [debit] })]]),
      ).state,
      "PAIRED",
    );
  });

  it("utánvét, átutalás, kártya, a mixed field and an empty method stay to be paired", () => {
    for (const paymentMethod of [
      "Utánvét",
      "cash on delivery",
      "Átutalás",
      "Bankkártya",
      "Átutalás / készpénz",
      "Bankkártya vagy készpénz",
      "",
      null,
    ]) {
      const match = bankMatchOf(row({ paymentMethod }), new Map());
      assert.equal(match.state, "UNPAIRED", String(paymentMethod));
      assert.equal(incomingBankMatchLabel(match), "Nincs banki pár");
    }
  });
});

/*
  A KÉZI „FIZETVE” A BESZERZÉSI SZÁMLÁRÓL (barracuda 2026-10-17; Balázs 2026-10-19). MI PIROSÍT: ha a
  jóváhagyott beszerzési sor a kézi jelölést elvesztené; ha a jelölés a Számlázz.hu fizetése vagy a banki
  párosítás FÖLÉ kerülne (azoknak van forrásuk, ennek nincs); ha a jelölés más forrású sort (feed,
  postafiók) is fizetettre tenne; ha egy fel nem jelölt PURCHASE sor fizetettnek látszana.
*/
describe("a beszerzési számla kézi „Fizetve” jelölése a jóváhagyott soron", () => {
  const paired = bankMatchOf(
    row(),
    new Map([["doc-1", pairing({ debits: [debit] })]]),
  );
  const unpaired = bankMatchOf(row(), new Map());
  const manual = { paidAt: day("2026-10-05") };
  const state = (
    over: Partial<IncomingBillingDocument>,
    match = unpaired,
    paidInFull = false,
    manualPaid: { paidAt: Date | null } | null = manual,
  ) => {
    const r = incomingPaymentOf(row(over), match, paidInFull, manualPaid);
    return [r.paymentState, r.paymentSource, r.paidAmount, r.lastPaymentDate];
  };

  it("a jelölés fizetett, a bruttóval és a jelölés napjával, forrás-jelölés nélkül (mint jóváhagyás előtt)", () => {
    assert.deepEqual(state({ paymentsKnown: false }), [
      "PAID",
      null,
      "12700",
      "2026-10-05",
    ]);
  });

  it("jelölés nélkül ugyanez a sor „Nincs adat” marad", () => {
    assert.deepEqual(state({ paymentsKnown: false }, unpaired, false, null), [
      "UNKNOWN",
      null,
      "0",
      null,
    ]);
  });

  it("a Számlázz.hu fizetése és a banki párosítás megelőzi a jelölést", () => {
    assert.deepEqual(
      state({ paidAmount: D(5000), lastPaymentDate: day("2026-09-29") }),
      ["PARTIAL", "SZAMLAZZ", "5000", "2026-09-29"],
    );
    assert.deepEqual(state({ paymentsKnown: false }, paired, true), [
      "PAID",
      "BANK_PAIRING",
      "12700",
      "2026-09-30",
    ]);
  });

  it("a jelölés napja hiányozhat (a fizetés napja nincs kitöltve)", () => {
    assert.deepEqual(
      state({ paymentsKnown: false }, unpaired, false, { paidAt: null }),
      ["PAID", null, "12700", null],
    );
  });

  it("csak a PURCHASE forrású sor kaphat jelölést: a feed és a postafiókos sor nem", () => {
    const item = (source: string) =>
      toIncomingListItem(
        row({
          source: source as IncomingBillingDocument["source"],
          paymentsKnown: false,
        }),
        new Map(),
        false,
        manual,
      ).paymentState;
    assert.deepEqual(
      [item("PURCHASE"), item("SZAMLAZZ"), item("MAILBOX")],
      ["PAID", "UNKNOWN", "UNKNOWN"],
    );
  });

  it("az adatlap ugyanazt adja, mint a lista", () => {
    const purchase = row({ source: "PURCHASE", paymentsKnown: false });
    const listed = toIncomingListItem(purchase, new Map(), false, manual);
    const detail = toIncomingDetail(purchase, new Map(), false, manual);
    assert.deepEqual(
      [detail.paymentState, detail.paidAmount, detail.lastPaymentDate],
      [listed.paymentState, listed.paidAmount, listed.lastPaymentDate],
    );
    assert.equal(detail.paymentState, "PAID");
  });
});

describe("toIncomingListItem and toIncomingDetail", () => {
  it("formats amounts per currency and derives the states", () => {
    const pairings = new Map([["doc-1", pairing()]]);
    const huf = toIncomingListItem(
      row({ paidAmount: D(12700), lastPaymentDate: day("2026-09-30") }),
      pairings,
    );
    const eur = toIncomingListItem(
      row({
        currency: "EUR",
        electronic: false,
        exchangeRate: D("391.25"),
        netAmount: D(70),
        vatAmount: D("16.2"),
        grossAmount: D("86.2"),
        paidAmount: D(50),
        kindCode: "HS",
      }),
      pairings,
    );
    assert.deepEqual(
      [
        huf.grossAmount,
        huf.paymentState,
        huf.lastPaymentDate,
        huf.bankMatch.state,
        huf.invoiceFormat,
        huf.kindLabel,
      ],
      ["12700", "PAID", "2026-09-30", "PAIRED", "ELECTRONIC", "Számla"],
    );
    assert.deepEqual(
      [
        eur.netAmount,
        eur.vatAmount,
        eur.grossAmount,
        eur.paidAmount,
        eur.exchangeRate,
        eur.paymentState,
        eur.invoiceFormat,
        eur.kindLabel,
      ],
      [
        "70.00",
        "16.20",
        "86.20",
        "50.00",
        "391.25",
        "PARTIAL",
        "PAPER",
        "Helyesbítő számla",
      ],
    );
  });

  it("the detail carries the parties and payments, without the bank transaction id", () => {
    const detail = toIncomingDetail(
      row({
        payments: [
          {
            date: "2026-09-30",
            title: "átutalás",
            amount: "12700",
            note: null,
            bankTransactionId: "9001",
          },
        ],
      }),
      new Map(),
    );
    assert.deepEqual(
      [
        detail.supplier,
        detail.buyer,
        detail.payments,
        detail.versionCount,
        detail.receivedAt,
      ],
      [
        {
          name: "Korall Import Kft.",
          address: "1010 Budapest, Minta utca 1.",
          taxNumber: "12345678-2-41",
          euTaxNumber: null,
          bankAccount: null,
        },
        { name: "Acropora Kft.", taxNumber: "23916229-2-42" },
        [
          {
            date: "2026-09-30",
            title: "átutalás",
            amount: "12700",
            note: null,
          },
        ],
        2,
        "2026-10-01T08:00:00.000Z",
      ],
    );
  });
});

const item = (
  over: Partial<IncomingDocumentListItem>,
): IncomingDocumentListItem => ({
  ...toIncomingListItem(row(), new Map()),
  ...over,
});

// MI PIROSÍT: ha egy szűrő a másik mezőt nézné (kelt helyett teljesítést); ha a
// határnap kiesne; ha a teljesítés nélküli számla dátum-szűrésnél átcsúszna; ha
// a rövid számsor adószám-találatot adna (a „Kft. 2” minden adószámra illene);
// ha a pénznem vagy a típus a kis- és nagybetűn múlna.
describe("filterIncoming", () => {
  const a = item({
    id: "a",
    documentNumber: "A-1",
    supplierName: "Korall Import Kft.",
    supplierTaxNumber: "12345678-2-41",
    issueDate: "2026-09-28",
    fulfillmentDate: "2026-09-25",
    kindCode: "SZ",
    currency: "HUF",
    paymentState: "PAID",
  });
  const b = item({
    id: "b",
    documentNumber: "B-1",
    supplierName: "Halbolt Bt.",
    supplierTaxNumber: "87654321-1-13",
    issueDate: "2026-09-30",
    fulfillmentDate: null,
    kindCode: "D",
    currency: "EUR",
    paymentState: "UNKNOWN",
    bankMatch: { state: "NOT_TO_PAIR", reason: "PROFORMA", debits: [] },
  });
  const c = item({
    id: "c",
    documentNumber: "C-1",
    supplierName: "Korall Import Kft.",
    issueDate: "2026-09-30",
    fulfillmentDate: "2026-10-01",
    paymentState: "PARTIAL",
  });
  const ids = (query: Parameters<typeof filterIncoming>[1]) =>
    filterIncoming([a, b, c], query).map((x) => x.id);

  it("sorts the newest issue date first, then by number", () => {
    assert.deepEqual(ids({}), ["b", "c", "a"]);
  });

  it("finds the supplier by name or by tax number digits", () => {
    assert.deepEqual(
      [
        ids({ q: "korall" }),
        ids({ q: "87654321" }),
        ids({ q: "8765-4321" }),
        ids({ q: "2" }),
      ],
      [["c", "a"], ["b"], ["b"], []],
    );
  });

  it("filters the period on the chosen date, both ends included", () => {
    assert.deepEqual(
      [
        ids({ from: "2026-09-28", to: "2026-09-28" }),
        ids({ from: "2026-09-25", to: "2026-09-25", dateBasis: "FULFILLMENT" }),
        ids({ from: "2026-09-01", dateBasis: "FULFILLMENT" }),
        ids({ to: "2026-09-29" }),
      ],
      [["a"], ["a"], ["c", "a"], ["a"]],
    );
  });

  it("filters payment, kind, currency and bank match", () => {
    assert.deepEqual(
      [
        ids({ paymentState: "PARTIAL" }),
        ids({ kindCode: "d" }),
        ids({ currency: "eur" }),
        ids({ bankMatch: "NOT_TO_PAIR" }),
        ids({ bankMatch: "UNPAIRED", q: "korall", paymentState: "PAID" }),
      ],
      [["c"], ["b"], ["b"], ["b"], ["a"]],
    );
  });
});

// MI PIROSÍT: ha a lapozás a szűrés előtt vágna; ha a szűrő-választék a szűrt
// sorokból jönne (egy választott típus után a többi eltűnne a legördülőből).
describe("incomingListResponse", () => {
  const all = [1, 2, 3, 4, 5].map((n) =>
    item({
      id: `r${n}`,
      documentNumber: `N-${n}`,
      issueDate: `2026-09-0${n}`,
      kindCode: n === 5 ? "D" : "SZ",
      currency: n === 5 ? "EUR" : "HUF",
    }),
  );

  it("pages the filtered rows and offers the facets of all rows", () => {
    const response = incomingListResponse(all, {
      page: 2,
      pageSize: 2,
      kindCode: "SZ",
    });
    assert.deepEqual(
      [response.items.map((x) => x.id), response.pagination, response.facets],
      [
        ["r2", "r1"],
        { page: 2, pageSize: 2, totalItems: 4, totalPages: 2 },
        {
          kindCodes: [
            { code: "D", label: "Díjbekérő" },
            { code: "SZ", label: "Számla" },
          ],
          currencies: ["EUR", "HUF"],
        },
      ],
    );
  });
});

/*
  A BEJÖVŐ LISTA RENDEZÉSE (Balázs kérése, kártya 2f6369a4). MI PIROSÍT: ha a számszerű összeg szövegként rendeződik ("250" az
  "1000" után); ha a számlaszám számai nem számként ("N-2" a "N-10" előtt); ha az ékezetes szállítónév a Z után áll; ha az üres összeg
  az elejére kerülne; ha az egyenlő értékű sorok felcserélődnek; ha a rendezés a lapozás UTÁN fut (a lap csak a saját sorait
  rendezné); ha a mező nem a fehér listáról jöhet; ha rendezés nélkül az eddigi sorrend változik.
*/
describe("sortIncoming", () => {
  const rows = [
    item({
      id: "a",
      documentNumber: "N-10",
      supplierName: "Zita Bt.",
      issueDate: "2026-09-02",
      grossAmount: "1000",
    }),
    item({
      id: "b",
      documentNumber: "N-2",
      supplierName: "Ábel Kft.",
      issueDate: "2026-09-03",
      grossAmount: "250",
    }),
    item({
      id: "c",
      documentNumber: "N-1",
      supplierName: "Béla Kft.",
      issueDate: "2026-09-01",
      grossAmount: null,
    }),
    item({
      id: "d",
      documentNumber: "N-3",
      supplierName: "Béla Kft.",
      issueDate: "2026-09-03",
      grossAmount: "250",
    }),
  ];
  const ids = (list: readonly { id: string }[]) =>
    list.map((x) => x.id).join("");

  it("keeps the given order without a sort", () => {
    assert.equal(ids(sortIncoming(rows, undefined, undefined)), "abcd");
  });

  it("sorts the amounts as numbers, an empty amount last in both directions", () => {
    assert.equal(ids(sortIncoming(rows, "grossAmount", "asc")), "bdac");
    assert.equal(ids(sortIncoming(rows, "grossAmount", "desc")), "abdc");
  });

  it("sorts the invoice numbers with their numbers as numbers", () => {
    assert.equal(ids(sortIncoming(rows, "documentNumber", "asc")), "cbda");
  });

  it("sorts the supplier names by the Hungarian alphabet, the accented letter with its plain one", () => {
    assert.equal(ids(sortIncoming(rows, "supplierName", "asc")), "bcda");
  });

  it("sorts by the issue date, equal values keeping their order", () => {
    assert.equal(ids(sortIncoming(rows, "issueDate", "asc")), "cabd");
    assert.equal(ids(sortIncoming(rows, "issueDate", "desc")), "bdac");
  });

  it("a bare sort without a direction is ascending, and a field outside the whitelist changes nothing", () => {
    assert.equal(ids(sortIncoming(rows, "grossAmount", undefined)), "bdac");
    assert.equal(ids(sortIncoming(rows, "password" as never, "asc")), "abcd");
  });

  it("sorts BEFORE the paging: the first page holds the largest amounts of ALL rows", () => {
    const response = incomingListResponse(rows, {
      page: 1,
      pageSize: 2,
      sort: "grossAmount",
      direction: "desc",
    });
    assert.deepEqual(
      response.items.map((x) => x.id),
      ["a", "b"],
    );
    assert.equal(response.pagination.totalItems, 4);
  });
});

// A SZŰRT BEJÖVŐ LISTA ÖSSZESÍTÉSE (Luca, 2026-12-04, kártya 3f5291c5). MI PIROSÍT: ha az összeg csak a látható oldalból állna; ha a szűrő nem
// hatna rá (a szűrt halmaz helyett mindent adna); ha az EUR a HUF-ba folyna; ha a rendezés vagy a lapozás megváltoztatná.
describe("incomingListResponse totals", () => {
  const rows = [
    item({
      id: "t1",
      currency: "HUF",
      issueDate: "2026-11-02",
      grossAmount: "1270",
      netAmount: "1000",
      kindCode: "SZ",
    }),
    item({
      id: "t2",
      currency: "HUF",
      issueDate: "2026-11-03",
      grossAmount: "635",
      netAmount: "500",
      kindCode: "SZ",
    }),
    item({
      id: "t3",
      currency: "EUR",
      issueDate: "2026-11-04",
      grossAmount: "127.00",
      netAmount: "100.00",
      kindCode: "SZ",
    }),
    item({
      id: "t4",
      currency: "HUF",
      issueDate: "2026-10-30",
      grossAmount: "9999",
      netAmount: "9000",
      kindCode: "SZ",
    }),
    item({
      id: "t5",
      currency: "HUF",
      issueDate: "2026-11-05",
      grossAmount: "-635",
      netAmount: "-500",
      kindCode: "SS",
    }),
  ];
  const november = { from: "2026-11-01", to: "2026-11-30" };

  it("sums ALL the filtered rows, not the visible page, per currency", () => {
    const response = incomingListResponse(rows, {
      page: 1,
      pageSize: 1,
      ...november,
    });
    assert.equal(response.items.length, 1);
    assert.deepEqual(response.totals, [
      {
        currency: "EUR",
        count: 1,
        grossAmount: "127.00",
        netAmount: "100.00",
        netIncomplete: false,
      },
      // 1270 + 635 - 635 (the storno row keeps its negative sign); the row of 30 October is out of the filter
      {
        currency: "HUF",
        count: 3,
        grossAmount: "1270",
        netAmount: "1000",
        netIncomplete: false,
      },
    ]);
  });

  it("does not change with the page or the sort", () => {
    const first = incomingListResponse(rows, {
      page: 1,
      pageSize: 2,
      ...november,
    });
    const last = incomingListResponse(rows, {
      page: 2,
      pageSize: 2,
      sort: "grossAmount",
      direction: "desc",
      ...november,
    });
    assert.deepEqual(last.totals, first.totals);
  });

  it("follows the filter: a currency filter leaves only that currency, an unfiltered list adds the October row too", () => {
    assert.deepEqual(
      incomingListResponse(rows, {
        page: 1,
        pageSize: 25,
        ...november,
        currency: "EUR",
      }).totals.map((t) => t.currency),
      ["EUR"],
    );
    const everything = incomingListResponse(rows, { page: 1, pageSize: 25 });
    assert.equal(
      everything.totals.find((t) => t.currency === "HUF")!.grossAmount,
      "11269",
    );
  });

  it("leaves a proforma (D) out of the total unless the kind filter asks for it, so it is not counted twice next to its advance invoice", () => {
    const withProforma = [
      ...rows,
      item({
        id: "t7",
        currency: "HUF",
        issueDate: "2026-11-07",
        grossAmount: "419994",
        netAmount: "330704",
        kindCode: "D",
      }),
    ];
    const plain = incomingListResponse(withProforma, {
      page: 1,
      pageSize: 25,
      ...november,
    });
    // the proforma stays on the list, but not in the total
    assert.equal(plain.pagination.totalItems, 5);
    assert.equal(
      plain.totals.find((t) => t.currency === "HUF")!.grossAmount,
      "1270",
    );
    const proformaOnly = incomingListResponse(withProforma, {
      page: 1,
      pageSize: 25,
      ...november,
      kindCode: "D",
    });
    assert.equal(
      proformaOnly.totals.find((t) => t.currency === "HUF")!.grossAmount,
      "419994",
    );
  });

  it("a row without a net amount makes the net total incomplete, and an empty filter gives no totals", () => {
    const withGap = incomingListResponse(
      [
        ...rows,
        item({
          id: "t6",
          currency: "HUF",
          issueDate: "2026-11-06",
          grossAmount: "100",
          netAmount: null,
        }),
      ],
      { page: 1, pageSize: 25, ...november },
    );
    assert.equal(
      withGap.totals.find((t) => t.currency === "HUF")!.netIncomplete,
      true,
    );
    assert.deepEqual(
      incomingListResponse(rows, { page: 1, pageSize: 25, from: "2030-01-01" })
        .totals,
      [],
    );
  });
});

/*
  THE MAILBOX-ONLY PAID INVOICES (card 096607af, acrobot 26716; the cases are
  the 2026-10-06 production measurement's). WHAT TURNS RED: a paid invoice
  known only from the mailbox has no row; a row appears for something the
  feed rows would not mark (proforma, not the company's, not paid in full,
  no debit, a NAV row or a settlement); a feed invoice gets a second row
  (through an alias or its number); one pairing under several ids gives
  several rows; the source does not show.
*/
describe("mailboxOnlyPaidItems", () => {
  const hetzner = candidate({
    id: "mail-hetzner",
    source: "MAILBOX",
    number: "089001181580",
    date: "2026-09-05",
    gross: D("46.64"),
    currency: "EUR",
    supplierName: "HETZNER ONLINE GMBH",
  });
  const hetznerPaid = pairing({
    document: hetzner,
    debits: [{ bookingDate: "2026-09-09", amount: "17113", currency: "HUF" }],
  });

  it("a paid foreign invoice from the mailbox is a paid row, marked from the bank, with its source", () => {
    const [item, ...rest] = mailboxOnlyPaidItems(
      [row()],
      new Map([["mail-hetzner", hetznerPaid]]),
    );
    assert.equal(rest.length, 0);
    assert.deepEqual(
      {
        id: item!.id,
        origin: item!.origin,
        documentNumber: item!.documentNumber,
        supplierName: item!.supplierName,
        issueDate: item!.issueDate,
        currency: item!.currency,
        grossAmount: item!.grossAmount,
        netAmount: item!.netAmount,
        invoiceFormat: item!.invoiceFormat,
        paymentState: item!.paymentState,
        paidAmount: item!.paidAmount,
        lastPaymentDate: item!.lastPaymentDate,
        paymentSource: item!.paymentSource,
        bankMatch: item!.bankMatch.state,
      },
      {
        id: "mailbox:mail-hetzner",
        origin: "MAILBOX",
        documentNumber: "089001181580",
        supplierName: "HETZNER ONLINE GMBH",
        issueDate: "2026-09-05",
        currency: "EUR",
        grossAmount: "46.64",
        netAmount: null,
        invoiceFormat: null,
        paymentState: "PAID",
        paidAmount: "46.64",
        lastPaymentDate: "2026-09-09",
        paymentSource: "BANK_PAIRING",
        bankMatch: "PAIRED",
      },
    );
  });

  it("a record without an amount shows what the debit paid, in its currency", () => {
    const [item] = mailboxOnlyPaidItems(
      [],
      new Map([
        [
          "mail-amblard",
          pairing({
            document: candidate({
              id: "mail-amblard",
              source: "MAILBOX",
              number: "F2602896",
              gross: null,
              supplierName: "",
            }),
            debits: [
              { bookingDate: "2026-09-16", amount: "179520", currency: "HUF" },
            ],
          }),
        ],
      ]),
    );
    assert.equal(item!.grossAmount, null);
    assert.equal(item!.currency, "HUF");
    assert.equal(item!.paidAmount, "179520");
  });

  // MI PIROSÍT (kártya de3192b3): ha a beérkezés napja keltként menne ki; ha a kiolvasott kelt mellett is beérkezésnek látszana.
  it("a day that is the letter's arrival is said to be that, until the invoice's own is read", () => {
    const item = (dateIsArrival: boolean, issueDate: string | null) => {
      const [one] = mailboxOnlyPaidItems(
        [],
        new Map([
          [
            "mail-1",
            pairing({
              document: {
                ...hetzner,
                id: "mail-1",
                date: "2026-09-08",
                ...(dateIsArrival && { dateIsArrival }),
              },
            }),
          ],
        ]),
        new Map([
          [
            "mail-1",
            {
              supplierName: null,
              supplierTaxNumber: null,
              supplierEuTaxNumber: null,
              documentNumber: null,
              issueDate,
              fulfillmentDate: null,
              dueDate: null,
              currency: null,
              netAmount: null,
              vatAmount: null,
              grossAmount: null,
            },
          ],
        ]),
      );
      return [one!.issueDate, one!.issueDateIsArrival];
    };
    assert.deepEqual(item(true, null), ["2026-09-08", true]);
    assert.deepEqual(item(true, "2026-09-05"), ["2026-09-05", undefined]);
    assert.deepEqual(item(false, null), ["2026-09-08", undefined]);
  });

  it("only what the feed rows would mark: a company invoice, paid in full, by a debit, from an original", () => {
    const skipped: DocumentPairing[] = [
      pairing({ document: hetzner, kind: "PROFORMA" }),
      pairing({ document: hetzner, payee: "NOT_COMPANY" }),
      pairing({ document: hetzner, paidInFull: false }),
      pairing({ document: hetzner, debits: [] }),
      pairing({ document: { ...hetzner, source: "NAV" } }),
      pairing({ document: { ...hetzner, source: "SETTLEMENT" } }),
    ];
    for (const one of skipped)
      assert.deepEqual(
        mailboxOnlyPaidItems([], new Map([["mail-hetzner", one]])),
        [],
      );
  });

  it("an invoice the feed already has gets no second row, by alias or by number", () => {
    // a FleetCor esete: a Drive-os összevont jelölt egyik aliasa a feed sorának forrása
    const fleet = pairing({
      document: candidate({
        id: "drive-fleet",
        source: "DRIVE",
        number: "E0401363885",
        aliasIds: ["feed-src-fleet"],
      }),
    });
    assert.deepEqual(
      mailboxOnlyPaidItems(
        [row({ sourceDocumentId: "feed-src-fleet", documentNumber: "X" })],
        new Map([["drive-fleet", fleet]]),
      ),
      [],
    );
    assert.deepEqual(
      mailboxOnlyPaidItems(
        [row({ sourceDocumentId: "other", documentNumber: "089 001 181580" })],
        new Map([["mail-hetzner", hetznerPaid]]),
      ),
      [],
    );
  });

  /*
    THE UNREAD UPLOAD (card 847bca33): its number used to be its file name, and
    the row showed "HUAAB[30].PDF" as an invoice number. WHAT TURNS RED: the
    row shows the file name unmarked, or an empty number is taken for a feed
    row's (empty) number and the row disappears.
  */
  it("an unread upload's row shows its file name marked as not a number, and an empty number matches no feed row", () => {
    const unread = pairing({
      document: candidate({
        id: "upload-huaab",
        source: "UPLOAD",
        number: "",
        fileName: "HUAAB[30].PDF",
        gross: null,
        supplierName: "",
      }),
      debits: [
        { bookingDate: "2026-09-16", amount: "179520", currency: "HUF" },
      ],
    });
    const items = mailboxOnlyPaidItems(
      [row({ sourceDocumentId: "other", documentNumber: "" })],
      new Map([["upload-huaab", unread]]),
    );
    assert.deepEqual(
      items.map((item) => item.documentNumber),
      ["olvasatlan feltöltés: HUAAB[30].PDF"],
    );
  });

  it("one pairing under its id and its aliases is one row", () => {
    const shared = pairing({
      document: { ...hetzner, aliasIds: ["mail-hetzner-2"] },
      debits: hetznerPaid.debits,
    });
    assert.equal(
      mailboxOnlyPaidItems(
        [],
        new Map([
          ["mail-hetzner", shared],
          ["mail-hetzner-2", shared],
        ]),
      ).length,
      1,
    );
  });
});

/*
  A SZÁMLA AZONOSSÁGA A SOR PÁROSÍTÁSÁHOZ (niceshops, 2026-11-12, acrobot). A terhelés egy feltöltött dokumentumhoz
  párosodott; a bejövő számla-rekord más entitás ugyanazzal a számlaszámmal és adószámmal. MI PIROSÍT: ha a rekord nem
  találja a párosított dokumentumot az `inv:` azonosságon át; ha a saját (forrás-dokumentum szerinti) párosítása, amelynek
  van terhelése, elveszti az elsőbbséget; ha egy másik számlaszám vagy másik adószám párosnak látszik.
*/
describe("pairingOfRow: the invoice identity as the second key", () => {
  const NUMBER = "R49010000026240667";
  const identity = invoiceIdentity(NUMBER, "ATU63964918", "niceshops GmbH");
  const row = (over: Record<string, unknown> = {}) => ({
    sourceDocumentId: "feed-1",
    documentNumber: NUMBER,
    supplierName: "niceshops GmbH",
    supplierTaxNumber: "ATU63964918",
    grossAmount: D(338018),
    currency: "HUF",
    ...over,
  });
  const upload = pairing({
    document: candidate({
      id: "upload",
      identities: [identity],
      gross: D(338018),
      currency: "HUF",
    }),
  });
  const byIdentity = new Map<string, DocumentPairing>([
    ["upload", upload],
    [identity, upload],
  ]);

  it("the identity is the shape the document carries: number without spaces and case, the digits of the tax number", () => {
    assert.equal(identity, "inv:r49010000026240667|63964918");
    assert.equal(
      invoiceIdentity(" R4901 0000026240667", "ATU 63964918", "Más Név"),
      identity,
    );
    // no tax number: the lower-case name is the key
    assert.equal(
      invoiceIdentity("SZ-1", null, " Korall Kft. "),
      // the name part is blind to punctuation since task os-bejovo-szallitonev-kulcs ("Korall Kft." -> "korall kft")
      "inv:sz-1|korall kft",
    );
  });

  it("a row whose own source document is unknown finds the paired document by the identity; a bank match follows", () => {
    assert.equal(pairingOfRow(row(), byIdentity), upload);
    assert.deepEqual(
      bankMatchOf(
        { ...row(), kindCode: "SZ", grossAmount: D(338018) },
        byIdentity,
      ),
      { state: "PAIRED", reason: null, debits: upload.debits },
    );
  });

  it("the row's own pairing with a debit wins; an own pairing WITHOUT a debit gives way to the identity", () => {
    const own = pairing({
      document: candidate({ id: "feed-1" }),
      debits: [{ bookingDate: "2026-09-01", amount: "1", currency: "HUF" }],
    });
    const map = new Map<string, DocumentPairing>([
      ["feed-1", own],
      [identity, upload],
    ]);
    assert.equal(pairingOfRow(row(), map), own);
    const unpaidOwn = pairing({
      document: candidate({ id: "feed-1" }),
      debits: [],
    });
    assert.equal(
      pairingOfRow(
        row(),
        new Map<string, DocumentPairing>([
          ["feed-1", unpaidOwn],
          [identity, upload],
        ]),
      ),
      upload,
    );
    // nothing paired anywhere: the own (unpaired) pairing stays, as before
    assert.equal(
      pairingOfRow(row(), new Map([["feed-1", unpaidOwn]])),
      unpaidOwn,
    );
  });

  it("a foreign supplier's tax number in the EU field builds the identity when supplierTaxNumber is empty (acrobot 49527)", () => {
    const euOnly = row({
      supplierTaxNumber: null,
      supplierEuTaxNumber: "ATU63964918",
    });
    assert.equal(pairingOfRow(euOnly, byIdentity), upload);
    assert.equal(
      bankMatchOf({ ...euOnly, kindCode: "SZ" }, byIdentity).state,
      "PAIRED",
    );
    // the supplierTaxNumber wins when it gives digits; the EU field only fills the gap
    assert.equal(
      pairingOfRow(
        row({
          supplierTaxNumber: "ATU11111111",
          supplierEuTaxNumber: "ATU63964918",
        }),
        byIdentity,
      ),
      undefined,
    );
    assert.equal(identityTaxNumber(null, "ATU63964918"), "ATU63964918");
    assert.equal(identityTaxNumber("", "ATU63964918"), "ATU63964918");
    assert.equal(
      identityTaxNumber("ATU11111111", "ATU63964918"),
      "ATU11111111",
    );
    assert.equal(identityTaxNumber("n/a", "ATU63964918"), "ATU63964918");
    assert.equal(identityTaxNumber(null, null), null);
    // another EU tax number, or none at all (the key falls to the name): not a pair
    assert.equal(
      pairingOfRow(
        row({ supplierTaxNumber: null, supplierEuTaxNumber: "ATU11111111" }),
        byIdentity,
      ),
      undefined,
    );
    assert.equal(
      pairingOfRow(
        row({ supplierTaxNumber: null, supplierEuTaxNumber: null }),
        byIdentity,
      ),
      undefined,
    );
  });

  it("another invoice number or another tax number is not a pair", () => {
    assert.equal(
      pairingOfRow(row({ documentNumber: "R49010000099999999" }), byIdentity),
      undefined,
    );
    assert.equal(
      pairingOfRow(row({ supplierTaxNumber: "ATU11111111" }), byIdentity),
      undefined,
    );
  });

  it("the identity does not look at the amount, so the PAID answer needs the same gross and currency (barracuda, #2490)", () => {
    // the same number and tax number, another gross (a correction, a typo, a part payment): not the paid invoice
    assert.equal(
      pairingOfRow(row({ grossAmount: D(5000) }), byIdentity),
      undefined,
    );
    assert.equal(
      bankMatchOf(
        { ...row({ grossAmount: D(5000) }), kindCode: "SZ" },
        byIdentity,
      ).state,
      "UNPAIRED",
    );
    // within the forint tolerance it is the same invoice; beyond it, not
    assert.equal(
      pairingOfRow(row({ grossAmount: D("338018.6") }), byIdentity),
      upload,
    );
    assert.equal(
      pairingOfRow(row({ grossAmount: D("338019.5") }), byIdentity),
      undefined,
    );
    // another currency never matches, and a row without an amount cannot be verified
    assert.equal(pairingOfRow(row({ currency: "EUR" }), byIdentity), undefined);
    assert.equal(
      pairingOfRow(row({ grossAmount: undefined }), byIdentity),
      undefined,
    );
    // a document that gives no gross cannot prove the amount by itself: the PAID debit's amount is compared instead
    // (acrobot 49548, the uploaded niceshops document had a null gross), so a debit of ANOTHER amount is no match
    const noGross = (debits: DocumentPairing["debits"]) =>
      pairing({
        document: candidate({
          id: "upload",
          identities: [identity],
          gross: null,
        }),
        debits,
      });
    const debit = (amount: string, over: Record<string, unknown> = {}) => ({
      bookingDate: "2026-08-05",
      amount,
      currency: "HUF",
      ...over,
    });
    assert.equal(
      pairingOfRow(row(), new Map([[identity, noGross([debit("12700")])]])),
      undefined,
    );
    const paidByDebit = noGross([debit("338018")]);
    assert.equal(
      pairingOfRow(row(), new Map([[identity, paidByDebit]])),
      paidByDebit,
    );
    // the same number and tax number with ANOTHER gross stays unpaid even through the debit
    assert.equal(
      pairingOfRow(
        row({ grossAmount: D(5000) }),
        new Map([[identity, paidByDebit]]),
      ),
      undefined,
    );
    // two debits add up; a debit converted from the row's currency counts with the original amount the bank reported
    const split = noGross([debit("300000"), debit("38018")]);
    assert.equal(pairingOfRow(row(), new Map([[identity, split]])), split);
    const eur = noGross([
      debit("130000", { original: { amount: "338.02", currency: "EUR" } }),
    ]);
    assert.equal(
      pairingOfRow(
        row({ grossAmount: D("338.02"), currency: "EUR" }),
        new Map([[identity, eur]]),
      ),
      eur,
    );
    // a debit in another currency without an original amount in the row's currency cannot be compared
    assert.equal(
      pairingOfRow(
        row({ grossAmount: D("338.02"), currency: "EUR" }),
        new Map([[identity, noGross([debit("130000")])]]),
      ),
      undefined,
    );
  });
});

/*
  A FUTÁR LEVONTA A DÍJSZÁMLÁT AZ UTÁNVÉT-UTALÁSBÓL (acrobot 58315, 58343): a kifizetettség forrása. MI PIROSÍT: ha a levonás után a számla nem fizetett, a
  bruttóval és a levonás (jóváírás) napjával; ha forrás-jelölés nélkül marad (a lapon nem látszik, miből); ha megelőzi a Számlázz.hu fizetését vagy a
  banki párosítást (azok előbbre valók); ha nem előzi meg a kézi jelölést; ha a postafiókos vagy a beszerzésből jött sorra is hat.
*/
describe("a futár által levont díjszámla kifizetettsége", () => {
  const setOff = {
    day: "2026-09-03",
    carrier: "FOXPOST",
    reference: "26H35",
  } as const;
  const paired = bankMatchOf(
    row(),
    new Map([["doc-1", pairing({ debits: [debit] })]]),
  );
  const unpaired = bankMatchOf(row(), new Map());
  const state = (
    over: Partial<IncomingBillingDocument>,
    match = unpaired,
    paidInFull = false,
    manualPaid: { paidAt: Date | null } | null = null,
    off: typeof setOff | null = setOff,
  ) => {
    const r = incomingPaymentOf(row(over), match, paidInFull, manualPaid, off);
    return [r.paymentState, r.paymentSource, r.paidAmount, r.lastPaymentDate];
  };

  it("a levonás fizetett, a bruttóval és a levonás napjával, megnevezett forrással", () => {
    assert.deepEqual(state({ paymentsKnown: false }), [
      "PAID",
      "CARRIER_SETOFF",
      "12700",
      "2026-09-03",
    ]);
  });

  it("levonás nélkül ugyanez a sor Nincs adat marad", () => {
    assert.deepEqual(
      state({ paymentsKnown: false }, unpaired, false, null, null),
      ["UNKNOWN", null, "0", null],
    );
  });

  it("a Számlázz.hu fizetése és a banki párosítás megelőzi a levonást, a levonás a kézi jelölést", () => {
    assert.deepEqual(
      state({ paidAmount: D(5000), lastPaymentDate: day("2026-09-29") }),
      ["PARTIAL", "SZAMLAZZ", "5000", "2026-09-29"],
    );
    assert.deepEqual(state({ paymentsKnown: false }, paired, true), [
      "PAID",
      "BANK_PAIRING",
      "12700",
      "2026-09-30",
    ]);
    assert.deepEqual(
      state({ paymentsKnown: false }, unpaired, false, {
        paidAt: day("2026-10-05"),
      }),
      ["PAID", "CARRIER_SETOFF", "12700", "2026-09-03"],
    );
  });

  it("a postafiókos és a beszerzésből jött sorra nem hat (csak a Számlázz.hu-ból érkezett számlára)", () => {
    for (const source of ["MAILBOX", "PURCHASE"]) {
      const item = toIncomingListItem(
        row({ source, paymentsKnown: false }),
        new Map(),
        false,
        null,
        setOff,
      );
      assert.notEqual(item.paymentSource, "CARRIER_SETOFF", source);
    }
    const feed = toIncomingListItem(
      row({ paymentsKnown: false }),
      new Map(),
      false,
      null,
      setOff,
    );
    assert.equal(feed.paymentState, "PAID");
    assert.equal(feed.paymentSource, "CARRIER_SETOFF");
  });
});

/*
  A LISTA A SZÁLLÍTÓJA SZERINT KERESI A LEVONÁST (barracuda, #2788 review): két szállító azonos számú számlája közül csak a futáré kapja a jelölést. MI PIROSÍT:
  ha a lista a számot a szállító nélkül keresné vissza (a másik szállító számlája is „levonva” lenne, banki terhelés nélkül).
*/
describe("az bejövő lista a levonást szállító és szám szerint keresi vissza", () => {
  it("a futár számlája fizetett, egy másik szállító azonos számú számlája nem", () => {
    const glsRow = row({
      externalId: "gls-1",
      documentNumber: "HU00912382",
      supplierTaxNumber: "12369410-2-44",
      paymentsKnown: false,
    });
    const otherRow = row({
      externalId: "other-1",
      documentNumber: "HU00912382",
      supplierTaxNumber: "99999999-2-13",
      paymentsKnown: false,
    });
    const items = incomingListItems({
      rows: [glsRow, otherRow],
      pairings: new Map(),
      hasCollectedPdf: () => false,
      readings: new Map(),
      purchases: [],
      setOff: new Map([
        [
          setOffKeyOf(glsRow),
          { day: "2026-09-03", carrier: "GLS", reference: "2026-09-03" },
        ],
      ]),
    });
    assert.deepEqual(
      items.map((item) => [item.id, item.paymentSource ?? null]),
      [
        [glsRow.id, "CARRIER_SETOFF"],
        [otherRow.id, null],
      ],
    );
  });
});

/*
  A SZÁMLÁN ÁLLÓ „FIZETVE” A KIFIZETETTSÉGBEN (acrobot 58530). MI PIROSÍT: ha a „Fizetve” módú számla nem kifizetett, a bruttóval, forrás-jelöléssel (ISSUER_PAID) és nap nélkül; ha
  megelőzi a Számlázz.hu fizetését, a banki párosítást vagy a futár-levonást (azok előbbre valók); ha nem előzi meg a kézi jelölést; ha a Számlázz.hu által ismert, nulla fizetés
  mellett is kifizetett lenne; ha a postafiókos vagy a beszerzésből jött sorra is hatna.
*/
describe("a számlán álló „Fizetve” kifizetettsége", () => {
  const unpaid = bankMatchOf(row(), new Map());
  const paired = bankMatchOf(
    row(),
    new Map([["doc-1", pairing({ debits: [debit] })]]),
  );
  const state = (
    over: Partial<IncomingBillingDocument>,
    match = unpaid,
    paidInFull = false,
    manualPaid: { paidAt: Date | null } | null = null,
    off: Parameters<typeof incomingPaymentOf>[4] = null,
  ) => {
    const r = incomingPaymentOf(
      row({ paymentMethod: "Fizetve", paymentsKnown: false, ...over }),
      match,
      paidInFull,
      manualPaid,
      off,
    );
    return [r.paymentState, r.paymentSource, r.paidAmount, r.lastPaymentDate];
  };

  it("a Fizetve módú számla fizetett, a bruttóval, megnevezett forrással, nap nélkül", () => {
    assert.deepEqual(state({}), ["PAID", "ISSUER_PAID", "12700", null]);
  });

  it("a Számlázz.hu ismert fizetése, a banki párosítás és a futár-levonás előbbre való", () => {
    assert.equal(
      state({ paymentsKnown: true, paidAmount: D("12700") })[1],
      "SZAMLAZZ",
    );
    assert.equal(state({}, paired, true)[1], "BANK_PAIRING");
    assert.equal(
      state({}, unpaid, false, null, {
        day: "2026-09-03",
        carrier: "FOXPOST",
        reference: "26H35",
      })[1],
      "CARRIER_SETOFF",
    );
  });

  it("a kézi jelölés mögött áll: a kézi jelölés forrás nélkül, a Fizetve előbb", () => {
    assert.deepEqual(state({}, unpaid, false, { paidAt: day("2026-10-05") }), [
      "PAID",
      "ISSUER_PAID",
      "12700",
      null,
    ]);
  });

  it("a Számlázz.hu ismert nulla fizetése mellett nem fizetett: az ő nyilvántartása nyer", () => {
    const result = state({ paymentsKnown: true, paidAmount: D("0") });
    assert.notEqual(result[1], "ISSUER_PAID");
    assert.notEqual(result[0], "PAID");
  });

  it("más fizetési mód vagy hasonló szöveg nem fizetett", () => {
    for (const method of ["átutalás", "Nem fizetve", null])
      assert.notEqual(
        state({ paymentMethod: method })[1],
        "ISSUER_PAID",
        String(method),
      );
  });

  it("a postafiókos és a beszerzésből jött sorra nem hat", () => {
    for (const source of ["MAILBOX", "PURCHASE"])
      assert.notEqual(state({ source })[1], "ISSUER_PAID", source);
  });
});

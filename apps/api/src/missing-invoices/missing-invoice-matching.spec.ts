import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { candidateDocument } from "../testing/billing-documents.fixture.js";
import {
  livePairs,
  pairedButAbsent,
  inWindow,
  matchMonth,
  namedMonth,
  normalizeName,
  samePartner,
  type CandidateDocument,
  type MatchableCredit,
  type MatchableDebit,
} from "./missing-invoice-matching.js";
import { type PaymentIntermediary } from "./payment-intermediaries.js";
import { sequenceRatio } from "./sequence-ratio.js";

const D = (v: string | number) => new Prisma.Decimal(v);

let n = 0;
const debit = (overrides: Partial<MatchableDebit>): MatchableDebit => ({
  id: `d${++n}`,
  bookingDate: "2026-08-10",
  amount: D(1000),
  currency: "HUF",
  original: null,
  counterpartyName: "Szállító Kft.",
  counterpartyAccount: null,
  narrative: "",
  category: "DOMESTIC_SUPPLIER",
  ...overrides,
});

const doc = (overrides: Partial<CandidateDocument>): CandidateDocument =>
  candidateDocument({
    id: `c${++n}`,
    number: `SZ-2026-${n}`,
    date: "2026-08-05",
    gross: D(1000),
    hasOriginal: true,
    ...overrides,
  });

const run = (
  debits: MatchableDebit[],
  documents: CandidateDocument[],
  manual = new Map<string, string[]>(),
) => matchMonth({ debits, documents, manual });

/*
  A NÉV NÉLKÜLI JAVASLAT (task os-hianyzo-szamlak-unpaid). MI PIROSÍT: a név szerinti `candidates` (a hiánylista
  számlaszámainak forrása) megtelik az összeg szerinti találattal; az összeg szerinti javaslat a párosítás
  állapotát elmozdítja; a pontos összeg helyett más összegű számla javaslat lesz; a proforma
  számla javaslat lesz; legfeljebb 8 javaslat.
*/
describe("amount-only candidates: a suggestion for the drawer, never a pairing", () => {
  const card = () =>
    debit({
      bookingDate: "2026-10-26",
      amount: D(24990),
      counterpartyName: "XXXLUTZ LEHEL UTCA",
    });
  const invoice = (overrides: Partial<CandidateDocument>) =>
    doc({
      date: "2026-10-22",
      gross: D(24990),
      supplierName: "MMXH Lakberendezési Kft.",
      ...overrides,
    });

  it("an exact-amount invoice of another name is a suggestion; the name list and the state are untouched", () => {
    const d = card();
    const match = invoice({});
    const out = run([d], [match, invoice({ gross: D(5590) })]).get(d.id)!;
    assert.deepEqual(
      out.amountCandidates?.map((c) => c.id),
      [match.id],
    );
    assert.deepEqual(out.candidates, []);
    assert.notEqual(out.state, "FOUND");
    assert.deepEqual(out.documents, []);
  });

  it("not a proforma or out-of-window invoice, at most eight, and none when the name already finds one", () => {
    const d = card();
    const bad = [
      invoice({ kind: "PROFORMA" }),
      invoice({ date: "2025-01-05" }),
    ];
    assert.equal(run([d], bad).get(d.id)?.amountCandidates, undefined);
    const many = Array.from({ length: 10 }, () => invoice({}));
    assert.equal(
      run([card()], many).values().next().value?.amountCandidates?.length,
      8,
    );
    const named = debit({
      bookingDate: "2026-10-26",
      amount: D(24990),
      counterpartyName: "MMXH Lakberendezési Kft.",
    });
    const outNamed = run(
      [named],
      [invoice({ gross: D(11000) }), invoice({})],
    ).get(named.id)!;
    assert.equal(outNamed.amountCandidates, undefined);
  });
});

/*
  BIZTOSÍTÁS (barracuda esetlistája, 2. csoport). MI PIROSÍT: ha egy biztosítási
  díj a partner MÁS számlái miatt „nem párosodott”-nak látszana (az OTP banki
  díjszámlái), vagy ha a biztosító saját, pontos összegű számláját nem találná meg.
*/
describe("insurance: the insurer's invoice first, otherwise a premium notice is missing", () => {
  it("an exact invoice of the insurer pairs; otherwise no invoice, saying a premium notice is missing", () => {
    const premium = () =>
      debit({
        bookingDate: "2026-09-15",
        amount: D(172440),
        counterpartyName: "Allianz Hungária Zrt.",
        narrative: "AMC287127862",
        category: "INSURANCE",
      });
    const other = doc({
      number: "26-10000009740",
      date: "2026-09-01",
      gross: D(49500),
      supplierName: "Allianz Hungária Zrt.",
    });
    const p = premium();
    const missing = run([p], [other]).get(p.id)!;
    assert.deepEqual(
      [missing.state, missing.reason],
      [
        "NO_INVOICE",
        "biztosítás: a díjértesítő (vagy a biztosító számlája) hiányzik",
      ],
    );
    // a partner másik számlája jelöltként látszik, kézzel párosítható
    assert.deepEqual(
      missing.candidates.map((c) => c.number),
      ["26-10000009740"],
    );
    const q = premium();
    const invoice = doc({
      number: "26-10000012345",
      date: "2026-09-10",
      gross: D(172440),
      supplierName: "Allianz Hungária Zrt.",
    });
    assert.equal(run([q], [invoice]).get(q.id)!.state, "FOUND");
    // A KONTROLL: egy nem biztosítási terhelés ugyanígy „nem párosodott” marad
    const r = debit({
      ...premium(),
      id: "nem-bizt",
      category: "DOMESTIC_SUPPLIER",
    });
    assert.equal(run([r], [other]).get(r.id)!.state, "NOT_MATCHED");
  });
});

/*
  BARRACUDA ESETLISTÁJA (agents/barracuda/megosztas/javitasi-esetlista-2026-10-01.md,
  acrobot 25928). MI PIROSÍT: ha egy ékezetre végződő általános szó (felelősségű,
  hungária) a névben maradna; ha a kiírt jogi formájú NAV-név nem lenne a bank
  partnerneve; ha egyetlen közös szó (vezetéknév) is elég lenne; ha az azonos
  összegű havidíjak közül nem a közleményben megnevezett hónapé nyerne, vagy a
  hónap végén előre kiállított számla rossz hónaphoz kerülne; ha a kártyás
  szabály egy feltétel hiányával is párosítana.
*/
describe("the case list: a spelled-out legal form, a named month, a card descriptor", () => {
  it("generic words ending in an accented letter leave the name too", () => {
    assert.equal(
      normalizeName(
        "B-O 2001. BEFEKTETÉSI ÉS KERESKEDELMI KORLÁTOLT FELELŐSSÉGŰ TÁRSASÁG",
      ),
      "b o 2001 befektetési és",
    );
    assert.equal(normalizeName("Allianz Hungária Zrt."), "allianz");
    assert.equal(
      normalizeName("NUMBER ONE CAR KORLÁTOLT FELELŐSSÉGŰ TÁRSASÁG"),
      "number one car",
    );
  });

  it("the bank's name is the start of the spelled-out one, by whole words, from two words on", () => {
    assert.equal(
      samePartner(
        "B-O 2001. BEFEKTETÉSI ÉS KERESKEDELMI KORLÁTOLT FELELŐSSÉGŰ TÁRSASÁG",
        "B-O 2001 Kft.",
      ),
      true,
    );
    // egy szó nem elég: egy vezetéknév sok név elején áll
    assert.equal(
      samePartner("Szabó Géza Bt. Szerelő Üzem", "Szabó Kft."),
      false,
    );
    // csak egész szavakban: a "b o 20" nem eleje a "b o 2001 ..."-nek
    assert.equal(
      samePartner(
        "B-O 2001. BEFEKTETÉSI ÉS KERESKEDELMI KORLÁTOLT FELELŐSSÉGŰ TÁRSASÁG",
        "B-O 20 Kft.",
      ),
      false,
    );
  });

  it("the month a narrative names, with or without the year", () => {
    assert.deepEqual(
      [
        namedMonth("2026 aug", "2026-09-11"),
        namedMonth("2026 febr.", "2026-03-10"),
        namedMonth("március", "2026-04-13"),
        namedMonth("2025 dec", "2026-01-12"),
        namedMonth("dec", "2026-01-12"),
        // a kártyás közlemény eleje egy dátum, nem hónap-név
        namedMonth(
          "2026.09.10 7413124583 OBI 042 KISTA RCSA -APPLE",
          "2026-09-14",
        ),
        namedMonth("Augusztusi bérleti díj", "2026-09-02"),
      ],
      ["2026-08", "2026-02", "2026-03", "2025-12", "2025-12", null, "2026-08"],
    );
  });

  it("B-O 2001: of the same monthly fee the named month's invoice, a NAV row, so its original is missing", () => {
    const bo =
      "B-O 2001. BEFEKTETÉSI ÉS KERESKEDELMI KORLÁTOLT FELELŐSSÉGŰ TÁRSASÁG";
    const august = doc({
      number: "BO-2026-68",
      date: "2026-08-01",
      gross: D(78000),
      supplierName: bo,
      hasOriginal: false,
    });
    const september = doc({
      number: "BO-2026-83",
      date: "2026-09-01",
      gross: D(78000),
      supplierName: bo,
    });
    const payment = debit({
      bookingDate: "2026-09-11",
      amount: D(78000),
      counterpartyName: "B-O 2001 Kft.",
      narrative: "2026 aug",
    });
    const outcome = run([payment], [august, september]).get(payment.id)!;
    assert.deepEqual(
      [outcome.state, outcome.documents.map((d) => d.number)],
      ["ORIGINAL_MISSING", ["BO-2026-68"]],
    );
  });

  it("a monthly invoice issued on the last days of the month before is the next month's", () => {
    const bo =
      "B-O 2001. BEFEKTETÉSI ÉS KERESKEDELMI KORLÁTOLT FELELŐSSÉGŰ TÁRSASÁG";
    const may = doc({
      number: "BO-2026-31",
      date: "2026-05-01",
      gross: D(78000),
      supplierName: bo,
    });
    const june = doc({
      number: "BO-2026-41",
      date: "2026-05-31",
      gross: D(78000),
      supplierName: bo,
    });
    const paidMay = debit({
      bookingDate: "2026-06-15",
      amount: D(78000),
      counterpartyName: "B-O 2001 Kft.",
      narrative: "2026 május",
    });
    const paidJune = debit({
      bookingDate: "2026-07-13",
      amount: D(78000),
      counterpartyName: "B-O 2001 Kft.",
      narrative: "2026 június",
    });
    const outcomes = run([paidMay, paidJune], [may, june]);
    assert.deepEqual(
      [paidMay, paidJune].map((d) => outcomes.get(d.id)!.documents[0]?.number),
      ["BO-2026-31", "BO-2026-41"],
    );
  });

  it("OBI: a card descriptor pairs by the brand, the exact amount and the purchase day, all three", () => {
    const obi = (overrides: Partial<CandidateDocument> = {}) =>
      doc({
        number: "A06600684/0138/00002",
        source: "SZAMLAZZ",
        date: "2026-09-10",
        gross: D(13646),
        supplierName: "OBI HUNGARY RETAIL KFT.",
        ...overrides,
      });
    const purchase = () =>
      debit({
        bookingDate: "2026-09-14",
        amount: D(13646),
        counterpartyName: "OBI 042 KISTARCSA",
        narrative: "2026.09.10 7413124583 OBI 042 KISTA RCSA        -APPLE",
      });
    const state = (documents: CandidateDocument[]) => {
      const p = purchase();
      const outcome = run([p], documents).get(p.id)!;
      return `${outcome.state}:${outcome.documents.map((d) => d.number).join(",")}`;
    };
    assert.equal(state([obi()]), "FOUND:A06600684/0138/00002");
    // egy feltétel hiányzik: nincs párosítás
    assert.equal(state([obi({ date: "2026-09-11" })]), "NO_INVOICE:");
    assert.equal(state([obi({ gross: D(13600) })]), "NO_INVOICE:");
    assert.equal(
      state([obi({ supplierName: "OTP HUNGARY RETAIL KFT." })]),
      "NO_INVOICE:",
    );
    // összeg nélküli NAV-sor sosem pár
    assert.equal(state([obi({ gross: null })]), "NO_INVOICE:");
    // két egyforma: nem választ
    assert.equal(
      state([obi(), obi({ number: "A06600684/0138/00003" })]),
      "NO_INVOICE:",
    );
  });
});

/*
  SZTORNÓZOTT VÁSÁRLÁS (barracuda esetlistája, Tesla; acrobot 25933), a mért
  eset: 85 000 Ft kártyával 09-17-én, a Tesla 09-25-én 85 000-es jóváírót adott,
  az eredeti számla NAV-sora 0 bruttót hordoz. MI PIROSÍT: ha a jóváíró nélkül,
  más összegűvel, a 15 napos ablakon kívülivel, más eladóéval vagy kettő közül
  is sztornónak látszana; ha a határidő a mai naphoz és nem a kivonatokhoz
  mérne; ha a visszatérítés más összegű, más kereskedőjű vagy a vásárlás előtti
  jóváírással is lezárulna; ha egy jóváírás két terhelést zárna le; ha a pontos
  számla elől elvenné a terhelést.
*/
describe("a cancelled purchase: no invoice needed, the refund is expected", () => {
  const tesla = (overrides: Partial<MatchableDebit> = {}) =>
    debit({
      bookingDate: "2026-09-21",
      amount: D(85000),
      counterpartyName: "Tesla Inc",
      narrative: "2026.09.17 7413124583 Tesla Inc -APPLE",
      category: "CARD_SUBSCRIPTION",
      ...overrides,
    });
  const original = () =>
    doc({
      number: "4042A0000031808",
      date: "2026-09-17",
      gross: D(0),
      supplierName: "Tesla Hungary Kft.",
      hasOriginal: false,
    });
  const creditNote = (overrides: Partial<CandidateDocument> = {}) =>
    doc({
      source: "SZAMLAZZ",
      number: "CR4042A0000012507",
      date: "2026-09-25",
      gross: D(-85000),
      supplierName: "Tesla Hungary Kft.",
      ...overrides,
    });
  let k = 0;
  const refund = (
    overrides: Partial<MatchableCredit> = {},
  ): MatchableCredit => ({
    id: `cr${++k}`,
    bookingDate: "2026-10-03",
    amount: D(85000),
    currency: "HUF",
    counterpartyName: null,
    narrative: "2026.10.02 7413124583 Tesla Inc -APPLE",
    ...overrides,
  });
  const decide = (
    debits: MatchableDebit[],
    documents: CandidateDocument[],
    extra: { credits?: MatchableCredit[]; asOf?: string } = {},
  ) => matchMonth({ debits, documents, manual: new Map(), ...extra });

  it("the Tesla case: expected until 30 days after the credit note, measured to the statements", () => {
    const d = tesla();
    const note = creditNote();
    const at = (asOf?: string) =>
      decide([d], [original(), note], asOf ? { asOf } : {}).get(d.id)!;
    const expected = at("2026-09-30");
    assert.equal(expected.state, "REFUND_EXPECTED");
    // az eredeti számla is, a jóváíró előtt (acrobot 25981)
    assert.deepEqual(
      expected.documents.map((x) => x.number),
      ["4042A0000031808", "CR4042A0000012507"],
    );
    assert.deepEqual(
      { ...expected.refund, amount: expected.refund?.amount.toFixed(0) },
      {
        amount: "85000",
        currency: "HUF",
        creditNoteNumber: "CR4042A0000012507",
        due: "2026-10-25",
        receivedOn: null,
      },
    );
    assert.deepEqual(
      [at("2026-10-25"), at("2026-10-26"), at()].map((o) => o.state),
      ["REFUND_EXPECTED", "REFUND_MISSING", "REFUND_EXPECTED"],
    );
  });

  it("the card refund closes it, also after the due date: no invoice needed", () => {
    const d = tesla();
    const out = decide([d], [original(), creditNote()], {
      credits: [refund()],
      asOf: "2026-11-30",
    }).get(d.id)!;
    assert.equal(out.state, "NO_INVOICE_NEEDED");
    assert.equal(out.refund?.receivedOn, "2026-10-03");
    // átutalásként, a partner nevével is
    const e = tesla();
    const transfer = decide([e], [creditNote()], {
      credits: [
        refund({
          counterpartyName: "Tesla Hungary Kft.",
          narrative: "Visszautalás CR4042A0000012507",
        }),
      ],
    }).get(e.id)!;
    assert.equal(transfer.refund?.receivedOn, "2026-10-03");
  });

  it("a refund of another amount, another merchant, or before the purchase does not close it", () => {
    const d = tesla();
    const states = [
      refund({ amount: D(84000) }),
      refund({ currency: "EUR" }),
      refund({ narrative: "2026.10.02 7413124583 Alza.hu Kft. -APPLE" }),
      refund({ bookingDate: "2026-09-16" }),
    ].map(
      (credit) =>
        decide([d], [creditNote()], { credits: [credit] }).get(d.id)!.refund
          ?.receivedOn,
    );
    assert.deepEqual(states, [null, null, null, null]);
  });

  it("one refund closes one purchase", () => {
    const first = tesla({ id: "tesla-1" });
    // két külön sztornózott vásárlás, mindegyiknek a saját jóváírója
    const second = tesla({
      id: "tesla-2",
      bookingDate: "2026-09-03",
      narrative: "2026.09.01 7413124583 Tesla Inc -APPLE",
    });
    const out = decide(
      [first, second],
      [
        creditNote({ id: "cn-1" }),
        creditNote({
          id: "cn-2",
          number: "CR4042A0000012508",
          date: "2026-09-05",
        }),
      ],
      { credits: [refund()] },
    );
    assert.deepEqual(
      [first, second].map((d) => out.get(d.id)!.state),
      ["REFUND_EXPECTED", "NO_INVOICE_NEEDED"],
    );
  });

  it("without a credit note of the whole amount, from the seller, within 15 days, and only one: not a cancellation", () => {
    const cancelled = (documents: CandidateDocument[]) => {
      const d = tesla();
      return decide([d], [original(), ...documents])
        .get(d.id)!
        .state.startsWith("REFUND");
    };
    assert.deepEqual(
      [
        cancelled([]),
        cancelled([creditNote({ gross: D(-84000) })]),
        cancelled([creditNote({ gross: D(85000) })]),
        cancelled([creditNote({ date: "2026-10-03" })]),
        cancelled([creditNote({ date: "2026-09-16" })]),
        cancelled([creditNote({ supplierName: "Alza.hu Kft." })]),
        cancelled([creditNote(), creditNote({ number: "CR4042A0000012508" })]),
      ],
      [false, false, false, false, false, false, false],
    );
    // a 15. nap még benne van
    assert.equal(cancelled([creditNote({ date: "2026-10-02" })]), true);
    // egy márkatárs (az első szó egyezik, a név nem hasonló): a 3. szabály nem
    // viszi el, tehát itt az előjel dönt; a jóváírója sztornó, a számlája nem
    const sibling = "Tesla Energy Solutions Europe Kft.";
    assert.deepEqual(
      [
        cancelled([creditNote({ supplierName: sibling })]),
        cancelled([creditNote({ supplierName: sibling, gross: D(85000) })]),
      ],
      [true, false],
    );
  });

  it("a transfer: the booking day is the purchase day, and a short name pairs by similarity", () => {
    // az „OM” két betű: nincs márka-szó, csak a név hasonlósága köti össze
    const d = debit({
      bookingDate: "2026-09-10",
      amount: D(20000),
      counterpartyName: "OM Kft.",
      narrative: "Rendelés 4411",
    });
    const note = (date: string) =>
      creditNote({
        number: "OM-J-12",
        date,
        gross: D(-20000),
        supplierName: "OM Kereskedelmi Kft.",
      });
    assert.deepEqual(
      ["2026-09-15", "2026-09-26"].map((date) =>
        decide([d], [note(date)])
          .get(d.id)!
          .state.startsWith("REFUND"),
      ),
      [true, false],
    );
  });

  // AZ EREDETI A JÓVÁÍRÓ MELLÉ (acrobot 25981). MI PIROSÍT: ha két aznapi
  // jelöltből választana; ha más eladó, más nap vagy más összeg számláját
  // tenné az eredeti helyére.
  it("the original joins the credit note only when exactly one fits", () => {
    const numbers = (documents: CandidateDocument[]) => {
      const d = tesla();
      return decide([d], [creditNote(), ...documents])
        .get(d.id)!
        .documents.map((x) => x.number);
    };
    const another = (overrides: Partial<CandidateDocument>) =>
      doc({
        number: "4042A0000031809",
        date: "2026-09-17",
        gross: D(0),
        supplierName: "Tesla Hungary Kft.",
        hasOriginal: false,
        ...overrides,
      });
    assert.deepEqual(numbers([original(), another({})]), ["CR4042A0000012507"]);
    assert.deepEqual(
      [
        numbers([another({ supplierName: "Alza.hu Kft." })]),
        numbers([another({ date: "2026-09-18" })]),
        numbers([another({ gross: D(4400) })]),
      ],
      [["CR4042A0000012507"], ["CR4042A0000012507"], ["CR4042A0000012507"]],
    );
  });

  it("an exact invoice still wins over a credit note", () => {
    const d = tesla();
    const out = decide(
      [d],
      [
        creditNote(),
        doc({
          number: "4042A0000031809",
          date: "2026-09-17",
          gross: D(85000),
          supplierName: "Tesla Hungary Kft.",
        }),
      ],
    ).get(d.id)!;
    assert.equal(out.state, "FOUND");
  });
});

/*
  KÁRTYÁS VÁSÁRLÁS MÁS NÉVEN (acrobot 26084, Balázs 09:41 UTC): a kártyán
  „Tesland” áll (Apple Pay), a számla a MEDIAVOX Multimedia Kft.-é, Számlázz.hu-n,
  bankkártyás fizetési móddal. MI PIROSÍT: ha a kártyás mód, a pontos összeg
  vagy a ±1 napos kelet nélkül is párosítana; ha két számla közül, vagy két
  pályázó terhelés közül választana; ha a megtanult kereskedőnév nem hozná a
  kereskedő másik terhelését, vagy tanulság nélkül is hozná.
*/
describe("a card purchase under another name: amount, day and the card payment", () => {
  const tesland = (overrides: Partial<MatchableDebit> = {}) =>
    debit({
      bookingDate: "2026-10-01",
      amount: D(44323),
      counterpartyName: "Tesland",
      narrative: "2026.09.29 7413124583 Tesland -APPLE",
      category: "CARD_SUBSCRIPTION",
      ...overrides,
    });
  const mediavox = (overrides: Partial<CandidateDocument> = {}) =>
    doc({
      source: "SZAMLAZZ",
      number: "E-MDVX-2026-723",
      date: "2026-09-29",
      gross: D(44323),
      supplierName: "MEDIAVOX Multimedia Kft.",
      cardPaid: true,
      ...overrides,
    });
  const outcome = (debits: MatchableDebit[], documents: CandidateDocument[]) =>
    run(debits, documents);

  it("the Tesland case: paired by amount, purchase day and the card payment", () => {
    const d = tesland();
    const out = outcome([d], [mediavox()]).get(d.id)!;
    assert.equal(out.state, "FOUND");
    assert.deepEqual(
      out.documents.map((x) => x.number),
      ["E-MDVX-2026-723"],
    );
    assert.match(out.reason, /más néven \(„Tesland”\)/);
  });

  it("not without all three, and not between two invoices or two rival charges", () => {
    const state = (debits: MatchableDebit[], documents: CandidateDocument[]) =>
      outcome(debits, documents).get(debits[0]!.id)!.state;
    assert.equal(
      state([tesland()], [mediavox({ date: "2026-09-30" })]),
      "FOUND",
    );
    assert.deepEqual(
      [
        state([tesland()], [mediavox({ cardPaid: false })]),
        state([tesland()], [mediavox({ gross: D(44320) })]),
        state([tesland()], [mediavox({ date: "2026-10-01" })]),
        state(
          [tesland()],
          [mediavox(), mediavox({ number: "E-MDVX-2026-724" })],
        ),
        // két pályázó terhelés: egyik sem kapja (a másikat lent külön nézzük)
        state(
          [tesland(), tesland({ id: "rival", bookingDate: "2026-09-30" })],
          [mediavox()],
        ),
        // átutalás, vásárlási nap nélkül
        state([tesland({ narrative: "Foglalás #1324" })], [mediavox()]),
      ].map((x) => x === "FOUND"),
      [false, false, false, false, false, false],
    );
  });

  it("two rival charges for one invoice: neither gets it", () => {
    const a = tesland();
    const b = tesland({ id: "rival", bookingDate: "2026-09-30" });
    const out = outcome([a, b], [mediavox()]);
    assert.deepEqual(
      [out.get(a.id)!.state, out.get(b.id)!.state].map((x) => x === "FOUND"),
      [false, false],
    );
  });

  it("learns the merchant: another Tesland charge gets MEDIAVOX's exact invoice, even without the card mark", () => {
    const first = tesland();
    const second = tesland({
      id: "tesland-2",
      bookingDate: "2026-09-12",
      amount: D(12000),
      narrative: "2026.09.10 7413124583 Tesland -APPLE",
    });
    const older = mediavox({
      number: "E-MDVX-2026-650",
      date: "2026-09-02",
      gross: D(12000),
      cardPaid: false,
    });
    const both = outcome([first, second], [mediavox(), older]);
    assert.deepEqual(
      [both.get(first.id)!.state, both.get(second.id)!.state],
      ["FOUND", "FOUND"],
    );
    assert.match(
      both.get(second.id)!.reason,
      /egy másik párosítás szerint a\(z\) MEDIAVOX/,
    );
    // a tanulság nélkül (nincs párosított Tesland) a második nem párosodik
    assert.notEqual(outcome([second], [older]).get(second.id)!.state, "FOUND");
    // kézi párosításból is tanul
    const manual = outcome(
      [first, second],
      [
        mediavox({ id: "mdvx-manual", cardPaid: false, date: "2026-08-01" }),
        older,
      ],
    );
    assert.notEqual(manual.get(second.id)!.state, "FOUND");
    const learned = run(
      [first, second],
      [
        mediavox({ id: "mdvx-manual", cardPaid: false, date: "2026-08-01" }),
        older,
      ],
      new Map([[first.id, ["mdvx-manual"]]]),
    );
    assert.equal(learned.get(second.id)!.state, "FOUND");
  });
});

describe("sequenceRatio", () => {
  it("gives Python difflib's ratio (values measured against difflib)", () => {
    assert.deepEqual(
      [
        ["allianz hungaria", "sopro hungaria"],
        ["hetzner online", "unas online"],
        ["abxcd", "abcd"],
        ["coral sands", "coralsands"],
      ].map(([a, b]) => Math.round(sequenceRatio(a!, b!) * 1e6) / 1e6),
      [0.6, 0.64, 0.888889, 0.952381],
    );
  });
});

describe("samePartner", () => {
  it("refuses the measured false likenesses that share a generic word", () => {
    assert.equal(
      samePartner("Allianz Hungária Zrt.", "SOPRO HUNGÁRIA Kft."),
      false,
    );
    assert.equal(samePartner("Hetzner Online GmbH", "UNAS Online Kft."), false);
    assert.equal(
      samePartner("Fluidra Magyarország Kft.", "Yettel Magyarország Zrt."),
      false,
    );
    assert.equal(
      samePartner("Tesla Hungary Kft.", "Tesla Hungary Korlatol"),
      true,
    );
  });
});

describe("inWindow", () => {
  it("takes an invoice up to 4 months before the payment and until the 15th of the next month", () => {
    assert.deepEqual(
      ["2026-04-01", "2026-03-31", "2026-09-15", "2026-09-16"].map((d) =>
        inWindow("2026-08-10", d),
      ),
      [true, false, true, false],
    );
  });
});

describe("matchMonth", () => {
  it("pairs by the invoice number in the narrative first", () => {
    const d = debit({
      narrative: "Számla: KS26/05848",
      counterpartyName: "Bárki",
    });
    const c = doc({
      number: "KS26/05848",
      supplierName: "Fluidra Kft.",
      gross: D(9),
    });
    assert.equal(
      run([d], [c]).get(d.id)?.reason,
      "a számla száma a közleményben",
    );
  });

  it("pays a month of one card's payments with the partner's one invoice from the start of the next month", () => {
    const card = (date: string, amount: number, number = "7413124583") =>
      debit({
        bookingDate: date,
        amount: D(amount),
        counterpartyName: "SIMPLEP*PARKL.NET",
        narrative: `${date.replace(/-/g, ".")} ${number} SIMPLEP*PARKL .NET`,
        category: "CARD_SUBSCRIPTION",
      });
    const march = [
      card("2026-03-05", 400),
      card("2026-03-17", 350),
      card("2026-03-31", 450),
    ];
    const otherCard = card("2026-03-20", 999, "0194683438");
    const invoice = doc({
      number: "E-PAR-2026-13900",
      date: "2026-04-01",
      gross: D(1200),
      supplierName: "Parkl Digital Technologies Kft.",
    });
    const out = run([...march, otherCard], [invoice]);
    assert.deepEqual(
      march.map((d) => [
        out.get(d.id)?.documents[0]?.id,
        out.get(d.id)?.reason,
      ]),
      march.map(() => [
        invoice.id,
        "gyűjtőszámla: 3 kártyás fizetés havi összege",
      ]),
    );
    assert.equal(out.get(otherCard.id)?.state, "NOT_MATCHED");
  });

  it("does not take a monthly invoice that is late, off by an amount, or one of two equal ones", () => {
    const card = (date: string, amount: number) =>
      debit({
        bookingDate: date,
        amount: D(amount),
        counterpartyName: "SIMPLEP*PARKL.NET",
        narrative: `${date.replace(/-/g, ".")} 7413124583 SIMPLEP*PARKL .NET`,
        category: "CARD_SUBSCRIPTION",
      });
    const parkl = (date: string, gross: number) =>
      doc({
        date,
        gross: D(gross),
        supplierName: "Parkl Digital Technologies Kft.",
      });
    const reasons = (documents: CandidateDocument[]) => {
      const month = [card("2026-03-05", 400), card("2026-03-17", 800)];
      const out = run(month, documents);
      return month.map(
        (d) => out.get(d.id)?.reason.startsWith("gyűjtőszámla") ?? false,
      );
    };
    assert.deepEqual(reasons([parkl("2026-04-10", 1200)]), [false, false]); // késői, de az ablakon belül
    assert.deepEqual(reasons([parkl("2026-04-01", 1190)]), [false, false]); // a számla a kisebb
    // a többlet nagyobb a legnagyobb fizetésnél (900 > 800), vagy a számla 10 %-ánál (300 > 150)
    assert.deepEqual(reasons([parkl("2026-04-01", 2100)]), [false, false]);
    assert.deepEqual(reasons([parkl("2026-04-01", 1500)]), [false, false]);
    // csak a legnagyobb-fizetés korlát: 12 x 100 Ft, a többlet 120 (a 10 % alatt, a 100 fölött)
    const many = Array.from({ length: 12 }, (_, i) =>
      card(`2026-03-${String(i + 10)}`, 100),
    );
    const manyOut = run(many, [parkl("2026-04-01", 1320)]);
    assert.equal(manyOut.get(many[0]!.id)?.state, "NOT_MATCHED");
    assert.equal(
      run(many, [parkl("2026-04-01", 1290)]).get(many[0]!.id)?.state,
      "FOUND",
    );
    assert.deepEqual(
      reasons([parkl("2026-04-01", 1200), parkl("2026-04-02", 1200)]),
      [false, false],
    ); // kettő közül nem választunk
  });

  it("a small remainder on the invoice still pairs the month, with the difference (Parkl, 2026-09: a pending 640 Ft payment)", () => {
    const card = (date: string, amount: number, number = "0194683438") =>
      debit({
        bookingDate: date,
        amount: D(amount),
        counterpartyName: "SIMPLEP*PARKL.NET",
        narrative: `${date.replace(/-/g, ".")} ${number} SIMPLEP*PARKL .NET`,
        category: "CARD_SUBSCRIPTION",
      });
    const month = [
      card("2026-09-03", 6900),
      card("2026-09-14", 3980),
      card("2026-09-29", 11202),
    ];
    const invoice = doc({
      number: "E-PAR-2026-46439",
      date: "2026-10-01",
      gross: D(22722),
      supplierName: "Parkl Digital Technologies Kft.",
    });
    const out = run(month, [invoice]);
    for (const d of month) {
      const o = out.get(d.id)!;
      assert.equal(o.state, "FOUND");
      assert.deepEqual(o.documents, [invoice]);
      assert.equal(
        o.reason,
        "gyűjtőszámla: 3 kártyás fizetés havi összege, a számla többlete 640 HUF, könyveletlen tétel lehet",
      );
      assert.equal(o.amountDifference?.amount.toString(), "-640");
      assert.equal(o.amountDifference?.currency, "HUF");
    }
  });

  it("the exact card takes its invoice first, so the other card's remainder finds its own", () => {
    const card = (date: string, amount: number, number: string) =>
      debit({
        bookingDate: date,
        amount: D(amount),
        counterpartyName: "SIMPLEP*PARKL.NET",
        narrative: `${date.replace(/-/g, ".")} ${number} SIMPLEP*PARKL .NET`,
        category: "CARD_SUBSCRIPTION",
      });
    const exactCard = [
      card("2026-03-05", 500, "1111111111"),
      card("2026-03-06", 500, "1111111111"),
    ];
    const shortCard = [
      card("2026-03-07", 480, "2222222222"),
      card("2026-03-08", 480, "2222222222"),
    ];
    const parkl = (number: string, gross: number) =>
      doc({
        number,
        date: "2026-04-01",
        gross: D(gross),
        supplierName: "Parkl Digital Technologies Kft.",
      });
    // az E-PAR-Y a pontos kártyáé; a rövid kártyának MINDKETTŐ kis többlet
    // lenne (40 és 30 Ft), tehát a pontos kör nélkül kettő közül nem választana
    const out = run(
      [...exactCard, ...shortCard],
      [parkl("E-PAR-Y", 1000), parkl("E-PAR-X", 990)],
    );
    const numbers = (ds: MatchableDebit[]) =>
      ds.map((d) =>
        out
          .get(d.id)
          ?.documents.map((c) => c.number)
          .join(),
      );
    assert.deepEqual(numbers(exactCard), ["E-PAR-Y", "E-PAR-Y"]);
    assert.deepEqual(numbers(shortCard), ["E-PAR-X", "E-PAR-X"]);
    assert.equal(
      out.get(shortCard[0]!.id)?.amountDifference?.amount.toString(),
      "-30",
    );
    assert.equal(out.get(exactCard[0]!.id)?.amountDifference, undefined);
  });

  it("takes the number only as a whole word of the narrative (the two measured wrong pairings)", () => {
    // PETIK-2026-3 a PETIK-2026-30 közleményben: a teljes szám a helyes
    const d = debit({ narrative: "PETIK-2026-30", amount: D(777) });
    const short = doc({ number: "PETIK-2026-3", gross: D(1) });
    const right = doc({ number: "PETIK-2026-30", gross: D(2) });
    assert.equal(
      run([d], [short, right]).get(d.id)?.documents[0]?.id,
      right.id,
    );
    // egy MÁSIK partner 2026-37 számlája az E-VEGA-2026-37 közleményben
    const e = debit({
      narrative: "E-VEGA-2026-37",
      counterpartyName: "Vértes és Tsa Bt.",
      amount: D(778),
    });
    const other = doc({
      number: "2026-37",
      supplierName: "UPS Bt.",
      gross: D(3),
    });
    assert.notEqual(
      run([e], [other]).get(e.id)?.reason,
      "a számla száma a közleményben",
    );
  });

  /*
    acrobot 26163, eles: ot szeptemberi NAV-utalas kozlemenye pontosan a sajat
    adoszamunk, es kb. 151 regen tarolt sajat kimeno szamla ezt viselte szamkent
    es hivatkozaskent. MI PIROSIT: ha az elso ilyen terheles az osszeset
    megkapja, vagy egy adoszam-alaku szo barmelyik oldalon szamlat nevez meg.
  */
  it("a tax-number-shaped word never names an invoice (NAV transfers, our own tax number)", () => {
    const nav = debit({
      narrative: "23916229-2-42",
      counterpartyName: "NAV",
      amount: D(232000),
    });
    const own = [1, 2, 3].map((i) =>
      doc({
        source: "MAILBOX",
        number: "23916229-2-42",
        references: ["23916229-2-42"],
        gross: null,
        supplierName: "",
        date: `2026-09-0${i}`,
      }),
    );
    assert.notEqual(
      run([nav], own).get(nav.id)?.reason,
      "a számla száma a közleményben",
    );
    assert.deepEqual(run([nav], own).get(nav.id)?.documents ?? [], []);
    // egy rendes szám ugyanabban a közleményben tovább is megnevez
    const named = debit({ narrative: "23916229-2-42 SZ-2026-4242" });
    const real = doc({ number: "SZ-2026-4242" });
    assert.equal(
      run([named], [...own, real]).get(named.id)?.documents[0]?.id,
      real.id,
    );
    assert.equal(
      run([named], [...own, real]).get(named.id)?.documents.length,
      1,
    );
  });

  it("needs the partner too for a short number, and never takes a number under 5 characters", () => {
    const d = debit({
      narrative: "Számla 26/88",
      counterpartyName: "Szállító Kft.",
      amount: D(779),
    });
    const theirs = doc({
      number: "26/88",
      supplierName: "Szállító Kft.",
      gross: D(4),
    });
    const others = doc({
      number: "26/88",
      supplierName: "Másik Bt.",
      gross: D(5),
    });
    assert.equal(
      run([d], [others]).get(d.id)?.reason === "a számla száma a közleményben",
      false,
    );
    assert.equal(run([d], [theirs]).get(d.id)?.documents[0]?.id, theirs.id);
    // a 469-es (rövid) szám a saját partnerénél sem elég
    const e = debit({ narrative: "469", amount: D(780) });
    assert.notEqual(
      run([e], [doc({ number: "469", gross: D(6) })]).get(e.id)?.reason,
      "a számla száma a közleményben",
    );
  });

  it("takes a short number from the partner's own invoice even when the bank spells the name otherwise (Hertlein shape)", () => {
    // Hertlein 260835: 6 karakter, tehát a partnernek is egyeznie kell
    const d = debit({
      narrative: "Invoice 260835",
      counterpartyName: "HERTLEIN AQUARISTIK E.KFR.",
      amount: D(781),
    });
    const theirs = doc({
      number: "260835",
      supplierName: "Hertlein Aquaristik e.Kfr.",
      gross: D(7),
    });
    assert.equal(run([d], [theirs]).get(d.id)?.documents[0]?.id, theirs.id);
    // ugyanez a rövid szám egy másik kiállító HIVATKOZÁSAKÉNT nem párosít
    const other = doc({
      number: "X-99999999",
      references: ["260835"],
      supplierName: "Másik GmbH",
      gross: D(8),
    });
    assert.notEqual(
      run([d], [other]).get(d.id)?.reason,
      "a számla száma a közleményben",
    );
  });

  it("pairs by a reference the invoice carries, when the narrative names that instead of the number", () => {
    // Fauna Marin, éles 2026-10-01: a fizetés a rendelésszámot nevezi meg
    const d = debit({
      narrative: "1.698,58 EUR 20144304 Fauna Marin Gmbh",
      counterpartyName: "Fauna Marin Gmbh",
    });
    const c = doc({
      number: "40142365",
      references: ["20144304"],
      supplierName: "Fauna Marin",
      gross: null,
    });
    const outcome = run([d], [c]).get(d.id);
    assert.equal(outcome?.reason, "a számla száma a közleményben");
    assert.deepEqual(
      outcome?.documents.map((x) => x.id),
      [c.id],
    );
  });

  it("pairs by the supplier's bank account with an exact amount", () => {
    const d = debit({
      counterpartyName: "más név",
      counterpartyAccount: "1177301611111018",
    });
    const c = doc({
      supplierAccounts: ["1177301611111018"],
      supplierName: "Teljesen Más",
    });
    assert.equal(run([d], [c]).get(d.id)?.state, "FOUND");
  });

  it("gives an exact invoice to the payment that matches it exactly, not to an earlier one 1 Ft off", () => {
    const july = debit({ bookingDate: "2026-07-15", amount: D(1999) });
    const august = debit({ bookingDate: "2026-08-07", amount: D(1998) });
    const c = doc({ date: "2026-08-05", gross: D(1998) });
    const out = run([july, august], [c]);
    assert.equal(out.get(august.id)?.documents[0]?.id, c.id);
    assert.equal(out.get(july.id)?.state, "NOT_MATCHED");
  });

  it("counts a 2-5 Ft rounding as found, but does not choose between two such invoices", () => {
    const d = debit({ amount: D(1003) });
    assert.equal(run([d], [doc({})]).get(d.id)?.state, "FOUND");
    const e = debit({ amount: D(1003) });
    const out = run([e], [doc({ gross: D(1000) }), doc({ gross: D(1006) })]);
    assert.equal(out.get(e.id)?.state, "NOT_MATCHED");
    assert.match(out.get(e.id)!.reason, /kerekítési/);
  });

  it("lets one invoice pay one debit only (the two 23 810 Ft Alza payments)", () => {
    // fix ids: a tie goes by id, and the counter's `d99` sorts after `d100`
    const first = debit({
      id: "alza-1",
      amount: D(23810),
      counterpartyName: "Alza.hu Kft.",
    });
    const second = debit({
      id: "alza-2",
      amount: D(23810),
      counterpartyName: "Alza.hu Kft.",
    });
    const out = run(
      [first, second],
      [doc({ gross: D(23810), supplierName: "Alza.hu Kft." })],
    );
    assert.deepEqual(
      [out.get(first.id)?.state, out.get(second.id)?.state],
      ["FOUND", "NOT_MATCHED"],
    );
  });

  it("pairs several invoices in one transfer, and refuses to choose between two sets", () => {
    const d = debit({ amount: D(3000) });
    const out = run([d], [doc({ gross: D(1000) }), doc({ gross: D(2000) })]);
    assert.equal(out.get(d.id)?.documents.length, 2);
    const e = debit({ amount: D(3000) });
    const twice = run(
      [e],
      [
        doc({ gross: D(1000) }),
        doc({ gross: D(2000) }),
        doc({ gross: D(1500) }),
        doc({ gross: D(1500) }),
      ],
    );
    assert.equal(twice.get(e.id)?.state, "NOT_MATCHED");
  });

  it("marks a proforma, a private-person invoice and an unverifiable payee", () => {
    const states = (["PROFORMA", "INVOICE", "INVOICE"] as const).map(
      (kind, i) => {
        const d = debit({});
        return run(
          [d],
          [
            doc({
              kind,
              payee: (["COMPANY", "NOT_COMPANY", "UNKNOWN"] as const)[i],
            }),
          ],
        ).get(d.id)?.state;
      },
    );
    assert.deepEqual(states, ["PROFORMA_ONLY", "NOT_COMPANY", "NOT_MATCHED"]);
  });

  it("asks for the original when only the NAV data row is there", () => {
    const d = debit({});
    assert.equal(
      run([d], [doc({ hasOriginal: false })]).get(d.id)?.state,
      "ORIGINAL_MISSING",
    );
  });

  it("takes the paper original as the original, and a manual pairing by any id of a merged invoice", () => {
    const d = debit({});
    const nav = doc({ hasOriginal: false, aliasIds: ["pdf-1"] });
    const paper = matchMonth({
      debits: [d],
      documents: [nav],
      manual: new Map(),
      paperOriginals: new Set([d.id]),
    });
    assert.equal(paper.get(d.id)?.state, "FOUND");
    const e = debit({ amount: D(1) });
    const byAlias = run([e], [nav], new Map([[e.id, ["pdf-1"]]]));
    assert.deepEqual(
      [byAlias.get(e.id)?.matchedBy, byAlias.get(e.id)?.documents[0]?.id],
      ["MANUAL", nav.id],
    );
  });

  /*
    KÉTSZER FIZETETT SZÁMLA (acrobot 25636: a Sopro KB-2855/2026 két 172 006
    Ft-os terheléshez, ugyanaz a PDF kétszer feltöltve). MI PIROSÍT: ha a két
    terhelés Megvan maradna; ha nem neveznék meg egymást; ha egyetlen
    párosítás is kettősnek látszana; ha egy más gondú tétel (nem a cégre szól)
    elveszítené a saját állapotát.
  */
  it("the same file paired to two debits: both are double paid, and name each other", () => {
    const a = debit({
      id: "pay-28",
      bookingDate: "2026-09-28",
      amount: D(172006),
    });
    const b = debit({
      id: "pay-29",
      bookingDate: "2026-09-29",
      amount: D(172006),
    });
    // egy olvasatlan feltöltésnek nincs száma: a közös lenyomat a jel
    const first = doc({
      id: "up-1",
      source: "UPLOAD",
      gross: null,
      number: "",
      identities: ["sha:same"],
    });
    const second = doc({
      id: "up-2",
      source: "UPLOAD",
      gross: null,
      number: "",
      identities: ["sha:same"],
    });
    const outcome = run(
      [a, b],
      [first, second],
      new Map([
        [a.id, ["up-1"]],
        [b.id, ["up-2"]],
      ]),
    );
    assert.deepEqual(
      [a, b].map((d) => [
        outcome.get(d.id)?.state,
        outcome.get(d.id)?.doublePaidWith,
      ]),
      [
        ["DOUBLE_PAID", ["pay-29"]],
        ["DOUBLE_PAID", ["pay-28"]],
      ],
    );
  });

  /*
    KET KÜLÖNBÖZŐ SZÁMLASZÁMÚ SZÁMLA NEM KETTŐS FIZETÉS (acrobot, éles 2026-11-12, a Vízművek 16 980 Ft-os havi számlái:
    103000716765 az október 12-i, 105300361726 a november 9-i terheléshez). Egymás doublePaidWith-jei voltak, holott két
    külön számla. A közös azonosság itt egy lenyomat; a szám dönt. MI PIROSÍT: ha két külön számlaszámú számla közös
    azonosság miatt kettős fizetés lesz; ha az egyező számú (írásjelben eltérő), vagy az egyik oldalon számot nem hordó
    párosítás már nem kettős fizetés.
  */
  it("two invoices with DIFFERENT numbers are not double paid, even when they carry a shared identity", () => {
    const october = debit({
      id: "vm-oct",
      bookingDate: "2026-10-12",
      amount: D(16980),
    });
    const november = debit({
      id: "vm-nov",
      bookingDate: "2026-11-09",
      amount: D(16980),
    });
    const one = doc({
      id: "vm-1",
      number: "103000716765",
      identities: ["sha:shared", "inv:103000716765|vizmuvek"],
    });
    const two = doc({
      id: "vm-2",
      number: "105300361726",
      identities: ["sha:shared", "inv:105300361726|vizmuvek"],
    });
    const outcome = run(
      [october, november],
      [one, two],
      new Map([
        [october.id, ["vm-1"]],
        [november.id, ["vm-2"]],
      ]),
    );
    assert.deepEqual(
      [october, november].map((d) => [
        outcome.get(d.id)?.state,
        outcome.get(d.id)?.doublePaidWith,
      ]),
      [
        ["FOUND", undefined],
        ["FOUND", undefined],
      ],
    );
    // a jel nem tűnik el: egy fájl két számlaszámhoz párosítva megnézendő (a rossz helyre vitt lenyomat is ilyen)
    assert.match(
      outcome.get(october.id)?.reason ?? "",
      /ugyanaz a fájl más számlaszámmal egy másik terheléshez is párosítva \(vm-nov\)/,
    );
    assert.match(outcome.get(november.id)?.reason ?? "", /\(vm-oct\)/);
  });

  it("the same number written with other punctuation, or a pairing with no number at all, is still double paid on a shared identity", () => {
    const a = debit({ id: "dp-1", bookingDate: "2026-09-28" });
    const b = debit({ id: "dp-2", bookingDate: "2026-09-29" });
    const states = (
      first: Partial<CandidateDocument>,
      second: Partial<CandidateDocument>,
    ) => {
      const out = run(
        [a, b],
        [
          doc({ id: "dp-a", identities: ["sha:shared"], ...first }),
          doc({ id: "dp-b", identities: ["sha:shared"], ...second }),
        ],
        new Map([
          [a.id, ["dp-a"]],
          [b.id, ["dp-b"]],
        ]),
      );
      return [out.get(a.id)?.state, out.get(b.id)?.state];
    };
    assert.deepEqual(
      states({ number: "KB-2855/2026" }, { number: "kb 2855 2026" }),
      ["DOUBLE_PAID", "DOUBLE_PAID"],
    );
    // a szállító néha előtag nélkül írja a számot: az egyik szám a másikat tartalmazza
    assert.deepEqual(
      states({ number: "KB-2855/2026" }, { number: "2855/2026" }),
      ["DOUBLE_PAID", "DOUBLE_PAID"],
    );
    assert.deepEqual(states({ number: "KB-2855/2026" }, { number: "" }), [
      "DOUBLE_PAID",
      "DOUBLE_PAID",
    ]);
  });

  it("the same invoice number paired twice is double paid too; one pairing, or another problem, is not", () => {
    const a = debit({ id: "n-1" });
    const b = debit({ id: "n-2", bookingDate: "2026-08-11" });
    const same = (id: string, payee: CandidateDocument["payee"] = "COMPANY") =>
      doc({
        id,
        number: "KB-2855/2026",
        identities: ["inv:kb-2855/2026|12345678"],
        payee,
      });
    const twice = run(
      [a, b],
      [same("x-1"), same("x-2")],
      new Map([
        [a.id, ["x-1"]],
        [b.id, ["x-2"]],
      ]),
    );
    assert.equal(twice.get(a.id)?.state, "DOUBLE_PAID");
    const once = run([a], [same("x-3")], new Map([[a.id, ["x-3"]]]));
    assert.deepEqual(
      [once.get(a.id)?.state, once.get(a.id)?.doublePaidWith],
      ["FOUND", undefined],
    );
    const notOurs = run(
      [a, b],
      [same("x-4", "NOT_COMPANY"), same("x-5")],
      new Map([
        [a.id, ["x-4"]],
        [b.id, ["x-5"]],
      ]),
    );
    assert.deepEqual(
      [notOurs.get(a.id)?.state, notOurs.get(b.id)?.state],
      ["NOT_COMPANY", "DOUBLE_PAID"],
    );
  });

  it("tells no invoice from an unmatched one by whether the partner has documents", () => {
    const d = debit({ amount: D(777) });
    const e = debit({ amount: D(777), counterpartyName: "Ismeretlen Bt." });
    const out = run([d, e], [doc({ gross: D(5000) })]);
    assert.deepEqual(
      [out.get(d.id)?.state, out.get(e.id)?.state],
      ["NOT_MATCHED", "NO_INVOICE"],
    );
    assert.equal(out.get(d.id)?.candidates.length, 1);
  });

  it("keeps a manual pairing even against a rule, and never matches categories that need no invoice", () => {
    const d = debit({ narrative: "SZ-X-99999" });
    const byRule = doc({ number: "SZ-X-99999" });
    const chosen = doc({ gross: D(1) });
    const out = run([d], [byRule, chosen], new Map([[d.id, [chosen.id]]]));
    assert.deepEqual(
      [out.get(d.id)?.matchedBy, out.get(d.id)?.documents[0]?.id],
      ["MANUAL", chosen.id],
    );
    const tax = debit({ category: "TAX" });
    assert.equal(run([tax], [doc({})]).get(tax.id)?.state, "NO_INVOICE_NEEDED");
  });

  it("compares a card payment's original currency amount with a EUR invoice", () => {
    const d = debit({
      amount: D(21990),
      original: { amount: D("55.38"), currency: "EUR" },
      counterpartyName: "Hetzner Online GmbH",
    });
    const c = doc({
      gross: D("55.38"),
      currency: "EUR",
      supplierName: "Hetzner Online GmbH",
    });
    assert.equal(run([d], [c]).get(d.id)?.state, "FOUND");
  });
});

describe("several invoices named in one payment (acrobot 25610)", () => {
  const FLUIDRA = "Fluidra Magyarország Kft.";
  const ks = (
    number: string,
    gross: number,
    extra: Partial<CandidateDocument> = {},
  ) =>
    doc({
      number,
      gross: D(gross),
      supplierName: FLUIDRA,
      date: "2026-09-10",
      ...extra,
    });

  it("pairs EVERY named invoice, the bank's split forms too (Fluidra, 2026-09-25)", () => {
    const d = debit({
      bookingDate: "2026-09-25",
      amount: D(5000),
      counterpartyName: FLUIDRA,
      narrative: "KS26/08132 KS26/08382 KS26/0 8450 K S26/08541 KS26/08638",
    });
    const docs = [
      ks("KS26/08132", 1000),
      ks("KS26/08382", 1000),
      ks("KS26/08450", 1000),
      ks("KS26/08541", 1000),
      ks("KS26/08638", 1000),
    ];
    const outcome = run([d], docs).get(d.id)!;
    assert.equal(outcome.reason, "a számla száma a közleményben");
    assert.deepEqual(outcome.documents.map((x) => x.number).sort(), [
      "KS26/08132",
      "KS26/08382",
      "KS26/08450",
      "KS26/08541",
      "KS26/08638",
    ]);
    assert.equal(outcome.state, "FOUND");
    assert.equal(outcome.missingNumbers, undefined);
    assert.equal(outcome.amountDifference, undefined);
  });

  it("a split number finds only the partner's own invoice", () => {
    // "26/0 8450" osszefuzve egy MASIK kiallito szamlaszama: nem talalat
    const d = debit({
      counterpartyName: FLUIDRA,
      narrative: "26/0 8450 befizetes",
    });
    const other = doc({
      number: "26/08450",
      supplierName: "Más Kft.",
      gross: D(1),
    });
    assert.notEqual(
      run([d], [other]).get(d.id)?.reason,
      "a számla száma a közleményben",
    );
    const own = ks("26/08450", 2);
    assert.deepEqual(
      run([d], [own])
        .get(d.id)
        ?.documents.map((x) => x.id),
      [own.id],
    );
  });

  it("names the missing ones: an invoice without its original, and a named number with no document", () => {
    const d = debit({
      amount: D(3000),
      counterpartyName: FLUIDRA,
      narrative: "KS26/08132 KS26/08382 KS26/08999",
    });
    const navOnly = ks("KS26/08132", 1000, { hasOriginal: false });
    const withPdf = ks("KS26/08382", 1000);
    const outcome = run([d], [navOnly, withPdf]).get(d.id)!;
    assert.equal(outcome.state, "ORIGINAL_MISSING");
    assert.deepEqual(outcome.missingNumbers, ["KS26/08132", "KS26/08999"]);
    // ket szamla 2000, a terheles 3000: az elteres jelezve, a parositas all
    assert.equal(outcome.amountDifference?.amount.toString(), "1000");
    assert.equal(outcome.documents.length, 2);
  });

  it("a named number with no document keeps the item from Found, even when every paired invoice has its original", () => {
    const d = debit({
      counterpartyName: FLUIDRA,
      narrative: "KS26/08132 KS26/08999",
    });
    const outcome = run([d], [ks("KS26/08132", 1000)]).get(d.id)!;
    assert.equal(outcome.state, "ORIGINAL_MISSING");
    assert.deepEqual(outcome.missingNumbers, ["KS26/08999"]);
  });

  it("a named number already paired to another payment is not missing", () => {
    const first = debit({
      bookingDate: "2026-09-01",
      counterpartyName: FLUIDRA,
      narrative: "KS26/08132",
    });
    const second = debit({
      bookingDate: "2026-09-20",
      counterpartyName: FLUIDRA,
      narrative: "KS26/08132 KS26/08382",
    });
    const a = ks("KS26/08132", 1000);
    const b = ks("KS26/08382", 1000);
    const out = run([first, second], [a, b]);
    assert.deepEqual(
      out.get(second.id)?.documents.map((x) => x.id),
      [b.id],
    );
    assert.equal(out.get(second.id)?.missingNumbers, undefined);
  });

  it("only a different shape is not taken for a missing invoice, and a rounding gap is no difference", () => {
    const d = debit({
      amount: D(1003),
      counterpartyName: FLUIDRA,
      narrative: "KS26/08132 rendeles 20260915 Budapest",
    });
    const outcome = run([d], [ks("KS26/08132", 1000)]).get(d.id)!;
    assert.equal(outcome.missingNumbers, undefined);
    assert.equal(outcome.amountDifference, undefined);
    assert.equal(outcome.state, "FOUND");
  });
});

describe("a proforma is only a fallback (acrobot 25607, Aquarioom 2026-09-29)", () => {
  // a valos eset alakja: EUR-terheles, a kozlemeny a rendelesszamot nevezi meg,
  // ami a proforma (Commande) szama; a valodi szamla (Facture) mas szamu
  const aq = (overrides: Partial<MatchableDebit> = {}) =>
    debit({
      bookingDate: "2026-09-29",
      amount: D("939.67"),
      currency: "EUR",
      counterpartyName: "AQUARIOOM",
      narrative: "CM9201 ACROPORA",
      category: "FOREIGN_SUPPLIER",
      ...overrides,
    });
  const proforma = (overrides: Partial<CandidateDocument> = {}) =>
    doc({
      source: "MAILBOX",
      number: "CM9201",
      date: "2026-09-28",
      gross: D("939.67"),
      currency: "EUR",
      supplierName: "Aquarioom",
      kind: "PROFORMA",
      payee: "NOT_COMPANY",
      ...overrides,
    });
  const invoice = (overrides: Partial<CandidateDocument> = {}) =>
    doc({
      source: "MAILBOX",
      number: "FA00009139",
      date: "2026-09-30",
      gross: D("939.67"),
      currency: "EUR",
      supplierName: "Aquarioom",
      ...overrides,
    });

  it("the named proforma gives way to the partner's exact-amount invoice", () => {
    const d = aq();
    const fa = invoice();
    const outcome = run([d], [proforma(), fa]).get(d.id)!;
    assert.equal(outcome.state, "FOUND");
    assert.deepEqual(
      outcome.documents.map((x) => x.number),
      ["FA00009139"],
    );
  });

  it("with no real invoice, or one of another amount or partner, the proforma stays", () => {
    for (const others of [
      [],
      [invoice({ gross: D("939.00") })],
      [invoice({ supplierName: "Fauna Marin GmbH" })],
    ]) {
      const d = aq();
      const outcome = run([d], [proforma(), ...others]).get(d.id)!;
      assert.equal(outcome.state, "PROFORMA_ONLY");
      assert.deepEqual(
        outcome.documents.map((x) => x.number),
        ["CM9201"],
      );
      // az 1. szabaly tartotta meg, nem egy kesobbi szabaly talalta ujra
      assert.equal(outcome.reason, "a számla száma a közleményben");
    }
  });

  it("the account rule also prefers the invoice to a closer proforma", () => {
    const d = aq({ narrative: "rendeles", counterpartyAccount: "FR7612345" });
    const outcome = run(
      [d],
      [
        proforma({ date: "2026-09-29", supplierAccounts: ["FR7612345"] }),
        invoice({ date: "2026-10-05", supplierAccounts: ["FR7612345"] }),
      ],
    ).get(d.id)!;
    assert.equal(
      outcome.reason,
      "a szállító bankszámlájára ment, egyező összeggel",
    );
    assert.deepEqual(
      outcome.documents.map((x) => x.number),
      ["FA00009139"],
    );
  });

  it("when the narrative names both, only the invoice pairs", () => {
    const d = aq({ narrative: "CM9201 FA00009139" });
    const outcome = run([d], [proforma(), invoice()]).get(d.id)!;
    assert.deepEqual(
      outcome.documents.map((x) => x.number),
      ["FA00009139"],
    );
  });

  it("amount and partner alone: the invoice wins even when the proforma is closer in date", () => {
    const d = aq({ narrative: "rendeles" });
    const outcome = run(
      [d],
      [proforma({ date: "2026-09-29" }), invoice({ date: "2026-10-05" })],
    ).get(d.id)!;
    assert.deepEqual(
      outcome.documents.map((x) => x.number),
      ["FA00009139"],
    );
  });

  it("a rounding proforma next to a rounding invoice is not an ambiguity", () => {
    const d = debit({ amount: D(10003), narrative: "rendeles" });
    const outcome = run(
      [d],
      [
        doc({ kind: "PROFORMA", gross: D(10000), payee: "NOT_COMPANY" }),
        doc({ number: "SZ-VALODI", gross: D(10000) }),
      ],
    ).get(d.id)!;
    assert.deepEqual(
      outcome.documents.map((x) => x.number),
      ["SZ-VALODI"],
    );
  });

  it("the invoice taken by another payment does not displace the proforma", () => {
    const first = aq({ bookingDate: "2026-09-20", narrative: "FA00009139" });
    const second = aq();
    const outcomes = run([first, second], [proforma(), invoice()]);
    assert.deepEqual(
      outcomes.get(first.id)!.documents.map((x) => x.number),
      ["FA00009139"],
    );
    assert.equal(outcomes.get(second.id)!.state, "PROFORMA_ONLY");
  });
});

/*
  AN AMOUNTLESS NAMED DOCUMENT IS ONLY A FALLBACK (card 096607af, FleetCor
  2026-09-03). The narrative is our customer reference at FleetCor, which a
  July mailbox record without an amount carries as its "number". WHAT TURNS
  RED: the September payment keeps the July record while the partner's
  exact-amount invoice is there; or a named record WITH an amount, or one
  with no exact-amount alternative, or one next to another partner's invoice,
  is dropped. Explicit ids: no counter moves the order.
*/
describe("an amountless named document is only a fallback (card 096607af, FleetCor 2026-09-03)", () => {
  const fleet = (overrides: Partial<MatchableDebit> = {}) =>
    debit({
      id: "fleet-0903",
      bookingDate: "2026-09-03",
      amount: D(152656),
      counterpartyName: "Fleetcore",
      narrative: "HU00008659",
      ...overrides,
    });
  const july = (overrides: Partial<CandidateDocument> = {}) =>
    doc({
      id: "mail-july",
      source: "MAILBOX",
      number: "HU00008659",
      date: "2026-07-08",
      gross: null,
      supplierName: "",
      ...overrides,
    });
  const invoice = (overrides: Partial<CandidateDocument> = {}) =>
    doc({
      id: "fleet-invoice",
      source: "DRIVE",
      number: "E0401363885",
      date: "2026-09-01",
      gross: D(152656),
      supplierName: "FleetCor Hungary Kft.",
      ...overrides,
    });

  it("the amountless record gives way to the partner's exact-amount invoice", () => {
    const d = fleet();
    const outcome = run([d], [july(), invoice()]).get(d.id)!;
    assert.equal(outcome.state, "FOUND");
    assert.deepEqual(
      outcome.documents.map((x) => x.number),
      ["E0401363885"],
    );
  });

  it("with no exact-amount invoice of the partner, or a named record that has an amount, the named one stays", () => {
    for (const [named, others] of [
      [july(), []],
      [july(), [invoice({ gross: D(152000) })]],
      [july(), [invoice({ supplierName: "Fauna Marin GmbH" })]],
      [
        july({ gross: D(99000), supplierName: "FleetCor Hungary Kft." }),
        [invoice()],
      ],
    ] as [CandidateDocument, CandidateDocument[]][]) {
      const d = fleet();
      const outcome = run([d], [named, ...others]).get(d.id)!;
      assert.deepEqual(
        outcome.documents.map((x) => x.number),
        ["HU00008659"],
      );
      assert.equal(outcome.reason, "a számla száma a közleményben");
    }
  });
});

describe("a typo twin: the exact payment wins over the by-name one (acrobot 25655, Fluidra 2026-07-30)", () => {
  const fluidra = (
    amount: number,
    narrative: string,
    overrides: Partial<MatchableDebit> = {},
  ) =>
    debit({
      bookingDate: "2026-07-30",
      amount: D(amount),
      counterpartyName: "Fluidra Magyarország Kft.",
      narrative,
      ...overrides,
    });
  const ks4727 = () =>
    doc({
      number: "KS26/04727",
      date: "2026-05-27",
      gross: D(234778),
      supplierName: "Fluidra Magyarország Kft.",
    });

  it("the exact payment with the mistyped number takes the invoice; the by-name one stays unmatched with it as a candidate", () => {
    const byName = fluidra(81915, "KS26/04727");
    const exactTypo = fluidra(234778, "KS26/04724");
    const invoice = ks4727();
    const out = run([byName, exactTypo], [invoice]);
    assert.deepEqual(out.get(exactTypo.id)!.documents, [invoice]);
    assert.equal(out.get(exactTypo.id)!.state, "FOUND");
    const left = out.get(byName.id)!;
    assert.equal(left.state, "NOT_MATCHED");
    assert.deepEqual(left.candidates, [invoice]);
    assert.match(left.reason, /KS26\/04727.*elírás-gyanú/);
  });

  it("without a typo twin the by-name pairing stands, with the difference (#1332)", () => {
    const other = () =>
      doc({
        number: "KS26/09999",
        date: "2026-06-01",
        gross: D(1),
        supplierName: "Fluidra Magyarország Kft.",
      });
    const cases: [string, () => MatchableDebit[], CandidateDocument[]][] = [
      ["nincs másik fizetés", () => [], []],
      // a másik fizetés LÉTEZŐ számot nevez meg, nem elírást
      ["létező szám", () => [fluidra(234778, "KS26/09999")], [other()]],
      ["nem pontos összeg", () => [fluidra(234000, "KS26/04724")], []],
      [
        "másik partner",
        () => [
          fluidra(234778, "KS26/04724", {
            counterpartyName: "Menet-Trend Kft.",
          }),
        ],
        [],
      ],
      ["más alakú szám", () => [fluidra(234778, "rendeles 4724")], []],
      // a másik fizetésnek van MÁSIK pontos számlája is: nem ezt kell elvenni
      [
        "a másiknak két pontos számlája van",
        () => [fluidra(234778, "KS26/04724")],
        [
          doc({
            number: "KS26/04800",
            date: "2026-06-10",
            gross: D(234778),
            supplierName: "Fluidra Magyarország Kft.",
          }),
        ],
      ],
    ];
    for (const [name, others, extra] of cases) {
      const byName = fluidra(81915, "KS26/04727");
      const invoice = ks4727();
      const o = run([byName, ...others()], [invoice, ...extra]).get(byName.id)!;
      assert.deepEqual(o.documents, [invoice], name);
      assert.equal(o.amountDifference?.amount.toString(), "-152863", name);
    }
    // ha a név szerinti fizetés összege is pontos, az övé marad
    const exactByName = fluidra(234778, "KS26/04727");
    const invoice = ks4727();
    const out = run([exactByName, fluidra(234778, "KS26/04724")], [invoice]);
    assert.deepEqual(out.get(exactByName.id)!.documents, [invoice]);
    // név szerint, nem egy későbbi szabály adta vissza
    assert.equal(
      out.get(exactByName.id)!.reason,
      "a számla száma a közleményben",
    );
  });
});

describe("a company original is not overruled by another document of the same invoice (acrobot 25664)", () => {
  it("the reminder's not-the-company verdict gives way to the invoice's", () => {
    const d = debit({
      narrative: "26007910",
      amount: D(1703.08),
      currency: "EUR",
      counterpartyName: "De Jong Marinelife B.V.",
    });
    const invoice = doc({
      number: "26007910",
      gross: D(1703.08),
      currency: "EUR",
      supplierName: "De Jong Marinelife B.V.",
      source: "MAILBOX",
    });
    const reminder = doc({
      number: "26007910",
      gross: null,
      supplierName: "",
      source: "MAILBOX",
      payee: "NOT_COMPANY",
    });
    assert.equal(run([d], [invoice, reminder]).get(d.id)?.state, "FOUND");
    // egy MÁSIK számla „nem a cégre” ítélete továbbra is dönt
    const e = debit({
      narrative: "26007910 26007911",
      amount: D(1703.08),
      currency: "EUR",
      counterpartyName: "De Jong Marinelife B.V.",
    });
    const other = doc({
      number: "26007911",
      gross: D(1),
      supplierName: "De Jong Marinelife B.V.",
      source: "MAILBOX",
      payee: "NOT_COMPANY",
    });
    assert.equal(
      run([e], [{ ...invoice, id: "inv-2" }, other]).get(e.id)?.state,
      "NOT_COMPANY",
    );
  });
});

describe("a summary invoice's group is one pairing, not a double payment (acrobot 25708)", () => {
  const card = (date: string, amount: number) =>
    debit({
      bookingDate: date,
      amount: D(amount),
      counterpartyName: "SIMPLEP*PARKL.NET",
      narrative: `${date.replace(/-/g, ".")} 0194683438 SIMPLEP*PARKL .NET`,
      category: "CARD_SUBSCRIPTION",
    });
  const parkl = (gross: number, id?: string) =>
    doc({
      ...(id ? { id } : {}),
      number: "E-PAR-2026-46439",
      date: "2026-10-01",
      gross: D(gross),
      supplierName: "Parkl Digital Technologies Kft.",
      identities: ["inv:e-par-2026-46439|12967726"],
    });

  it("the exact monthly group and the small-remainder group are not double paid", () => {
    for (const gross of [1200, 1260]) {
      const month = [
        card("2026-09-05", 400),
        card("2026-09-17", 350),
        card("2026-09-28", 450),
      ];
      const out = run(month, [parkl(gross)]);
      for (const d of month) {
        assert.equal(out.get(d.id)?.state, "FOUND", `${gross}`);
        assert.equal(out.get(d.id)?.doublePaidWith, undefined);
      }
    }
  });

  it("the same invoice in a group AND in another pairing is still double paid", () => {
    const month = [
      card("2026-09-05", 400),
      card("2026-09-17", 350),
      card("2026-09-28", 450),
    ];
    // egy átutalás ugyanarra a számlára (egy másik, azonos számú dokumentummal)
    const transfer = debit({
      bookingDate: "2026-10-02",
      amount: D(1200),
      counterpartyName: "Parkl Digital Technologies Kft.",
      narrative: "szamla",
      category: "DOMESTIC_SUPPLIER",
    });
    const out = run(
      [...month, transfer],
      [parkl(1200, "nav-1"), parkl(1200, "pdf-1")],
    );
    for (const d of [...month, transfer])
      assert.equal(out.get(d.id)?.state, "DOUBLE_PAID", d.id);
    assert.deepEqual(
      out.get(transfer.id)?.doublePaidWith,
      month.map((d) => d.id).sort(),
    );
  });
});

describe("an invoice the collector tied to its card payment(s) (acrobot 25691, Kia Charge)", () => {
  it("pairs the invoice to every payment of its set, and only when all of them are free", () => {
    const a = debit({
      amount: D(21279),
      counterpartyName: "Digital Charging Solut",
      bookingDate: "2026-09-10",
    });
    const b = debit({
      amount: D(18807),
      counterpartyName: "Digital Charging Solut",
      bookingDate: "2026-09-10",
    });
    const invoice = doc({
      number: "OVR_6284372308261",
      gross: D(40086),
      supplierName: "Digital Charging Solut",
      source: "MAILBOX",
      cardPaymentIds: [a.id, b.id],
    });
    const out = run([a, b], [invoice]);
    for (const d of [a, b]) {
      assert.deepEqual(out.get(d.id)?.documents, [invoice]);
      assert.equal(
        out.get(d.id)?.reason,
        "a számla végösszege 2 kártyás fizetés összege",
      );
    }
    // a számla azonossággal (NAV- vagy fájl-kulcs) sem kétszer fizetett: a
    // halmaz EGY párosítás (acrobot 25709, Kia augusztus)
    const identified = {
      ...invoice,
      identities: ["inv:ovr_6284372308261|dcs"],
    };
    const once = run([a, b], [identified]);
    for (const d of [a, b]) {
      assert.equal(once.get(d.id)?.state, "FOUND");
      assert.equal(once.get(d.id)?.doublePaidWith, undefined);
    }
    // ha az egyik fizetést kézzel máshoz párosították, a halmaz nem áll össze
    const other = doc({ number: "X-1", gross: D(1) });
    const manual = run([a, b], [invoice, other], new Map([[a.id, [other.id]]]));
    assert.notDeepEqual(manual.get(b.id)?.documents, [invoice]);
  });
});

describe("a paper original without any digital invoice (acrobot 25745, Aqua-Light 2026-09-07)", () => {
  const aqua = () =>
    debit({
      bookingDate: "2026-09-07",
      amount: D(297458),
      original: { amount: D("810.69"), currency: "EUR" },
      counterpartyName: "AQUA-LIGHT Gmbh",
      category: "FOREIGN_SUPPLIER",
    });
  const withPaper = (
    debits: MatchableDebit[],
    documents: CandidateDocument[],
    paper: string[],
  ) =>
    matchMonth({
      debits,
      documents,
      manual: new Map(),
      paperOriginals: new Set(paper),
    });

  it("marked, a payment with no invoice at all, or none that pairs, is found on paper", () => {
    // nincs dokumentum: NO_INVOICE
    const a = aqua();
    const none = withPaper([a], [], [a.id]).get(a.id)!;
    assert.deepEqual([none.state, none.documents], ["FOUND", []]);
    assert.equal(
      none.reason,
      "a partnertől nincs számla a forrásokban; nincs digitális számla, az eredeti papíron megvan",
    );
    // a partnertől van más számla, de ez a fizetés nem párosodik: NOT_MATCHED
    const b = aqua();
    const other = doc({
      number: "AL-1",
      gross: D(5),
      currency: "EUR",
      supplierName: "AQUA-LIGHT GmbH",
    });
    const unpaired = withPaper([b], [other], [b.id]).get(b.id)!;
    assert.deepEqual([unpaired.state, unpaired.documents], ["FOUND", []]);
    // az indokból látszik, hogy volt jelölt digitális számla (acrobot 25762)
    assert.match(
      unpaired.reason,
      /^a partnertől van számla, de ez a fizetés nem párosodott; nincs digitális számla/,
    );
  });

  it("unmarked it stays missing, and a wrong document (proforma, not the company's) is not resolved by paper", () => {
    const a = aqua();
    assert.equal(withPaper([a], [], []).get(a.id)?.state, "NO_INVOICE");
    const b = aqua();
    const proforma = doc({
      number: "PF-1",
      gross: D("810.69"),
      currency: "EUR",
      supplierName: "AQUA-LIGHT GmbH",
      kind: "PROFORMA",
    });
    assert.equal(
      withPaper([b], [proforma], [b.id]).get(b.id)?.state,
      "PROFORMA_ONLY",
    );
  });
});

/*
  A NULLA VÉGÖSSZEGŰ SZÁMLA (kártya 847bca33, élesen a Pólus PS2026/01452: két
  tétel, -485 000 és +485 000). MI PIROSÍT: ha egy partner-terhelés mellett
  jelöltként áll, vagy a „van számla a partnertől” jelzést adja; ha a kézi
  párosítást is elnyeli. Kifejezett azonosítók, nem számláló.
*/
describe("a zero-total invoice has no payment (card 847bca33)", () => {
  const polus = (gross: string) =>
    doc({
      id: `polus-${gross}`,
      number: "PS2026/01452",
      gross: D(gross),
      supplierName: "Pólus 2001 Tömítéstechnikai Bt.",
      date: "2026-10-19",
    });
  const payment = debit({
    id: "polus-debit",
    bookingDate: "2026-10-20",
    amount: D(377000),
    counterpartyName: "Pólus 2001 Bt.",
  });

  it("is neither a candidate nor a sign that the partner has invoices", () => {
    const outcome = run([payment], [polus("0")]).get("polus-debit")!;
    assert.deepEqual(
      [outcome.state, outcome.candidates.map((c) => c.id)],
      ["NO_INVOICE", []],
    );
  });

  it("the control: a non-zero invoice of the partner that does not fit is a candidate", () => {
    const outcome = run([payment], [polus("1")]).get("polus-debit")!;
    assert.deepEqual(
      [outcome.state, outcome.candidates.map((c) => c.id)],
      ["NOT_MATCHED", ["polus-1"]],
    );
  });

  it("a person's manual pairing to it still stands", () => {
    const outcome = run(
      [payment],
      [polus("0")],
      new Map([["polus-debit", ["polus-0"]]]),
    ).get("polus-debit")!;
    assert.deepEqual(
      [outcome.matchedBy, outcome.documents.map((d) => d.id)],
      ["MANUAL", ["polus-0"]],
    );
  });
});

/*
  RÖGZÍTETT HAVI TÖBBLET (4b. szabály, acrobot 49449, Euroleasing). MI PIROSÍT: a két valódi pár (10-11 150 429 a
  10-02 149 889-re, 11-11 150 253 a 11-02 149 713-ra) nem párosodik, vagy az eltérés (540) nem kerül a tételre; a
  szabály más partnerre, 1% fölötti eltérésre, 15 napnál régebbi vagy a terhelés utáni számlára, vagy két szabad
  számla közül választva is párosít; a pontos összeg nem a 3. szabályon megy (eltérés nélkül).
*/
describe("a fixed monthly surcharge, for a listed partner", () => {
  const lease = (
    bookingDate: string,
    amount: number,
    name = "Euroleasing Zrt.",
  ) =>
    debit({
      bookingDate,
      amount: D(amount),
      counterpartyName: name,
      narrative: "70862025177054",
    });
  const invoice = (
    date: string,
    gross: number,
    supplierName = "Euroleasing Zrt.",
  ) => doc({ date, gross: D(gross), supplierName });
  const history = () => [
    invoice("2026-07-01", 146920),
    invoice("2026-08-02", 149265),
    invoice("2026-10-02", 149889),
    invoice("2026-11-02", 149713),
  ];

  it("pairs the two measured months with their own invoice, the 540 Ft on the item", () => {
    const docs = history();
    const october = lease("2026-10-11", 150429);
    const november = lease("2026-11-11", 150253);
    const out = run([october, november], docs);
    for (const [d, expected] of [
      [october, docs[2]!],
      [november, docs[3]!],
    ] as const) {
      const o = out.get(d.id)!;
      assert.deepEqual(
        [
          o.matchedBy,
          o.documents.map((x) => x.id),
          o.amountDifference?.amount.toString(),
          o.amountDifference?.currency,
        ],
        ["RULE", [expected.id], "540", "HUF"],
        d.bookingDate,
      );
    }
  });

  for (const [name, make] of [
    [
      "another partner",
      () => [
        lease("2026-11-11", 150253, "Más Lízing Zrt."),
        invoice("2026-11-02", 149713, "Más Lízing Zrt."),
      ],
    ],
    [
      "a gap over 1%",
      () => [lease("2026-11-11", 151300), invoice("2026-11-02", 149713)],
    ],
    [
      "an invoice 16 days before",
      () => [lease("2026-11-18", 150253), invoice("2026-11-02", 149713)],
    ],
    [
      "an invoice after the debit",
      () => [lease("2026-11-11", 150253), invoice("2026-11-12", 149713)],
    ],
  ] as const)
    it(`does not pair ${name}`, () => {
      const [d, document] = make() as [MatchableDebit, CandidateDocument];
      assert.notEqual(run([d], [document]).get(d.id)?.matchedBy, "RULE");
    });

  it("does not choose between two free invoices in the 15 days", () => {
    const d = lease("2026-11-11", 150253);
    const out = run(
      [d],
      [invoice("2026-10-30", 149713), invoice("2026-11-02", 149800)],
    );
    assert.notEqual(out.get(d.id)?.matchedBy, "RULE");
  });

  it("an exact amount still goes on the exact rule, with no difference", () => {
    const d = lease("2026-11-11", 149713);
    const docs = history();
    const o = run([d], docs).get(d.id)!;
    assert.deepEqual(
      [o.documents.map((x) => x.id), o.amountDifference],
      [[docs[3]!.id], undefined],
    );
  });
});

/*
  A FIZETÉSI KÖZVETÍTŐ (acrobot 49440, 58103, 58107; 2026-11-12 és 2026-11-20). MI PIROSÍT: ha a „SIMPLEP*dijnet”
  fizetés a pontos összegű, a leképezésben álló kiállítótól (MOHU, Csatornázási Művek) jövő számlával nem párosodik;
  ha a fizetés UTÁN kelt számlát visz el (a havi számlát előtte állítják ki); ha két azonos összegű számlánál nem a
  fizetéshez időben legközelebbit; ha egy másik kiállító vagy egy másik összeg párosodik; ha egy már elvitt számlát
  kap meg; ha egy nem-közvetítős fizetést érint; ha az egyik közvetítő kiállítója egy másik közvetítő fizetését
  viszi; ha a leképezés nélkül (üres lista) is fut; ha a második leképezés (PCSOMAG, Micro-Trend) nem működik.
*/
describe("payment intermediary: paired with the exact-amount invoice of an issuer the intermediary pays for", () => {
  const MOHU = "MOHU MOL Hulladékgazdálkodási Zrt.";
  const MAPPING: PaymentIntermediary[] = [
    {
      payment: /simplep[*]dijne/i,
      issuers: [/^\s*mohu\b/i, /csatornazasi muvek/i],
    },
    { payment: /pcsomag/i, issuers: [/micro-?trend/i] },
  ];
  const runWith = (
    debits: MatchableDebit[],
    documents: CandidateDocument[],
    manual = new Map<string, string[]>(),
    intermediaries: readonly PaymentIntermediary[] = MAPPING,
  ) => matchMonth({ debits, documents, manual, intermediaries });
  const payment = (overrides: Partial<MatchableDebit> = {}) =>
    debit({
      bookingDate: "2026-11-05",
      amount: D(10882),
      counterpartyName: "SIMPLEP*dijnet",
      narrative: "2026.11.04 0194683438 SIMPLEP*dijnet",
      ...overrides,
    });
  const mohu = (date: string, overrides: Partial<CandidateDocument> = {}) =>
    doc({ date, gross: D(10882), supplierName: MOHU, ...overrides });

  it("the measured case: two equal MOHU invoices, the one issued BEFORE the payment is taken, the later one is not", () => {
    const d = payment();
    const before = mohu("2026-09-21");
    const after = mohu("2026-11-12");
    const out = runWith([d], [before, after]).get(d.id)!;
    assert.equal(out.state, "FOUND");
    assert.deepEqual(
      out.documents.map((x) => x.id),
      [before.id],
    );
    assert.equal(out.matchedBy, "RULE");
  });

  it("the second measured case (2026-11-05, 27 329 Ft): the sewage company's invoice of 10-21 is taken, the equal one of 11-20 is not", () => {
    const d = payment({ amount: D(27329) });
    const october = doc({
      date: "2026-10-21",
      gross: D(27329),
      supplierName: "Fővárosi Csatornázási Művek Zrt.",
    });
    const november = doc({
      date: "2026-11-20",
      gross: D(27329),
      supplierName: "Fővárosi Csatornázási Művek Zrt.",
    });
    const out = runWith([d], [november, october]).get(d.id)!;
    assert.equal(out.state, "FOUND");
    assert.deepEqual(
      out.documents.map((x) => x.id),
      [october.id],
    );
  });

  it("of two invoices issued before, the one closest to the payment date wins, and the other stays free", () => {
    const d = payment();
    const far = mohu("2026-09-21");
    const near = mohu("2026-10-20");
    const out = runWith([d], [far, near]).get(d.id)!;
    assert.deepEqual(
      out.documents.map((x) => x.id),
      [near.id],
    );
  });

  it("an invoice dated on the payment day is taken; one dated after the payment alone is not", () => {
    const sameDay = payment();
    assert.equal(
      runWith([sameDay], [mohu("2026-11-05")]).get(sameDay.id)?.state,
      "FOUND",
    );
    const later = payment();
    const out = runWith([later], [mohu("2026-11-12")]).get(later.id)!;
    assert.notEqual(out.state, "FOUND");
    assert.deepEqual(out.documents, []);
  });

  it("only an issuer of the mapping and only the exact amount: another issuer or another amount is not paired", () => {
    const other = payment();
    const outOther = runWith(
      [other],
      [mohu("2026-10-20", { supplierName: "Valami Szolgáltató Zrt." })],
    ).get(other.id)!;
    assert.notEqual(outOther.state, "FOUND");
    const wrongAmount = payment();
    const outAmount = runWith(
      [wrongAmount],
      [mohu("2026-10-20", { gross: D(10990) })],
    ).get(wrongAmount.id)!;
    assert.notEqual(outAmount.state, "FOUND");
    // the 1 Ft HUF tolerance of every exact match holds here too
    const oneForint = payment();
    assert.equal(
      runWith([oneForint], [mohu("2026-10-20", { gross: D(10883) })]).get(
        oneForint.id,
      )?.state,
      "FOUND",
    );
  });

  it("two intermediary payments of the same amount take two different invoices (an invoice is taken once); a manually paired invoice is not offered", () => {
    const first = payment({ bookingDate: "2026-10-05", id: "dj-1" });
    const second = payment({ bookingDate: "2026-11-05", id: "dj-2" });
    const a = mohu("2026-09-21");
    const b = mohu("2026-10-02");
    const out = runWith([first, second], [a, b]);
    assert.deepEqual(
      out.get("dj-1")?.documents.map((x) => x.id),
      [b.id],
    );
    assert.deepEqual(
      out.get("dj-2")?.documents.map((x) => x.id),
      [a.id],
    );
    // a manually paired invoice belongs to its payment: the intermediary payment does not take it
    const manualPaid = mohu("2026-10-20");
    const mine = payment();
    const elsewhere = debit({ id: "elsewhere", bookingDate: "2026-10-21" });
    const taken = runWith(
      [mine, elsewhere],
      [manualPaid],
      new Map([[elsewhere.id, [manualPaid.id]]]),
    ).get(mine.id)!;
    assert.notEqual(taken.state, "FOUND");
    assert.deepEqual(taken.documents, []);
  });

  it("a payment that is not an intermediary payment is not touched, even beside a MOHU invoice of the same amount", () => {
    const card = debit({
      bookingDate: "2026-11-05",
      amount: D(10882),
      counterpartyName: "VALAMI WEBSHOP",
      narrative: "2026.11.04 0194683438 VALAMI WEBSHOP",
    });
    const out = runWith([card], [mohu("2026-10-20")]).get(card.id)!;
    assert.notEqual(out.state, "FOUND");
    // the Vízművek payment is a different partner, it is not a Dijnet payment
    const vizmuvek = payment({
      counterpartyName: "SIMPLEP*VIZMUVEK.HU",
      narrative: "",
    });
    assert.notEqual(
      runWith([vizmuvek], [mohu("2026-10-20")]).get(vizmuvek.id)?.state,
      "FOUND",
    );
  });

  it("the parcel locker payment is paired with the Micro-Trend invoice (26 975 Ft, 11-13 before 11-19), and with nothing else", () => {
    const locker = debit({
      bookingDate: "2026-11-19",
      amount: D(26975),
      counterpartyName: "PCSOMAG356",
      narrative: "2026.11.18 PCSOMAG356",
    });
    const microTrend = doc({
      date: "2026-11-13",
      gross: D(26975),
      supplierName: "Micro-Trend Kft.",
    });
    const out = runWith([locker], [microTrend]).get(locker.id)!;
    assert.equal(out.state, "FOUND");
    assert.deepEqual(
      out.documents.map((x) => x.id),
      [microTrend.id],
    );
    // an issuer of ANOTHER mapping does not pair here: the sewage company does not issue to a parcel locker
    const sewage = doc({
      date: "2026-11-13",
      gross: D(26975),
      supplierName: "Fővárosi Csatornázási Művek Zrt.",
    });
    assert.notEqual(runWith([locker], [sewage]).get(locker.id)?.state, "FOUND");
    // and the Micro-Trend invoice does not pair with a Dijnet payment of the same amount
    const dijnet = payment({ amount: D(26975), id: "dj-mt" });
    assert.notEqual(
      runWith([dijnet], [microTrend]).get(dijnet.id)?.state,
      "FOUND",
    );
  });

  it("no mapping, no rule: without the configuration (undefined or empty) the same payment is not paired", () => {
    const d = payment();
    const invoice = mohu("2026-10-20");
    assert.notEqual(
      matchMonth({ debits: [d], documents: [invoice], manual: new Map() }).get(
        d.id,
      )?.state,
      "FOUND",
    );
    assert.notEqual(
      runWith([d], [invoice], new Map(), []).get(d.id)?.state,
      "FOUND",
    );
  });
});

/*
  TÖBB SZÁMLA EGY KÖZVETÍTŐS FIZETÉSBEN (task t-20261202-kilenc-terheles, acrobot 64630; mért: a 2026-11-23-i „SIMPLEP*ugyfelkapu”
  203 093 Ft a Merkantil Bank két 11-02-i számlája, 196 093 + 7 000). MI PIROSÍT: ha a két számla együtt nem párosodik; ha két
  különböző összeállítás is kiadja az összeget, és mégis választ; ha a fizetés UTÁN kelt számlát is beveszi; ha a leképezés
  nélkül (más kiállító, vagy nem közvetítős fizetés) is párosít; ha az egy pontos számla esete nem az egy számlás szabályon megy.
*/
describe("payment intermediary: several invoices in one payment", () => {
  const MERKANTIL = "MERKANTIL BANK Zrt.";
  const MAPPING: PaymentIntermediary[] = [
    { payment: /ugyfelkapu/i, issuers: [/merkantil/i] },
  ];
  const runWith = (
    debits: MatchableDebit[],
    documents: CandidateDocument[],
    intermediaries: readonly PaymentIntermediary[] = MAPPING,
  ) => matchMonth({ debits, documents, manual: new Map(), intermediaries });
  const payment = (amount: number) =>
    debit({
      bookingDate: "2026-11-23",
      amount: D(amount),
      counterpartyName: "SIMPLEP*ugyfelkapu",
      narrative: "2026.11.20 7413124583 SIMPLEP*ugyfelkapu       -APPLE",
    });
  const merkantil = (
    gross: number,
    date = "2026-11-02",
    supplierName = MERKANTIL,
  ) => doc({ date, gross: D(gross), supplierName });

  it("the measured case: two Merkantil invoices of the same day add up to the payment and are both paired", () => {
    const d = payment(203093);
    const a = merkantil(196093);
    const b = merkantil(7000);
    const out = runWith([d], [a, b]).get(d.id)!;
    assert.equal(out.state, "FOUND");
    assert.equal(out.matchedBy, "RULE");
    assert.deepEqual(
      out.documents.map((x) => x.id).sort(),
      [a.id, b.id].sort(),
    );
    assert.match(out.reason ?? "", /2 számla egy fizetésben/);
  });

  it("the 12-candidate cap keeps the invoices closest to the payment, not the first ones given", () => {
    const d = payment(203093);
    // twelve older Merkantil invoices come FIRST in the input; none of them, alone or together, makes the amount
    const older = Array.from({ length: 12 }, (_, i) =>
      merkantil(101 + i, `2026-07-${String(10 + i).padStart(2, "0")}`),
    );
    const a = merkantil(196093);
    const b = merkantil(7000);
    const out = runWith([d], [...older, a, b]).get(d.id)!;
    assert.equal(out.state, "FOUND");
    assert.deepEqual(
      out.documents.map((x) => x.id).sort(),
      [a.id, b.id].sort(),
    );
  });

  it("CONTROL: two different sets give the amount, so nothing is chosen", () => {
    const d = payment(10000);
    const out = runWith(
      [d],
      [merkantil(6000), merkantil(4000), merkantil(7000), merkantil(3000)],
    ).get(d.id)!;
    assert.notEqual(out.state, "FOUND");
    assert.deepEqual(out.documents, []);
  });

  it("CONTROL: an invoice issued after the payment does not count", () => {
    const d = payment(203093);
    const out = runWith(
      [d],
      [merkantil(196093), merkantil(7000, "2026-11-25")],
    ).get(d.id)!;
    assert.notEqual(out.state, "FOUND");
  });

  it("CONTROL: without the mapping, or for another issuer, nothing is paired", () => {
    const d = payment(203093);
    const docs = [merkantil(196093), merkantil(7000)];
    assert.notEqual(runWith([d], docs, []).get(d.id)!.state, "FOUND");
    const other = [
      merkantil(196093, "2026-11-02", "Másik Bank Zrt."),
      merkantil(7000, "2026-11-02", "Másik Bank Zrt."),
    ];
    assert.notEqual(runWith([d], other).get(d.id)!.state, "FOUND");
  });

  it("CONTROL: one exact invoice still goes on the one-invoice rule", () => {
    const d = payment(196093);
    const a = merkantil(196093);
    const out = runWith([d], [a, merkantil(7000)]).get(d.id)!;
    assert.deepEqual(
      out.documents.map((x) => x.id),
      [a.id],
    );
    assert.match(out.reason ?? "", /egyező összegű/);
  });
});

/*
  GYŰJTŐSZÁMLÁRA VÁR (Balázs, 2026-11-15: „hogy lehetne azt elérni, hogy a banki párosodások ne legyenek
  ennyire gyatrák?”). Az éles eset, mérve aznap: a szeptemberi Parkl-fizetések a 10-01-i gyűjtőszámlához
  párosodtak, a novemberiek (11-03 .. 11-13, egy kártya) a december elején kelő számlára várnak, és a lap
  mindet hiánynak mutatta. MI PIROSÍT: a novemberi fizetés hiány marad a határidő előtt; a határidő után
  nem esik vissza hiányba; egy gyűjtőszámla-előzmény nélküli partner kártyás fizetése is vár; egy kétes
  (kézi választást kérő) sor vár, ahelyett hogy döntést kérne; `asOf` nélkül bármi vár.
*/
describe("a card payment waits for its monthly summary invoice until the deadline", () => {
  const card = (date: string, amount: number, partner = "SIMPLEP*PARKL.NET") =>
    debit({
      bookingDate: date,
      amount: D(amount),
      counterpartyName: partner,
      narrative: `${date.replace(/-/g, ".")} 0194683438 ${partner.replace(".NET", " .NET")}`,
      category: "CARD_SUBSCRIPTION",
    });
  const parkl = doc({
    number: "E-PAR-2026-46439",
    date: "2026-10-01",
    gross: D(1200),
    supplierName: "Parkl Digital Technologies Kft.",
  });
  const setup = () => {
    const september = [card("2026-09-05", 400), card("2026-09-17", 800)];
    const november = [card("2026-11-03", 382), card("2026-11-13", 373)];
    return { september, november };
  };
  const decide = (debits: MatchableDebit[], asOf?: string) =>
    matchMonth({
      debits,
      documents: [parkl],
      manual: new Map(),
      ...(asOf ? { asOf } : {}),
    });

  it("a partner whose earlier month paired with a summary invoice: this month waits until the 5th of the next", () => {
    const { september, november } = setup();
    const out = decide([...september, ...november], "2026-11-13");
    for (const d of september) assert.equal(out.get(d.id)?.state, "FOUND");
    for (const d of november) {
      assert.equal(out.get(d.id)?.state, "AWAITING_COLLECTOR");
      assert.match(
        out.get(d.id)?.reason ?? "",
        /^gyűjtőszámlára vár: a 2026-11 havi .* 2026-12-05-ig kel/,
      );
    }
  });

  it("after the deadline, or with no statement day given, it is missing again", () => {
    for (const asOf of ["2026-12-06", undefined]) {
      const { september, november } = setup();
      const out = decide([...september, ...november], asOf);
      for (const d of november)
        assert.equal(out.get(d.id)?.state, "NOT_MATCHED", String(asOf));
    }
    const { september, november } = setup();
    const onDue = decide([...september, ...november], "2026-12-05");
    for (const d of november)
      assert.equal(onDue.get(d.id)?.state, "AWAITING_COLLECTOR", "the due day");
  });

  it("a partner with no summary invoice before is not assumed to send one", () => {
    const lone = [
      card("2026-11-03", 990, "SIMPLEP*MASIK.NET"),
      card("2026-11-04", 500, "SIMPLEP*MASIK.NET"),
    ];
    const other = doc({
      number: "M-1",
      date: "2026-10-20",
      gross: D(77),
      supplierName: "SIMPLEP*MASIK.NET",
    });
    const out = matchMonth({
      debits: [...setup().september, ...lone],
      documents: [parkl, other],
      manual: new Map(),
      asOf: "2026-11-13",
    });
    for (const d of lone) assert.equal(out.get(d.id)?.state, "NOT_MATCHED");
  });

  it("a row asking for a manual choice stays on the missing tab, not waiting (barracuda on #2586)", () => {
    const november = card("2026-11-03", 382);
    // two invoices, each a few forints off: "több kerekítési találat: kézi választás"
    const near = [384, 385].map((gross, i) =>
      doc({
        number: `E-PAR-2026-9${i}`,
        date: "2026-10-20",
        gross: D(gross),
        supplierName: "Parkl Digital Technologies Kft.",
      }),
    );
    const out = matchMonth({
      debits: [...setup().september, november],
      documents: [parkl, ...near],
      manual: new Map(),
      asOf: "2026-11-13",
    });
    assert.equal(out.get(november.id)?.state, "NOT_MATCHED");
    assert.match(out.get(november.id)?.reason ?? "", /kézi választás/);
  });

  it("a transfer to the same partner that is no card payment does not wait", () => {
    const transfer = debit({
      bookingDate: "2026-11-05",
      amount: D(990),
      counterpartyName: "SIMPLEP*PARKL.NET",
      narrative: "PARKL HAVIDIJ NOVEMBER",
      category: "CARD_SUBSCRIPTION",
    });
    const out = matchMonth({
      debits: [...setup().september, transfer],
      documents: [parkl],
      manual: new Map(),
      asOf: "2026-11-13",
    });
    assert.equal(out.get(transfer.id)?.state, "NOT_MATCHED");
  });
});

/*
  A KETTŐS FIZETÉS, AMIT A PARTNER VISSZAUTALT (the Banki átutalások survey, 2026-11-18, acrobot 55733; live: the Sopro KB-2855/2026
  paid twice, 172 006 Ft each, 09-28 and 09-29, and the refund of 172 006 Ft on 10-02 naming the number; both debits were still
  DOUBLE_PAID). The numbers here are invented, the shape is the live one: one unread upload and one read invoice sharing a file
  print. WHAT TURNS THIS RED: the refund not resolving the pair; the EARLIER debit changed (its invoice and pairing stay); the
  resolution not saying it is a convention (the two payments cannot be told apart); a refund of another amount, before the
  second payment, after 90 days, from another partner, not naming the number, or one credit closing two pairs, or three debits on
  one invoice, resolving anything.
*/
describe("a double payment the partner paid back", () => {
  const partner = "Minta Szállító Kft.";
  const payment = (
    id: string,
    day: string,
    over: Partial<MatchableDebit> = {},
  ) =>
    debit({
      id,
      bookingDate: day,
      amount: D(50000),
      counterpartyName: partner,
      narrative: "KB-7777/2026",
      ...over,
    });
  const refund = (over: Partial<MatchableCredit> = {}): MatchableCredit => ({
    id: "cr-1",
    bookingDate: "2026-10-02",
    amount: D(50000),
    currency: "HUF",
    counterpartyName: "MINTA SZALLITO KFT",
    narrative: "kb-7777/2026 szla visszautalasa (dupla utalas)",
    ...over,
  });
  // an unread upload (no number) and the read invoice, one file print
  const unread = (id: string) =>
    doc({
      id,
      source: "UPLOAD",
      gross: null,
      number: "",
      // the live shape: a scanned file whose buyer could not be read
      payee: "UNKNOWN",
      identities: ["sha:dp-1"],
    });
  const read = (id: string, number = "KB-7777/2026") =>
    doc({ id, number, identities: ["sha:dp-1"] });
  const settle = (
    credits: MatchableCredit[],
    extra: { debits?: MatchableDebit[]; documents?: CandidateDocument[] } = {},
  ) => {
    const a = payment("dp-a", "2026-09-28");
    const b = payment("dp-b", "2026-09-29");
    const manual = new Map<string, string[]>([
      [a.id, ["dp-d1"]],
      [b.id, ["dp-d2"]],
    ]);
    for (const [index, d] of (extra.debits ?? []).entries())
      manual.set(d.id, [`dp-x${index}`]);
    const out = matchMonth({
      debits: [a, b, ...(extra.debits ?? [])],
      documents: [unread("dp-d1"), read("dp-d2"), ...(extra.documents ?? [])],
      manual,
      credits,
    });
    return {
      a: out.get("dp-a"),
      b: out.get("dp-b"),
    };
  };

  it("the refund resolves the pair: the later payment needs no invoice (a convention, said), the earlier keeps its own state", () => {
    const { a, b } = settle([refund()]);
    assert.equal(b?.state, "NO_INVOICE_NEEDED");
    assert.match(b?.reason ?? "", /kettős fizetés/);
    assert.match(b?.reason ?? "", /2026-10-02/);
    assert.match(
      b?.reason ?? "",
      /megkülönböztethetetlen.*későbbi.*felesleges/,
      "the later one is the extra by convention, and the reason says so",
    );
    assert.notEqual(a?.state, "DOUBLE_PAID");
    assert.equal(a?.doublePaidWith, undefined);
    assert.equal(b?.doublePaidWith, undefined);
    // without the refund the pair stays what it was
    const without = settle([]);
    assert.deepEqual(
      [without.a?.state, without.b?.state],
      ["DOUBLE_PAID", "DOUBLE_PAID"],
    );
  });

  /*
    A KORÁBBI KAPJA A BEOLVASOTT SZÁMLÁT (acrobot 58155, éles: a Sopro 09-28-i terhelése Nem párosodott maradt, 0 jelölttel). MI
    PIROSÍT: ha a korábbi terhelés a visszautalás után is az olvasatlan feltöltésnél marad (a számla a feleslegesnek mondott
    későbbinél veszik el); ha a csere a fájlon NEM osztozó dokumentumot is viszi; ha a csere visszautalás nélkül is megtörténik;
    ha ugyanahhoz a dokumentumhoz kötött pár (a megszokott eset) megváltozik; ha a későbbi tétel a számlát megtartja.
  */
  it("the earlier payment takes the read invoice its file print shares, and the later one lets go of it", () => {
    const { a, b } = settle([refund()]);
    assert.equal(b?.state, "NO_INVOICE_NEEDED");
    assert.deepEqual(b?.documents, []);
    assert.deepEqual(
      a?.documents.map((d) => d.id),
      ["dp-d2"],
    );
    // the unread upload left the earlier payment as Not matched (buyer unknown); the read invoice makes it Found
    assert.equal(a?.state, "FOUND");
    assert.match(a?.reason ?? "", /ide kerül/);
    assert.match(a?.reason ?? "", /KB-7777\/2026/);
  });

  it("only the document that shares the file print is replaced: another document of the earlier payment stays", () => {
    const a = payment("dp-a", "2026-09-28");
    const b = payment("dp-b", "2026-09-29");
    const other = doc({ id: "dp-other", number: "SZ-OTHER-1", gross: D(10) });
    // a document of the LATER payment that shares no print with the earlier one: it is not handed over
    const lateOnly = doc({ id: "dp-late", number: "SZ-LATE-1", gross: D(20) });
    const out = matchMonth({
      debits: [a, b],
      documents: [unread("dp-d1"), read("dp-d2"), other, lateOnly],
      manual: new Map([
        [a.id, ["dp-d1", "dp-other"]],
        [b.id, ["dp-d2", "dp-late"]],
      ]),
      credits: [refund()],
    });
    assert.equal(out.get("dp-b")?.state, "NO_INVOICE_NEEDED");
    assert.deepEqual(
      out
        .get("dp-a")
        ?.documents.map((d) => d.id)
        .sort(),
      ["dp-d2", "dp-other"],
    );
  });

  it("without the refund nothing is exchanged: the pair stays double paid and the earlier keeps its own document", () => {
    const { a } = settle([]);
    assert.equal(a?.state, "DOUBLE_PAID");
    assert.deepEqual(
      a?.documents.map((d) => d.id),
      ["dp-d1"],
    );
  });

  it("a pair bound to the same document is not changed by the exchange (the usual case)", () => {
    const a = payment("dp-a", "2026-09-28");
    const b = payment("dp-b", "2026-09-29");
    const out = matchMonth({
      debits: [a, b],
      documents: [read("dp-d2")],
      manual: new Map([
        [a.id, ["dp-d2"]],
        [b.id, ["dp-d2"]],
      ]),
      credits: [refund()],
    });
    const earlier = out.get("dp-a");
    assert.deepEqual(
      earlier?.documents.map((d) => d.id),
      ["dp-d2"],
    );
    assert.doesNotMatch(earlier?.reason ?? "", /ide kerül/);
    assert.equal(out.get("dp-b")?.state, "NO_INVOICE_NEEDED");
  });

  it("a refund that is not exactly this one resolves nothing", () => {
    for (const [label, credit] of [
      ["another amount", refund({ amount: D(49999) })],
      ["another currency", refund({ currency: "EUR" })],
      ["before the second payment", refund({ bookingDate: "2026-09-28" })],
      ["after 90 days", refund({ bookingDate: "2027-01-05" })],
      ["another partner", refund({ counterpartyName: "Más Cég Zrt." })],
      [
        "not naming the number",
        refund({ narrative: "visszautalas (dupla utalas)" }),
      ],
      [
        "naming another number",
        refund({ narrative: "kb-8888/2026 visszautalas" }),
      ],
    ] as const) {
      const { a, b } = settle([credit]);
      assert.deepEqual(
        [a?.state, b?.state],
        ["DOUBLE_PAID", "DOUBLE_PAID"],
        label,
      );
    }
    // on the day of the second payment, and on the 90th day, it still counts
    assert.equal(
      settle([refund({ bookingDate: "2026-09-29" })]).b?.state,
      "NO_INVOICE_NEEDED",
    );
    assert.equal(
      settle([refund({ bookingDate: "2026-12-28" })]).b?.state,
      "NO_INVOICE_NEEDED",
    );
  });

  it("three debits on one invoice are not resolved: a person looks", () => {
    const third = payment("dp-c", "2026-09-30");
    const { a, b } = settle([refund()], {
      debits: [third],
      documents: [read("dp-x0")],
    });
    assert.deepEqual([a?.state, b?.state], ["DOUBLE_PAID", "DOUBLE_PAID"]);
  });

  it("one refund closes one pair, not two", () => {
    const c = payment("dp-c", "2026-09-30", { narrative: "KB-8888/2026" });
    const d = payment("dp-d", "2026-10-01", { narrative: "KB-8888/2026" });
    const documents = [
      doc({
        id: "dp-y1",
        source: "UPLOAD",
        gross: null,
        number: "",
        identities: ["sha:dp-2"],
      }),
      doc({ id: "dp-y2", number: "KB-8888/2026", identities: ["sha:dp-2"] }),
      unread("dp-d1"),
      read("dp-d2"),
    ];
    const out = matchMonth({
      debits: [
        payment("dp-a", "2026-09-28"),
        payment("dp-b", "2026-09-29"),
        c,
        d,
      ],
      documents,
      manual: new Map([
        ["dp-a", ["dp-d1"]],
        ["dp-b", ["dp-d2"]],
        ["dp-c", ["dp-y1"]],
        ["dp-d", ["dp-y2"]],
      ]),
      // one credit naming both numbers
      credits: [
        refund({ narrative: "kb-7777/2026 es kb-8888/2026 visszautalas" }),
      ],
    });
    assert.deepEqual(
      ["dp-b", "dp-d"].map((id) => out.get(id)?.state),
      ["NO_INVOICE_NEEDED", "DOUBLE_PAID"],
      "the earlier pair takes the credit; the second pair stays for a person",
    );
  });
});

/*
  A KÁRTYÁHOZ KÖTÖTT DÍJBEKÉRŐ ENGEDI A VALÓDI SZÁMLÁT (UNAS ONLINE 2026-11-23, acrobot 64069; 6. szabály). A begyűjtő a díjbekérőt is köti a kártyás fizetéshez
  (ugyanaz a végösszeg és kiállító), a 0b szabály pedig a 3. szabály "valódi számla előbb" rendezése ELŐTT fut. MI PIROSÍT: ha a kötött díjbekérő elviszi a terhelést a
  pontos összegű, szabad valódi számla elől; ha a díjbekérő a valódi számla nélkül is elenged; ha egy MÁS összegű számla elengedteti vele; ha a kötésre a sorrend dönt.
*/
describe("a card-bound proforma yields to the real invoice of the same partner and total", () => {
  const card = () =>
    debit({
      bookingDate: "2026-11-23",
      amount: D(22313),
      counterpartyName: "UNAS ONLINE KFT.",
      narrative: "2026.11.19 0194683438 UNAS ONLINE KFT.",
    });
  const proforma = (d: MatchableDebit, over: Partial<CandidateDocument> = {}) =>
    doc({
      number: "DN-1923339",
      date: "2026-11-02",
      gross: D(22313),
      supplierName: "UNAS ONLINE KFT.",
      kind: "PROFORMA",
      source: "MAILBOX",
      cardPaymentIds: [d.id],
      ...over,
    });
  const invoice = (over: Partial<CandidateDocument> = {}) =>
    doc({
      number: "UO-431674/2026",
      date: "2026-11-19",
      gross: D(22313),
      supplierName: "UNAS Online Kft.",
      kind: "INVOICE",
      source: "MAILBOX",
      ...over,
    });

  it("the invoice wins, and the proforma stays free", () => {
    const d = card();
    const pf = proforma(d);
    const inv = invoice();
    const out = run([d], [pf, inv]).get(d.id)!;
    assert.equal(out.state, "FOUND");
    assert.deepEqual(
      out.documents.map((x) => x.number),
      ["UO-431674/2026"],
    );
  });

  it("the same when the invoice is bound to the payment too, in either order", () => {
    for (const reversed of [false, true]) {
      const d = card();
      const docs = [proforma(d), invoice({ cardPaymentIds: [d.id] })];
      const out = run([d], reversed ? docs.reverse() : docs).get(d.id)!;
      assert.deepEqual(
        out.documents.map((x) => x.number),
        ["UO-431674/2026"],
      );
    }
  });

  it("a proforma whose total the reading did not give still yields to the invoice bound to the same payment (the order decides)", () => {
    const d = card();
    const out = run(
      [d],
      [proforma(d, { gross: null }), invoice({ cardPaymentIds: [d.id] })],
    ).get(d.id)!;
    assert.deepEqual(
      out.documents.map((x) => x.number),
      ["UO-431674/2026"],
    );
  });

  it("without a real invoice the bound proforma still pairs, and the state says proforma only", () => {
    const d = card();
    const out = run([d], [proforma(d)]).get(d.id)!;
    assert.equal(out.state, "PROFORMA_ONLY");
    assert.deepEqual(
      out.documents.map((x) => x.number),
      ["DN-1923339"],
    );
  });

  it("an invoice of another total does not release the proforma", () => {
    const d = card();
    const out = run([d], [proforma(d), invoice({ gross: D(22000) })]).get(
      d.id,
    )!;
    // the card binding decided (not a later rule that happens to reach the same proforma)
    assert.match(out.reason, /kártyás fizetés/);
    assert.deepEqual(
      out.documents.map((x) => x.number),
      ["DN-1923339"],
    );
  });

  it("an invoice of another partner does not release the proforma", () => {
    const d = card();
    const out = run(
      [d],
      [proforma(d), invoice({ supplierName: "Teljesen Mas Kft." })],
    ).get(d.id)!;
    assert.match(out.reason, /kártyás fizetés/);
    assert.deepEqual(
      out.documents.map((x) => x.number),
      ["DN-1923339"],
    );
  });
});

/*
  A KÉZI PÁR ÖSSZEGELTÉRÉSE (task os-kezi-parositas-elteres). MI PIROSÍT: egy kézi pár, ahol a terhelés és a számlák összege a tűrésen túl
  eltér, nem mutat eltérést (a 2026-10-08-i 1 979 Ft-os fizetés a 27 329 Ft-os számlához); vagy egy egyező kézi pár (több számla egy
  fizetésben) eltérést kap; vagy a devizás terhelés nem az eredeti összeggel vetődik össze; vagy a bruttó nélküli dokumentum eltérést ad.
*/
/**
 * WHAT TURNS IT RED: a pair left on a document nobody can see (the debit would stand as found, with nothing behind it), a pair sent to an
 * invoice that is no candidate, or a pair that has nothing to do with a closed copy being touched.
 */
describe("a manual pair whose document was decided about goes to the one standing for it", () => {
  const documents = [
    doc({ id: "good", aliasIds: ["good-nav"] }),
    doc({ id: "other" }),
  ];
  const follow = (
    manual: Record<string, string[]>,
    sources: Record<string, string | null>,
  ) =>
    Object.fromEntries(
      livePairs(
        new Map(Object.entries(manual)),
        new Map(Object.entries(sources)),
        documents,
      ),
    );

  it("goes to that invoice's document, under any of its ids, once", () => {
    assert.deepEqual(follow({ d1: ["copy"] }, { copy: "good" }), {
      d1: ["good"],
    });
    assert.deepEqual(follow({ d1: ["copy"] }, { copy: "good-nav" }), {
      d1: ["good-nav"],
    });
    assert.deepEqual(follow({ d1: ["copy", "good"] }, { copy: "good" }), {
      d1: ["good"],
    });
  });

  it("binds nothing where that invoice has no document, or it is no candidate any more", () => {
    assert.deepEqual(follow({ d1: ["copy"] }, { copy: null }), {});
    assert.deepEqual(follow({ d1: ["copy"] }, { copy: "gone" }), {});
    assert.deepEqual(follow({ d1: ["copy", "other"] }, { copy: "gone" }), {
      d1: ["other"],
    });
  });

  it("the absent ones are asked for once, and not those under another id", () => {
    const manual = new Map([
      ["d1", ["good-nav", "copy"]],
      ["d2", ["copy", "other", "old"]],
    ]);
    assert.deepEqual(pairedButAbsent(manual, documents), ["copy", "old"]);
  });

  it("leaves every other pair as it is, an unknown document too", () => {
    const manual = { d1: ["other"], d2: ["not-loaded"] };
    assert.deepEqual(follow(manual, { copy: "good" }), manual);
    assert.deepEqual(follow(manual, {}), manual);
  });
});

describe("a manual pair says when the amount does not fit", () => {
  it("1 979 HUF paid against a 27 329 HUF invoice: the difference is on the row, the pair stays", () => {
    const d = debit({ amount: D(1979), counterpartyName: "SIMPLEP*dijnet" });
    const invoice = doc({
      gross: D(27329),
      supplierName: "Fővárosi Csatornázási Művek Zrt.",
    });
    const o = run([d], [invoice], new Map([[d.id, [invoice.id]]])).get(d.id)!;
    assert.equal(o.matchedBy, "MANUAL");
    assert.deepEqual(
      o.documents.map((x) => x.id),
      [invoice.id],
    );
    assert.equal(o.amountDifference?.amount.toString(), "-25350");
    assert.equal(o.amountDifference?.currency, "HUF");
  });

  it("one payment for three invoices that add up (the Díjnet card payment of 2026-09-07): no difference", () => {
    const d = debit({ amount: D(62598) });
    const docs = [
      doc({ gross: D(25350) }),
      doc({ gross: D(26366) }),
      doc({ gross: D(10882) }),
    ];
    const o = run([d], docs, new Map([[d.id, docs.map((x) => x.id)]])).get(
      d.id,
    )!;
    assert.equal(o.amountDifference, undefined);
  });

  it("a foreign-currency card payment is weighed by its original amount", () => {
    const d = debit({
      amount: D(7475),
      original: { amount: D("20.00"), currency: "EUR" },
    });
    const fits = doc({ gross: D("20.00"), currency: "EUR" });
    const short = doc({ gross: D("52.52"), currency: "EUR" });
    assert.equal(
      run([d], [fits], new Map([[d.id, [fits.id]]])).get(d.id)!
        .amountDifference,
      undefined,
    );
    const e = debit({
      amount: D(7398),
      original: { amount: D("20.00"), currency: "EUR" },
    });
    assert.equal(
      run([e], [short], new Map([[e.id, [short.id]]]))
        .get(e.id)!
        .amountDifference?.amount.toString(),
      "-32.52",
    );
  });

  it("a document without a gross gives no difference (nothing to add up)", () => {
    const d = debit({ amount: D(1979) });
    const blank = doc({ gross: null });
    assert.equal(
      run([d], [blank], new Map([[d.id, [blank.id]]])).get(d.id)!
        .amountDifference,
      undefined,
    );
  });
});

/*
  A RÉSZBEN FIZETETT SZÁMLA HIÁNYZÓ RÉSZE (4c szabály, acrobot 70407; a 168987SZC26 eset: 27 329 Ft, ebből 1 979 Ft kézzel kötve,
  a maradék 25 350 Ft külön átutalás, közlemény nélkül). MI PIROSÍT: ha a maradék terhelés nem köt a számlához; ha a rossz
  összegű (nem a maradék) kötne; ha más partner kötne; ha egy már teljesen fizetett számlához kötne; ha két terhelés vagy két
  számla közt választana (kétértelmű); ha díjbekérőhöz vagy ablakon kívüli számlához kötne; ha a két fizetés nem EGY párosítás
  (kettős fizetés jelzés); ha a kézi pár eltérés-sora eltűnne.
*/
describe("a payment that completes a partly paid invoice", () => {
  const SUPPLIER = "Fővárosi Csatornázási Művek Zrt.";
  const setup = (
    overrides: {
      invoice?: Partial<CandidateDocument>;
      first?: Partial<MatchableDebit>;
      rest?: Partial<MatchableDebit>[];
    } = {},
  ) => {
    const invoice = doc({
      date: "2026-09-21",
      gross: D(27329),
      supplierName: SUPPLIER,
      ...overrides.invoice,
    });
    const first = debit({
      bookingDate: "2026-10-08",
      amount: D(1979),
      counterpartyName: "SIMPLEP*dijnet",
      ...overrides.first,
    });
    const rest = (overrides.rest ?? [{}]).map((o) =>
      debit({
        bookingDate: "2026-09-07",
        amount: D(25350),
        counterpartyName: SUPPLIER,
        narrative: "000268704 053180/2026",
        ...o,
      }),
    );
    const out = run(
      [first, ...rest],
      [invoice],
      new Map([[first.id, [invoice.id]]]),
    );
    return { invoice, first, rest, out };
  };

  it("pairs the remainder to the invoice as one pairing with the first payment, with no double payment", () => {
    const { invoice, first, rest, out } = setup();
    const second = out.get(rest[0]!.id)!;
    assert.equal(second.state, "FOUND");
    assert.equal(second.matchedBy, "RULE");
    assert.deepEqual(
      second.documents.map((d) => d.id),
      [invoice.id],
    );
    assert.equal(second.pairing, first.id);
    assert.match(second.reason, /hiányzó része/);
    // the first (manual) pair keeps its own difference row, and neither is a double payment
    const manual = out.get(first.id)!;
    assert.equal(manual.matchedBy, "MANUAL");
    assert.equal(manual.state, "FOUND");
    assert.equal(manual.amountDifference?.amount.toString(), "-25350");
    assert.equal(second.amountDifference?.amount.toString(), "-1979");
  });

  it("does not pair a payment that is not the remainder", () => {
    const { rest, out } = setup({ rest: [{ amount: D(25000) }] });
    assert.deepEqual(out.get(rest[0]!.id)!.documents, []);
  });

  it("does not pair a payment of another partner", () => {
    const { rest, out } = setup({
      rest: [{ counterpartyName: "Egészen Más Zrt." }],
    });
    assert.deepEqual(out.get(rest[0]!.id)!.documents, []);
  });

  it("does not pair when the first payment already covers the invoice", () => {
    const { rest, out } = setup({ first: { amount: D(27329) } });
    assert.deepEqual(out.get(rest[0]!.id)!.documents, []);
  });

  it("does not choose between two payments that both complete the invoice", () => {
    const { rest, out } = setup({ rest: [{}, { bookingDate: "2026-09-08" }] });
    for (const r of rest) assert.deepEqual(out.get(r.id)!.documents, []);
  });

  it("does not choose between two invoices that the payment would complete", () => {
    const a = doc({
      date: "2026-09-21",
      gross: D(27329),
      supplierName: SUPPLIER,
    });
    const b = doc({
      date: "2026-09-22",
      gross: D(27329),
      supplierName: SUPPLIER,
    });
    const f1 = debit({ amount: D(1979), counterpartyName: "SIMPLEP*dijnet" });
    const f2 = debit({ amount: D(1979), counterpartyName: "SIMPLEP*dijnet" });
    const rest = debit({
      bookingDate: "2026-09-07",
      amount: D(25350),
      counterpartyName: SUPPLIER,
    });
    const out = run(
      [f1, f2, rest],
      [a, b],
      new Map([
        [f1.id, [a.id]],
        [f2.id, [b.id]],
      ]),
    );
    assert.deepEqual(out.get(rest.id)!.documents, []);
  });

  // a díjbekérő párosítása már előbb PROFORMA_ONLY (nem Megvan), tehát a `kind` őr itt második vonal: a teszt a kimenetet méri, az őr önmagában nem rontható
  it("does not complete a proforma or an invoice outside the window", () => {
    const proforma = setup({ invoice: { kind: "PROFORMA" } });
    assert.deepEqual(proforma.out.get(proforma.rest[0]!.id)!.documents, []);
    const old = setup({ invoice: { date: "2025-01-05" } });
    assert.deepEqual(old.out.get(old.rest[0]!.id)!.documents, []);
  });
});

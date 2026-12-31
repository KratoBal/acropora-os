import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { candidateDocument } from "../testing/billing-documents.fixture.js";
import {
  acceptedOverpayment,
  constantSupplierFees,
  type CandidateDocument,
} from "./missing-invoice-matching.js";
import type { MissingInvoicesRepository } from "./missing-invoices.repository.js";
import { MissingInvoicesService } from "./missing-invoices.service.js";
import type { SupplierInvoiceImportService } from "../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import { packageRepositoryFake } from "../testing/package-repository.fixture.js";
import type { PendingSuggestionDocument } from "./missing-invoice-pending-suggestions.js";

const READER = {
  read: async () => {
    throw new Error("ismeretlen formátum");
  },
} as unknown as SupplierInvoiceImportService;

const D = (v: number | string) => new Prisma.Decimal(v);
const MAIN = {
  id: "acc-main",
  accountNumber: "1170900220624460",
  currency: "HUF",
  name: "Fő számla",
};
const CARD = {
  id: "acc-card",
  accountNumber: "1171400626009841",
  currency: "HUF",
  name: "Kártyás számla",
};

let n = 0;
const debit = (date: string, amount: number, name: string, overrides = {}) => ({
  id: `d${++n}`,
  bankAccountId: MAIN.id,
  amount: D(amount),
  currency: "HUF",
  bookingDate: new Date(`${date}T00:00:00Z`),
  counterpartyAccount: null,
  counterpartyName: name,
  narrative: "",
  transactionType: "ÁTUTALÁS",
  comment: null,
  categoryOverride: null,
  paperOriginalAt: null,
  ...overrides,
});

function service(input: {
  debits: ReturnType<typeof debit>[];
  credits?: {
    id: string;
    amount: Prisma.Decimal;
    currency: string;
    bookingDate: Date;
    counterpartyName: string | null;
    narrative: string;
  }[];
  documents?: CandidateDocument[];
  coverage: string[];
  mailbox?: { id: string; content: Uint8Array; fileName: string }[];
  /** terhelés -> kézzel párosított dokumentum(ok) */
  manual?: Map<string, string[]>;
  /** azonosító -> mi az (a jelölt-vizsgálat `idKind`-ja); alapértelmezés: ismeretlen */
  idKinds?: Map<
    string,
    | { kind: "document" }
    | { kind: "billingRow"; sourceDocumentId: string | null }
  >;
  /** a betöltő kizárásai azonosítónként (`candidatesWithExclusions`) */
  excluded?: Map<string, { code: string; detail: string | null }>;
  /** a tárolt dokumentum lekérdezés-mezői azonosítónként (`queryFields`) */
  queryFields?: Map<
    string,
    {
      reviewState: string | null;
      status: string;
      kind: string | null;
      origin: string;
    }
  >;
  /** az összevont tagok lenyomatai (`documentHashes`) */
  hashes?: { id: string; origin: string; sha256: string }[];
  /** a Javasolt számlák között váró dokumentumok (`pendingSuggestionDocuments`, kártya 3e166786) */
  pending?: PendingSuggestionDocument[];
  /** a saját kimenő számlák a feedből (`ownOutgoingDocuments`) */
  ownDocuments?: {
    documentNumber: string;
    kindCode: string;
    customerName: string;
    grossAmount: Prisma.Decimal;
    currency: string;
    issueDate: Date;
  }[];
}) {
  const stored: [string, string][] = [];
  const ranges: [string, string][] = [];
  const repository = {
    accounts: async () => [MAIN, CARD],
    debits: async () => input.debits,
    credits: async () => input.credits ?? [],
    ownOutgoingDocuments: async () => input.ownDocuments ?? [],
    statementCoverage: async () => new Set(input.coverage),
    manualMatches: async () => input.manual ?? new Map(),
    closedCopySources: async () => new Map(),
    manualMatchRows: async () => [],
    pendingSuggestionDocuments: async () => input.pending ?? [],
    candidates: async (from: string, to: string) => {
      ranges.push([from, to]);
      return input.documents ?? [];
    },
    idKind: async (id: string) => input.idKinds?.get(id) ?? { kind: "unknown" },
    candidatesWithExclusions: async () => ({
      documents: input.documents ?? [],
      excluded: input.excluded ?? new Map(),
    }),
    queryFields: async (id: string) => input.queryFields?.get(id) ?? null,
    documentHashes: async (ids: string[]) =>
      (input.hashes ?? []).filter((h) => ids.includes(h.id)),
    ...packageRepositoryFake(),
    uncheckedMailboxContent: async () => input.mailbox ?? [],
    setPayee: async (id: string, payee: string) =>
      void stored.push([id, payee]),
  } as unknown as MissingInvoicesRepository;
  return {
    missing: new MissingInvoicesService(repository, READER),
    stored,
    ranges,
  };
}

const nav = (
  date: string,
  gross: number,
  supplierName: string,
): CandidateDocument =>
  candidateDocument({
    id: `c${++n}`,
    number: `NAV-${n}`,
    date,
    gross: D(gross),
    supplierName,
    hasOriginal: true,
  });

describe("MissingInvoicesService candidate range", () => {
  it("loads documents from 12 months before the first statement month", async () => {
    // Hertlein 260835: április 29-i számla, szeptember 25-i fizetés; a 4
    // hónapos betöltés (05-01-től) kizárta, holott a közlemény megnevezi
    const { missing, ranges } = service({
      debits: [debit("2026-09-25", 25337, "HERTLEIN Aquaristik")],
      coverage: [`${MAIN.id}:2026-09`, `${CARD.id}:2026-09`],
    });
    await missing.months();
    assert.deepEqual(ranges, [["2025-09-01", "2026-10-15"]]);
  });
});

/*
  SZTORNÓZOTT VÁSÁRLÁS A LISTÁBAN (acrobot 25933). MI PIROSÍT: ha a várt
  visszatérítés nem a Nem kell számla csempébe és fülre kerülne, vagy terhelésnek
  számítana; ha az elmaradt nem a Nincs számla mellé és a Hiányzik fülre; ha a
  határidőt a mai naphoz, és nem a beolvasott kivonatok utolsó napjához mérné;
  ha a jóváírás nem zárná le.
*/
describe("MissingInvoicesService: a cancelled purchase", () => {
  const setup = (lastCredit: string, refunded = false) => {
    const tesla = debit("2026-09-21", 85000, "Tesla Inc", {
      bankAccountId: CARD.id,
      narrative: "2026.09.17 7413124583 Tesla Inc -APPLE",
    });
    const credit = (
      id: string,
      date: string,
      amount: number,
      narrative: string,
    ) => ({
      id,
      amount: D(amount),
      currency: "HUF",
      bookingDate: new Date(`${date}T00:00:00Z`),
      counterpartyName: null,
      narrative,
    });
    return {
      tesla,
      ...service({
        debits: [tesla],
        credits: [
          credit("other", lastCredit, 1234, "Kamatjóváírás"),
          ...(refunded
            ? [
                credit(
                  "refund",
                  "2026-10-03",
                  85000,
                  "2026.10.02 7413124583 Tesla Inc -APPLE",
                ),
              ]
            : []),
        ],
        documents: [
          {
            ...nav("2026-09-25", -85000, "Tesla Hungary Kft."),
            source: "SZAMLAZZ",
            number: "CR4042A0000012507",
          },
        ],
        coverage: [`${MAIN.id}:2026-09`, `${CARD.id}:2026-09`],
      }),
    };
  };
  const view = async (lastCredit: string, refunded = false) => {
    const { missing } = setup(lastCredit, refunded);
    const [month] = (await missing.months()).months;
    const tab = async (t: "MISSING" | "NO_INVOICE_NEEDED") =>
      (await missing.month("2026-09", { tab: t })).items.map((i) => [
        i.state,
        i.refund?.receivedOn ?? null,
      ]);
    return {
      tiles: [month!.debitCount, month!.noInvoice, month!.noInvoiceNeeded],
      missing: await tab("MISSING"),
      notNeeded: await tab("NO_INVOICE_NEEDED"),
    };
  };

  it("expected: with Nem kell számla, not a debit to account for", async () => {
    const out = await view("2026-10-25");
    assert.deepEqual(out, {
      tiles: [0, 0, 1],
      missing: [],
      notNeeded: [["REFUND_EXPECTED", null]],
    });
    const { missing } = setup("2026-10-25");
    const [item] = (await missing.month("2026-09", { tab: "ALL" })).items;
    assert.deepEqual(item!.refund, {
      amount: "85000",
      currency: "HUF",
      creditNoteNumber: "CR4042A0000012507",
      due: "2026-10-25",
      receivedOn: null,
    });
  });

  it("missed, measured to the last statement day: next to Nincs számla, on Hiányzik", async () => {
    assert.deepEqual(await view("2026-10-26"), {
      tiles: [1, 1, 0],
      missing: [["REFUND_MISSING", null]],
      notNeeded: [],
    });
  });

  it("refunded: closed, under Nem kell számla", async () => {
    assert.deepEqual(await view("2026-12-01", true), {
      tiles: [0, 0, 1],
      missing: [],
      notNeeded: [["NO_INVOICE_NEEDED", "2026-10-03"]],
    });
  });
});

/*
  A SZÁMLÁZÁS FELÉ KIADOTT PÁROSÍTÁS (murena lelete, 26014). MI PIROSÍT: ha egy
  összeg-eltéréssel párosított (a közlemény a számla számát nevezi meg, de
  kevesebbet fizettünk) vagy egy sztornózott vásárlás jóváírójához kötött
  terhelés teljes fizetésnek számítana; ha a pontos párosítás nem annak.
*/
describe("MissingInvoicesService.documentPairings", () => {
  it("paid in full only when every paired debit is found, with no amount difference", async () => {
    const exact = nav("2026-08-01", 1000, "Alfa Kft.");
    // a saját szám: a „NAV-” közlemény adónak sorolná a terhelést
    const named = {
      ...nav("2026-08-02", 5000, "Béta Kft."),
      number: "BT-2026/0042",
    };
    const note = {
      ...nav("2026-08-12", -85000, "Tesla Hungary Kft."),
      source: "SZAMLAZZ" as const,
    };
    const { missing } = service({
      debits: [
        debit("2026-08-03", 1000, "Alfa Kft."),
        debit("2026-08-04", 3000, "Béta Kft.", {
          narrative: `Számla ${named.number}`,
        }),
        debit("2026-08-11", 85000, "Tesla Inc", {
          bankAccountId: CARD.id,
          narrative: "2026.08.10 7413124583 Tesla Inc -APPLE",
        }),
      ],
      documents: [exact, named, note],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
    });
    const pairings = await missing.documentPairings();
    assert.deepEqual(
      [exact, named, note].map((d) => [
        pairings.get(d.id)?.debits.length,
        pairings.get(d.id)?.paidInFull,
      ]),
      [
        [1, true],
        [1, false],
        [1, false],
      ],
    );
  });
});

/*
  A TÖBBLETTEL FIZETETT SZÁMLA (Balázs, 2026-12-16 12:02 UTC, kártya 74aae2d1: „párosított terhelés legfeljebb 2 százalék vagy állandó szállítói
  díj többlettel fizetett; nagyobb eltérés nyitott”). MI PIROSÍT: ha a 2 százalékon belüli többlet (a Merkantil 154 722 Ft-ja a 10 160 000 Ft-hoz)
  nem fizetett; ha a 2 százalék FÖLÖTTI, nem állandó többlet (5 százalék) fizetettnek számít; ha a KEVESEBB (részfizetés) fizetettnek számít; ha az
  állandó díj (az Euroleasing 540 Ft-ja három számlán) nem fizetett, vagy már két számlán is annak számít, vagy egy MÁSIK szállítóra is érvényes.
*/
describe("MissingInvoicesService.documentPairings, an overpaid invoice", () => {
  const paid = async (
    pairs: { doc: CandidateDocument; paid: number; name: string }[],
  ) => {
    const debits = pairs.map((p, i) =>
      debit(`2026-10-0${i + 1}`, p.paid, p.name),
    );
    const { missing } = service({
      debits,
      documents: pairs.map((p) => p.doc),
      coverage: [`${MAIN.id}:2026-10`],
      manual: new Map(debits.map((d, i) => [d.id, [pairs[i]!.doc.id]])),
    });
    const pairings = await missing.documentPairings();
    return pairs.map((p) => pairings.get(p.doc.id)?.paidInFull);
  };

  it("within two percent is paid; above two percent, or less, is not", async () => {
    const within = nav("2026-09-24", 10160000, "Merkantil Bank Zrt.");
    const above = nav("2026-09-24", 100000, "Gamma Kft.");
    const under = nav("2026-09-24", 100000, "Delta Kft.");
    assert.deepEqual(
      await paid([
        { doc: within, paid: 10314722, name: "Merkantil Bank Zrt." },
        { doc: above, paid: 105000, name: "Gamma Kft." },
        { doc: under, paid: 99000, name: "Delta Kft." },
      ]),
      [true, false, false],
    );
  });

  it("a constant supplier fee over two percent is paid from the third invoice; two are not enough, and another supplier is not covered", async () => {
    const mk = (name: string) => nav("2026-09-24", 6000, name);
    const three = [
      mk("Euroleasing Zrt."),
      mk("Euroleasing Zrt."),
      mk("Euroleasing Zrt."),
    ];
    assert.deepEqual(
      await paid(
        three.map((doc) => ({ doc, paid: 6540, name: "Euroleasing Zrt." })),
      ),
      [true, true, true],
    );
    const two = [mk("Euroleasing Zrt."), mk("Euroleasing Zrt.")];
    assert.deepEqual(
      await paid(
        two.map((doc) => ({ doc, paid: 6540, name: "Euroleasing Zrt." })),
      ),
      [false, false],
    );
    // the same 540 Ft on another supplier's invoice is not the Euroleasing fee (its own invoice is a different gross but the same gap: no third one)
    const mixed = [
      mk("Euroleasing Zrt."),
      mk("Euroleasing Zrt."),
      mk("Euroleasing Zrt."),
      mk("Más Kft."),
    ];
    assert.deepEqual(
      await paid(
        mixed.map((doc, i) => ({
          doc,
          paid: 6540,
          name: i < 3 ? "Euroleasing Zrt." : "Más Kft.",
        })),
      ),
      [true, true, true, false],
    );
  });

  it("the REAL Euroleasing invoices (149 412, 149 889, 149 713 Ft, each paid with +540 Ft) are paid: 0.36 percent, inside the two percent, no fee clause needed", async () => {
    const docs = [149412, 149889, 149713].map((gross) =>
      nav("2026-09-10", gross, "Euroleasing Zrt."),
    );
    assert.deepEqual(
      await paid(
        docs.map((doc, i) => ({
          doc,
          paid: [149952, 150429, 150253][i]!,
          name: "Euroleasing Zrt.",
        })),
      ),
      [true, true, true],
    );
  });

  it("the ceiling: a repeated, large overpayment is not a fee (over 2 000 Ft, or over 10 percent of the gross)", async () => {
    const big = [1, 2, 3].map(() => nav("2026-09-24", 100000, "Elírt Kft."));
    // three times the same +3 000 Ft (3 percent): above the 2 percent, and above the 2 000 Ft ceiling
    assert.deepEqual(
      await paid(big.map((doc) => ({ doc, paid: 103000, name: "Elírt Kft." }))),
      [false, false, false],
    );
    // three times the same +540 Ft on a 5 000 Ft invoice (10.8 percent): above the percent ceiling
    const small = [1, 2, 3].map(() => nav("2026-09-24", 5000, "Kicsi Kft."));
    assert.deepEqual(
      await paid(small.map((doc) => ({ doc, paid: 5540, name: "Kicsi Kft." }))),
      [false, false, false],
    );
  });

  it("the boundary: exactly two percent is paid, a hair above is not (pure function)", () => {
    const doc = nav("2026-09-24", 10000, "Alfa Kft.");
    const gap = (v: number) => ({ amount: D(v), currency: "HUF" });
    assert.equal(acceptedOverpayment(doc, gap(200), new Map()), true);
    assert.equal(acceptedOverpayment(doc, gap(201), new Map()), false);
    assert.equal(acceptedOverpayment(doc, gap(-50), new Map()), false);
    assert.equal(
      acceptedOverpayment(doc, { amount: D(100), currency: "EUR" }, new Map()),
      false,
    );
    assert.equal(constantSupplierFees([]).size, 0);
  });
});

/*
  RÉSZLETFIZETÉS (barracuda on #3387, task os-kezi-parositas-elteres). MI PIROSÍT: két részlet, ami együtt kiadja a számlát, nem
  „fizetett” (mert a kézi pár eltérése most terhelésenként látszik, és a fizetettség terhelésenként ÉS-elt volt); vagy két részlet,
  ami NEM adja ki, mégis „fizetett”; vagy az egyetlen, kevesebb terhelés (az 1 979-es Díjnet a 27 329-es számlára) „fizetett” marad.
*/
describe("MissingInvoicesService.documentPairings, payments in instalments", () => {
  it("two payments that add up pay the invoice; two that do not, or one short one, do not", async () => {
    const whole = nav("2026-09-21", 27329, "Fővárosi Csatornázási Művek Zrt.");
    const short = nav("2026-09-22", 27329, "Fővárosi Csatornázási Művek Zrt.");
    const single = nav("2026-09-23", 27329, "Fővárosi Csatornázási Művek Zrt.");
    const a = debit("2026-10-01", 13000, "Fővárosi Csatornázási Művek Zrt.");
    const b = debit("2026-10-02", 14329, "Fővárosi Csatornázási Művek Zrt.");
    const c = debit("2026-10-03", 13000, "Fővárosi Csatornázási Művek Zrt.");
    const e = debit("2026-10-04", 13000, "Fővárosi Csatornázási Művek Zrt.");
    const f = debit("2026-10-08", 1979, "SIMPLEP*dijnet", {
      bankAccountId: CARD.id,
    });
    const { missing } = service({
      debits: [a, b, c, e, f],
      documents: [whole, short, single],
      coverage: [`${MAIN.id}:2026-10`, `${CARD.id}:2026-10`],
      manual: new Map([
        [a.id, [whole.id]],
        [b.id, [whole.id]],
        [c.id, [short.id]],
        [e.id, [short.id]],
        [f.id, [single.id]],
      ]),
    });
    const pairings = await missing.documentPairings();
    assert.deepEqual(
      [whole, short, single].map((d) => [
        pairings.get(d.id)?.debits.length,
        pairings.get(d.id)?.paidInFull,
      ]),
      [
        [2, true],
        [2, false],
        [1, false],
      ],
    );
  });
});

/*
  A HIÁNYZÓ RÉSZ KIEGÉSZÍTÉSE VÉGIGMÉRVE (4c szabály, acrobot 70407; az 1 979 Ft-os Díjnet kézzel kötve, a 25 350 Ft-os átutalás nem
  kötött). MI PIROSÍT: ha a maradék terhelés nem köt, vagy a számla a két fizetéssel sem fizetett; ha a két fizetés kettős
  fizetésnek látszik; ha a rossz összegű (nem a maradék) terhelés is a számlához kötne.
*/
describe("MissingInvoicesService.documentPairings, the remainder of a partly paid invoice", () => {
  const SUPPLIER = "Fővárosi Csatornázási Művek Zrt.";
  const build = (rest: number) => {
    const invoice = nav("2026-09-21", 27329, SUPPLIER);
    const dijnet = debit("2026-10-08", 1979, "SIMPLEP*dijnet", {
      bankAccountId: CARD.id,
    });
    const transfer = debit("2026-09-07", rest, SUPPLIER);
    const { missing } = service({
      debits: [dijnet, transfer],
      documents: [invoice],
      coverage: [`${MAIN.id}:2026-09`, `${CARD.id}:2026-10`],
      manual: new Map([[dijnet.id, [invoice.id]]]),
    });
    return { missing, invoice, dijnet, transfer };
  };

  it("pays the invoice with the two payments, and neither is a double payment", async () => {
    const { missing, invoice, dijnet, transfer } = build(25350);
    const pairings = await missing.documentPairings();
    assert.deepEqual(
      [
        pairings.get(invoice.id)?.debits.length,
        pairings.get(invoice.id)?.paidInFull,
      ],
      [2, true],
    );
    const states = new Map(
      [
        ...(await missing.month("2026-09", { tab: "ALL" })).items,
        ...(await missing.month("2026-10", { tab: "ALL" })).items,
      ].map((i) => [i.id, i.state]),
    );
    assert.equal(states.get(transfer.id), "FOUND");
    assert.equal(states.get(dijnet.id), "FOUND");
  });

  it("does not pay the invoice when the other payment is not the remainder", async () => {
    const { missing, invoice } = build(25000);
    const pairings = await missing.documentPairings();
    assert.deepEqual(
      [
        pairings.get(invoice.id)?.debits.length,
        pairings.get(invoice.id)?.paidInFull,
      ],
      [1, false],
    );
  });
});

describe("MissingInvoicesService.documentPairings, a manually paired unreadable upload", () => {
  /**
   * 7ff26bc9: a Tesla 4042V0000011711 feltöltött másolatát kézzel párosították;
   * a fizetésnek a SZÁMLA SORÁHOZ is el kell jutnia, mert a kifizetett-jelölés
   * azt keresi (`bankMatchOf`, a sor forrás-dokumentuma). MI PIROSÍT: ha a
   * `compute` nem vonja össze a feltöltést a sorral.
   */
  it("reaches the invoice row, not only the upload", async () => {
    const row: CandidateDocument = {
      ...nav("2026-09-10", 4400, "Tesla Hungary Kft."),
      source: "SZAMLAZZ",
      number: "4042V0000011711",
    };
    const copy: CandidateDocument = {
      ...nav("2026-09-14", 0, ""),
      source: "UPLOAD",
      number: "tesla_invoice4f06695c-8ac5-4358-9265-54171c226486 2.pdf",
      gross: null,
      payee: "COMPANY",
      identities: ["sha:copy"],
    };
    const paid = debit("2026-09-14", 4400, "Tesla Inc", {
      bankAccountId: CARD.id,
    });
    const { missing } = service({
      debits: [paid],
      documents: [row, copy],
      coverage: [`${CARD.id}:2026-09`],
      manual: new Map([[paid.id, [copy.id]]]),
    });
    const pairings = await missing.documentPairings();
    assert.deepEqual(
      [
        pairings.get(row.id)?.debits.length,
        pairings.get(row.id) === pairings.get(copy.id),
      ],
      [1, true],
    );
  });

  /*
    A HAVI ISMÉTLŐDŐ SZÁMLA, A KÉT MENETTEL (acrobot 26871). Az augusztusi
    4 400 Ft-os sort a szabály az augusztusi terheléshez párosítja; ezt csak az
    első párosítás után tudjuk, és a második menet ennek alapján adja a
    szeptemberi feltöltést a szeptemberi sornak. MI PIROSÍT: ha a `compute`
    nem futtatja a második menetet, vagy nem az első menet párosításával.
  */
  it("the monthly recurring invoice: the upload reaches the latest row once the earlier one is paid", async () => {
    const august: CandidateDocument = {
      ...nav("2026-08-10", 4400, "Tesla Hungary Kft."),
      number: "4042V0000010763",
    };
    const row: CandidateDocument = {
      ...nav("2026-09-10", 4400, "Tesla Hungary Kft."),
      source: "SZAMLAZZ",
      number: "4042V0000011711",
    };
    const copy: CandidateDocument = {
      ...nav("2026-09-14", 0, ""),
      source: "UPLOAD",
      number: "tesla_invoice4f06695c-8ac5-4358-9265-54171c226486 2.pdf",
      gross: null,
      payee: "COMPANY",
      identities: ["sha:copy"],
    };
    const augustPaid = debit("2026-08-12", 4400, "Tesla Inc", {
      bankAccountId: CARD.id,
    });
    const paid = debit("2026-09-14", 4400, "Tesla Inc", {
      bankAccountId: CARD.id,
    });
    const { missing } = service({
      debits: [augustPaid, paid],
      documents: [august, row, copy],
      coverage: [`${CARD.id}:2026-08`, `${CARD.id}:2026-09`],
      manual: new Map([[paid.id, [copy.id]]]),
    });
    const pairings = await missing.documentPairings();
    assert.deepEqual(
      [
        pairings.get(august.id)?.debits.map((d) => d.bookingDate),
        pairings.get(row.id)?.debits.map((d) => d.bookingDate),
        pairings.get(row.id) === pairings.get(copy.id),
      ],
      [["2026-08-12"], ["2026-09-14"], true],
    );
  });
});

describe("MissingInvoicesService.months", () => {
  it("counts the tiles and the missing amount, and names the company from the one identity", async () => {
    const { missing } = service({
      debits: [
        debit("2026-08-03", 1000, "Szállító Kft."),
        debit("2026-08-04", 2500, "Senki Bt."),
        debit("2026-08-05", 800, "", {
          transactionType: "KÖLTSÉG ÉS JUTALÉK",
          counterpartyName: null,
        }),
      ],
      documents: [nav("2026-08-01", 1000, "Szállító Kft.")],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
    });
    const result = await missing.months();
    assert.deepEqual(result.company, {
      name: "Acropora Kft.",
      taxNumber: "23916229",
    });
    assert.deepEqual(result.months, [
      {
        month: "2026-08",
        debitCount: 2,
        found: 1,
        originalMissing: 0,
        notMatched: 0,
        noInvoice: 1,
        noInvoiceNeeded: 1,
        missingAmountHuf: "2500",
        status: "INCOMPLETE",
        missingStatementAccounts: [],
      },
    ]);
  });

  it("counts a known invoice without its original apart, as missing work but not as a missing amount", async () => {
    const { missing } = service({
      debits: [debit("2026-08-03", 1000, "Szállító Kft.")],
      documents: [
        { ...nav("2026-08-01", 1000, "Szállító Kft."), hasOriginal: false },
      ],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
    });
    const [month] = (await missing.months()).months;
    assert.deepEqual(
      [
        month?.found,
        month?.originalMissing,
        month?.status,
        month?.missingAmountHuf,
      ],
      [0, 1, "INCOMPLETE", "0"],
    );
    const detail = await missing.month("2026-08", {});
    assert.deepEqual(
      detail.items.map((i) => i.state),
      ["ORIGINAL_MISSING"],
    );
  });

  it("tells a missing statement, a partial one, and a month ready for the accountant", async () => {
    const { missing } = service({
      debits: [
        debit("2026-06-10", 1000, "Szállító Kft."),
        debit("2026-08-10", 1000, "Szállító Kft."),
      ],
      documents: [
        nav("2026-06-01", 1000, "Szállító Kft."),
        nav("2026-08-01", 1000, "Szállító Kft."),
      ],
      coverage: [
        `${MAIN.id}:2026-06`,
        `${CARD.id}:2026-06`,
        `${MAIN.id}:2026-08`,
      ],
    });
    const months = (await missing.months()).months;
    assert.deepEqual(
      months.map((m) => [m.month, m.status, m.missingStatementAccounts]),
      [
        ["2026-08", "STATEMENT_PARTIAL", ["Kártyás számla"]],
        ["2026-07", "STATEMENT_MISSING", ["Fő számla", "Kártyás számla"]],
        ["2026-06", "READY", []],
      ],
    );
  });
});

/*
  A JAVASOLT SZÁMLÁK KÖZÖTT VÁRÓ DOKUMENTUM A SORON (kártya 3e166786, J1): a szolgáltatás a párosítatlan terhelés részletébe és a havi lista
  sorába is beteszi, a párosítottéba nem. MI PIROSÍT: ha a szolgáltatás nem hívja a tárolót, vagy a párosított sorra is jelzést tesz.
*/
describe("MissingInvoicesService: a document waiting among the suggestions", () => {
  const waiting: PendingSuggestionDocument = {
    id: "pending-1",
    reviewState: "UNASSIGNED",
    fileName: "FA00009368.pdf",
    sender: "contact@aquarioom.com",
    receivedAt: new Date("2026-08-06T07:46:00Z"),
    createdAt: new Date("2026-08-06T08:00:00Z"),
    textReading: { gross: "2500", currency: "HUF" },
  };
  const setup = () =>
    service({
      debits: [
        debit("2026-08-03", 1000, "Szállító Kft."),
        debit("2026-08-04", 2500, "Senki Bt."),
      ],
      documents: [nav("2026-08-01", 1000, "Szállító Kft.")],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
      pending: [waiting],
    });

  it("the unmatched debit's detail lists it and the month row counts it; the matched one has neither", async () => {
    const { missing } = setup();
    const rows = (await missing.month("2026-08", { tab: "ALL" })).items;
    const unmatched = rows.find((row) => row.partner === "Senki Bt.")!;
    const matched = rows.find((row) => row.partner === "Szállító Kft.")!;
    assert.equal(unmatched.pendingSuggestionCount, 1);
    assert.equal(matched.pendingSuggestionCount, undefined);
    assert.deepEqual(
      (await missing.item(unmatched.id)).pendingSuggestions.map((p) => [
        p.documentId,
        p.match,
      ]),
      [["pending-1", "AMOUNT"]],
    );
    assert.deepEqual((await missing.item(matched.id)).pendingSuggestions, []);
  });
});

describe("MissingInvoicesService.month", () => {
  const setup = () =>
    service({
      debits: [
        debit("2026-08-03", 1000, "Szállító Kft."),
        debit("2026-08-04", 2500, "Senki Bt."),
        debit("2026-08-05", 3500, "Másik Bt."),
        debit("2026-08-06", 900, "Nagy Anna", {
          narrative: "08 havi munkabér",
        }),
      ],
      documents: [nav("2026-08-01", 1000, "Szállító Kft.")],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
    });

  it("shows the missing ones by default, and each tab its own", async () => {
    const { missing } = setup();
    const tab = async (t?: "FOUND" | "NO_INVOICE_NEEDED" | "ALL") =>
      (await missing.month("2026-08", { tab: t })).items.map((i) => i.partner);
    assert.deepEqual(await tab(), ["Senki Bt.", "Másik Bt."]);
    assert.deepEqual(await tab("FOUND"), ["Szállító Kft."]);
    assert.deepEqual(await tab("NO_INVOICE_NEEDED"), ["Nagy Anna"]);
    assert.equal((await tab("ALL")).length, 4);
  });

  // task os-hianyzo-kereses-ekezet: q=Bodis did not find „Bódis Nikolett” (2026-12-10). WHAT TURNS THIS RED: the search folds only one side, or not at all
  it("searches without regard to accents, both ways", async () => {
    const { missing } = setup();
    const partners = async (q: string) =>
      (await missing.month("2026-08", { tab: "ALL", q })).items.map(
        (i) => i.partner,
      );
    assert.deepEqual(await partners("masik"), ["Másik Bt."]);
    assert.deepEqual(await partners("SZALLITO"), ["Szállító Kft."]);
    assert.deepEqual(await partners("munkaber"), ["Nagy Anna"]);
    assert.deepEqual(await partners("Másik"), ["Másik Bt."]);
    assert.deepEqual(await partners("szállitó"), ["Szállító Kft."]);
  });

  it("searches partner, narrative and amount, and pages on the server", async () => {
    const { missing } = setup();
    assert.deepEqual(
      (await missing.month("2026-08", { q: "3500" })).items.map(
        (i) => i.partner,
      ),
      ["Másik Bt."],
    );
    const page = await missing.month("2026-08", {
      tab: "ALL",
      page: 2,
      pageSize: 3,
    });
    assert.deepEqual(
      [
        page.items.length,
        page.pagination.totalItems,
        page.pagination.totalPages,
      ],
      [1, 4, 2],
    );
  });
});

/*
  KÉTSZER FIZETETT SZÁMLA A HÓNAPBAN ÉS A DRAWERBEN (acrobot 25636). MI PIROSÍT:
  ha a két terhelés a Megvan-csempébe számítana; ha a hiányzó összegből
  kimaradna; ha a drawer nem nevezné meg a másik terhelést dátummal, összeggel.
*/
/*
  BIZTOSÍTÁS A DRAWERBEN (barracuda esetlistája, 2. csoport). MI PIROSÍT: ha egy
  biztosítási díjnál a „Mit kell tenni” a számla elkérését mondaná, holott
  díjértesítő kell; ha egy szállítónál is a díjértesítőt kérné.
*/
describe("an insurance premium without a document", () => {
  it("asks for the premium notice, while a supplier still gets the invoice request", async () => {
    const premium = debit("2026-09-25", 85688, "Genertel Biztosító Zrt.", {
      transactionType: "AZONNALI FIZETÉS",
      narrative: "10023943821",
    });
    const supplier = debit("2026-09-25", 12000, "Szállító Kft.");
    const { missing } = service({
      debits: [premium, supplier],
      coverage: [`${MAIN.id}:2026-09`, `${CARD.id}:2026-09`],
    });
    const insured = await missing.item(premium.id);
    const other = await missing.item(supplier.id);
    assert.deepEqual(
      [insured.state, insured.category, insured.action, other.action],
      ["NO_INVOICE", "INSURANCE", "PROVIDE_PREMIUM_NOTICE", "REQUEST_INVOICE"],
    );
  });
});

/**
 * A NÉV NÉLKÜLI JELÖLT (task os-hianyzo-szamlak-unpaid, 2026-11-11): egy kártyás fizetés kereskedő-neve nem a
 * számla kiállítójáé (XXXLUTZ LEHEL UTCA, MMXH Lakberendezési Kft.), a drawer jelölt-listája üres volt, és a
 * kézi párosítás nem volt kezdeményezhető. MI PIROSÍT: a pontos összegű, a fizetés ablakában álló számla nem
 * jelenik meg jelöltként; egy más összegű számla megjelenik; a név szerinti jelölt mellett is megjelenik az
 * összeg szerinti (zaj); az állapot vagy a név szerinti jelölt-lista (a hiánylista forrása) megváltozik.
 */
describe("a candidate that matches only by amount", () => {
  const COVERAGE = [`${MAIN.id}:2026-10`, `${CARD.id}:2026-10`];

  it("is offered to the drawer for a card payment whose merchant name is not the issuer's, and the state stays the same", async () => {
    const card = debit("2026-10-26", 24990, "XXXLUTZ LEHEL UTCA");
    const exactInvoice = nav("2026-10-22", 24990, "MMXH Lakberendezési Kft.");
    const otherAmount = nav("2026-10-22", 5590, "MMXH Lakberendezési Kft.");
    const { missing } = service({
      debits: [card],
      documents: [exactInvoice, otherAmount],
      coverage: COVERAGE,
    });
    const detail = await missing.item(card.id);
    assert.deepEqual(
      detail.candidates.map((c) => [c.documentId, c.amountOnly]),
      [[exactInvoice.id, true]],
    );
    // az állapot ettől nem lett Megvan: a javaslat nem párosít
    assert.notEqual(detail.state, "FOUND");
  });

  it("is not added when the partner name already finds candidates", async () => {
    const payment = debit("2026-10-26", 24990, "MMXH Lakberendezési Kft.");
    const named = nav("2026-10-22", 11000, "MMXH Lakberendezési Kft.");
    const strangerSameAmount = nav("2026-10-22", 24990, "Teljesen Más Kft.");
    const { missing } = service({
      debits: [payment],
      documents: [named, strangerSameAmount],
      coverage: COVERAGE,
    });
    const detail = await missing.item(payment.id);
    assert.deepEqual(
      detail.candidates.map((c) => [c.documentId, c.amountOnly]),
      [[named.id, undefined]],
    );
  });
});

/**
 * A JELÖLT-VIZSGÁLAT (task os-hianyzo-szamlak-unpaid, niceshops): egy tárolt számla nem jelent meg a drawerben, és nem látszott,
 * melyik feltétel bukik. MI PIROSÍT: a be nem töltött dokumentum "betöltve"-nek látszik (vagy fordítva); a pénznem-eltérés
 * nem látszik; a más terheléshez már párosított dokumentum nem látszik foglaltnak; a név- és az ablak-feltétel vakon igaz.
 */
describe("the candidate diagnosis", () => {
  const COVERAGE = [`${MAIN.id}:2026-11`, `${CARD.id}:2026-11`];

  it("says a document the matching never received is not loaded", async () => {
    const card = debit("2026-11-01", 338018, "niceshops GmbH");
    const { missing } = service({
      debits: [card],
      documents: [],
      coverage: COVERAGE,
    });
    const diagnosis = await missing.candidateDiagnosis(
      card.id,
      "no-such-document",
    );
    assert.deepEqual(diagnosis, {
      loaded: false,
      viaAlias: false,
      viaBillingRow: false,
      reason: "NO_SUCH_ID",
      loaderReason: null,
      document: null,
      checks: null,
    });
  });

  /*
    A NICESHOPS-ESET (2026-11-12): a csomagellenőrzés `unpaid` listájának id-ja a bejövő számla SORÁNAK azonosítója, nem a
    tárolt dokumentumé. MI PIROSÍT: ha egy sor-azonosítóra a vizsgálat továbbra is csak `loaded: false`-t mond (a hívó azt
    hiszi, a betöltés hibás); ha a feloldás a sor forrás-dokumentuma helyett a sor azonosítóját keresné; ha egy ismeretlen
    azonosító és egy betöltetlen dokumentum ugyanazt az okot kapná.
  */
  it("resolves a billing-row id to the row's source document and says so", async () => {
    const card = debit("2026-11-01", 338018, "niceshops GmbH");
    const invoice = nav("2026-11-05", 338018, "niceshops GmbH");
    const { missing } = service({
      debits: [card],
      documents: [invoice],
      coverage: COVERAGE,
      idKinds: new Map([
        ["row-1", { kind: "billingRow", sourceDocumentId: invoice.id }],
      ]),
    });
    const diagnosis = await missing.candidateDiagnosis(card.id, "row-1");
    assert.equal(diagnosis.loaded, true);
    assert.equal(diagnosis.viaBillingRow, true);
    assert.equal(diagnosis.viaAlias, false);
    assert.equal(diagnosis.reason, null);
    assert.equal(diagnosis.document?.documentId, invoice.id);
    assert.ok(diagnosis.checks);
  });

  it("names WHY nothing is loaded: row without a source document, a document that is not a candidate, an id of no kind", async () => {
    const card = debit("2026-11-01", 338018, "niceshops GmbH");
    const { missing } = service({
      debits: [card],
      documents: [],
      coverage: COVERAGE,
      idKinds: new Map([
        ["row-none", { kind: "billingRow", sourceDocumentId: null }],
        ["row-unloaded", { kind: "billingRow", sourceDocumentId: "doc-x" }],
        ["doc-unloaded", { kind: "document" }],
      ]),
    });
    const reasonOf = async (id: string) => {
      const d = await missing.candidateDiagnosis(card.id, id);
      assert.equal(d.loaded, false);
      return [d.reason, d.viaBillingRow];
    };
    assert.deepEqual(await reasonOf("row-none"), [
      "BILLING_ROW_WITHOUT_SOURCE_DOCUMENT",
      false,
    ]);
    assert.deepEqual(await reasonOf("row-unloaded"), [
      "DOCUMENT_NOT_LOADED",
      true,
    ]);
    assert.deepEqual(await reasonOf("doc-unloaded"), [
      "DOCUMENT_NOT_LOADED",
      false,
    ]);
    assert.deepEqual(await reasonOf("nothing"), ["NO_SUCH_ID", false]);
  });

  /*
    A DOCUMENT_NOT_LOADED PONTOS OKA (niceshops, 2026-11-12: egy tárolt, BALAZS_MAIL-ből jött számla nem jelölt, és a
    vizsgálat csak annyit mondott, hogy nincs betöltve). MI PIROSÍT: ha a betöltő kizárási kódja nem kerül a válaszba; ha a
    lekérdezés szűrője által eleve nem betöltött dokumentum (emberi döntésre vár) ok nélkül marad; ha egy átment dokumentum
    kitalált okot kap; ha az azonosítótlan sor is okot kap.
  */
  it("names the loader's reason for a stored document that is not a candidate, and the query's when the query never loaded it", async () => {
    const card = debit("2026-11-01", 338018, "niceshops GmbH");
    const { missing } = service({
      debits: [card],
      documents: [],
      coverage: COVERAGE,
      idKinds: new Map([
        ["doc-copy", { kind: "document" }],
        ["doc-waiting", { kind: "document" }],
        ["doc-passed", { kind: "document" }],
        ["row-1", { kind: "billingRow", sourceDocumentId: "doc-copy" }],
        ["row-none", { kind: "billingRow", sourceDocumentId: null }],
      ]),
      excluded: new Map([
        [
          "doc-copy",
          {
            code: "COLLECTED_COPY_OF_OTHER_PATH",
            detail: "another, non-collected document carries the same file",
          },
        ],
      ]),
      queryFields: new Map([
        [
          "doc-waiting",
          {
            reviewState: "UNASSIGNED",
            status: "READ",
            kind: "INVOICE",
            origin: "COLLECTED_MAIL",
          },
        ],
        [
          "doc-passed",
          {
            reviewState: null,
            status: "READ",
            kind: "INVOICE",
            origin: "COLLECTED_MAIL",
          },
        ],
      ]),
    });
    const loaderOf = async (id: string) =>
      (await missing.candidateDiagnosis(card.id, id)).loaderReason;
    assert.deepEqual(await loaderOf("doc-copy"), {
      code: "COLLECTED_COPY_OF_OTHER_PATH",
      detail: "another, non-collected document carries the same file",
    });
    // a számlasor azonosítóján át is ugyanaz az ok (a sor forrás-dokumentumára oldódik)
    assert.equal(
      (await loaderOf("row-1"))?.code,
      "COLLECTED_COPY_OF_OTHER_PATH",
    );
    assert.deepEqual(await loaderOf("doc-waiting"), {
      code: "AWAITING_REVIEW",
      detail: "reviewState=UNASSIGNED",
    });
    // átment a szűrőkön: nincs kitalált ok
    assert.equal(await loaderOf("doc-passed"), null);
    // forrás-dokumentum nélküli sor és ismeretlen azonosító: nincs betöltő-ok
    assert.equal(await loaderOf("row-none"), null);
    assert.equal(await loaderOf("nothing"), null);
  });

  it("gives each member of the merged candidate with its origin and content hash (which member brought the shared sha)", async () => {
    const card = debit("2026-11-01", 5000, "Szállító Kft.");
    const invoice = {
      ...nav("2026-11-01", 5000, "Szállító Kft."),
      aliasIds: ["up-1", "feed-1"],
      originalId: "up-1",
    };
    const { missing } = service({
      debits: [card],
      documents: [invoice],
      coverage: COVERAGE,
      hashes: [
        { id: "up-1", origin: "UPLOAD", sha256: "aa" },
        { id: "feed-1", origin: "SZAMLAZZ_FEED", sha256: "bb" },
        { id: "unrelated", origin: "UPLOAD", sha256: "cc" },
      ],
    });
    const d = await missing.candidateDiagnosis(card.id, invoice.id);
    assert.deepEqual(d.document?.members, [
      { id: "feed-1", origin: "SZAMLAZZ_FEED", sha256: "bb" },
      { id: "up-1", origin: "UPLOAD", sha256: "aa" },
    ]);
  });

  it("shows the document's identities and merged ids (what a double-paid flag stands on)", async () => {
    const card = debit("2026-11-01", 5000, "Szállító Kft.");
    const invoice = {
      ...nav("2026-11-01", 5000, "Szállító Kft."),
      identities: ["sha:b", "inv:x|1"],
      aliasIds: ["up-2", "up-1"],
    };
    const { missing } = service({
      debits: [card],
      documents: [invoice],
      coverage: COVERAGE,
    });
    const d = await missing.candidateDiagnosis(card.id, invoice.id);
    assert.deepEqual(d.document?.identities, ["inv:x|1", "sha:b"]);
    assert.deepEqual(d.document?.aliasIds, ["up-1", "up-2"]);
  });

  it("a normal document id is unchanged: loaded, not via a row, no reason", async () => {
    const card = debit("2026-11-01", 5000, "Szállító Kft.");
    const invoice = nav("2026-11-01", 5000, "Szállító Kft.");
    const { missing } = service({
      debits: [card],
      documents: [invoice],
      coverage: COVERAGE,
    });
    const d = await missing.candidateDiagnosis(card.id, invoice.id);
    assert.deepEqual(
      [d.loaded, d.viaBillingRow, d.viaAlias, d.reason],
      [true, false, false, null],
    );
  });

  it("names the failing condition: the right name and window but a currency that cannot be compared", async () => {
    const card = debit("2026-11-01", 338018, "niceshops GmbH");
    const invoice = {
      ...nav("2026-11-05", 338018, "niceshops GmbH,"),
      currency: "EUR",
    };
    const { missing } = service({
      debits: [card],
      documents: [invoice],
      coverage: COVERAGE,
    });
    const diagnosis = await missing.candidateDiagnosis(card.id, invoice.id);
    assert.equal(diagnosis.loaded, true);
    assert.deepEqual(diagnosis.checks, {
      inWindow: true,
      nameMatches: true,
      currencyComparable: false,
      amountExact: false,
      grossKnown: true,
      isInvoice: true,
      pairedWith: [],
    });
  });

  it("shows a document that another debit already took, and a name that differs", async () => {
    const first = debit("2026-11-01", 5000, "Szállító Kft.");
    const second = debit("2026-11-02", 5000, "Másik Bt.");
    const invoice = nav("2026-11-01", 5000, "Szállító Kft.");
    const { missing } = service({
      debits: [first, second],
      documents: [invoice],
      coverage: COVERAGE,
    });
    const diagnosis = await missing.candidateDiagnosis(second.id, invoice.id);
    assert.deepEqual(
      [diagnosis.checks?.nameMatches, diagnosis.checks?.pairedWith],
      [false, [first.id]],
    );
  });

  it("is a 404 for an unknown debit", async () => {
    const { missing } = service({
      debits: [],
      documents: [],
      coverage: COVERAGE,
    });
    await assert.rejects(
      () => missing.candidateDiagnosis("nope", "x"),
      /nem található/,
    );
  });
});

describe("a double-paid invoice", () => {
  it("is counted as missing an invoice, and the drawer names the other debit", async () => {
    const sopro = (id: string): CandidateDocument => ({
      ...nav("2026-09-20", 172006, "Sopro Hungária Kft."),
      id,
      source: "UPLOAD",
      // ugyanaz a PDF kétszer: ugyanaz a számla, tehát ugyanaz a szám
      number: "KB-2855/2026",
      identities: ["sha:same-pdf"],
    });
    const first = debit("2026-09-28", 172006, "Sopro Hungária Kft.");
    const second = debit("2026-09-29", 172006, "Sopro Hungária Kft.");
    const { missing } = service({
      debits: [first, second],
      documents: [sopro("up-1"), sopro("up-2")],
      coverage: [`${MAIN.id}:2026-09`, `${CARD.id}:2026-09`],
    });
    const month = (await missing.months()).months.find(
      (m) => m.month === "2026-09",
    )!;
    assert.deepEqual(
      [month.found, month.noInvoice, month.missingAmountHuf],
      [0, 2, "344012"],
    );
    const detail = await missing.item(first.id);
    assert.deepEqual(
      [detail.state, detail.action, detail.doublePaidWith],
      [
        "DOUBLE_PAID",
        "CHECK_DOUBLE_PAYMENT",
        [
          {
            id: second.id,
            bookingDate: "2026-09-29",
            amount: "172006",
            currency: "HUF",
          },
        ],
      ],
    );
  });
});

describe("the payee check of mailbox invoices", () => {
  it("reads an unchecked document once and stores the answer", async () => {
    const mailbox: CandidateDocument = {
      ...nav("2026-08-01", 1000, "Szállító Kft."),
      source: "MAILBOX",
      payee: "UNKNOWN",
    };
    const { missing, stored } = service({
      debits: [debit("2026-08-03", 1000, "Szállító Kft.")],
      documents: [mailbox],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
      mailbox: [
        {
          id: mailbox.id,
          fileName: "szamla.xml",
          content: Buffer.from("<Vevo><Adoszam>23916229-2-13</Adoszam></Vevo>"),
        },
      ],
    });
    const result = await missing.month("2026-08", { tab: "FOUND" });
    assert.deepEqual(stored, [[mailbox.id, "COMPANY"]]);
    assert.equal(result.items[0]?.state, "FOUND");
  });

  // MI PIROSÍT: ha egy NEM postafiókos (feltöltött, gyűjtött) dokumentum
  // visszaállított (NULL) vevője sosem számolódna újra (acrobot 25640: a
  // migráció a régi NOT_COMPANY sorokat NULL-ra teszi, köztük feltöltötteket).
  it("an upload whose payee was reset is read again too, by our name this time", async () => {
    const upload: CandidateDocument = {
      ...nav("2026-08-01", 1000, "Magic Patterns Inc."),
      source: "UPLOAD",
      payee: "UNKNOWN",
    };
    const { missing, stored } = service({
      debits: [debit("2026-08-03", 1000, "Magic Patterns Inc.")],
      documents: [upload],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
      mailbox: [
        {
          id: upload.id,
          fileName: "invoice.txt",
          content: Buffer.from("Bill to Acropora Kft. Budapest 1106 Hungary"),
        },
      ],
    });
    await missing.month("2026-08", { tab: "ALL" });
    assert.deepEqual(stored, [[upload.id, "COMPANY"]]);
  });
});

/**
 * A VEVŐNEK VISSZAUTALT ÖSSZEG A HIÁNYLISTÁN (kártya a116ec70, Balázs 2026-11-05). MI PIROSÍT: ha a szolgáltatás nem tölti be a
 * saját kimenő számlákat a besoroláshoz (a cégnek visszautalt összeg „Kérd el a számlát a partnertől” marad); ha a
 * sztornó nélküli hivatkozás is „Nem kell számla” lenne.
 */
describe("MissingInvoicesService refund of one of our own invoices", () => {
  const ZOO = "Fővárosi Állat- és Növénykert";
  const own = (
    documentNumber: string,
    kindCode: string,
    gross: number,
    issueDate: string,
  ) => ({
    documentNumber,
    kindCode,
    customerName: ZOO,
    grossAmount: D(gross),
    currency: "HUF",
    issueDate: new Date(`${issueDate}T00:00:00Z`),
  });
  const run = async (withStorno: boolean) => {
    const refund = debit("2026-11-04", 11287062, ZOO, {
      narrative: "E-CRPR-2026-1 utalas vissza",
    });
    const { missing } = service({
      debits: [refund],
      ownDocuments: [
        own("E-CRPR-2026-1", "SZ", 11287062, "2026-10-20"),
        ...(withStorno
          ? [own("E-CRPR-2026-14", "SS", -11287062, "2026-11-05")]
          : []),
      ],
      coverage: [`${MAIN.id}:2026-11`, `${CARD.id}:2026-11`],
    });
    const tab = async (t: "MISSING" | "NO_INVOICE_NEEDED") =>
      (await missing.month("2026-11", { tab: t })).items.map((i) => i.state);
    return {
      missing: await tab("MISSING"),
      notNeeded: await tab("NO_INVOICE_NEEDED"),
    };
  };

  it("is Nem kell számla when a storno of the same customer and amount exists", async () => {
    const result = await run(true);
    assert.deepEqual(result.notNeeded, ["NO_INVOICE_NEEDED"]);
    assert.deepEqual(result.missing, []);
  });

  it("stays missing when only the invoice is named and there is no storno", async () => {
    const result = await run(false);
    assert.deepEqual(result.notNeeded, []);
    assert.equal(result.missing.length, 1);
  });
});

/*
  GYŰJTŐSZÁMLÁRA VÁR A HÓNAP LAPJÁN (Balázs, 2026-11-15, acrobot 53030). MI PIROSÍT: a várakozó tétel a
  Hiányzik fülre kerül; a hónap kész, pedig vár valami; a csempe vagy a partnerenkénti sor nem a várakozó
  tételeket számolja, vagy rossz összeget ad.
*/
describe("MissingInvoicesService: the month says what waits for a summary invoice", () => {
  const card = (date: string, amount: number) =>
    debit(date, amount, "SIMPLEP*PARKL.NET", {
      bankAccountId: CARD.id,
      narrative: `${date.replace(/-/g, ".")} 0194683438 SIMPLEP*PARKL .NET`,
      transactionType: "KÁRTYATRANZAKCIÓ",
    });

  it("counts the waiting card payments by partner, keeps them off the missing tab, and the month is not ready", async () => {
    const { missing } = service({
      debits: [
        card("2026-09-05", 400),
        card("2026-09-17", 800),
        card("2026-11-03", 382),
        card("2026-11-13", 373),
      ],
      documents: [nav("2026-10-01", 1200, "Parkl Digital Technologies Kft.")],
      coverage: ["2026-09", "2026-10", "2026-11"].flatMap((m) => [
        `${MAIN.id}:${m}`,
        `${CARD.id}:${m}`,
      ]),
    });
    const detail = await missing.month("2026-11", { tab: "ALL" });
    assert.equal(detail.tiles.awaitingCollector, 2);
    assert.deepEqual(detail.awaitingCollector, [
      { partner: "SIMPLEP*PARKL.NET", count: 2, amountHuf: "755" },
    ]);
    assert.equal(detail.status, "INCOMPLETE");
    assert.deepEqual(
      (await missing.month("2026-11", { tab: "MISSING" })).items,
      [],
    );
    // the September month: paired, nothing waits
    const september = await missing.month("2026-09", {});
    assert.equal(september.tiles.awaitingCollector, 0);
    assert.deepEqual(september.awaitingCollector, []);
  });
});

/*
  A LEJÁRÓ SZÁMLÁK BANKI BEMENETE (acrobot 58915). MI PIROSÍT: ha a bemenet más párosítást ad, mint a `documentPairings`; ha a kártyás terhelés nem kártyás jelet kap, vagy az átutalás kap; ha a bank
  díj-levonásai közé a bank-díj besorolásúnál más terhelés kerül (egy átutalás, egy kártyás vásárlás), vagy a díj-levonás kimarad; ha a díj összege vagy napja torzul.
*/
describe("MissingInvoicesService.dueInvoicesBankData", () => {
  it("gives the same pairings as documentPairings, a card flag per debit, and ONLY the bank-fee debits as deductions", async () => {
    const exact = nav("2026-08-01", 1000, "Alfa Kft.");
    const card = {
      ...nav("2026-08-12", -85000, "Tesla Hungary Kft."),
      source: "SZAMLAZZ" as const,
    };
    const { missing } = service({
      debits: [
        debit("2026-08-03", 1000, "Alfa Kft."),
        debit("2026-08-11", 85000, "Tesla Inc", {
          bankAccountId: CARD.id,
          transactionType: "KÁRTYÁS VÁSÁRLÁS",
          narrative: "2026.08.10 7413124583 Tesla Inc -APPLE",
        }),
        // a bank saját díja: nincs partner, a típus díj
        debit("2026-08-05", 9525, "", {
          transactionType: "SZÁMLAVEZETÉSI DÍJ",
        }),
      ],
      documents: [exact, card],
      coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
    });
    const data = await missing.dueInvoicesBankData();
    const direct = await missing.documentPairings();
    assert.deepEqual(
      [...data.pairings.keys()].sort(),
      [...direct.keys()].sort(),
    );
    assert.deepEqual(
      data.pairings.get(exact.id)?.debits.map((d) => d.card),
      [false],
    );
    assert.deepEqual(
      data.pairings.get(card.id)?.debits.map((d) => d.card),
      [true],
    );
    assert.deepEqual(data.bankFeeDebits, [
      { bookingDate: "2026-08-05", amount: "9525", currency: "HUF" },
    ]);
  });
});

describe("the supplier fill's pairs are read without the payee write", () => {
  // MI PIROSÍT (acrobot 70877): ha a szállítói kitöltés párjai az íráshoz vezető számításból jönnének (egy olvasó GET nem érheti el), ha az ÍRÁS NÉLKÜLI számítás mégis tárolna vevő-ítéletet, vagy ha a
  // vezérlő (pozitív kontroll) nem tárolna a hónap lapján, mert akkor a „nem tárolt” állítás üres világot mérne.
  const unchecked = () => ({
    ...nav("2026-08-01", 1000, "Szállító Kft."),
    source: "MAILBOX" as const,
    payee: "UNKNOWN" as const,
  });
  const input = (mailbox: CandidateDocument) => ({
    debits: [debit("2026-08-03", 1000, "Szállító Kft.")],
    documents: [mailbox],
    coverage: [`${MAIN.id}:2026-08`, `${CARD.id}:2026-08`],
    mailbox: [
      {
        id: mailbox.id,
        fileName: "szamla.xml",
        content: Buffer.from("<Vevo><Adoszam>23916229-2-13</Adoszam></Vevo>"),
      },
    ],
  });

  it("the pairs do not store the payee verdict of an unchecked mailbox document", async () => {
    const mailbox = unchecked();
    const { missing, stored } = service(input(mailbox));
    await missing.pairedSupplierDebits();
    assert.deepEqual(stored, []);
  });

  it("control: the same input through the month's list does store it", async () => {
    const mailbox = unchecked();
    const { missing, stored } = service(input(mailbox));
    await missing.month("2026-08", { tab: "FOUND" });
    assert.deepEqual(stored, [[mailbox.id, "COMPANY"]]);
  });
});

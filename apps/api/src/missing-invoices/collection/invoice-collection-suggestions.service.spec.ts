import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
  InvoiceCollectionSuggestionsRepository,
  SuggestionRow,
} from "./invoice-collection-suggestions.repository.js";
import {
  InvoiceCollectionSuggestionsService,
  UNASSIGNED_STALE_AFTER_DAYS,
  toSuggestion,
} from "./invoice-collection-suggestions.service.js";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function row(
  id: string,
  reviewState: string,
  ageDays: number,
  overrides: Partial<SuggestionRow> = {},
): SuggestionRow {
  return {
    id,
    sha256: `sha-${id}`,
    reviewState,
    fileName: `${id}.pdf`,
    sender: "invoice@szallito.example",
    subject: "Invoice",
    receivedAt: null,
    suggestionConfidence: null,
    suggestionDecisionRunId: null,
    textReading: {
      // egy sor egy számlaszám: a próba-sorok számlaszáma soronként más, különben másolatnak számítanának
      invoiceNumber: `RE-${id}`,
      gross: "1063.00",
      currency: "EUR",
    },
    createdAt: new Date(NOW.getTime() - ageDays * DAY),
    ruleRefusal: null,
    ruleRefusalLabel: null,
    ...overrides,
  } as SuggestionRow;
}

/**
 * A DÖNTÉS NÉLKÜL MARADT FÁJL FIGYELMEZTETÉSE (acrobot 35565): 60 nap után jelez,
 * automatikusan NEM töröl. MI PIROSÍT: ha a határ nem 60 nap, vagy a pont a
 * határon már régi (a határ fölött kell lennie); ha a Jev javaslata is régi lenne;
 * ha az állapot rossz; ha a darabszám nem a régi, döntés nélküli fájlokat számolja.
 */
describe("toSuggestion state and staleness", () => {
  it("warns only about an UNASSIGNED file older than the limit, and not at the limit itself", () => {
    assert.equal(UNASSIGNED_STALE_AFTER_DAYS, 60);
    assert.equal(toSuggestion(row("a", "UNASSIGNED", 59), NOW).stale, false);
    assert.equal(toSuggestion(row("b", "UNASSIGNED", 60), NOW).stale, false);
    assert.equal(toSuggestion(row("c", "UNASSIGNED", 60.01), NOW).stale, true);
    assert.equal(toSuggestion(row("d", "UNASSIGNED", 200), NOW).stale, true);
  });

  it("counts the age from the day the file arrived, the storing day only when that is missing (task os-javaslat-elavult-beerkezes)", () => {
    // a re-read stored an old file again yesterday: it arrived 90 days ago, so it is stale
    assert.equal(
      toSuggestion(
        row("f", "UNASSIGNED", 1, {
          receivedAt: new Date(NOW.getTime() - 90 * DAY),
        }),
        NOW,
      ).stale,
      true,
    );
    // stored long ago, but it arrived 30 days ago: not stale
    assert.equal(
      toSuggestion(
        row("g", "UNASSIGNED", 200, {
          receivedAt: new Date(NOW.getTime() - 30 * DAY),
        }),
        NOW,
      ).stale,
      false,
    );
  });

  it("never calls a Jev suggestion stale, however old", () => {
    const suggestion = toSuggestion(
      row("e", "SUGGESTED", 200, { suggestionConfidence: "0.9" as never }),
      NOW,
    );
    assert.equal(suggestion.stale, false);
    assert.equal(suggestion.state, "SUGGESTED");
    assert.equal(suggestion.confidence, 0.9);
  });

  it("maps the state and leaves an unassigned file without a confidence", () => {
    const unassigned = toSuggestion(row("f", "UNASSIGNED", 1), NOW);
    assert.equal(unassigned.state, "UNASSIGNED");
    assert.equal(unassigned.confidence, null);
    assert.equal(unassigned.invoiceNumber, "RE-f");
  });

  // kártya e09190c8: a lap a szabály okát és nevét kapja; ahol egy szabály sem illeszkedett, null
  it("passes on why a matching supplier rule left it to a person, with the rule's name", () => {
    assert.deepEqual(
      [
        toSuggestion(
          row("g", "UNASSIGNED", 1, {
            ruleRefusal: "OUTLIER",
            ruleRefusalLabel: "Szállító Kft.",
          }),
          NOW,
        ).ruleRefusal,
        toSuggestion(
          row("h", "UNASSIGNED", 1, { ruleRefusal: "NEW_CURRENCY" }),
          NOW,
        ).ruleRefusal,
        toSuggestion(row("i", "UNASSIGNED", 1), NOW).ruleRefusal,
      ],
      [
        { reason: "OUTLIER", ruleLabel: "Szállító Kft." },
        { reason: "NEW_CURRENCY", ruleLabel: null },
        null,
      ],
    );
  });
});

/*
  A BANKI ADAT ELŐTT ÉRKEZETT JAVASLATOK EGY GOMBRA (task os-javaslat-tomeges-elvetes, acrobot 70057). MI PIROSÍT: ha a banki adat első hónapja
  nem az első terhelés hónapjának első napja; ha a Jev javaslata, a később érkezett vagy egy másolat külön sorként is számít; ha a beérkezés
  hiányában nem a tárolás napja dönt; ha a dátum későbbi lehet a banki adatnál, vagy banki adat nélkül is elvet; ha az elvetés nem a meglévő
  soronkénti úton megy a másolatokkal; ha a közben eldöntött sor elvetettnek számít, vagy az összesítő naplósor a kimaradtat is felsorolja.
*/
describe("InvoiceCollectionSuggestionsService: the suggestions before the bank data", () => {
  const USER = { id: "user-1" } as never;
  const day = (iso: string) => new Date(`${iso}T10:00:00.000Z`);
  const rows = () => [
    row("aug", "UNASSIGNED", 1, { receivedAt: day("2026-08-20") }),
    // the same invoice number as "aug": a copy, one row with it
    row("aug-copy", "UNASSIGNED", 1, {
      receivedAt: day("2026-08-21"),
      textReading: {
        invoiceNumber: "RE-aug",
        gross: "1063.00",
        currency: "EUR",
      },
    }),
    // no arrival day: the storing day decides
    row("stored-july", "UNASSIGNED", 1, {
      createdAt: day("2026-07-01"),
    }),
    row("sept", "UNASSIGNED", 1, { receivedAt: day("2026-09-02") }),
    row("jev-june", "SUGGESTED", 1, { receivedAt: day("2026-06-01") }),
  ];
  const setup = (firstDebit: Date | null, decided: string[] = []) => {
    const rejected: { id: string; copyIds: readonly string[] }[] = [];
    const audits: { before: string; ids: readonly string[] }[] = [];
    const repository = {
      list: async () => rows(),
      firstDebitDate: async () => firstDebit,
      reject: async (id: string, _user: string, copyIds: readonly string[]) => {
        if (decided.includes(id)) return false;
        rejected.push({ id, copyIds });
        return true;
      },
      recordRejectedBefore: async (
        _user: string,
        before: string,
        ids: readonly string[],
      ) => {
        audits.push({ before, ids });
      },
    } as unknown as InvoiceCollectionSuggestionsRepository;
    return {
      service: new InvoiceCollectionSuggestionsService(repository),
      rejected,
      audits,
    };
  };

  it("counts the unassigned files that arrived before the first debit's month, a copy not apart, a Jev suggestion not at all", async () => {
    const { service, rejected } = setup(day("2026-09-03"));
    assert.deepEqual(await service.beforeBankData(), {
      before: "2026-09-01",
      count: 2,
    });
    assert.deepEqual(rejected, []);
    assert.deepEqual(await setup(null).service.beforeBankData(), {
      before: null,
      count: 0,
    });
  });

  it("rejects them one by one on the existing path, with their copies, and writes one summary audit row of the rejected ones", async () => {
    const { service, rejected, audits } = setup(day("2026-09-03"), [
      "stored-july",
    ]);
    assert.deepEqual(await service.rejectBefore("2026-09-01", USER), {
      rejected: 1,
      skipped: 1,
    });
    // one row for the invoice and its copy (which one is the main is the list's choice), the copy rejected with it
    assert.equal(rejected.length, 1);
    assert.deepEqual([rejected[0]!.id, ...rejected[0]!.copyIds].sort(), [
      "aug",
      "aug-copy",
    ]);
    assert.deepEqual(audits, [
      { before: "2026-09-01", ids: [rejected[0]!.id] },
    ]);
  });

  it("refuses a day after the bank data's first month, and any day without bank data; nothing is rejected", async () => {
    const later = setup(day("2026-09-03"));
    await assert.rejects(
      later.service.rejectBefore("2026-09-02", USER),
      /nem lehet későbbi, mint a banki adat első hónapja \(2026-09-01\)/,
    );
    const none = setup(null);
    await assert.rejects(
      none.service.rejectBefore("2026-01-01", USER),
      /Nincs banki adat/,
    );
    assert.deepEqual([...later.rejected, ...none.rejected], []);
    assert.deepEqual([...later.audits, ...none.audits], []);
  });

  it("an earlier day takes only the files before it", async () => {
    const { service, rejected } = setup(day("2026-09-03"));
    assert.deepEqual(await service.rejectBefore("2026-08-01", USER), {
      rejected: 1,
      skipped: 0,
    });
    assert.deepEqual(
      rejected.map((r) => r.id),
      ["stored-july"],
    );
  });
});

/*
  A HATÁR BUDAPESTI NAP, ÉS A DÖNTÉS A LAP MÁSOLAT-KÖRÉT VISZI (task os-javaslat-hatar-es-masolatkor, barracuda 70092). MI PIROSÍT: ha a hónap
  első napján Budapest szerint éjfél után érkezett fájl a határ előttinek számít (UTC szerint még az előző nap), vagy az előző nap késő estéje
  nem; ha a tételenkénti elvetés vagy elfogadás a bájtra azonos, szám nélküli másolatot nem viszi (a lista egy sornak mutatja).
*/
describe("InvoiceCollectionSuggestionsService: the Budapest day and the list's copies", () => {
  const USER = { id: "user-1" } as never;
  it("a file that arrived after midnight in Budapest on the bank data's first day is not before it; one the evening before is", async () => {
    const rejected: string[] = [];
    const repository = {
      list: async () => [
        // 2026-09-01 00:30 in Budapest (CEST), still 08-31 in UTC
        row("after-midnight", "UNASSIGNED", 1, {
          receivedAt: new Date("2026-08-31T22:30:00.000Z"),
        }),
        // 2026-08-31 23:30 in Budapest
        row("evening-before", "UNASSIGNED", 1, {
          receivedAt: new Date("2026-08-31T21:30:00.000Z"),
        }),
      ],
      firstDebitDate: async () => new Date("2026-09-03T00:00:00.000Z"),
      reject: async (id: string) => {
        rejected.push(id);
        return true;
      },
      recordRejectedBefore: async () => {},
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const service = new InvoiceCollectionSuggestionsService(repository);
    assert.deepEqual(await service.beforeBankData(), {
      before: "2026-09-01",
      count: 1,
    });
    await service.rejectBefore("2026-09-01", USER);
    assert.deepEqual(rejected, ["evening-before"]);
  });

  it("a single reject and accept take the copy the list shows: the same bytes, no number read", async () => {
    const sameBytes = { sha256: "sha-same", textReading: {} } as never;
    const calls: [string, string, readonly string[]][] = [];
    const repository = {
      list: async () => [
        row("main", "UNASSIGNED", 2, sameBytes),
        row("copy", "UNASSIGNED", 3, sameBytes),
      ],
      receiptsOf: async () => [],
      notInvoiceCount: async () => 0,
      reject: async (id: string, _user: string, copyIds: readonly string[]) => {
        calls.push(["reject", id, copyIds]);
        return true;
      },
      accept: async (id: string, _user: string, copyIds: readonly string[]) => {
        calls.push(["accept", id, copyIds]);
        return true;
      },
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const service = new InvoiceCollectionSuggestionsService(repository);
    const listed = await service.list(NOW);
    assert.equal(listed.items.length, 1);
    const main = listed.items[0]!.documentId;
    const copy = main === "main" ? "copy" : "main";
    await service.reject(main, USER);
    await service.accept(main, USER);
    assert.deepEqual(calls, [
      ["reject", main, [copy]],
      ["accept", main, [copy]],
    ]);
  });
});

describe("InvoiceCollectionSuggestionsService.list", () => {
  it("returns the limit and the count of the stale unassigned files, and deletes nothing", async () => {
    const calls: string[] = [];
    const repository = {
      receiptsOf: async () => [],
      notInvoiceCount: async () => 0,
      list: async () => {
        calls.push("list");
        return [
          row("old-1", "UNASSIGNED", 90),
          row("old-2", "UNASSIGNED", 61),
          row("new-1", "UNASSIGNED", 5),
          row("jev-old", "SUGGESTED", 400),
        ];
      },
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const result = await new InvoiceCollectionSuggestionsService(
      repository,
    ).list(NOW);
    assert.equal(result.staleAfterDays, 60);
    assert.equal(result.staleCount, 2);
    assert.equal(result.items.length, 4);
    assert.deepEqual(
      result.items.filter((item) => item.stale).map((item) => item.documentId),
      ["old-1", "old-2"],
    );
    assert.deepEqual(calls, ["list"]);
  });

  it("is zero when nothing waits long", async () => {
    const repository = {
      receiptsOf: async () => [],
      notInvoiceCount: async () => 0,
      list: async () => [row("n", "UNASSIGNED", 1)],
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const result = await new InvoiceCollectionSuggestionsService(
      repository,
    ).list(NOW);
    assert.equal(result.staleCount, 0);
  });

  // nautilus 58009: the page shows the supplier-rule surface only when the server says the rules run
  it("tells the page whether the supplier rules run, and whether an amountless PDF is accepted", async () => {
    const repository = {
      receiptsOf: async () => [],
      notInvoiceCount: async () => 0,
      list: async () => [],
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const list = (environment: NodeJS.ProcessEnv) =>
      new InvoiceCollectionSuggestionsService(repository, environment)
        .list(NOW)
        .then((r) => r.supplierRules);
    assert.deepEqual(await list({}), {
      live: false,
      amountlessAccepted: false,
    });
    assert.deepEqual(await list({ INVOICE_SUPPLIER_RULES: "live" }), {
      live: true,
      amountlessAccepted: false,
    });
    assert.deepEqual(
      await list({
        INVOICE_SUPPLIER_RULES: "live",
        INVOICE_SUPPLIER_RULES_AMOUNTLESS: "accept",
      }),
      { live: true, amountlessAccepted: true },
    );
  });
});

/*
  A LISTA SORAI (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures): egy számlaszám egy sor, a nyugta a számlájánál, elöl a terhelés-párral rendelkező.
  MI PIROSÍT: a másolat külön sorként a listán; a nyugta külön sorként; a pár hiánya miatt a sor a lista elején; a terhelés-pár, ami csak az összegre vagy csak a
  szállítóra illeszkedik; az elfogadás vagy elvetés, ami nem viszi a másolatokat.
*/
describe("InvoiceCollectionSuggestionsService.list rows", () => {
  const debit = {
    itemId: "debit-1",
    month: "2026-11",
    bookingDate: "2026-11-27",
    partner: "Aquarioom",
    amount: "379312",
    currency: "HUF",
    original: { amount: "1010.96", currency: "EUR" },
  };
  const received = (iso: string) => new Date(iso);
  const repo = (rows: SuggestionRow[], receipts: unknown[] = []) =>
    ({
      list: async () => rows,
      receiptsOf: async () => receipts,
      notInvoiceCount: async () => 38,
    }) as unknown as InvoiceCollectionSuggestionsRepository;

  it("collapses the copies of one invoice number into one row and tells how many", async () => {
    const rows = [
      row("a", "UNASSIGNED", 1, {
        fileName: "invoice-MR57993.pdf",
        sender: "info@modernreef.eu",
        receivedAt: received("2026-11-12T00:00:00Z"),
        textReading: {
          invoiceNumber: "MR57993",
          gross: "2450.19",
          currency: "EUR",
        },
      }),
      row("b", "UNASSIGNED", 1, {
        fileName: "invoice-MR57993(1).pdf",
        sender: "cargo@modernreef.eu",
        receivedAt: received("2026-11-14T00:00:00Z"),
        textReading: {
          invoiceNumber: "MR57993",
          gross: "2450.19",
          currency: "EUR",
        },
      }),
      row("c", "UNASSIGNED", 1, {
        fileName: "other.pdf",
        sender: "x@other.example",
      }),
    ];
    const result = await new InvoiceCollectionSuggestionsService(
      repo(rows),
    ).list(NOW);
    assert.deepEqual(result.items.map((i) => i.documentId).sort(), ["a", "c"]);
    assert.deepEqual(
      result.items
        .find((i) => i.documentId === "a")
        ?.copies.map((c) => c.documentId),
      ["b"],
    );
    assert.equal(result.notInvoiceCount, 38);
  });

  it("keeps two invoices that share a number but not an amount as two rows (barracuda, #3133)", async () => {
    const rows = [
      row("a", "UNASSIGNED", 1, {
        fileName: "invoice-MR57993.pdf",
        sender: "info@modernreef.eu",
        textReading: {
          invoiceNumber: "MR57993",
          gross: "2450.19",
          currency: "EUR",
        },
      }),
      row("b", "UNASSIGNED", 1, {
        fileName: "invoice-MR57993.pdf",
        sender: "info@modernreef.eu",
        textReading: {
          invoiceNumber: "MR57993",
          gross: "2311.09",
          currency: "EUR",
        },
      }),
    ];
    const result = await new InvoiceCollectionSuggestionsService(
      repo(rows),
    ).list(NOW);
    assert.deepEqual(result.items.map((i) => i.documentId).sort(), ["a", "b"]);
    assert.deepEqual(
      result.items.flatMap((i) => i.copies),
      [],
    );
  });

  it("puts the receipt under its invoice, not on its own row", async () => {
    const rows = [row("inv", "UNASSIGNED", 1, { fileName: "Invoice-X.pdf" })];
    const result = await new InvoiceCollectionSuggestionsService(
      repo(rows, [
        {
          id: "rec",
          mainDocumentId: "inv",
          reviewState: "RECEIPT",
          fileName: "Receipt-X.pdf",
          subject: null,
          receivedAt: null,
        },
      ]),
    ).list(NOW);
    assert.equal(result.items.length, 1);
    assert.deepEqual(
      result.items[0]?.receipts.map((r) => r.documentId),
      ["rec"],
    );
  });

  it("shows first the row whose supplier AND amount match an open debit, with the debit; the others keep their order and say why they have no pair", async () => {
    const rows = [
      row("later", "UNASSIGNED", 1, {
        fileName: "later.pdf",
        sender: "x@other.example",
        receivedAt: received("2026-12-01T00:00:00Z"),
        textReading: { invoiceNumber: "L1", gross: "5", currency: "EUR" },
      }),
      row("pair", "UNASSIGNED", 9, {
        fileName: "Facture FA00009368.pdf",
        sender: "contact@aquarioom.com",
        receivedAt: received("2026-11-30T00:00:00Z"),
        textReading: {
          invoiceNumber: "FA00009368",
          gross: "1010.96",
          currency: "EUR",
        },
      }),
      row("noamount", "UNASSIGNED", 3, {
        fileName: "noamount.pdf",
        sender: "x@other.example",
        receivedAt: received("2026-11-28T00:00:00Z"),
        textReading: { invoiceNumber: "N1" },
      }),
      row("sameSupplier", "UNASSIGNED", 4, {
        fileName: "s.pdf",
        sender: "info@aquarioom.com",
        receivedAt: received("2026-11-26T00:00:00Z"),
        textReading: { invoiceNumber: "S1", gross: "99.00", currency: "EUR" },
      }),
    ];
    const missing = { openDebitsForSuggestions: async () => [debit] };
    const result = await new InvoiceCollectionSuggestionsService(
      repo(rows),
      {},
      missing,
    ).list(NOW);
    assert.deepEqual(
      result.items.map((i) => i.documentId),
      ["pair", "later", "noamount", "sameSupplier"],
    );
    assert.equal(result.items[0]?.debitPair?.itemId, "debit-1");
    assert.equal(result.items[0]?.pairNote, null);
    const notes = Object.fromEntries(
      result.items.map((i) => [i.documentId, i.pairNote]),
    );
    assert.deepEqual(notes, {
      pair: null,
      later: "NO_OPEN_DEBIT",
      noamount: "NO_AMOUNT",
      sameSupplier: "AMOUNT_DIFFERS",
    });
  });

  it("an amount-only match (another supplier) is no pair", async () => {
    const rows = [
      row("x", "UNASSIGNED", 1, {
        fileName: "x.pdf",
        sender: "billing@elsewhere.example",
        receivedAt: received("2026-11-30T00:00:00Z"),
        textReading: { invoiceNumber: "X1", gross: "1010.96", currency: "EUR" },
      }),
    ];
    const result = await new InvoiceCollectionSuggestionsService(
      repo(rows),
      {},
      { openDebitsForSuggestions: async () => [debit] },
    ).list(NOW);
    assert.equal(result.items[0]?.debitPair, null);
    // it is said, as a hint: one open debit has this very amount
    assert.equal(result.items[0]?.amountPair?.itemId, "debit-1");
    assert.equal(result.items[0]?.pairNote, null);
  });

  // card 448a20e7. RED when: a forwarded invoice is told to have no open debit although the PDF names the supplier, or one amount stands on several debits and one is picked
  it("a forwarded invoice: the seller read from the PDF pairs it, whoever sent the mail", async () => {
    const forwarded = (sellerName: string | undefined, over = {}) =>
      row("f", "UNASSIGNED", 1, {
        fileName: "f.pdf",
        sender: "Valaki <valaki@magan.example>",
        receivedAt: received("2026-11-30T00:00:00Z"),
        textReading: {
          invoiceNumber: "X1",
          gross: "1010.96",
          currency: "EUR",
          ...(sellerName ? { sellerName } : {}),
          ...over,
        },
      });
    const list = async (
      rows: ReturnType<typeof row>[],
      debits: (typeof debit)[],
    ) =>
      (
        await new InvoiceCollectionSuggestionsService(
          repo(rows),
          {},
          {
            openDebitsForSuggestions: async () => debits,
          },
        ).list(NOW)
      ).items[0]!;
    const named = await list([forwarded("Aquarioom SARL")], [debit]);
    assert.equal(named.debitPair?.itemId, "debit-1");
    assert.equal(named.amountPair, null);
    const other = await list([forwarded("Másik Cég Kft.")], [debit]);
    assert.equal(other.debitPair, null);
    assert.equal(other.amountPair?.itemId, "debit-1");
    const two = await list(
      [forwarded(undefined)],
      [debit, { ...debit, itemId: "debit-2" }],
    );
    assert.deepEqual(
      [two.debitPair, two.amountPair, two.pairNote],
      [null, null, "SEVERAL_AMOUNTS"],
    );
    const late = await list(
      [forwarded(undefined)],
      [{ ...debit, bookingDate: "2026-06-01" }],
    );
    assert.deepEqual([late.amountPair, late.pairNote], [null, "NO_OPEN_DEBIT"]);
    const wrongAmount = await list(
      [forwarded("Aquarioom SARL", { gross: "5" })],
      [debit],
    );
    assert.equal(wrongAmount.pairNote, "AMOUNT_DIFFERS");
  });

  it("the decision carries the copies: accepting or rejecting the main row names them", async () => {
    const calls: unknown[] = [];
    const rows = [
      row("a", "UNASSIGNED", 1, {
        fileName: "invoice-MR57993.pdf",
        sender: "info@modernreef.eu",
        textReading: {
          invoiceNumber: "MR57993",
          gross: "2450.19",
          currency: "EUR",
        },
      }),
      row("b", "UNASSIGNED", 1, {
        fileName: "invoice-MR57993(1).pdf",
        sender: "info@modernreef.eu",
        textReading: {
          invoiceNumber: "MR57993",
          gross: "2450.19",
          currency: "EUR",
        },
      }),
    ];
    const repository = {
      list: async () => rows,
      accept: async (...args: unknown[]) => (
        calls.push(["accept", ...args]),
        true
      ),
      reject: async (...args: unknown[]) => (
        calls.push(["reject", ...args]),
        true
      ),
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const service = new InvoiceCollectionSuggestionsService(repository);
    const user = { id: "u1" } as never;
    await service.accept("a", user);
    await service.reject("a", user);
    assert.deepEqual(calls, [
      ["accept", "a", "u1", ["b"]],
      ["reject", "a", "u1", ["b"]],
    ]);
  });
});

describe("InvoiceCollectionSuggestionsService.notInvoice and restore", () => {
  it("lists the pile with the reason, and reads the number and the amount from the reading", async () => {
    const repository = {
      notInvoiceList: async () => [
        {
          id: "p1",
          fileName: "ORDERCONFIRMATION_1.pdf",
          sender: "info@shop.example",
          subject: "Your order",
          receivedAt: null,
          reviewReason: "ORDER_CONFIRMATION",
          textReading: { invoiceNumber: "1", gross: "341.73", currency: "EUR" },
        },
        {
          id: "p2",
          fileName: "x.pdf",
          sender: null,
          subject: null,
          receivedAt: null,
          reviewReason: null,
          textReading: null,
        },
      ],
    } as unknown as InvoiceCollectionSuggestionsRepository;
    const result = await new InvoiceCollectionSuggestionsService(
      repository,
    ).notInvoice();
    assert.deepEqual(
      result.items.map((i) => [
        i.documentId,
        i.reason,
        i.invoiceNumber,
        i.gross,
      ]),
      [
        ["p1", "ORDER_CONFIRMATION", "1", "341.73"],
        ["p2", "UNREADABLE", null, null],
      ],
    );
  });

  it("restoring a document that is not in the pile is a conflict, not a silent success", async () => {
    const repository = {
      restore: async () => false,
    } as unknown as InvoiceCollectionSuggestionsRepository;
    await assert.rejects(
      new InvoiceCollectionSuggestionsService(repository).restore("zz", {
        id: "u1",
      } as never),
      /nincs a Nem számla kupacban/,
    );
  });
});

/*
  A TOVÁBBÍTOTT SOR PARTNERE (t-20261202-javasolt-67-atnezes): a lap a szövegből olvasott eladót mutatja, ha a Számlázz.hu-forrású
  szállítónév üres. MI PIROSÍT: ha az eladó nem jelenik meg; ha a Számlázz.hu-név helyett az eladó áll.
*/
describe("toSuggestion: the seller read from the text", () => {
  const reading = (extra: Record<string, unknown>) =>
    row("s", "UNASSIGNED", 1, {
      sender: "info@acropora.hu",
      textReading: {
        invoiceNumber: "390654",
        gross: "74957.48",
        currency: "HUF",
        ...extra,
      },
    });
  it("shows the seller when the supplier name is empty", () => {
    assert.equal(
      toSuggestion(reading({ sellerName: "EPODEX GmbH" }), NOW).supplierName,
      "EPODEX GmbH",
    );
  });
  it("CONTROL: the supplier name of the Számlázz.hu forward wins; nothing read stays empty", () => {
    assert.equal(
      toSuggestion(
        reading({
          supplierName: "EPODEX GmbH (Számlázz)",
          sellerName: "EPODEX GmbH",
        }),
        NOW,
      ).supplierName,
      "EPODEX GmbH (Számlázz)",
    );
    assert.equal(toSuggestion(reading({}), NOW).supplierName, null);
  });
});

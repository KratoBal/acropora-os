import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException } from "@nestjs/common";

import type {
  CollectionItemRow,
  CollectionRunRecord,
  InvoiceCollectionItemsRepository,
} from "./invoice-collection-items.repository.js";
import {
  COLLECTION_ITEMS_DEFAULT_LIMIT,
  COLLECTION_ITEMS_MAX_LIMIT,
  COLLECTION_RUNS_DEFAULT_LIMIT,
  COLLECTION_RUNS_MAX_LIMIT,
  InvoiceCollectionItemsService,
  parseCursor,
  parseLimit,
  parseRunsLimit,
  parseSearch,
} from "./invoice-collection-items.service.js";

function row(
  n: number,
  overrides: Partial<CollectionItemRow> = {},
): CollectionItemRow {
  return {
    id: `item-${n}`,
    source: "INFO_MAIL",
    externalId: `msg-${n}`,
    fileName: `file-${n}.pdf`,
    verdict: "UNMATCHED",
    documentId: null,
    reason: null,
    createdAt: new Date(Date.UTC(2026, 9, 22, 14, n)),
    ...overrides,
  };
}

function setup(
  rows: CollectionItemRow[],
  counts: Array<{ verdict: string; count: number }> = [],
  numberDocuments: string[] = [],
) {
  const calls: { list: unknown[]; counts: unknown[]; numbers: string[] } = {
    list: [],
    counts: [],
    numbers: [],
  };
  const repository = {
    list: async (filter: unknown, take: number) => {
      calls.list.push({ filter, take });
      return rows.slice(0, take);
    },
    counts: async (source?: string) => {
      calls.counts.push(source);
      return counts;
    },
    numberDocumentIds: async (text: string) => {
      calls.numbers.push(text);
      return numberDocuments;
    },
  } as unknown as InvoiceCollectionItemsRepository;
  return { service: new InvoiceCollectionItemsService(repository), calls };
}

async function rejects(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof BadRequestException, String(error));
    return error.message;
  }
  assert.fail("expected a BadRequestException");
}

describe("InvoiceCollectionItemsService", () => {
  it("returns the items with ISO dates, no file content, and asks for one row more than the limit", async () => {
    const { service, calls } = setup([row(1), row(2)]);
    const result = await service.list({});
    assert.deepEqual(calls.list, [
      {
        filter: { verdict: undefined, source: undefined },
        take: COLLECTION_ITEMS_DEFAULT_LIMIT + 1,
      },
    ]);
    assert.equal(result.limit, COLLECTION_ITEMS_DEFAULT_LIMIT);
    assert.equal(result.truncated, false);
    assert.deepEqual(result.items[0], {
      id: "item-1",
      source: "INFO_MAIL",
      externalId: "msg-1",
      fileName: "file-1.pdf",
      verdict: "UNMATCHED",
      documentId: null,
      reason: null,
      createdAt: "2026-10-22T14:01:00.000Z",
    });
  });

  /*
    AZ OK KIMEGY, A FÁJLNÉV NEM (task os-hianyzo-szamlak-unpaid). MI PIROSÍT: ha a balazs@ nem tárolt sorának oka is
    visszatartódik (a november 8 balazs@ UNMATCHED sorának oka így kiolvashatatlan marad); ha az ok mellett a fájlnév is kimegy.
  */
  it("gives the reason of a withheld balazs@ row, and still not its file name", async () => {
    const { service } = setup([
      row(1, {
        source: "BALAZS_MAIL",
        verdict: "UNMATCHED",
        reason: "NUMBER_NOT_CORROBORATED",
      }),
    ]);
    const { items } = await service.list({});
    assert.deepEqual(
      [items[0]!.reason, items[0]!.fileName, items[0]!.externalId],
      ["NUMBER_NOT_CORROBORATED", null, null],
    );
  });

  /**
   * barracuda #1827: a balazs@ postafiók Balázs saját levelezése. MI PIROSÍT: ha
   * egy NEM tárolt ítéletnél a fájlnév vagy a levélazonosító kimegy; ha a tárolt
   * sor is elveszti őket; ha az info@ és a Drive sora is csonka lesz; ha egy
   * ismeretlen ítélet a teljes oldalra kerül.
   */
  it("withholds the file name and the letter id of a balazs@ file that was NOT stored, and keeps the verdict and the time", async () => {
    const { service } = setup([
      row(1, { source: "BALAZS_MAIL", verdict: "NOT_INVOICE" }),
      row(2, { source: "BALAZS_MAIL", verdict: "UNMATCHED" }),
      row(3, { source: "BALAZS_MAIL", verdict: "OWN_INVOICE" }),
      row(4, { source: "BALAZS_MAIL", verdict: "DUPLICATE" }),
      row(5, { source: "BALAZS_MAIL", verdict: "TOO_LARGE" }),
      row(6, { source: "BALAZS_MAIL", verdict: "UNREADABLE" }),
      row(7, { source: "BALAZS_MAIL", verdict: "SOMETHING_NEW" }),
    ]);
    const { items } = await service.list({});
    assert.equal(items.length, 7);
    for (const item of items) {
      assert.equal(item.fileName, null, item.verdict);
      assert.equal(item.externalId, null, item.verdict);
      assert.equal(item.source, "BALAZS_MAIL");
      assert.ok(item.createdAt.startsWith("2026-10-22T14:"));
    }
    assert.deepEqual(
      items.map((item) => item.verdict),
      [
        "NOT_INVOICE",
        "UNMATCHED",
        "OWN_INVOICE",
        "DUPLICATE",
        "TOO_LARGE",
        "UNREADABLE",
        "SOMETHING_NEW",
      ],
    );
  });

  it("shows a stored or suggested balazs@ file in full, and every info@ and Drive row in full whatever the verdict", async () => {
    const { service } = setup([
      row(1, { source: "BALAZS_MAIL", verdict: "STORED", documentId: "doc-1" }),
      row(2, {
        source: "BALAZS_MAIL",
        verdict: "SUGGESTED",
        documentId: "doc-2",
      }),
      row(3, { source: "INFO_MAIL", verdict: "NOT_INVOICE" }),
      row(4, { source: "DRIVE", verdict: "UNMATCHED" }),
    ]);
    const { items } = await service.list({});
    assert.deepEqual(
      items.map((item) => [item.fileName, item.externalId]),
      [
        ["file-1.pdf", "msg-1"],
        ["file-2.pdf", "msg-2"],
        ["file-3.pdf", "msg-3"],
        ["file-4.pdf", "msg-4"],
      ],
    );
  });

  it("marks the list truncated when there is more than the limit, and returns only the limit", async () => {
    const { service } = setup([row(1), row(2), row(3)]);
    const result = await service.list({ limit: "2" });
    assert.equal(result.items.length, 2);
    assert.equal(result.truncated, true);
    assert.deepEqual(
      result.items.map((item) => item.id),
      ["item-1", "item-2"],
    );
  });

  it("passes the verdict and the source filter to the list, and the source ONLY to the counts", async () => {
    const { service, calls } = setup([]);
    await service.list({ verdict: "UNMATCHED", source: "BALAZS_MAIL" });
    assert.deepEqual(calls.list, [
      {
        filter: { verdict: "UNMATCHED", source: "BALAZS_MAIL" },
        take: COLLECTION_ITEMS_DEFAULT_LIMIT + 1,
      },
    ]);
    assert.deepEqual(calls.counts, ["BALAZS_MAIL"]);
  });

  it("gives every verdict a count, zero where the table has none, and ignores a verdict it does not know", async () => {
    const { service } = setup(
      [],
      [
        { verdict: "UNMATCHED", count: 33 },
        { verdict: "STORED", count: 410 },
        { verdict: "SOMETHING_NEW", count: 7 },
      ],
    );
    const { counts } = await service.list({});
    assert.deepEqual(counts, {
      STORED: 410,
      SUGGESTED: 0,
      UNMATCHED: 33,
      NOT_INVOICE: 0,
      OWN_INVOICE: 0,
      DUPLICATE: 0,
      TOO_LARGE: 0,
      UNREADABLE: 0,
    });
  });

  it("refuses an unknown verdict or source instead of returning an empty list", async () => {
    const { service } = setup([]);
    assert.match(
      await rejects(service.list({ verdict: "unmatched" })),
      /ítélet/,
    );
    assert.match(await rejects(service.list({ source: "GMAIL" })), /forrás/);
  });

  it("treats an empty verdict or source as no filter", async () => {
    const { service, calls } = setup([]);
    await service.list({ verdict: "", source: "" });
    assert.deepEqual(calls.list, [
      {
        filter: { verdict: undefined, source: undefined },
        take: COLLECTION_ITEMS_DEFAULT_LIMIT + 1,
      },
    ]);
  });
});

describe("parseLimit", () => {
  it("defaults, and accepts 1 up to the maximum", () => {
    assert.equal(parseLimit(undefined), COLLECTION_ITEMS_DEFAULT_LIMIT);
    assert.equal(parseLimit(""), COLLECTION_ITEMS_DEFAULT_LIMIT);
    assert.equal(parseLimit("1"), 1);
    assert.equal(
      parseLimit(String(COLLECTION_ITEMS_MAX_LIMIT)),
      COLLECTION_ITEMS_MAX_LIMIT,
    );
  });

  it("refuses 0, above the maximum, fractions and text", () => {
    for (const bad of [
      "0",
      String(COLLECTION_ITEMS_MAX_LIMIT + 1),
      "1.5",
      "abc",
      "-3",
    ])
      assert.throws(() => parseLimit(bad), BadRequestException, bad);
  });
});

/*
  A GYŰJTŐ FUTÁSAI (acrobot 49579). MI PIROSÍT: a futás-sorok nem a repository sorrendjében, vagy egy mező (állapot,
  szabály-változat, a darabszámok, a vége) nélkül mennek ki; a limit nem jut el a repositoryig; a korlát rossz.
*/
describe("InvoiceCollectionItemsService.runs", () => {
  const run = (
    n: number,
    overrides: Partial<CollectionRunRecord> = {},
  ): CollectionRunRecord => ({
    id: `run-${n}`,
    status: "SUCCEEDED",
    trigger: "SCHEDULED",
    startedAt: new Date(Date.UTC(2026, 10, 13, 0, 10 + n)),
    completedAt: new Date(Date.UTC(2026, 10, 13, 0, 12 + n)),
    rulesVersion: "2026-11-13.1",
    errorCode: null,
    filesSeen: 500,
    storedCount: 46,
    notInvoiceCount: 121,
    unmatchedCount: 52,
    ownInvoiceCount: 0,
    suggestedCount: 0,
    duplicateCount: 12,
    failedCount: 0,
    ...overrides,
  });

  it("gives the runs as the repository orders them, with every field, and passes the limit", async () => {
    const takes: number[] = [];
    const rows = [
      run(2),
      run(1, {
        status: "FAILED",
        completedAt: null,
        errorCode: "GOOGLE_AUTH_FAILED",
        rulesVersion: null,
      }),
    ];
    const repository = {
      runs: async (take: number) => {
        takes.push(take);
        return rows;
      },
    } as unknown as InvoiceCollectionItemsRepository;
    const out = await new InvoiceCollectionItemsService(repository).runs("5");
    assert.deepEqual(takes, [5]);
    assert.equal(out.limit, 5);
    assert.deepEqual(out.items, [
      {
        id: "run-2",
        status: "SUCCEEDED",
        trigger: "SCHEDULED",
        startedAt: "2026-11-13T00:12:00.000Z",
        completedAt: "2026-11-13T00:14:00.000Z",
        rulesVersion: "2026-11-13.1",
        errorCode: null,
        counts: {
          filesSeen: 500,
          storedCount: 46,
          notInvoiceCount: 121,
          unmatchedCount: 52,
          ownInvoiceCount: 0,
          suggestedCount: 0,
          duplicateCount: 12,
          failedCount: 0,
        },
      },
      {
        id: "run-1",
        status: "FAILED",
        trigger: "SCHEDULED",
        startedAt: "2026-11-13T00:11:00.000Z",
        completedAt: null,
        rulesVersion: null,
        errorCode: "GOOGLE_AUTH_FAILED",
        counts: {
          filesSeen: 500,
          storedCount: 46,
          notInvoiceCount: 121,
          unmatchedCount: 52,
          ownInvoiceCount: 0,
          suggestedCount: 0,
          duplicateCount: 12,
          failedCount: 0,
        },
      },
    ]);
  });

  it("limits the runs to 1..50, 10 by default", () => {
    assert.equal(parseRunsLimit(undefined), COLLECTION_RUNS_DEFAULT_LIMIT);
    assert.equal(COLLECTION_RUNS_DEFAULT_LIMIT, 10);
    assert.equal(parseRunsLimit(String(COLLECTION_RUNS_MAX_LIMIT)), 50);
    for (const bad of ["0", "51", "1.5", "abc"])
      assert.throws(() => parseRunsLimit(bad), BadRequestException, bad);
  });
});

/*
  LAPOZÁS ÉS KERESÉS (task os-begyujtes-sorok-lapozas, acrobot 69944: a 10-02 előtti sorok a 500-as ablak mögött voltak). MI PIROSÍT:
  a csonka lista nem adja meg a következő oldal kurzorát, vagy az utolsó oldal is ad egyet; a kurzor nem a lap UTOLSÓ során áll; a
  before nem jut el a repositoryig, vagy egy hibás before csendben az első oldalt adja; a keresés nem kéri le a számra illő
  dokumentumokat, vagy egy egybetűs keresés átmegy; a szűrő nélküli hívás szűrője megváltozik.
*/
describe("InvoiceCollectionItemsService paging and search", () => {
  it("a truncated page gives the next page's cursor, the last row of THIS page; the last page gives null", async () => {
    const rows = [row(1), row(2), row(3)];
    const cut = await setup(rows).service.list({ limit: "2" });
    assert.equal(cut.truncated, true);
    assert.equal(cut.nextBefore, `${rows[1]!.createdAt.toISOString()}_item-2`);
    const all = await setup(rows).service.list({ limit: "3" });
    assert.deepEqual([all.truncated, all.nextBefore], [false, null]);
  });

  it("before goes to the repository as a cursor; a malformed one is refused, not read as the first page", async () => {
    const { service, calls } = setup([row(1)]);
    await service.list({ before: "2026-10-02T11:25:10.995Z_cmabc123" });
    assert.deepEqual(calls.list, [
      {
        filter: {
          verdict: undefined,
          source: undefined,
          before: {
            createdAt: new Date("2026-10-02T11:25:10.995Z"),
            id: "cmabc123",
          },
        },
        take: COLLECTION_ITEMS_DEFAULT_LIMIT + 1,
      },
    ]);
    for (const bad of [
      "2026-10-02",
      "cmabc123",
      "2026-13-40T99:00:00Z_x",
      "2026-10-02T11:25:10Z_a b",
    ])
      assert.match(await rejects(service.list({ before: bad })), /before/);
    assert.equal(parseCursor(undefined), undefined);
  });

  it("q asks for the stored documents with that number and searches with them; under 2 characters it is refused", async () => {
    const { service, calls } = setup([row(1)], [], ["doc-9480"]);
    await service.list({ q: " CM9480 " });
    assert.deepEqual(calls.numbers, ["CM9480"]);
    assert.deepEqual((calls.list[0] as { filter: unknown }).filter, {
      verdict: undefined,
      source: undefined,
      q: { text: "CM9480", documentIds: ["doc-9480"] },
    });
    assert.match(await rejects(service.list({ q: "C" })), /2 és 64/);
    assert.equal(parseSearch("   "), undefined);
  });
});

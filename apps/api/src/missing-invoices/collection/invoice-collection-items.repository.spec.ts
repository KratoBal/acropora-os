import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { InvoiceCollectionItemsRepository } from "./invoice-collection-items.repository.js";

/*
  THE QUERY THE PAGE AND THE SEARCH SEND (task os-begyujtes-sorok-lapozas). A fake Prisma client keeps the arguments: the real query runs on
  Postgres in the CI's integration job, this pins its SHAPE. WHAT TURNS THIS RED: the cursor drops the tie on the same time (a row lost or
  shown twice between pages); a withheld balazs@ row (not stored) is searched by its hidden file name; the file name search is case-
  sensitive; the number search reads only one of the two readings, or has no ceiling; a plain list gets an AND it did not have.
*/
function repositoryWith() {
  const seen: { items: unknown[]; documents: unknown[] } = {
    items: [],
    documents: [],
  };
  const repository = new InvoiceCollectionItemsRepository();
  (repository as unknown as { database: unknown }).database = {
    invoiceCollectionItem: {
      findMany: async (args: unknown) => (seen.items.push(args), []),
    },
    incomingSupplierDocument: {
      findMany: async (args: unknown) => (
        seen.documents.push(args),
        [{ id: "doc-1" }]
      ),
    },
  };
  return { repository, seen };
}
const whereOf = (args: unknown) =>
  (args as { where: Record<string, unknown> }).where;

describe("InvoiceCollectionItemsRepository.list, the page and the search", () => {
  it("a plain list keeps its old where: no AND", async () => {
    const { repository, seen } = repositoryWith();
    await repository.list({ source: "INFO_MAIL" }, 10);
    assert.deepEqual(whereOf(seen.items[0]), { source: "INFO_MAIL" });
  });

  it("the cursor: older rows, and on the same time the smaller ids (the order's tie)", async () => {
    const { repository, seen } = repositoryWith();
    const at = new Date("2026-10-02T11:25:10.995Z");
    await repository.list({ before: { createdAt: at, id: "cm5" } }, 10);
    assert.deepEqual(whereOf(seen.items[0]), {
      AND: [
        {
          OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: "cm5" } }],
        },
      ],
    });
  });

  it("the search: never a withheld balazs@ row; the file name in any case, or a document with the number", async () => {
    const { repository, seen } = repositoryWith();
    await repository.list(
      { q: { text: "CM9480", documentIds: ["doc-1"] } },
      10,
    );
    assert.deepEqual(whereOf(seen.items[0]), {
      AND: [
        {
          OR: [
            { source: { not: "BALAZS_MAIL" } },
            { verdict: { in: ["STORED", "SUGGESTED"] } },
          ],
        },
        {
          OR: [
            { fileName: { contains: "CM9480", mode: "insensitive" } },
            { documentId: { in: ["doc-1"] } },
          ],
        },
      ],
    });
    await repository.list({ q: { text: "CM9480", documentIds: [] } }, 10);
    assert.deepEqual((whereOf(seen.items[1]).AND as unknown[])[1], {
      OR: [{ fileName: { contains: "CM9480", mode: "insensitive" } }],
    });
  });

  it("the number: both readings, a contains, at most 200 documents", async () => {
    const { repository, seen } = repositoryWith();
    assert.deepEqual(await repository.numberDocumentIds("CM9480"), ["doc-1"]);
    assert.deepEqual(seen.documents[0], {
      where: {
        OR: [
          {
            importResult: {
              path: ["invoiceNumber"],
              string_contains: "CM9480",
            },
          },
          {
            textReading: { path: ["invoiceNumber"], string_contains: "CM9480" },
          },
        ],
      },
      select: { id: true },
      take: 200,
    });
  });
});

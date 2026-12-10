import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INVOICE_COLLECTION_RULES_VERSION } from "./invoice-collection.config.js";
import { InvoiceCollectionRepository } from "./invoice-collection.repository.js";

/*
  WHICH SEEN FILES ARE READ AGAIN (task os-begyujtes-ujrafeldolgozas). A fake client answers the collection rows; the real query runs on
  Postgres in the CI's integration job. WHAT TURNS THIS RED: a same-content drop WITH a document of its own (the file is in, a real
  duplicate) or another duplicate reason is read again; the no-document same-content drop is not, when asked; the unmatched rule changes;
  rulesChanged says yes with no run, or no when the last run had another version.
*/
function repositoryWith(
  rows: object[],
  lastRun: { rulesVersion: string | null } | null = null,
) {
  const repository = new InvoiceCollectionRepository();
  (repository as unknown as { database: unknown }).database = {
    invoiceCollectionItem: { findMany: async () => rows },
    invoiceCollectionRun: { findFirst: async () => lastRun },
  };
  return repository;
}
const rows = [
  {
    externalId: "unmatched",
    verdict: "UNMATCHED",
    reason: "NO_NUMBER_READ",
    documentId: null,
  },
  {
    externalId: "dropped",
    verdict: "DUPLICATE",
    reason: "SAME_CONTENT",
    documentId: null,
  },
  {
    externalId: "real-duplicate",
    verdict: "DUPLICATE",
    reason: "SAME_CONTENT",
    documentId: "doc-1",
  },
  {
    externalId: "other-reason",
    verdict: "DUPLICATE",
    reason: null,
    documentId: null,
  },
  {
    externalId: "stored",
    verdict: "STORED",
    reason: null,
    documentId: "doc-2",
  },
];
const ids = rows.map((r) => r.externalId);
const seenOf = async (retryUnmatched: boolean, retrySameContent?: boolean) =>
  [
    ...(await repositoryWith(rows).seen(
      "INFO_MAIL",
      ids,
      retryUnmatched,
      retrySameContent,
    )),
  ].sort();

describe("InvoiceCollectionRepository.seen, the same-content drops", () => {
  it("by default every seen file is skipped but the unmatched one on a retry, as before", async () => {
    assert.deepEqual(await seenOf(false), [
      "dropped",
      "other-reason",
      "real-duplicate",
      "stored",
      "unmatched",
    ]);
    assert.deepEqual(await seenOf(true), [
      "dropped",
      "other-reason",
      "real-duplicate",
      "stored",
    ]);
  });
  it("asked, the no-document same-content drop is read again; a real duplicate, another reason and a stored file are not", async () => {
    assert.deepEqual(await seenOf(false, true), [
      "other-reason",
      "real-duplicate",
      "stored",
      "unmatched",
    ]);
  });
});

describe("InvoiceCollectionRepository.rulesChanged", () => {
  it("yes when the last complete run had another version; no on the same version, and no with no run", async () => {
    assert.equal(
      await repositoryWith([], { rulesVersion: "2026-12-02.2" }).rulesChanged(),
      true,
    );
    assert.equal(
      await repositoryWith([], {
        rulesVersion: INVOICE_COLLECTION_RULES_VERSION,
      }).rulesChanged(),
      false,
    );
    assert.equal(await repositoryWith([], null).rulesChanged(), false);
  });
});

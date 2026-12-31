import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { candidateDocument } from "../testing/billing-documents.fixture.js";
import type { CandidateDocument } from "./missing-invoice-matching.js";
import type { MissingInvoicesRepository } from "./missing-invoices.repository.js";
import { MissingInvoicesService } from "./missing-invoices.service.js";
import type { SupplierInvoiceImportService } from "../purchasing/supplier-invoice-import/supplier-invoice-import.service.js";
import { packageRepositoryFake } from "../testing/package-repository.fixture.js";

const READER = {
  read: async () => {
    throw new Error("ismeretlen formátum");
  },
} as unknown as SupplierInvoiceImportService;

const USER = { id: "user-1" } as AuthenticatedUser;
const ACCOUNT = {
  id: "acc",
  accountNumber: "1170900220624460",
  currency: "HUF",
  name: "Fő számla",
};

/** Állapotos hamis tároló: a döntéseket megjegyzi, és a következő olvasás látja. */
function setup(
  env: NodeJS.ProcessEnv = {},
  extra: CandidateDocument[] = [],
  debitOverrides: Record<string, unknown> = {},
) {
  const debit = {
    id: "debit-1",
    bankAccountId: ACCOUNT.id,
    amount: new Prisma.Decimal(12700),
    currency: "HUF",
    bookingDate: new Date("2026-08-12T00:00:00Z"),
    counterpartyAccount: null,
    counterpartyName: "Szállító Kft.",
    narrative: "",
    transactionType: "ÁTUTALÁS",
    comment: null as string | null,
    categoryOverride: null as string | null,
    paperOriginalAt: null as Date | null,
  };
  Object.assign(debit, debitOverrides);
  const nav: CandidateDocument = candidateDocument({
    id: "nav-1",
    number: "SZ-1",
    date: "2026-08-05",
    gross: new Prisma.Decimal(99999),
    aliasIds: ["mb-1"],
  });
  const matches = new Map<string, string[]>();
  const audit: string[] = [];
  const marked: string[][] = [];
  let taken = new Set<string>();
  const repository = {
    accounts: async () => [ACCOUNT],
    debits: async () => [debit],
    credits: async () => [],
    ownOutgoingDocuments: async () => [],
    statementCoverage: async () => new Set([`${ACCOUNT.id}:2026-08`]),
    manualMatches: async () => new Map(matches),
    decidedDocuments: async () => new Map(),
    candidatesWithExclusions: async () => ({
      documents: [nav, ...extra.map((d) => ({ ...d }))],
      excluded: new Map(),
    }),
    ...packageRepositoryFake(),
    uncheckedMailboxContent: async () => [],
    setPayee: async () => undefined,
    pair: async (input: { bankTransactionId: string; documentId: string }) => {
      if (taken.has(input.documentId))
        throw Object.assign(new Error("unique"), {
          code: "P2002",
          meta: { target: ["documentSource", "documentId"] },
        });
      taken.add(input.documentId);
      matches.set(input.bankTransactionId, [input.documentId]);
      audit.push("paired");
    },
    unpair: async (id: string) => {
      matches.delete(id);
      taken = new Set();
      audit.push("unpaired");
    },
    pendingSuggestionDocuments: async () => [],
    manualMatchRows: async (id: string) =>
      (matches.get(id) ?? []).map((documentId) => ({
        documentId,
        documentSource: "UPLOAD",
        createdAt: new Date("2026-08-12T10:00:00Z"),
        fileName: `${documentId}.pdf`,
      })),
    // a valódi tároló: egy (terhelés, dokumentum) sor törlése, és hány ment
    unpairOne: async (id: string, _user: string, documentId: string) => {
      const before = matches.get(id) ?? [];
      const after = before.filter((other) => other !== documentId);
      if (after.length === before.length) return 0;
      if (after.length) matches.set(id, after);
      else matches.delete(id);
      taken.delete(documentId);
      audit.push("unpaired-one");
      return 1;
    },
    markPayee: async (input: {
      documentIds: string[];
      payee: "COMPANY" | "NOT_COMPANY";
    }) => {
      // a valódi tároló feltétele: csak UNKNOWN vagy már kézzel jelölt
      const writable = extra.filter(
        (d) =>
          input.documentIds.includes(d.id) &&
          (d.payee === "UNKNOWN" || d.payeeMarked),
      );
      for (const d of writable)
        Object.assign(d, { payee: input.payee, payeeMarked: true });
      if (writable.length) {
        marked.push(input.documentIds);
        audit.push("missing-invoices.payee-marked");
      }
      return writable.length;
    },
    annotate: async (
      _id: string,
      _user: string,
      action: string,
      data: Record<string, unknown>,
    ) => {
      Object.assign(debit, data);
      audit.push(action);
    },
  } as unknown as MissingInvoicesRepository;
  return {
    missing: new MissingInvoicesService(repository, READER, env),
    audit,
    marked,
    matches,
    taken: () => taken,
  };
}

/** Egy feltöltött, beszkennelt (szöveg nélküli) számla: a vevője nem olvasható. */
const scanned = (
  payee: CandidateDocument["payee"] = "UNKNOWN",
): CandidateDocument =>
  candidateDocument({
    id: "up-1",
    source: "UPLOAD",
    number: "KB-2855/2026",
    date: "2026-08-10",
    gross: null,
    supplierName: "Sopro Hungária Kft.",
    payee,
    hasOriginal: true,
  });

describe("the decisions on a debit", () => {
  it("pairs by hand with the id of either source, and keeps the invoice for one debit", async () => {
    const { missing, audit } = setup();
    const before = await missing.item("debit-1");
    assert.deepEqual(
      [before.state, before.action],
      ["NOT_MATCHED", "PAIR_OR_UPLOAD"],
    );
    const after = await missing.pair("debit-1", "mb-1", USER);
    assert.deepEqual(
      [after.state, after.matchedBy, after.document?.id, after.action],
      ["ORIGINAL_MISSING", "MANUAL", "nav-1", "PROVIDE_ORIGINAL"],
    );
    await assert.rejects(
      missing.pair("debit-1", "nav-1", USER),
      ConflictException,
    );
    assert.deepEqual(audit, ["paired"]);
  });

  it("refuses an unknown document and an unknown debit", async () => {
    const { missing } = setup();
    await assert.rejects(
      missing.pair("debit-1", "nincs", USER),
      BadRequestException,
    );
    await assert.rejects(missing.item("nincs"), NotFoundException);
  });

  it("takes back a manual pairing", async () => {
    const { missing } = setup();
    await missing.pair("debit-1", "nav-1", USER);
    const after = await missing.unpair("debit-1", USER);
    assert.deepEqual([after.matchedBy, after.state], [null, "NOT_MATCHED"]);
  });

  /*
    EGY FÁJL LEVÉTELE (niceshops, acrobot 48739): a terhelésre két fájlt
    párosítottak kézzel, az egyik rossz. MI PIROSÍT: ha a levétel a másikat is
    viszi; ha a válasz nem a megmaradt fájlt mutatja; ha egy nem ide párosított
    dokumentum levétele csendben sikerül (404 kell, audit-sor nélkül).
  */
  it("takes one manually paired file off the debit and keeps the other", async () => {
    const wrong = candidateDocument({
      id: "up-wrong",
      source: "UPLOAD",
      number: "R49010000026240667",
      date: "2026-08-10",
      gross: new Prisma.Decimal(338018),
    });
    const { missing, matches, audit } = setup({}, [wrong]);
    matches.set("debit-1", ["nav-1", "up-wrong"]);
    const before = await missing.item("debit-1");
    assert.deepEqual(
      before.manualDocuments.map((d) => [d.documentId, d.number, d.fileName]),
      [
        ["nav-1", "SZ-1", "nav-1.pdf"],
        ["up-wrong", "R49010000026240667", "up-wrong.pdf"],
      ],
    );
    const after = await missing.unpairOne("debit-1", "up-wrong", USER);
    assert.deepEqual(
      after.manualDocuments.map((d) => d.documentId),
      ["nav-1"],
    );
    assert.deepEqual(
      [after.matchedBy, after.document?.id],
      ["MANUAL", "nav-1"],
    );
    await assert.rejects(
      missing.unpairOne("debit-1", "up-wrong", USER),
      NotFoundException,
    );
    assert.deepEqual(audit, ["unpaired-one"]);
  });

  it("marks the paper original, and the state follows", async () => {
    const { missing, audit } = setup();
    await missing.pair("debit-1", "nav-1", USER);
    const marked = await missing.paperOriginal("debit-1", true, USER);
    assert.deepEqual([marked.state, marked.paperOriginal], ["FOUND", true]);
    const cleared = await missing.paperOriginal("debit-1", false, USER);
    assert.deepEqual(
      [cleared.state, cleared.paperOriginal],
      ["ORIGINAL_MISSING", false],
    );
    assert.deepEqual(audit.slice(1), [
      "missing-invoices.paper-original-marked",
      "missing-invoices.paper-original-cleared",
    ]);
  });

  it("recategorizes by hand above the rule, and says so", async () => {
    const { missing } = setup();
    const moved = await missing.recategorize("debit-1", "TAX", USER);
    assert.deepEqual(
      [moved.category, moved.categoryOverridden, moved.state],
      ["TAX", true, "NO_INVOICE_NEEDED"],
    );
    assert.match(moved.categoryRule, /kézzel átsorolva/);
    const back = await missing.recategorize("debit-1", null, USER);
    assert.equal(back.categoryOverridden, false);
  });

  it("keeps a trimmed comment, and an empty one as none", async () => {
    const { missing } = setup();
    assert.equal(
      (await missing.comment("debit-1", "  kérve 09-30  ", USER)).comment,
      "kérve 09-30",
    );
    assert.equal((await missing.comment("debit-1", "   ", USER)).comment, null);
  });

  it("gives the Drive folder link only when configured, and only as https", async () => {
    assert.equal(
      (await setup({}).missing.item("debit-1")).driveFolderUrl,
      null,
    );
    assert.equal(
      (
        await setup({
          MISSING_INVOICES_DRIVE_FOLDER_URL:
            "https://drive.google.com/drive/folders/abc",
        }).missing.item("debit-1")
      ).driveFolderUrl,
      "https://drive.google.com/drive/folders/abc",
    );
    assert.equal(
      (
        await setup({
          MISSING_INVOICES_DRIVE_FOLDER_URL: "javascript:alert(1)",
        }).missing.item("debit-1")
      ).driveFolderUrl,
      null,
    );
  });

  /*
    A VEVŐ KÉZI JELÖLÉSE (acrobot 25633: a beszkennelt Sopro-számla örökre Nem
    párosodott maradt). MI PIROSÍT: ha a jelölés után sem lenne Megvan; ha a
    szövegből olvasott vevő kézzel felülírható lenne; ha a kézi jelölést nem
    lehetne visszafordítani; ha a nem ehhez a terheléshez tartozó számla
    jelölhető lenne; ha nem kerülne auditba; ha a drawer nem kapná meg.
  */
  it("a scanned invoice's payee is marked by hand, and the item is found", async () => {
    const { missing, audit, marked } = setup({}, [scanned()]);
    const paired = await missing.pair("debit-1", "up-1", USER);
    assert.deepEqual(
      [paired.state, paired.payeeDocuments],
      [
        "NOT_MATCHED",
        [
          {
            documentId: "up-1",
            number: "KB-2855/2026",
            payee: "UNKNOWN",
            marked: false,
          },
        ],
      ],
    );
    const after = await missing.markPayee("debit-1", "up-1", "COMPANY", USER);
    assert.deepEqual(
      [
        after.state,
        after.payeeDocuments[0]?.payee,
        after.payeeDocuments[0]?.marked,
      ],
      ["FOUND", "COMPANY", true],
    );
    assert.deepEqual(marked, [["up-1"]]);
    assert.equal(audit.at(-1), "missing-invoices.payee-marked");
  });

  it("a hand mark can be turned the other way", async () => {
    const { missing } = setup({}, [scanned()]);
    await missing.pair("debit-1", "up-1", USER);
    await missing.markPayee("debit-1", "up-1", "COMPANY", USER);
    const back = await missing.markPayee(
      "debit-1",
      "up-1",
      "NOT_COMPANY",
      USER,
    );
    assert.equal(back.state, "NOT_COMPANY");
  });

  it("a payee read from the text or from NAV is not overwritten by hand", async () => {
    const { missing, marked } = setup({}, [scanned("COMPANY")]);
    await missing.pair("debit-1", "up-1", USER);
    await assert.rejects(
      missing.markPayee("debit-1", "up-1", "NOT_COMPANY", USER),
      ConflictException,
    );
    const nav = setup();
    const navPaired = await nav.missing.pair("debit-1", "nav-1", USER);
    // a NAV-ból ismert vevőjű számla nem kerül a jelölhetők közé
    assert.deepEqual(navPaired.payeeDocuments, []);
    await assert.rejects(
      nav.missing.markPayee("debit-1", "nav-1", "NOT_COMPANY", USER),
      ConflictException,
    );
    assert.deepEqual([marked, nav.marked], [[], []]);
  });

  it("only an invoice paired to this debit can be marked", async () => {
    const { missing, marked } = setup({}, [scanned()]);
    await assert.rejects(
      missing.markPayee("debit-1", "up-1", "COMPANY", USER),
      BadRequestException,
    );
    assert.deepEqual(marked, []);
  });
  /*
    A FIZETÉSI KÖZVETÍTŐ A KONFIGBÓL ÉS A „MIT KELL TENNI” (acrobot 58103 és 58107). MI PIROSÍT: ha a konfigban álló
    közvetítő mellett a fizetés nem lenne Megvan; ha a konfig nélkül is Megvan lenne (a szabály beégetve); ha a hibás
    konfig kivételt dobna vagy a szabályt működtetné; ha az összeg szerinti jelölttel bíró Nincs számla sor tovább
    azt mondaná, hogy kérd el a számlát; ha jelölt nélkül a számla-kérés szövegének kulcsa megváltozna.
  */
  const DIJNET = { counterpartyName: "SIMPLEP*dijnet" };
  const sewage = () =>
    candidateDocument({
      id: "csm-1",
      number: "203609SZC26",
      date: "2026-08-05",
      gross: new Prisma.Decimal(12700),
      supplierName: "Fővárosi Csatornázási Művek Zrt.",
      hasOriginal: true,
    });
  const MAPPING_ENV = {
    MISSING_INVOICES_PAYMENT_INTERMEDIARIES: JSON.stringify([
      { payment: "simplep[*]dijne", issuers: ["csatornazasi muvek"] },
    ]),
  };

  it("a configured intermediary pairs the payment with the invoice of its issuer, and without the configuration it does not", async () => {
    const withMapping = await setup(
      MAPPING_ENV,
      [sewage()],
      DIJNET,
    ).missing.item("debit-1");
    assert.equal(withMapping.state, "FOUND");
    const without = await setup({}, [sewage()], DIJNET).missing.item("debit-1");
    assert.equal(without.state, "NO_INVOICE");
  });

  it("a broken configuration is skipped, never thrown, and never runs the rule", async () => {
    for (const bad of ["{not json", '[{"payment":"(","issuers":["x"]}]']) {
      const item = await setup(
        { MISSING_INVOICES_PAYMENT_INTERMEDIARIES: bad },
        [sewage()],
        DIJNET,
      ).missing.item("debit-1");
      assert.equal(item.state, "NO_INVOICE");
    }
  });

  it("a no-invoice debit with an amount candidate says to look at the candidates, not only to ask for the invoice", async () => {
    const withCandidate = await setup({}, [sewage()], DIJNET).missing.item(
      "debit-1",
    );
    assert.equal(withCandidate.state, "NO_INVOICE");
    assert.equal(withCandidate.action, "CHECK_AMOUNT_CANDIDATES");
    assert.equal(withCandidate.candidates[0]?.amountOnly, true);
    // nothing of the same amount: the plain request stays
    const none = await setup({}, [], DIJNET).missing.item("debit-1");
    assert.equal(none.state, "NO_INVOICE");
    assert.equal(none.action, "REQUEST_INVOICE");
  });
});

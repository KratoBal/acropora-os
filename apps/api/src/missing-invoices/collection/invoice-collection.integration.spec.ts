import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { MissingInvoicesRepository } from "../missing-invoices.repository.js";
import { InvoiceCollectionSuggestionsRepository } from "./invoice-collection-suggestions.repository.js";
import { INVOICE_COLLECTION_RULES_VERSION } from "./invoice-collection.config.js";
import { InvoiceCollectionRepository } from "./invoice-collection.repository.js";

/**
 * A BEGYŰJTŐ ÉS A VÁRHATÓ BEÉRKEZÉSEK FIGYELŐJE UGYANAZT AZ INFO@ FIÓKOT
 * OLVASSA, ugyanabba a táblába, amelynek egyedi kulcsa
 * `(gmailMessageId, fileName)`. Ha a begyűjtő a levél saját azonosítójával
 * írna, a figyelő későbbi beszúrása elhasalna, és a bevételezésből kimaradna a
 * számla. Ez a teszt ezt méri az adatbázison, nem a kódot olvasva.
 */
const gate = integrationDatabaseGate(process.env);
const MESSAGE = "collect-it-message-1";
const FILE = "SZ-IT-1.pdf";

async function removeLeftovers() {
  await prisma.incomingBillingDocument.deleteMany({
    where: { externalId: { startsWith: "collect-it-feed-" } },
  });
  await prisma.invoiceCollectionItem.deleteMany({
    where: { externalId: { startsWith: "collect-it-" } },
  });
  await prisma.incomingSupplierDocument.deleteMany({
    where: {
      OR: [
        { gmailMessageId: MESSAGE },
        { gmailMessageId: { startsWith: "collect:INFO_MAIL:collect-it-" } },
      ],
    },
  });
  await prisma.invoiceCollectionRun.deleteMany({
    where: { errorCode: "COLLECT_IT" },
  });
  await prisma.decisionRun.deleteMany({
    where: { policyKey: "collect-it-letter" },
  });
  // a javaslat-döntés auditja a teszt-felhasználóra mutat (idegen kulcs)
  const users = await prisma.user.findMany({
    where: { email: { startsWith: "collect-it-" } },
    select: { id: true },
  });
  await prisma.auditLog.deleteMany({
    where: { userId: { in: users.map((user) => user.id) } },
  });
  await prisma.user.deleteMany({
    where: { email: { startsWith: "collect-it-" } },
  });
  await prisma.incomingSupplierRule.deleteMany({
    where: { label: { startsWith: "collect-it-" } },
  });
}

describe("a számla-begyűjtés tárolása", { skip: gate.mode === "skip" }, () => {
  const repository = new InvoiceCollectionRepository();

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
  });

  after(async () => {
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "a begyűjtés teszt-dokumentuma bent maradt",
        darab: await prisma.incomingSupplierDocument.count({
          where: { gmailMessageId: { contains: "collect-it-" } },
        }),
      },
    ]);
  });

  it("stores outside the receipt chain, and the mailbox watcher can still store the same mail after it", async () => {
    const documentId = await repository.store({
      source: "INFO_MAIL",
      externalId: MESSAGE,
      fileName: FILE,
      sender: "szamla@szallito.hu",
      subject: "Számla",
      receivedAt: new Date("2026-08-05T10:00:00Z"),
      content: Buffer.from("%PDF-1.4 teszt"),
      sha256: "collect-it-sha",
      read: false,
      kind: "INVOICE",
      importResult: null,
      textReading: {
        invoiceNumber: "SZ-IT-1",
        numberFrom: "NAV",
        supplierTaxNumber: "12345678-2-42",
      },
      payee: "COMPANY",
      senderCheck: null,
    });
    const stored = await prisma.incomingSupplierDocument.findUniqueOrThrow({
      where: { id: documentId },
      select: { origin: true, expectedArrivalId: true, gmailMessageId: true },
    });
    assert.deepEqual(stored, {
      origin: "COLLECTED_MAIL",
      expectedArrivalId: null,
      gmailMessageId: `collect:INFO_MAIL:${MESSAGE}`,
    });
    // a figyelő a levél SAJÁT azonosítójával ír: ennek sikerülnie kell
    await prisma.incomingSupplierDocument.create({
      data: {
        gmailMessageId: MESSAGE,
        fileName: FILE,
        sizeBytes: 14,
        sha256: "collect-it-sha",
        content: new Uint8Array(Buffer.from("%PDF-1.4 teszt")),
        status: "READ",
      },
    });
    assert.deepEqual(
      await repository.seen("INFO_MAIL", [MESSAGE, "x"], true),
      new Set([MESSAGE]),
    );
  });

  /*
    AZ UNMATCHED NEM VÉGLEGES (Balázs éles próbája, 2026-10-01: két számla
    UNMATCHED maradt, pedig a javított szabály már tárolná; a számla gyakran a
    fizetés előtt jön). MI PIROSÍT: ha egy UNMATCHED tételű levél látottnak
    számítana, és soha nem kapna új esélyt; ha egy újraolvasott UNMATCHED fájl
    tárolása a meglévő sor miatt elhasalna; ha a már tárolt társ-melléklet
    DUPLICATE-ként felülírná a STORED sorát (a dokumentumra mutató kapcsot).
  */
  const doc = (externalId: string, fileName: string, sha256: string) => ({
    source: "INFO_MAIL" as const,
    externalId,
    fileName,
    sender: null,
    subject: null,
    receivedAt: null,
    content: Buffer.from(`%PDF-1.4 ${sha256}`),
    sha256,
    read: false,
    kind: "INVOICE" as const,
    importResult: null,
    textReading: null,
    payee: "COMPANY",
    senderCheck: null,
  });

  it("a message with an UNMATCHED file is not seen; a final one is", async () => {
    await repository.record(
      "INFO_MAIL",
      "collect-it-u1",
      "U.pdf",
      "UNMATCHED",
      "collect-it-u-sha",
    );
    await repository.record(
      "INFO_MAIL",
      "collect-it-n1",
      "N.pdf",
      "NOT_INVOICE",
      "collect-it-n-sha",
    );
    // egy levélben egy tárolt és egy UNMATCHED melléklet: a levél újra jön
    await repository.store(
      doc("collect-it-m1", "STORED.pdf", "collect-it-m-sha"),
    );
    await repository.record(
      "INFO_MAIL",
      "collect-it-m1",
      "LATER.pdf",
      "UNMATCHED",
      "collect-it-l-sha",
    );

    const ids = ["collect-it-u1", "collect-it-n1", "collect-it-m1"];
    assert.deepEqual(
      await repository.seen("INFO_MAIL", ids, true),
      new Set(["collect-it-n1"]),
    );
    // amikor az újraolvasás nem esedékes, az UNMATCHED is látott
    assert.deepEqual(
      await repository.seen("INFO_MAIL", ids, false),
      new Set(ids),
    );
  });

  it("a re-read UNMATCHED file is stored over its own row", async () => {
    await repository.record(
      "INFO_MAIL",
      "collect-it-r1",
      "R.pdf",
      "UNMATCHED",
      "collect-it-r-sha",
    );
    const documentId = await repository.store(
      doc("collect-it-r1", "R.pdf", "collect-it-r-sha"),
    );

    const row = await prisma.invoiceCollectionItem.findUniqueOrThrow({
      where: {
        source_externalId_fileName: {
          source: "INFO_MAIL",
          externalId: "collect-it-r1",
          fileName: "R.pdf",
        },
      },
      select: { verdict: true, documentId: true },
    });
    assert.deepEqual(row, { verdict: "STORED", documentId });
  });

  it("a stored file read again as DUPLICATE keeps its STORED row", async () => {
    const documentId = await repository.store(
      doc("collect-it-d1", "D.pdf", "collect-it-d-sha"),
    );
    await repository.record(
      "INFO_MAIL",
      "collect-it-d1",
      "D.pdf",
      "DUPLICATE",
      "collect-it-d-sha",
    );

    const row = await prisma.invoiceCollectionItem.findUniqueOrThrow({
      where: {
        source_externalId_fileName: {
          source: "INFO_MAIL",
          externalId: "collect-it-d1",
          fileName: "D.pdf",
        },
      },
      select: { verdict: true, documentId: true },
    });
    assert.deepEqual(row, { verdict: "STORED", documentId });
  });

  it("finds a stored document by its invoice number, read by either reader (acrobot 25800)", async () => {
    const stored = (key: string, data: object) =>
      prisma.incomingSupplierDocument.create({
        data: {
          gmailMessageId: `collect:INFO_MAIL:collect-it-${key}`,
          fileName: `${key}.pdf`,
          sizeBytes: 14,
          sha256: `collect-it-${key}`,
          content: new Uint8Array(Buffer.from("%PDF-1.4 teszt")),
          status: "READ",
          origin: "UPLOAD",
          ...data,
        },
      });
    await stored("same-text", { textReading: { invoiceNumber: "IT-SAME-1" } });
    await stored("same-import", {
      importResult: { invoiceNumber: "ITSAME2" },
    });
    await stored("other", { textReading: { invoiceNumber: "IT-OTHER-9" } });
    assert.deepEqual(await repository.sameNumberDocuments("IT-SAME-1"), [
      { fileName: "same-text.pdf", origin: "UPLOAD" },
    ]);
    // a szóköz nélküli alak is: a PDF-olvasó szóközt tehet a számba
    assert.deepEqual(await repository.sameNumberDocuments("ITSAME 2"), [
      { fileName: "same-import.pdf", origin: "UPLOAD" },
    ]);
    assert.deepEqual(await repository.sameNumberDocuments("IT-NONE-0"), []);
    // A SAJÁT SORAI A TESZT VÉGÉN TÖRLŐDNEK, nem csak az after()-ben: ezek
    // feltöltések (a jelöltlista dátumszűrés nélkül veszi őket), és a hiányos
    // importResult-juk (szállító nélkül) a fájl későbbi, jelöltlistát olvasó
    // tesztjét buktatná el, ami a valódi olvasatot mindig teljesnek látja.
    await prisma.incomingSupplierDocument.deleteMany({
      where: {
        gmailMessageId: {
          in: ["same-text", "same-import", "other"].map(
            (key) => `collect:INFO_MAIL:collect-it-${key}`,
          ),
        },
      },
    });
  });

  /*
    A SZÁMLÁZZ.HU FEED SZÁMAI IS ISMERTEK (acrobot 26752, U26/03861-SZ: a
    feedben bent volt, a NAV-sorok között nem, és a PDF UNMATCHED maradt).
    MI PIROSÍT: a feed alapszámlája nem ismert szám; a sztornó vagy a
    díjbekérő száma ismertté válik; egy másik szállító száma átjön.
  */
  it("a supplier's base invoices in the Számlázz.hu feed are known numbers, its storno and proforma are not", async () => {
    const feedRow = (
      externalId: string,
      kindCode: string,
      number: string,
      tax: string,
    ) =>
      prisma.incomingBillingDocument.create({
        data: {
          source: "SZAMLAZZ",
          externalId,
          feedMessageId: "collect-it-feed-msg",
          feedReceivedAt: new Date("2026-10-05T14:31:00Z"),
          kindCode,
          documentNumber: number,
          electronic: true,
          issueDate: new Date("2026-10-05T00:00:00Z"),
          currency: "HUF",
          supplierName: "Tisza 97 Kft.",
          supplierTaxNumber: tax,
          buyerName: "Acropora Kft.",
          netAmount: 57590,
          vatAmount: 15549,
          grossAmount: 73139,
          lines: [],
          vatSummary: [],
          payments: [],
          paymentsKnown: false,
          paidAmount: 0,
        },
      });
    await feedRow("collect-it-feed-1", "SZ", "U26/03861-SZ", "99887766-2-03");
    await feedRow("collect-it-feed-2", "SS", "U26/03862-SS", "99887766-2-03");
    await feedRow("collect-it-feed-3", "D", "D-2026-1", "99887766-2-03");
    await feedRow("collect-it-feed-4", "SZ", "MASIK-1", "11223344-2-03");
    assert.deepEqual(await repository.navNumbers("99887766"), ["U26/03861-SZ"]);
  });

  // a kötés második jele (kártya 285d8ffc): az ismert számla összege és szállítóneve
  it("gives the gross amount in cents and the supplier name of a known number, and nothing for another supplier or a storno", async () => {
    const row = (externalId: string, kindCode: string, tax: string) =>
      prisma.incomingBillingDocument.create({
        data: {
          source: "SZAMLAZZ",
          externalId,
          feedMessageId: "collect-it-feed-msg",
          feedReceivedAt: new Date("2026-10-05T14:31:00Z"),
          kindCode,
          documentNumber: "U26/04000-SZ",
          electronic: true,
          issueDate: new Date("2026-10-05T00:00:00Z"),
          currency: "HUF",
          supplierName: "Tisza 97 Kft.",
          supplierTaxNumber: tax,
          buyerName: "Acropora Kft.",
          netAmount: 57590,
          vatAmount: 15549,
          grossAmount: 73139,
          lines: [],
          vatSummary: [],
          payments: [],
          paymentsKnown: false,
          paidAmount: 0,
        },
      });
    await row("collect-it-feed-f1", "SZ", "99887766-2-03");
    assert.deepEqual(
      await repository.knownInvoiceFacts("U26/04000-SZ", "99887766"),
      { grossCents: [7313900], supplierNames: ["Tisza 97 Kft."] },
    );
    // another supplier's base number, and a number nobody knows
    assert.deepEqual(
      await repository.knownInvoiceFacts("U26/04000-SZ", "11223344"),
      { grossCents: [], supplierNames: [] },
    );
    assert.deepEqual(await repository.knownInvoiceFacts("MAS-1", "99887766"), {
      grossCents: [],
      supplierNames: [],
    });
  });

  // a feed új sora önmagában is újraolvasást ad: nem kell új terhelésre várni
  it("a new feed row since the last complete run makes the UNMATCHED re-read due", async () => {
    const run = await prisma.invoiceCollectionRun.create({
      data: {
        status: "APPLIED",
        trigger: "SCHEDULED",
        startedAt: new Date(),
        completedAt: new Date(),
        rulesVersion: INVOICE_COLLECTION_RULES_VERSION,
      },
    });
    try {
      const now = new Date(run.startedAt.getTime() + 1000);
      assert.equal(await repository.unmatchedRetryDue(now), false);
      await prisma.incomingBillingDocument.create({
        data: {
          source: "SZAMLAZZ",
          externalId: "collect-it-feed-5",
          feedMessageId: "collect-it-feed-msg",
          feedReceivedAt: new Date(),
          kindCode: "SZ",
          documentNumber: "U26/03999-SZ",
          electronic: true,
          issueDate: new Date("2026-10-06T00:00:00Z"),
          currency: "HUF",
          supplierName: "Tisza 97 Kft.",
          supplierTaxNumber: "99887766-2-03",
          buyerName: "Acropora Kft.",
          netAmount: 1000,
          vatAmount: 270,
          grossAmount: 1270,
          lines: [],
          vatSummary: [],
          payments: [],
          paymentsKnown: false,
          paidAmount: 0,
        },
      });
      assert.equal(await repository.unmatchedRetryDue(now), true);
    } finally {
      await prisma.invoiceCollectionRun.delete({ where: { id: run.id } });
    }
  });

  it("lets one run at a time", async () => {
    const first = await repository.startRun("MANUAL");
    await assert.rejects(repository.startRun("MANUAL"), /ALREADY_RUNNING/);
    await repository.finishRun(
      first,
      {
        filesSeen: 0,
        storedCount: 0,
        notInvoiceCount: 0,
        unmatchedCount: 0,
        ownInvoiceCount: 0,
        suggestedCount: 0,
        duplicateCount: 0,
        failedCount: 0,
      },
      "COLLECT_IT",
      true,
    );
    const second = await repository.startRun("MANUAL");
    await repository.finishRun(
      second,
      {
        filesSeen: 0,
        storedCount: 0,
        notInvoiceCount: 0,
        unmatchedCount: 0,
        ownInvoiceCount: 0,
        suggestedCount: 0,
        duplicateCount: 0,
        failedCount: 0,
      },
      "COLLECT_IT",
      true,
    );
  });

  /**
   * A JEV JAVASLATA ÉS A JÓVÁHAGYÁS (levél-válogatás terv, 4. szelet; acrobot
   * 25803), a valódi adatbázison. MI PIROSÍT: ha a javasolt dokumentum jelölt
   * lenne jóváhagyás előtt; ha a futás nem lenne SHOWN, illetve nem oldódna fel
   * (ACCEPTED, OVERRIDDEN); ha az elvetett dokumentum tartalma megmaradna; ha egy
   * már eldöntött javaslatról másodszor is lehetne dönteni.
   */
  it("a suggestion is not a candidate until accepted; accepted it is, rejected it goes to the pile with its PDF, and its run is resolved", async () => {
    const run = (id: string) =>
      prisma.decisionRun.create({
        data: {
          policyKey: "collect-it-letter",
          policyVersion: 1,
          projectionHash: id,
          optionsHash: "o",
          requestedModel: "m",
          exposure: "HIDDEN",
          status: "OK",
          entityType: "InvoiceCollectionFile",
          entityId: `INFO_MAIL:${id}:x.pdf`,
        },
        select: { id: true },
      });
    // az audit idegen kulccsal köt a User táblára: valódi felhasználó kell
    const user = await prisma.user.create({
      data: {
        email: "collect-it-reviewer@example.invalid",
        displayName: "Begyűjtés teszt",
        role: "OWNER",
        isActive: true,
      },
      select: { id: true },
    });
    const runA = await run("collect-it-sug-a");
    const runB = await run("collect-it-sug-b");
    const suggest = (externalId: string, decisionRunId: string) =>
      repository.store({
        source: "INFO_MAIL",
        externalId,
        fileName: "WR26-0220.pdf",
        sender: "invoice@waterro.lv",
        subject: "Invoice",
        receivedAt: new Date("2026-08-06T10:00:00Z"),
        content: Buffer.from(`%PDF-1.4 ${externalId}`),
        sha256: `${externalId}-sha`,
        read: false,
        kind: "INVOICE",
        importResult: null,
        textReading: { invoiceNumber: "WR26-0220", gross: "1063.00" },
        payee: "COMPANY",
        senderCheck: null,
        suggestion: { confidence: 0.9, decisionRunId },
      });
    const docA = await suggest("collect-it-sug-a", runA.id);
    const docB = await suggest("collect-it-sug-b", runB.id);

    const candidates = async () =>
      (
        await new MissingInvoicesRepository().candidates(
          "2026-08-01",
          "2026-08-31",
        )
      ).flatMap((d) => [d.id, ...(d.aliasIds ?? [])]);
    const exposure = async (id: string) =>
      (await prisma.decisionRun.findUniqueOrThrow({
        where: { id },
        select: { exposure: true, resolution: true, resolvedValue: true },
      })) as Record<string, unknown>;

    // javaslat: nem jelölt, a futás SHOWN, a sor SUGGESTED, a lista mutatja
    const before = await candidates();
    assert.equal(before.includes(docA), false);
    assert.equal(before.includes(docB), false);
    assert.deepEqual(await exposure(runA.id), {
      exposure: "SHOWN",
      resolution: null,
      resolvedValue: null,
    });
    const suggestions = new InvoiceCollectionSuggestionsRepository();
    assert.deepEqual(
      (await suggestions.list())
        .filter((row) => row.id === docA || row.id === docB)
        .map((row) => row.suggestionConfidence?.toString())
        .sort(),
      ["0.9", "0.9"],
    );

    // elfogadva: jelölt, a sor STORED, a futás ACCEPTED; másodszor nem dönthető
    assert.equal(await suggestions.accept(docA, user.id), true);
    assert.equal(await suggestions.accept(docA, user.id), false);
    assert.equal((await candidates()).includes(docA), true);
    const itemA = await prisma.invoiceCollectionItem.findFirstOrThrow({
      where: { externalId: "collect-it-sug-a" },
      select: { verdict: true, documentId: true },
    });
    assert.deepEqual(itemA, { verdict: "STORED", documentId: docA });
    assert.deepEqual(await exposure(runA.id), {
      exposure: "SHOWN",
      resolution: "ACCEPTED",
      resolvedValue: "BEJOVO_SZAMLA",
    });

    // elvetve: a dokumentum NEM törlődik, a "Nem számla" kupacba kerül a PDF-jével (Balázs 2026-12-05, t-20261205-nem-szamla-kupac);
    // a sor NOT_INVOICE (nem olvasódik újra), de a megmaradt dokumentumra mutat; a futás OVERRIDDEN
    const contentB = (
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: docB },
        select: { content: true },
      })
    ).content;
    assert.equal(await suggestions.reject(docB, user.id), true);
    assert.equal(await suggestions.reject(docB, user.id), false);
    const pileB = await prisma.incomingSupplierDocument.findUniqueOrThrow({
      where: { id: docB },
      select: {
        reviewState: true,
        reviewReason: true,
        reviewedByUserId: true,
        content: true,
      },
    });
    assert.deepEqual(
      {
        reviewState: pileB.reviewState,
        reviewReason: pileB.reviewReason,
        reviewedByUserId: pileB.reviewedByUserId,
      },
      {
        reviewState: "NOT_INVOICE",
        reviewReason: "REJECTED",
        reviewedByUserId: user.id,
      },
    );
    assert.deepEqual(Buffer.from(pileB.content), Buffer.from(contentB));
    assert.equal((await candidates()).includes(docB), false);
    const itemB = await prisma.invoiceCollectionItem.findFirstOrThrow({
      where: { externalId: "collect-it-sug-b" },
      select: { verdict: true, documentId: true },
    });
    assert.deepEqual(itemB, { verdict: "NOT_INVOICE", documentId: docB });
    assert.deepEqual(await exposure(runB.id), {
      exposure: "SHOWN",
      resolution: "OVERRIDDEN",
      resolvedValue: "NOT_INVOICE",
    });
  });
  /**
   * A "NEM SZÁMLA" KUPAC, A NYUGTA ÉS A MÁSOLAT A VALÓDI ADATBÁZISON (Balázs 2026-12-02, task t-20261202-javasolt-szamlak-szures). MI PIROSÍT: a kupacba tárolt
   * dokumentum a lista sora lenne; a nyugta külön sor lenne; a visszaállítás nem a listára tenné vissza, vagy kétszer is hatna; az elfogadás nem vinné a másolatot;
   * az elvetés a nyugtát és a másolatot TÖRÖLNÉ (a kupacba kell mennie, visszaállíthatóan); a kupac PDF-je nem lenne megnyitható.
   */
  it("keeps the pile, the receipt and the copy out of the list: the pile restores once, the decision carries the copy and the receipt", async () => {
    const user = await prisma.user.create({
      data: {
        email: "collect-it-reviewer-pile@example.invalid",
        displayName: "Begyűjtés teszt 3",
        role: "OWNER",
        isActive: true,
      },
      select: { id: true },
    });
    const keep = (
      externalId: string,
      sorted?: {
        reviewState: string;
        reviewReason?: string;
        mainDocumentId?: string;
      },
    ) =>
      repository.store({
        source: "INFO_MAIL",
        externalId,
        fileName: `${externalId}.pdf`,
        sender: "invoice@szallito.example",
        subject: "Invoice",
        receivedAt: new Date("2026-11-20T10:00:00Z"),
        content: Buffer.from(`%PDF-1.4 ${externalId}`),
        sha256: `${externalId}-sha`,
        read: false,
        kind: "INVOICE",
        importResult: null,
        textReading: { invoiceNumber: "PILE-1", gross: "10", currency: "EUR" },
        payee: "COMPANY",
        senderCheck: null,
        unassigned: true,
        ...(sorted ? { sorted } : {}),
        reason: "NO_MATCH",
      });
    const main = await keep("collect-it-pile-main");
    const pile = await keep("collect-it-pile-oc", {
      reviewState: "NOT_INVOICE",
      reviewReason: "ORDER_CONFIRMATION",
    });
    const receipt = await keep("collect-it-pile-receipt", {
      reviewState: "RECEIPT",
      mainDocumentId: main,
    });
    const copy = await keep("collect-it-pile-copy");
    const suggestions = new InvoiceCollectionSuggestionsRepository();
    const ours = [main, pile, receipt, copy];
    const listed = async () =>
      (await suggestions.list())
        .map((row) => row.id)
        .filter((id) => ours.includes(id));

    // a lista csak a döntésre váró sorokat adja: a kupac és a nyugta nem lista-sor
    assert.deepEqual((await listed()).sort(), [main, copy].sort());
    assert.deepEqual(
      (await suggestions.notInvoiceList())
        .filter((row) => row.id === pile)
        .map((row) => row.reviewReason),
      ["ORDER_CONFIRMATION"],
    );
    assert.equal((await suggestions.notInvoiceCount()) >= 1, true);
    assert.deepEqual(
      (await suggestions.receiptsOf([main])).map((row) => row.id),
      [receipt],
    );
    // a kupac PDF-je megnyitható (látni kell, mi az), a nyugtáé nem döntés tárgya
    assert.equal(
      (await suggestions.file(pile))?.fileName,
      "collect-it-pile-oc.pdf",
    );
    assert.equal(await suggestions.file(receipt), null);

    // visszaállítás: újra lista-sor, az ok törlődik; másodszor nem hat
    assert.equal(await suggestions.restore(pile, user.id), true);
    assert.equal(await suggestions.restore(pile, user.id), false);
    assert.deepEqual((await listed()).sort(), [main, copy, pile].sort());
    assert.deepEqual(
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: pile },
        select: { reviewState: true, reviewReason: true },
      }),
      { reviewState: "UNASSIGNED", reviewReason: null },
    );

    // elfogadás: a főlap rendes dokumentum, a másolat a melléklete (nem marad váró sor), a nyugta marad kötve
    assert.equal(await suggestions.accept(main, user.id, [copy]), true);
    assert.deepEqual(
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: copy },
        select: { reviewState: true, mainDocumentId: true },
      }),
      { reviewState: "COPY", mainDocumentId: main },
    );
    assert.deepEqual(
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: receipt },
        select: { reviewState: true, mainDocumentId: true },
      }),
      { reviewState: "RECEIPT", mainDocumentId: main },
    );
    assert.deepEqual(await listed(), [pile]);

    // elvetés: semmi nem törlődik. A főlap a kupacba kerül (REJECTED, t-20261205-nem-szamla-kupac), a nyugtája és a másolata is, a saját okukkal,
    // és mindegyik külön visszaállítható (barracuda, #3133)
    const main2 = await keep("collect-it-pile-main2");
    const receipt2 = await keep("collect-it-pile-receipt2", {
      reviewState: "RECEIPT",
      mainDocumentId: main2,
    });
    const copy2 = await keep("collect-it-pile-copy2");
    // a második sor is a tesztünké: a lista-szűrő (`listed`) ezeket is nézze
    ours.push(main2, receipt2, copy2);
    assert.equal(await suggestions.reject(main2, user.id, [copy2]), true);
    assert.deepEqual(
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: main2 },
        select: { reviewState: true, reviewReason: true },
      }),
      { reviewState: "NOT_INVOICE", reviewReason: "REJECTED" },
    );
    for (const id of [receipt2, copy2])
      assert.deepEqual(
        await prisma.incomingSupplierDocument.findUniqueOrThrow({
          where: { id },
          select: {
            reviewState: true,
            reviewReason: true,
            mainDocumentId: true,
          },
        }),
        {
          reviewState: "NOT_INVOICE",
          reviewReason: "REJECTED_WITH_MAIN",
          mainDocumentId: null,
        },
      );
    assert.equal(await suggestions.restore(copy2, user.id), true);
    assert.deepEqual((await listed()).sort(), [pile, copy2].sort());
    // az elvetett főlap is visszahozható: újra döntésre váró sor, egyszer
    assert.equal(await suggestions.restore(main2, user.id), true);
    assert.equal(await suggestions.restore(main2, user.id), false);
    assert.deepEqual((await listed()).sort(), [pile, copy2, main2].sort());
  });
  /**
   * A NEM PÁROSODOTT FÁJL TÁROLÁSA (acrobot 35522/35529; Balázs 12:53 UTC: a PDF
   * a könyvelői csomagba kell), a valódi adatbázison. MI PIROSÍT: ha az
   * `UNASSIGNED` dokumentum jelölt lenne döntés előtt; ha a sora nem UNMATCHED
   * maradna (az újraolvasás ezt keresi); ha az előléptetés másodszor is hatna,
   * vagy nem UNASSIGNED dokumentumon; ha az elfogadás nem tenne jelöltté és
   * STORED-dá; ha az elvetés után a tartalom NEM maradna meg (2026-12-05 óta a kupacba kerül).
   */
  it("keeps an untied file UNASSIGNED: not a candidate, promotable once, accepted it is a candidate, rejected it goes to the pile", async () => {
    const user = await prisma.user.create({
      data: {
        email: "collect-it-reviewer-unassigned@example.invalid",
        displayName: "Begyűjtés teszt 2",
        role: "OWNER",
        isActive: true,
      },
      select: { id: true },
    });
    // kártya e09190c8: egy illeszkedett, de emberre hagyó szabály; a B fájl az okával tárolódik
    const refusingRule = await prisma.incomingSupplierRule.create({
      data: {
        kind: "TAX",
        taxKey: "DE152405660",
        senderDomain: "szallito.example",
        label: "collect-it-szallito",
      },
      select: { id: true },
    });
    const keep = (externalId: string) =>
      repository.store({
        source: "INFO_MAIL",
        externalId,
        fileName: "RE67456.pdf",
        sender: "invoice@szallito.example",
        subject: "Ihre Rechnung",
        receivedAt: new Date("2026-08-06T10:00:00Z"),
        content: Buffer.from(`%PDF-1.4 ${externalId}`),
        sha256: `${externalId}-sha`,
        read: false,
        kind: "INVOICE",
        importResult: null,
        textReading: { invoiceNumber: "RE67456", gross: "1063.00" },
        payee: "NOT_COMPANY",
        senderCheck: null,
        unassigned: true,
        ruleRefusal:
          externalId === "collect-it-un-b"
            ? { reason: "OUTLIER", ruleId: refusingRule.id }
            : null,
      });
    const docA = await keep("collect-it-un-a");
    const docB = await keep("collect-it-un-b");
    const docC = await keep("collect-it-un-c");
    const candidates = async () =>
      (
        await new MissingInvoicesRepository().candidates(
          "2026-08-01",
          "2026-08-31",
        )
      ).flatMap((d) => [d.id, ...(d.aliasIds ?? [])]);
    const item = (externalId: string) =>
      prisma.invoiceCollectionItem.findFirstOrThrow({
        where: { externalId },
        select: { verdict: true, documentId: true },
      });

    // tárolva, de nem jelölt; a sora UNMATCHED és a dokumentumra mutat
    const before = await candidates();
    for (const id of [docA, docB, docC])
      assert.equal(before.includes(id), false);
    assert.deepEqual(await item("collect-it-un-a"), {
      verdict: "UNMATCHED",
      documentId: docA,
    });
    assert.deepEqual(
      (await repository.documentsByContent("collect-it-un-a-sha")).map(
        (copy) => ({ id: copy.id, reviewState: copy.reviewState }),
      ),
      [{ id: docA, reviewState: "UNASSIGNED" }],
    );
    const suggestions = new InvoiceCollectionSuggestionsRepository();
    assert.deepEqual(
      (await suggestions.list())
        .filter((row) => [docA, docB, docC].includes(row.id))
        .map((row) => [row.reviewState, row.suggestionConfidence])
        .sort(),
      Array(3).fill(["UNASSIGNED", null]),
    );
    // az ok a dokumentumon áll, a lista a szabály nevével adja; a többinél nincs ok
    const refusals = async () =>
      (await suggestions.list())
        .filter((row) => [docA, docB, docC].includes(row.id))
        .map((row) => [row.id, row.ruleRefusal, row.ruleRefusalLabel]);
    assert.deepEqual(
      (await refusals()).sort(),
      [
        [docA, null, null],
        [docB, "OUTLIER", "collect-it-szallito"],
        [docC, null, null],
      ].sort(),
    );

    // előléptetés: rendes begyűjtött dokumentum, STORED sor; másodszor nem hat
    const tiedInput = {
      source: "INFO_MAIL" as const,
      externalId: "collect-it-un-a",
      fileName: "RE67456.pdf",
      sender: "invoice@szallito.example",
      subject: "Ihre Rechnung",
      receivedAt: new Date("2026-08-06T10:00:00Z"),
      content: Buffer.from("%PDF-1.4 collect-it-un-a"),
      sha256: "collect-it-un-a-sha",
      read: false,
      kind: "INVOICE" as const,
      importResult: null,
      textReading: { invoiceNumber: "SZ-2026/0815", numberFrom: "NAV" },
      payee: "COMPANY",
      senderCheck: null,
    };
    assert.equal(await repository.promote(docA, tiedInput), docA);
    assert.equal(await repository.promote(docA, tiedInput), null);

    // a friss olvasat (kártya f7ece26b) a még UNASSIGNED példányra ír, az előléptetettre nem
    const readingOf = async (id: string) =>
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id },
        select: { textReading: true, payeeCheck: true },
      });
    const fresh = { invoiceNumber: "B-1", gross: "7.04", currency: "EUR" };
    await repository.refreshUnassignedReading(docB, fresh, "COMPANY");
    assert.deepEqual(await readingOf(docB), {
      textReading: fresh,
      payeeCheck: "COMPANY",
    });
    // a mai újraolvasás a mai okot írja: itt egy szabály sem tartotta vissza, tehát a régi ok törlődik
    assert.deepEqual(
      (await refusals()).find(([id]) => id === docB),
      [docB, null, null],
    );
    await repository.refreshUnassignedReading(docB, fresh, "COMPANY", {
      reason: "NEW_CURRENCY",
      ruleId: refusingRule.id,
    });
    assert.deepEqual(
      (await refusals()).find(([id]) => id === docB),
      [docB, "NEW_CURRENCY", "collect-it-szallito"],
    );
    // a kézi vevő-jelölés (markPayee) megmarad: az olvasat frissül, a jelölt vevő nem (barracuda, #2489)
    const markedAt = new Date("2026-11-12T20:00:00Z");
    await prisma.incomingSupplierDocument.update({
      where: { id: docC },
      data: { payeeCheck: "COMPANY", payeeMarkedAt: markedAt },
    });
    await repository.refreshUnassignedReading(docC, fresh, "NOT_COMPANY");
    assert.deepEqual(
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: docC },
        select: { textReading: true, payeeCheck: true, payeeMarkedAt: true },
      }),
      { textReading: fresh, payeeCheck: "COMPANY", payeeMarkedAt: markedAt },
    );
    const promotedReading = await readingOf(docA);
    await repository.refreshUnassignedReading(
      docA,
      { invoiceNumber: "NEM-IRHATO", gross: "1", currency: "EUR" },
      "NOT_COMPANY",
    );
    assert.deepEqual(await readingOf(docA), promotedReading);
    assert.equal((await candidates()).includes(docA), true);
    assert.deepEqual(await item("collect-it-un-a"), {
      verdict: "STORED",
      documentId: docA,
    });
    assert.equal(
      (
        await prisma.incomingSupplierDocument.findUniqueOrThrow({
          where: { id: docA },
          select: { payeeCheck: true },
        })
      ).payeeCheck,
      "COMPANY",
    );
    assert.deepEqual(
      (await repository.documentsByContent("collect-it-un-a-sha")).map(
        (copy) => ({ id: copy.id, reviewState: copy.reviewState }),
      ),
      [{ id: docA, reviewState: null }],
    );

    // elfogadva: jelölt, a sor STORED; másodszor nem dönthető
    assert.equal(await suggestions.accept(docB, user.id), true);
    assert.equal(await suggestions.accept(docB, user.id), false);
    assert.equal((await candidates()).includes(docB), true);
    assert.deepEqual(await item("collect-it-un-b"), {
      verdict: "STORED",
      documentId: docB,
    });

    // elvetve: a tartalom megmarad, a kupacba kerül (t-20261205-nem-szamla-kupac), a sor NOT_INVOICE; másodszor nem dönthető
    assert.equal(await suggestions.reject(docC, user.id), true);
    assert.equal(await suggestions.reject(docC, user.id), false);
    assert.deepEqual(
      await prisma.incomingSupplierDocument.findUniqueOrThrow({
        where: { id: docC },
        select: { reviewState: true, reviewReason: true },
      }),
      { reviewState: "NOT_INVOICE", reviewReason: "REJECTED" },
    );
    assert.equal((await candidates()).includes(docC), false);
    assert.deepEqual(await item("collect-it-un-c"), {
      verdict: "NOT_INVOICE",
      documentId: docC,
    });
  });

  /*
    AZ UNMATCHED OKA AZ ADATBÁZISBAN (task os-hianyzo-szamlak-unpaid). MI PIROSÍT: az ok nem íródik a sorra; az újraolvasás nem írja
    felül az új okkal; a tárolt (STORED) sor megtartja a régi, már nem igaz okot; az UNASSIGNED tárolás nem viszi a sorra az okot;
    az előléptetés (`promote`) nem törli.
  */
  it("keeps the reason of an UNMATCHED row, rewrites it on a re-read, and clears it once the file is stored", async () => {
    const row = (externalId: string, fileName: string) =>
      prisma.invoiceCollectionItem.findUniqueOrThrow({
        where: {
          source_externalId_fileName: {
            source: "INFO_MAIL",
            externalId,
            fileName,
          },
        },
        select: { verdict: true, reason: true },
      });
    await repository.record(
      "INFO_MAIL",
      "collect-it-why1",
      "W.pdf",
      "UNMATCHED",
      "collect-it-why-sha",
      "NUMBER_NOT_KNOWN",
    );
    assert.deepEqual(await row("collect-it-why1", "W.pdf"), {
      verdict: "UNMATCHED",
      reason: "NUMBER_NOT_KNOWN",
    });
    await repository.record(
      "INFO_MAIL",
      "collect-it-why1",
      "W.pdf",
      "UNMATCHED",
      "collect-it-why-sha",
      "NUMBER_NOT_CORROBORATED",
    );
    assert.equal(
      (await row("collect-it-why1", "W.pdf")).reason,
      "NUMBER_NOT_CORROBORATED",
    );
    await repository.store(
      doc("collect-it-why1", "W.pdf", "collect-it-why-sha"),
    );
    assert.deepEqual(await row("collect-it-why1", "W.pdf"), {
      verdict: "STORED",
      reason: null,
    });

    const unassigned = {
      source: "INFO_MAIL" as const,
      externalId: "collect-it-why2",
      fileName: "W2.pdf",
      sender: "invoice@szallito.example",
      subject: "Ihre Rechnung",
      receivedAt: new Date("2026-08-06T10:00:00Z"),
      content: Buffer.from("%PDF-1.4 collect-it-why2"),
      sha256: "collect-it-why2-sha",
      read: false,
      kind: "INVOICE" as const,
      importResult: null,
      textReading: { invoiceNumber: "RE67456", gross: "1063.00" },
      payee: "NOT_COMPANY",
      senderCheck: null,
    };
    const documentId = await repository.store({
      ...unassigned,
      unassigned: true,
      reason: "NO_NUMBER_READ",
    });
    assert.deepEqual(await row("collect-it-why2", "W2.pdf"), {
      verdict: "UNMATCHED",
      reason: "NO_NUMBER_READ",
    });
    assert.equal(await repository.promote(documentId, unassigned), documentId);
    assert.deepEqual(await row("collect-it-why2", "W2.pdf"), {
      verdict: "STORED",
      reason: null,
    });
  });
});

import "reflect-metadata";

import { nincsMaradek } from "../../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import type { SzamlazzAgentClient } from "../../integrations/szamlazz/szamlazz-agent.client.js";
import type { SzamlazzCredentialProvider } from "../../integrations/szamlazz/szamlazz-credential.provider.js";
import type { DocumentStore } from "../../service-assets/document-store/document-store.js";
import type { BillingDocumentEmailDraftService } from "../billing-document-email-draft.service.js";
import type { BillingDocumentEmailService } from "../billing-document-email.service.js";
import { BillingDocumentIssueRepository } from "../billing-document-issue.repository.js";
import { BillingDocumentIssueService } from "../billing-document-issue.service.js";
import { BillingDocumentStockRepository } from "../billing-document-stock.repository.js";
import { BillingDocumentsRepository } from "../billing-documents.repository.js";
import { BillingDocumentsService } from "../billing-documents.service.js";
import type { BillingDocumentDraftDto } from "../dto/billing-document-draft.dto.js";
import { ProformaAutoAdvanceRepository } from "./proforma-auto-advance.repository.js";
import { AUTO_ADVANCE_ACTOR_ID } from "./proforma-auto-advance.rules.js";
import { ProformaAutoAdvanceService } from "./proforma-auto-advance.service.js";

/**
 * A KIFIZETETT DÍJBEKÉRŐ AUTOMATIKUS ELŐLEGSZÁMLÁJA VALÓDI ADATBÁZISON, HAMIS SZÁMLÁZZ.HU-VAL (kártya ac1ac9b8). Amit csak adatbázis
 * bizonyít: a seedelt rendszer-szereplő megvan; két egyidejű kör egy díjbekérőhöz EGY kiállítást indít (a foglalás az elsődleges
 * kulcson); a teljesítés és a határidő a feed fizetési napja; egy elbukott kísérlet a következő körben nem ismétlődik; a webshop
 * rendelés díjbekérője, egy ember által nyitott előleg-vázlat és egy fizetetlen díjbekérő kimarad; a Számlázz.hu-ban álló idegen
 * számla megállítja.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "AUTOELOLEG";
const NOW = new Date("2099-05-20T10:00:00Z");
const PAID_ON = "2099-05-19";

async function removeLeftovers() {
  await prisma.externalBillingDocument.deleteMany({
    where: { externalId: { startsWith: PREFIX } },
  });
  await prisma.invoice.deleteMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { startsWith: PREFIX.toLowerCase() } },
  });
}

describe(
  "a kifizetett díjbekérő automatikus előlegszámlája",
  { skip: gate.mode === "skip" },
  () => {
    const drafts = new BillingDocumentsService(
      new BillingDocumentsRepository(),
    );
    let calls = 0;
    let failNext = false;
    const client: SzamlazzAgentClient = {
      generateInvoice: async () => {
        calls++;
        if (failNext) {
          failNext = false;
          return {
            successful: false,
            errorCode: "57",
            errorMessage: "Teszt-elutasítás",
          } as never;
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
        return {
          successful: true,
          invoiceNumber: `${PREFIX}-E-${calls}`,
          netTotal: 2350,
          grossTotal: 2985,
          pdf: Buffer.from("%PDF-1.4 teszt"),
        };
      },
    };
    const issuing = new BillingDocumentIssueService(
      new BillingDocumentsRepository(),
      new BillingDocumentIssueRepository(),
      {
        resolve: async () => ({
          agentKey: "it-key",
          source: "database",
          revision: "db:1",
        }),
      } as unknown as SzamlazzCredentialProvider,
      { put: async () => undefined } as unknown as DocumentStore,
      new BillingDocumentStockRepository(),
      { of: async () => null } as never,
      client,
      { BILLING_ISSUE_ENABLED: "true" },
    );
    // the mail is a fake: the sending path has its own suite; here what matters is that it is asked, once, to the buyer
    const sent: { id: string; to: string[] }[] = [];
    let mailFails = false;
    const email = {
      send: async (id: string, input: { to: string[] }) => {
        if (mailFails) throw new Error("SMTP teszt-hiba");
        sent.push({ id, to: input.to });
        return {};
      },
    } as unknown as BillingDocumentEmailService;
    const letters = {
      draft: async () => ({
        source: "default",
        subject: "Acropora – {{document_number}}",
        body: "Teszt",
        bodyHtml: null,
        variables: [],
      }),
    } as unknown as BillingDocumentEmailDraftService;
    const service = (mode: string) =>
      new ProformaAutoAdvanceService(
        new ProformaAutoAdvanceRepository(),
        drafts,
        issuing,
        email,
        letters,
        { BILLING_AUTO_ADVANCE: mode },
      );
    let user: AuthenticatedUser;
    let customerId = "";
    let serial = 0;

    const dto = (over: Partial<BillingDocumentDraftDto> = {}) =>
      ({
        documentType: "PROFORMA",
        // a díjbekérőnek nincs formátuma (`getDocumentCapabilities("PROFORMA").formats` üres)
        invoiceFormat: null,
        customerId,
        fulfillmentDate: null,
        dueDate: "2099-05-25",
        paymentMethod: "Átutalás",
        currency: "HUF",
        language: "hu",
        reference: null,
        note: null,
        sourceType: null,
        sourceId: null,
        lines: [
          {
            productId: null,
            description: "Előleg, teszt",
            quantity: "1.5",
            unit: "db",
            unitNet: "1566.93",
            vatRatePercent: "27",
            discountPercent: null,
            comment: null,
          },
        ],
        ...over,
      }) as BillingDocumentDraftDto;

    /** An issued proforma, and its feed row: paid (to its gross) on `paidOn`, or `null` paid. */
    async function proforma(
      options: { paidOn?: string | null; webshop?: boolean } = {},
    ): Promise<{ id: string; number: string }> {
      const number = `${PREFIX}-D-${++serial}`;
      const draft = await drafts.create(
        dto({ id: `${PREFIX.toLowerCase()}-${serial}` } as never),
        user,
      );
      const row = await prisma.invoice.update({
        where: { id: draft.id },
        data: {
          status: "ISSUED",
          invoiceNumber: number,
          issueDate: new Date("2099-05-15T12:00:00Z"),
          createdAt: new Date("2099-05-15T12:00:00Z"),
          ...(options.webshop
            ? { sourceType: "WEBSHOP_ORDER", sourceId: "order_it" }
            : {}),
        },
        select: { grossAmount: true },
      });
      const paidOn = options.paidOn === undefined ? PAID_ON : options.paidOn;
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}-${number}`,
          documentNumber: number,
          feedMessageId: `${PREFIX}-${number}`,
          feedReceivedAt: new Date("2099-05-19T12:00:00Z"),
          kindCode: "D",
          electronic: false,
          issueDate: new Date("2099-05-15T00:00:00Z"),
          currency: "HUF",
          customerName: `${PREFIX} partner`,
          netAmount: new Prisma.Decimal(2350),
          vatAmount: new Prisma.Decimal(635),
          grossAmount: row.grossAmount!,
          lines: [],
          paymentsKnown: true,
          paidAmount: paidOn ? row.grossAmount! : new Prisma.Decimal(0),
          lastPaymentDate: paidOn ? new Date(`${paidOn}T00:00:00Z`) : null,
        },
      });
      return { id: draft.id, number };
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      user = {
        id: (
          await prisma.user.create({
            data: {
              email: `${PREFIX.toLowerCase()}-actor@example.invalid`,
              displayName: `${PREFIX} aktor`,
              role: "OWNER",
            },
            select: { id: true },
          })
        ).id,
      } as AuthenticatedUser;
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}-C1`,
            type: "PERSON",
            displayName: `${PREFIX} partner`,
            email: "szamla@example.invalid",
            addresses: {
              create: {
                type: "BILLING",
                isDefault: true,
                postalCode: "1146",
                city: "Budapest",
                line1: "Állatkerti krt. 6-12.",
              },
            },
          },
          select: { id: true },
        })
      ).id;
    });

    beforeEach(async () => {
      calls = 0;
      failNext = false;
      sent.length = 0;
      mailFails = false;
      await prisma.externalBillingDocument.deleteMany({
        where: { externalId: { startsWith: PREFIX } },
      });
      await prisma.invoice.deleteMany({ where: { customerId } });
    });

    after(async () => {
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "a suite bizonylatai bent maradtak",
          darab: await prisma.invoice.count({
            where: { customer: { customerNumber: { startsWith: PREFIX } } },
          }),
        },
        {
          nev: "a suite feed-sorai bent maradtak",
          darab: await prisma.externalBillingDocument.count({
            where: { externalId: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite partnerei bent maradtak",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite felhasználói bent maradtak",
          darab: await prisma.user.count({
            where: { email: { startsWith: PREFIX.toLowerCase() } },
          }),
        },
      ]);
    });

    it("the seeded actor exists, without a password, with the least role", async () => {
      const actor = await prisma.user.findUniqueOrThrow({
        where: { id: AUTO_ADVANCE_ACTOR_ID },
        select: { passwordHash: true, role: true, isActive: true },
      });
      assert.deepEqual(actor, {
        passwordHash: null,
        role: "VIEWER",
        isActive: true,
      });
    });

    it("two rounds at once issue ONE advance, linked to the proforma, fulfilled and due on the payment day; a later round adds none", async () => {
      const paid = await proforma();
      const [a, b] = await Promise.all([
        service("on").runOnce(NOW, paid.id),
        service("on").runOnce(NOW, paid.id),
      ]);
      const outcomes = [a, b]
        .flatMap((run) => (run.kind === "ran" ? run.lines : []))
        .map((line) => line.outcome)
        .sort();
      assert.ok(
        outcomes.filter((outcome) => outcome === "ISSUED").length === 1,
        outcomes.join(","),
      );
      assert.equal(calls, 1);
      const advances = await prisma.invoice.findMany({
        where: { proformaInvoiceId: paid.id },
        select: {
          documentType: true,
          status: true,
          fulfillmentDate: true,
          dueDate: true,
          createdByUserId: true,
        },
      });
      assert.equal(advances.length, 1);
      assert.equal(advances[0]!.documentType, "ADVANCE_INVOICE");
      assert.equal(advances[0]!.status, "ISSUED");
      assert.equal(
        advances[0]!.fulfillmentDate?.toISOString().slice(0, 10),
        PAID_ON,
      );
      assert.equal(advances[0]!.dueDate?.toISOString().slice(0, 10), PAID_ON);
      assert.equal(advances[0]!.createdByUserId, AUTO_ADVANCE_ACTOR_ID);
      const mark = await prisma.proformaAutoAdvance.findUniqueOrThrow({
        where: { proformaId: paid.id },
      });
      assert.equal(mark.state, "ISSUED");
      assert.equal(mark.error, null);
      // sent once, to the buyer, the advance itself
      const advanceId = (
        await prisma.invoice.findFirstOrThrow({
          where: { proformaInvoiceId: paid.id },
          select: { id: true },
        })
      ).id;
      assert.deepEqual(sent, [
        { id: advanceId, to: ["szamla@example.invalid"] },
      ]);
      // the next round: the proforma has its advance and its mark, nothing new
      const again = await service("on").runOnce(NOW);
      assert.deepEqual(
        again.kind === "ran"
          ? again.lines.filter((line) => line.proformaId === paid.id)
          : [],
        [],
      );
      assert.equal(calls, 1);
    });

    it("a refused issue is written on its mark, and the next round does not try again", async () => {
      const paid = await proforma();
      failNext = true;
      const first = await service("on").runOnce(NOW, paid.id);
      assert.equal(
        first.kind === "ran" ? first.lines[0]?.outcome : null,
        "FAILED",
      );
      const mark = await prisma.proformaAutoAdvance.findUniqueOrThrow({
        where: { proformaId: paid.id },
      });
      assert.equal(mark.state, "FAILED");
      assert.ok(mark.error && mark.error.length > 0);
      await service("on").runOnce(NOW, paid.id);
      assert.equal(calls, 1);
    });

    it("a mail that does not go out leaves the advance issued, the reason on the mark, and is not retried", async () => {
      const paid = await proforma();
      mailFails = true;
      const run = await service("on").runOnce(NOW, paid.id);
      const line = run.kind === "ran" ? run.lines[0] : null;
      assert.equal(line?.outcome, "ISSUED");
      const mark = await prisma.proformaAutoAdvance.findUniqueOrThrow({
        where: { proformaId: paid.id },
      });
      assert.equal(mark.state, "ISSUED");
      assert.match(mark.error ?? "", /kiállítva, de a levél nem ment ki/);
      mailFails = false;
      await service("on").runOnce(NOW, paid.id);
      assert.deepEqual(sent, []);
      assert.equal(calls, 1);
    });

    it("leaves out: unpaid, a webshop order's proforma, one with a person's advance draft, one paid too long ago", async () => {
      const unpaid = await proforma({ paidOn: null });
      const webshop = await proforma({ webshop: true });
      const drafted = await proforma();
      await drafts.advanceFromProforma(drafted.id, user);
      const old = await proforma({ paidOn: "2099-03-01" });
      const run = await service("on").runOnce(NOW);
      const mine = (id: string) =>
        run.kind === "ran"
          ? run.lines.filter((line) => line.proformaId === id)
          : [];
      assert.deepEqual(
        mine(unpaid.id).map((line) => line.outcome),
        ["SKIPPED"],
      );
      assert.deepEqual(mine(webshop.id), []);
      assert.deepEqual(mine(drafted.id), []);
      assert.deepEqual(
        mine(old.id).map((line) => ("reason" in line ? line.reason : null)),
        ["TOO_OLD"],
      );
      assert.equal(calls, 0);
      assert.equal(
        await prisma.proformaAutoAdvance.count({
          where: { proforma: { customerId } },
        }),
        0,
      );
    });

    it("observe names what it would issue, and claims and issues nothing", async () => {
      const paid = await proforma();
      const run = await service("observe").runOnce(NOW, paid.id);
      assert.deepEqual(run.kind === "ran" ? run.lines : [], [
        { proformaId: paid.id, outcome: "WOULD_ISSUE", paidOn: PAID_ON },
      ]);
      assert.equal(calls, 0);
      assert.equal(
        await prisma.proformaAutoAdvance.count({
          where: { proformaId: paid.id },
        }),
        0,
      );
    });

    it("a foreign Számlázz.hu invoice naming the proforma stops it, on its mark", async () => {
      const paid = await proforma();
      await prisma.szamlazzFeedMessage.create({
        data: {
          kind: "SZAMLAKI",
          externalId: `${PREFIX}-idegen`,
          sha256: `${PREFIX}-idegen`,
          body: `<szamla><megjegyzes>Díjbekérő: ${paid.number}</megjegyzes></szamla>`,
          receivedAt: new Date("2099-05-19T13:00:00Z"),
        },
      });
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}-idegen`,
          documentNumber: `${PREFIX}-AUTOKASSZA-1`,
          feedMessageId: `${PREFIX}-idegen`,
          feedReceivedAt: new Date("2099-05-19T13:00:00Z"),
          kindCode: "ES",
          electronic: false,
          issueDate: new Date("2099-05-19T00:00:00Z"),
          currency: "HUF",
          customerName: `${PREFIX} partner`,
          netAmount: new Prisma.Decimal(2350),
          vatAmount: new Prisma.Decimal(635),
          grossAmount: new Prisma.Decimal(2985),
          lines: [],
        },
      });
      try {
        const run = await service("on").runOnce(NOW, paid.id);
        const line = run.kind === "ran" ? run.lines[0] : null;
        assert.equal(line?.outcome, "FAILED");
        assert.match(
          line && "error" in line ? line.error : "",
          new RegExp(`${PREFIX}-AUTOKASSZA-1`),
        );
        assert.equal(calls, 0);
        // the stop came before any advance existed: only the mark keeps the next rounds off it, even once the foreign
        // invoice is gone (a retry is the person's, by the button)
        await prisma.externalBillingDocument.deleteMany({
          where: { externalId: `${PREFIX}-idegen` },
        });
        const later = await service("on").runOnce(NOW, paid.id);
        assert.deepEqual(later.kind === "ran" ? later.lines : null, []);
        assert.equal(calls, 0);
        assert.equal(
          await prisma.invoice.count({ where: { proformaInvoiceId: paid.id } }),
          0,
        );
      } finally {
        await prisma.szamlazzFeedMessage.deleteMany({
          where: { externalId: `${PREFIX}-idegen` },
        });
      }
    });
  },
);

import "reflect-metadata";

import { nincsMaradek } from "../common/takaritas-leltar.js";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import type { SzamlazzAgentClient } from "../integrations/szamlazz/szamlazz-agent.client.js";
import type { SzamlazzCredentialProvider } from "../integrations/szamlazz/szamlazz-credential.provider.js";
import type { DocumentStore } from "../service-assets/document-store/document-store.js";
import { BillingDocumentIssueRepository } from "./billing-document-issue.repository.js";
import { BillingDocumentIssueService } from "./billing-document-issue.service.js";
import { BillingDocumentStockRepository } from "./billing-document-stock.repository.js";
import { BillingDocumentListRepository } from "./billing-document-list.repository.js";
import { BillingDocumentsRepository } from "./billing-documents.repository.js";
import { BillingDocumentsService } from "./billing-documents.service.js";
import type { BillingDocumentDraftDto } from "./dto/billing-document-draft.dto.js";

/**
 * A LISTA VALÓDI ADATBÁZISON. Amit csak adatbázis bizonyít: a hatókör a
 * részleteké (egy bejövő és egy nem a modulból jövő kimenő sor ugyanannál a
 * partnernél NEM kerül a listára); a kiállított sor a pillanatkép nevét viseli,
 * a vázlat a partner mai nevét; a keresés a partner mai nevére és a
 * kiállításkori névre is talál; a
 * lapozás darabszáma a szűrt halmazé; és a részletek ugyanezt a vevőt és
 * végösszeget mutatják, a tárolt PDF-fel.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "SZAMLLIST";

async function removeLeftovers() {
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
  "a számlázási bizonylatok listája",
  { skip: gate.mode === "skip" },
  () => {
    const drafts = new BillingDocumentsService(
      new BillingDocumentsRepository(),
    );
    const client: SzamlazzAgentClient = {
      generateInvoice: async () => ({
        successful: true,
        invoiceNumber: `${PREFIX}-2026-1`,
        netTotal: 2350,
        grossTotal: 2985,
        pdf: Buffer.from("%PDF-1.4 teszt"),
      }),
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
    const list = new BillingDocumentListRepository();
    let user: AuthenticatedUser;
    let customerId = "";
    let issuedId = "";
    let draftId = "";

    const dto = () =>
      ({
        documentType: "INVOICE",
        invoiceFormat: "ELECTRONIC",
        customerId,
        fulfillmentDate: "2026-09-30",
        dueDate: "2026-10-08",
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
            description: "Tropic Marin Pro-Reef 25 kg",
            quantity: "1.5",
            unit: "db",
            unitNet: "1566.93",
            vatRatePercent: "27",
            discountPercent: null,
            comment: null,
          },
        ],
      }) as BillingDocumentDraftDto;

    const page = (q: string, extra: object = {}) =>
      list.list({ page: 1, pageSize: 25, q, ...extra });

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
            type: "COMPANY",
            displayName: `${PREFIX} régi név`,
            taxNumber: "12345678-2-42",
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

      const toIssue = await drafts.create(dto(), user);
      issuedId = (await issuing.issue(toIssue.id, toIssue.updatedAt, user)).id;
      draftId = (await drafts.create(dto(), user)).id;

      // Két sor ugyanannál a partnernél, ami NEM a modulé: egy bejövő, és
      // egy kimenő, forrás-típus nélkül (a modul előtti sor). A részletek
      // egyiket sem nyitják meg, tehát a listán sem állhatnak.
      for (const direction of ["INBOUND", "OUTBOUND"] as const) {
        await prisma.invoice.create({
          data: {
            direction,
            source: "SZAMLAZZ",
            status: "ISSUED",
            invoiceNumber: `${PREFIX}-KIVUL-${direction}`,
            partnerName: `${PREFIX} régi név`,
            customerId,
          },
        });
      }

      // A partner átnevezése a kiállítás UTÁN: a kiállított sornak a régi
      // nevet kell mutatnia, a vázlatnak az újat.
      await prisma.customer.update({
        where: { id: customerId },
        data: { displayName: `${PREFIX} új név` },
      });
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

    it("lists only the module's own rows, draft first", async () => {
      const result = await page(PREFIX);
      assert.deepEqual(
        result.items.map((item) => item.id),
        [draftId, issuedId],
      );
      assert.equal(result.pagination.totalItems, 2);
    });

    it("keeps the issued buyer's name, and shows the draft's partner as it is today", async () => {
      const byId = new Map(
        (await page(PREFIX)).items.map((item) => [item.id, item]),
      );
      const issued = byId.get(issuedId);
      const draft = byId.get(draftId);
      assert.equal(issued?.customerName, `${PREFIX} régi név`);
      assert.equal(issued?.documentNumber, `${PREFIX}-2026-1`);
      assert.equal(issued?.grossAmount, "2985");
      assert.equal(issued?.opens, "DETAIL");
      assert.equal(draft?.customerName, `${PREFIX} új név`);
      assert.equal(draft?.documentNumber, null);
      assert.equal(draft?.grossAmount, "2985");
      assert.equal(draft?.opens, "EDITOR");
    });

    it("finds every document of a partner by today's name, and the issued one by the name it was issued to", async () => {
      // A mai név a partner összes bizonylatát hozza (a kiállítottat is, a
      // partner-kapcsolaton át); a régi név csak a pillanatkép nevét viselő
      // kiállított sort.
      assert.deepEqual(
        (await page(`${PREFIX} új`)).items.map((item) => item.id),
        [draftId, issuedId],
      );
      assert.deepEqual(
        (await page(`${PREFIX} RÉGI`)).items.map((item) => item.id),
        [issuedId],
      );
    });

    it("opens the issued row with the snapshot buyer, the printed total and its PDF", async () => {
      const detail = await drafts.detail(issuedId);
      assert.equal(detail.customerSource, "ISSUED_SNAPSHOT");
      assert.equal(detail.customer?.name, `${PREFIX} régi név`);
      assert.equal(detail.totals.grossAmount, "2985");
      assert.equal(detail.issueDate?.length, 10);
      assert.deepEqual(detail.pdf, { available: true });
      assert.equal(detail.delivery?.canResend, true);
      const draft = await drafts.detail(draftId);
      assert.equal(draft.customerSource, "DRAFT_PARTNER");
      assert.equal(draft.customer?.name, `${PREFIX} új név`);
      assert.equal(draft.totals.grossAmount, "2985");
    });

    /**
     * A SZÁMLASZÁM ELŐTAGJA (Luca, 2026-12-16), valódi adatbázison: a kiállított szám (`SZAMLLIST-2026-1`) előtagja `SZAMLLIST`; a szám nélküli
     * vázlat előtag-szűrővel nem jön; egy rövidebb előtag (`SZAMLL`) nem hozza a hosszabb, ismert előtag számait; a választék tartalmazza.
     */
    it("filters by the number's prefix, exactly, and offers the prefixes found", async () => {
      const hit = await page(PREFIX, { numberPrefix: PREFIX });
      assert.deepEqual(
        hit.items.map((item) => item.id),
        [issuedId],
      );
      assert.equal(hit.pagination.totalItems, 1);
      const lower = await page(PREFIX, {
        numberPrefix: `${PREFIX.toLowerCase()},ACRW`,
      });
      assert.deepEqual(
        lower.items.map((item) => item.id),
        [issuedId],
      );
      assert.equal(
        (await page(PREFIX, { numberPrefix: "NEMLETEZIK" })).pagination
          .totalItems,
        0,
      );
      assert.equal(
        (await page(PREFIX, { numberPrefix: "SZAMLL" })).pagination.totalItems,
        0,
      );
      assert.ok(
        hit.facets.numberPrefixes.some(
          (facet) => facet.prefix === PREFIX && facet.count >= 1,
        ),
      );
    });

    it("filters by status and counts the filtered set for the pages", async () => {
      const issued = await page(PREFIX, { status: "ISSUED" });
      assert.deepEqual(
        issued.items.map((item) => item.id),
        [issuedId],
      );
      const first = await list.list({ page: 1, pageSize: 1, q: PREFIX });
      const second = await list.list({ page: 2, pageSize: 1, q: PREFIX });
      assert.deepEqual(first.pagination, {
        page: 1,
        pageSize: 1,
        totalItems: 2,
        totalPages: 2,
      });
      assert.deepEqual(
        [...first.items, ...second.items].map((item) => item.id),
        [draftId, issuedId],
      );
    });

    /*
      A SAJÁT SZTORNÓ SAJÁT SOR, ÉS A FEED-IKRE NEM ÁLL MELLETTE (Balázs hibajelzése 2026-12-16 14:25 UTC, acrobot 75325): az OS-ben
      kiállított sztornónak nincs `sourceType`-ja, ezért eddig kiesett a saját sorok közül, és a Számlázz.hu feed-ikre jelent meg
      KÜLSŐ-ként. MI PIROSÍT: a sztornó nem saját sorként jön, nem az eredeti számlára nyit, vagy az ikre külön sorként is ott áll.
    */
    it("lists the module's own storno as an own row opening its invoice, and not its Számlázz.hu twin", async () => {
      const number = `${PREFIX}-STORNO-1`;
      const storno = await prisma.invoice.create({
        data: {
          direction: "OUTBOUND",
          source: "SZAMLAZZ",
          documentType: "STORNO",
          status: "ISSUED",
          invoiceNumber: number,
          referencedInvoiceId: issuedId,
          partnerName: `${PREFIX} régi név`,
          customerId,
          currency: "HUF",
          grossAmount: -2985,
          issueDate: new Date(),
        },
        select: { id: true },
      });
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}-storno-iker`,
          documentNumber: number,
          feedMessageId: `${PREFIX}-storno-iker`,
          feedReceivedAt: new Date(),
          kindCode: "SZ",
          electronic: true,
          issueDate: new Date(),
          currency: "HUF",
          customerName: `${PREFIX} régi név`,
          netAmount: -2350,
          vatAmount: -635,
          grossAmount: -2985,
          lines: [],
        },
      });
      try {
        const result = await page(PREFIX);
        const rows = result.items.filter(
          (item) => item.documentNumber === number,
        );
        assert.deepEqual(
          rows.map((item) => [item.id, item.origin, item.stornoOf]),
          [[storno.id, "OWN", issuedId]],
        );
      } finally {
        await prisma.externalBillingDocument.deleteMany({
          where: { externalId: `${PREFIX}-storno-iker` },
        });
        await prisma.invoice.delete({ where: { id: storno.id } });
      }
    });

    /*
      A KIÁLLÍTOTT BIZONYLAT LAPJA IS MUTATJA A FIZETETTSÉGET (acrobot 75381; Balázs: az előleg lapja is legyen Fizetve), ugyanabból a
      feed-ikerből, amiből a lista sora. MI PIROSÍT: a lap nem a lista kiolvasását adja (PAID helyett más vagy semmi); a feed nélküli
      számla nem null-t ad; a fizetettség-forrás nélkül épített szolgáltatás (a régi hívók) mégis kitalál valamit.
    */
    it("the issued document's page shows its payment from the same feed twin as the list row", async () => {
      const withPayments = new BillingDocumentsService(
        new BillingDocumentsRepository(),
        list,
      );
      const issued = await prisma.invoice.findUniqueOrThrow({
        where: { id: issuedId },
        select: { invoiceNumber: true, grossAmount: true },
      });
      assert.equal((await withPayments.detail(issuedId)).payment, null);
      assert.equal((await drafts.detail(issuedId)).payment, undefined);
      await prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}-fizetett-iker`,
          documentNumber: issued.invoiceNumber!,
          feedMessageId: `${PREFIX}-fizetett-iker`,
          feedReceivedAt: new Date(),
          kindCode: "SZ",
          electronic: true,
          issueDate: new Date(),
          currency: "HUF",
          customerName: `${PREFIX} régi név`,
          netAmount: 2350,
          vatAmount: 635,
          grossAmount: issued.grossAmount!,
          lines: [],
          paymentsKnown: true,
          paidAmount: issued.grossAmount!,
          lastPaymentDate: new Date("2026-12-16T00:00:00Z"),
        },
      });
      try {
        const page = (await withPayments.detail(issuedId)).payment;
        const row = (
          await list.list({ page: 1, pageSize: 25, q: PREFIX })
        ).items.find((item) => item.id === issuedId);
        assert.equal(page?.paymentState, "PAID");
        assert.equal(page?.lastPaymentDate, "2026-12-16");
        assert.deepEqual(page, {
          paymentState: row?.paymentState,
          paidAmount: row?.paidAmount,
          lastPaymentDate: row?.lastPaymentDate,
          paymentSource: row?.paymentSource,
        });
        // a draft has no payment line on its page
        assert.equal((await withPayments.detail(draftId)).payment, undefined);
      } finally {
        await prisma.externalBillingDocument.deleteMany({
          where: { externalId: `${PREFIX}-fizetett-iker` },
        });
      }
    });
  },
);

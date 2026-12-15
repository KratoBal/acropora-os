import "reflect-metadata";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { Global, Module, type INestApplication } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { Prisma, prisma } from "@acropora/database";
import {
  PERMISSIONS,
  type AuthenticatedUser,
  type Permission,
} from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { configureApp } from "../app.configuration.js";
import { PermissionGuard } from "../auth/guards/permission.guard.js";
import { MARKER_FILE } from "../service-assets/document-store/filesystem-document-store.js";
import { BillingDocumentIssueRepository } from "../billing/billing-document-issue.repository.js";
import { BillingDocumentsRepository } from "../billing/billing-documents.repository.js";
import { BillingDocumentsService } from "../billing/billing-documents.service.js";
import { QUOTE_DOCUMENT_ENV } from "./quote-publish.service.js";
import { QuotesModule } from "./quotes.module.js";

/**
 * AN ACCEPTED QUOTE IS AMENDED UNTIL ITS INVOICE (Balázs, 2026-12-15): a new
 * version is opened and published, the acceptance follows it with the chosen
 * optional items, the milestones' proformas move to it, and an issued invoice
 * on the quote's billing chain closes it (an issued storno opens it again).
 */

const gate = integrationDatabaseGate(process.env);

const storeRoot = mkdtempSync(join(tmpdir(), "quote-amend-store-"));
writeFileSync(join(storeRoot, MARKER_FILE), "");
const storeEnv: NodeJS.ProcessEnv = { DOCUMENT_STORE_ROOT: storeRoot };

@Global()
@Module({
  providers: [{ provide: QUOTE_DOCUMENT_ENV, useValue: storeEnv }],
  exports: [QUOTE_DOCUMENT_ENV],
})
class TestStoreEnvModule {}

@Module({
  imports: [TestStoreEnvModule, QuotesModule],
  providers: [{ provide: APP_GUARD, useClass: PermissionGuard }],
})
class TestQuotesModule {}

const ALL: Permission[] = [
  PERMISSIONS.QUOTES_VIEW,
  PERMISSIONS.QUOTES_MANAGE,
  PERMISSIONS.QUOTES_PUBLISH,
  PERMISSIONS.QUOTES_ACCEPTANCE_RECORD,
  PERMISSIONS.QUOTES_HANDOFF,
  PERMISSIONS.BILLING_CREATE,
];

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const D = (n: number) => new Prisma.Decimal(n);

interface Line {
  name: string;
  optional?: boolean;
  selected?: boolean;
}

describe(
  "Quote amendment: an accepted quote gets new versions until its invoice",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = randomUUID();
    const quoteIds: string[] = [];
    const customerIds: string[] = [];
    const invoiceIds: string[] = [];
    let app: INestApplication, url: string, actorId: string;

    const request = async (path: string, method = "GET", body?: unknown) => {
      const res = await fetch(url + path, {
        method,
        headers: { "Content-Type": "application/json" },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const text = await res.text();
      return {
        status: res.status,
        body: text ? (JSON.parse(text) as Json) : null,
      };
    };

    async function customer(label: string) {
      const row = await prisma.customer.create({
        data: {
          customerNumber: `AM-${label}-${suffix}`,
          type: "COMPANY",
          displayName: `AM ${label} partner`,
        },
      });
      customerIds.push(row.id);
      return row.id;
    }

    /** A quote whose published v1 is accepted, straight to the database. */
    async function acceptedQuote(
      label: string,
      lines: Line[],
      extra: {
        customerId?: string;
        milestones?: Array<[label: string, percent: number]>;
      } = {},
    ) {
      const quote = await prisma.quote.create({
        data: {
          quoteNumber: `AM-${label}-${suffix}`,
          title: `AM ${label}`,
          customerId: extra.customerId ?? null,
        },
      });
      quoteIds.push(quote.id);
      const version = await prisma.quoteVersion.create({
        data: {
          quoteId: quote.id,
          versionNumber: 1,
          status: "PUBLISHED",
          validUntil: new Date("2099-12-31T00:00:00Z"),
          priceDisplay: "NET",
          pdfStorageKey: "v1-test",
          pdfSha256: "0".repeat(64),
          pageCount: 1,
          publishedAt: new Date(),
        },
      });
      const block = await prisma.quoteBlock.create({
        data: { versionId: version.id, position: 0, kind: "SECTION" },
      });
      const itemIds: string[] = [];
      const selected: string[] = [];
      for (const [position, line] of lines.entries()) {
        const item = await prisma.quoteItem.create({
          data: {
            versionId: version.id,
            blockId: block.id,
            position,
            source: "STANDALONE",
            name: line.name,
            quantity: "1",
            unit: "db",
            unitNetPrice: "10000",
            vatRatePercent: "27",
            isOptional: line.optional ?? false,
          },
        });
        itemIds.push(item.id);
        if (line.selected) selected.push(item.id);
      }
      for (const [position, [milestone, percent]] of (
        extra.milestones ?? []
      ).entries())
        await prisma.quotePaymentMilestone.create({
          data: {
            versionId: version.id,
            position,
            label: milestone,
            percent: D(percent),
          },
        });
      const acceptance = await prisma.quoteAcceptance.create({
        data: {
          quoteId: quote.id,
          quoteVersionId: version.id,
          source: "PHONE",
          acceptedAt: new Date("2026-12-01T00:00:00Z"),
          acceptedByName: "Teszt Vevő",
          selectedOptionalItemIds: selected,
        },
      });
      await prisma.quote.update({
        where: { id: quote.id },
        data: { status: "ACCEPTED", acceptedVersionId: version.id },
      });
      return {
        quoteId: quote.id,
        versionId: version.id,
        itemIds,
        acceptanceId: acceptance.id,
      };
    }

    /** POST a new draft, and return its id. */
    async function openDraft(quoteId: string) {
      const res = await request(`/quotes/${quoteId}/versions`, "POST");
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return (res.body!.versions as Json[]).find((v) => v.status === "DRAFT")!
        .id as string;
    }

    const publish = (quoteId: string, versionId: string) =>
      request(`/quotes/${quoteId}/versions/${versionId}/publish`, "POST");

    const milestonesOf = (versionId: string) =>
      prisma.quotePaymentMilestone.findMany({
        where: { versionId },
        orderBy: { position: "asc" },
      });

    async function invoice(data: Partial<Prisma.InvoiceUncheckedCreateInput>) {
      const row = await prisma.invoice.create({
        data: {
          id: randomUUID(),
          direction: "OUTBOUND",
          source: "SZAMLAZZ",
          sourceType: "MANUAL",
          partnerName: `AM ${suffix}`,
          currency: "HUF",
          ...data,
        },
      });
      invoiceIds.push(row.id);
      return row.id;
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      actorId = (
        await prisma.user.create({
          data: {
            email: `quote-amend-${suffix}@example.test`,
            displayName: "Quote amendment test",
            role: "ADMIN",
          },
        })
      ).id;
      app = await NestFactory.create(TestQuotesModule, { logger: false });
      app.use(
        (req: { user: AuthenticatedUser }, _res: unknown, next: () => void) => {
          req.user = {
            id: actorId,
            email: `quote-amend-${suffix}@example.test`,
            displayName: "Quote amendment test",
            role: "ADMIN",
            customerId: null,
            supplierId: null,
            permissions: ALL,
          };
          next();
        },
      );
      configureApp(app);
      await app.listen(0, "127.0.0.1");
      url = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
    });

    it("the chosen optional item follows its copy; an unchosen one and a new one stay unchosen", async () => {
      const q = await acceptedQuote("options", [
        { name: "Alap" },
        { name: "Választott opció", optional: true, selected: true },
        { name: "Nem kért opció", optional: true },
      ]);
      const v2 = await openDraft(q.quoteId);
      const block = await prisma.quoteBlock.findFirstOrThrow({
        where: { versionId: v2 },
      });
      await prisma.quoteItem.create({
        data: {
          versionId: v2,
          blockId: block.id,
          position: 3,
          source: "STANDALONE",
          name: "Új opció",
          quantity: "1",
          unit: "db",
          unitNetPrice: "500",
          vatRatePercent: "27",
          isOptional: true,
        },
      });
      const res = await publish(q.quoteId, v2);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      // an amendable accepted quote: the detail says nothing closes it (S3)
      assert.equal(res.body!.amendmentBlock, null, "AMENDABLE");

      const live = await prisma.quoteAcceptance.findFirstOrThrow({
        where: { quoteId: q.quoteId, revokedAt: null },
      });
      const chosen = await prisma.quoteItem.findMany({
        where: { id: { in: live.selectedOptionalItemIds } },
        select: { name: true, copiedFromItemId: true },
      });
      const original = await prisma.quoteAcceptance.findUniqueOrThrow({
        where: { id: q.acceptanceId },
      });
      assert.deepEqual(
        [
          live.source,
          live.quoteVersionId === v2,
          live.acceptedAt.toISOString().slice(0, 10),
          chosen.map((i) => [i.name, i.copiedFromItemId === q.itemIds[1]]),
          original.revokeReason,
          (
            await prisma.quote.findUniqueOrThrow({
              where: { id: q.quoteId },
            })
          ).acceptedVersionId === v2,
        ],
        [
          "AMENDMENT",
          true,
          "2026-12-01",
          [["Választott opció", true]],
          "Módosítva: v2",
          true,
        ],
        "CARRY-SELECTION",
      );
    });

    it("the milestone's proforma moves to the new version; a billed milestone keeps its percent", async () => {
      const c = await customer("proforma");
      const q = await acceptedQuote("proforma", [{ name: "Kivitelezés" }], {
        customerId: c,
        milestones: [
          ["Előleg", 40],
          ["Átadáskor", 60],
        ],
      });
      const [first] = await milestonesOf(q.versionId);
      const prepared = await request(
        `/quotes/${q.quoteId}/milestones/${first!.id}/proforma-draft`,
        "POST",
        {},
      );
      assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
      const proformaId = prepared.body!.invoiceId as string;
      invoiceIds.push(proformaId);

      const v2 = await openDraft(q.quoteId);
      const [m0, m1] = await milestonesOf(v2);
      await prisma.quotePaymentMilestone.update({
        where: { id: m0!.id },
        data: { percent: D(50) },
      });
      await prisma.quotePaymentMilestone.update({
        where: { id: m1!.id },
        data: { percent: D(50) },
      });
      const refused = await publish(q.quoteId, v2);
      assert.equal(refused.status, 409, "BILLED-PERCENT");
      assert.match(String(refused.body!.message), /díjbekérő/);
      assert.equal(
        (await prisma.quoteVersion.findUniqueOrThrow({ where: { id: v2 } }))
          .status,
        "DRAFT",
      );

      await prisma.quotePaymentMilestone.update({
        where: { id: m0!.id },
        data: { percent: D(40) },
      });
      await prisma.quotePaymentMilestone.update({
        where: { id: m1!.id },
        data: { percent: D(60) },
      });
      const res = await publish(q.quoteId, v2);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const [old0] = await milestonesOf(q.versionId);
      const [new0, new1] = await milestonesOf(v2);
      assert.deepEqual(
        [old0!.proformaInvoiceId, new0!.proformaInvoiceId],
        [null, proformaId],
        "PROFORMA-MOVED",
      );
      // the next milestone's proforma is prepared from the amended version
      const next = await request(
        `/quotes/${q.quoteId}/milestones/${new1!.id}/proforma-draft`,
        "POST",
        {},
      );
      assert.equal(next.status, 200, JSON.stringify(next.body));
      invoiceIds.push(next.body!.invoiceId as string);
    });

    it("an issued final invoice closes the quote, a draft one does not, and an issued storno opens it again", async () => {
      const c = await customer("final");
      const q = await acceptedQuote("final", [{ name: "Kivitelezés" }], {
        customerId: c,
        milestones: [
          ["Előleg", 50],
          ["Átadáskor", 50],
        ],
      });
      const [first] = await milestonesOf(q.versionId);
      const prepared = await request(
        `/quotes/${q.quoteId}/milestones/${first!.id}/proforma-draft`,
        "POST",
        {},
      );
      assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
      const proformaId = prepared.body!.invoiceId as string;
      invoiceIds.push(proformaId);
      const advance = await invoice({
        documentType: "ADVANCE_INVOICE",
        status: "ISSUED",
        invoiceNumber: `AM-E-${suffix}`,
        proformaInvoiceId: proformaId,
      });
      const final = await invoice({
        documentType: "FINAL_INVOICE",
        status: "DRAFT",
        referencedInvoiceId: advance,
      });

      // the advance and a final DRAFT do not close it
      const v2 = await openDraft(q.quoteId);

      await prisma.invoice.update({
        where: { id: final },
        data: { status: "ISSUED", invoiceNumber: `AM-V-${suffix}` },
      });
      const closed = await publish(q.quoteId, v2);
      assert.equal(closed.status, 409, "FINAL-ISSUED");
      assert.match(String(closed.body!.message), new RegExp(`AM-V-${suffix}`));

      await invoice({
        documentType: "STORNO",
        status: "ISSUED",
        invoiceNumber: `AM-S-${suffix}`,
        referencedInvoiceId: final,
      });
      const reopened = await publish(q.quoteId, v2);
      assert.equal(reopened.status, 200, JSON.stringify(reopened.body));
    });

    // S2 (Balázs, 2026-12-15 12:17 UTC): the items added after the proforma go onto the final invoice; a final draft made before an
    // amendment is stale, said on the page, refused at the issue, and rebuilt by the refresh. WHAT TURNS THIS RED: a 100% final invoice
    // without the added item, a stale draft that issues, or a refresh that loses the change line.
    it("a 100% milestone: the final draft after an amendment carries a difference line; a draft made before it is stale until refreshed", async () => {
      const c = await customer("s2");
      const q = await acceptedQuote("s2", [{ name: "Kivitelezés" }], {
        customerId: c,
        milestones: [["Teljes", 100]],
      });
      const [m] = await milestonesOf(q.versionId);
      const prepared = await request(
        `/quotes/${q.quoteId}/milestones/${m!.id}/proforma-draft`,
        "POST",
        {},
      );
      assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
      const proformaId = prepared.body!.invoiceId as string;
      invoiceIds.push(proformaId);
      await prisma.invoice.update({
        where: { id: proformaId },
        data: { status: "ISSUED", invoiceNumber: `AM-D-${suffix}` },
      });
      const user = {
        id: actorId,
        email: `quote-amend-${suffix}@example.test`,
        displayName: "Quote amendment test",
        role: "ADMIN",
        customerId: null,
        supplierId: null,
        permissions: ALL,
      } as AuthenticatedUser;
      const billing = new BillingDocumentsService(
        new BillingDocumentsRepository(),
      );
      const advance = await billing.advanceFromProforma(proformaId, user);
      invoiceIds.push(advance.id);
      await prisma.invoice.update({
        where: { id: advance.id },
        data: { status: "ISSUED", invoiceNumber: `AM-E2-${suffix}` },
      });
      // the final draft made BEFORE the amendment: the proforma's lines, from v1
      const before = await billing.finalFromAdvance(advance.id, user);
      invoiceIds.push(before.id);
      assert.equal(before.finalInvoiceNotice ?? null, null);

      // the amendment: one more line, published
      const v2 = await openDraft(q.quoteId);
      const block = await prisma.quoteBlock.findFirstOrThrow({
        where: { versionId: v2 },
      });
      await prisma.quoteItem.create({
        data: {
          versionId: v2,
          blockId: block.id,
          position: 5,
          source: "STANDALONE",
          name: "Pótlólag kért szűrő",
          quantity: "2",
          unit: "db",
          unitNetPrice: "2500",
          vatRatePercent: "27",
          isOptional: false,
        },
      });
      const published = await publish(q.quoteId, v2);
      assert.equal(published.status, 200, JSON.stringify(published.body));

      const stale = await billing.detail(before.id);
      assert.equal(stale.finalInvoiceNotice?.code, "QUOTE_AMENDED");
      const claim = await new BillingDocumentIssueRepository().claim({
        id: before.id,
        expectedUpdatedAt: new Date(stale.updatedAt),
        actorUserId: actorId,
      });
      assert.deepEqual(
        typeof claim === "object" ? claim.quoteAmended.versionNumber : claim,
        2,
        "STALE-CLAIM",
      );

      // a draft from before the version column (barracuda, #3514): stale too, because the amendment came after it was made
      await prisma.invoice.update({
        where: { id: before.id },
        data: { linesFromQuoteVersionId: null },
      });
      const legacy = await billing.detail(before.id);
      assert.equal(
        legacy.finalInvoiceNotice?.code,
        "QUOTE_AMENDED",
        "LEGACY-NOTICE",
      );
      const legacyClaim = await new BillingDocumentIssueRepository().claim({
        id: before.id,
        expectedUpdatedAt: new Date(legacy.updatedAt),
        actorUserId: actorId,
      });
      assert.equal(typeof legacyClaim, "object", "LEGACY-CLAIM");

      const refreshed = await billing.refreshFinalLines(
        before.id,
        legacy.updatedAt,
      );
      assert.deepEqual(
        [
          refreshed.finalInvoiceNotice ?? null,
          refreshed.lines.map((l) => [
            l.description.startsWith("Módosítás a díjbekérő óta")
              ? "CHANGE"
              : "PROFORMA",
            Number(l.unitNet),
            Number(l.vatRatePercent),
          ]),
        ],
        [
          null,
          [
            ["PROFORMA", 10000, 27],
            ["CHANGE", 5000, 27],
          ],
        ],
        "REFRESHED",
      );
      const claimed = await new BillingDocumentIssueRepository().claim({
        id: before.id,
        expectedUpdatedAt: new Date(refreshed.updatedAt),
        actorUserId: actorId,
      });
      assert.equal(claimed, "ok", "CLAIM-AFTER-REFRESH");
    });

    it("a quote with a partner order is not amended", async () => {
      const q = await acceptedQuote("partner", [{ name: "Alap" }]);
      await prisma.partnerOrder.create({
        data: {
          orderNumber: `AM-P-${suffix}`,
          quoteId: q.quoteId,
          quoteVersionId: q.versionId,
          acceptanceId: q.acceptanceId,
        },
      });
      const res = await request(`/quotes/${q.quoteId}/versions`, "POST");
      assert.equal(res.status, 409, "PARTNER-ORDER");
      assert.match(String(res.body!.message), /partner-megrendelés/);
      // the page knows it before a click (S3): the detail says why
      const detail = await request(`/quotes/${q.quoteId}`);
      assert.match(String(detail.body!.amendmentBlock), /partner-megrendelés/);
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await app?.close();
      await prisma.partnerOrder.deleteMany({
        where: { quoteId: { in: quoteIds } },
      });
      await prisma.domainEvent.deleteMany({ where: { actorUserId: actorId } });
      await prisma.auditLog.deleteMany({ where: { userId: actorId } });
      await prisma.quoteAcceptance.deleteMany({
        where: { quoteId: { in: quoteIds } },
      });
      await prisma.quote.updateMany({
        where: { id: { in: quoteIds } },
        data: { status: "DRAFT", acceptedVersionId: null },
      });
      await prisma.quoteEvent.deleteMany({
        where: { quoteId: { in: quoteIds } },
      });
      const versions = {
        versionId: {
          in: (
            await prisma.quoteVersion.findMany({
              where: { quoteId: { in: quoteIds } },
              select: { id: true },
            })
          ).map((x) => x.id),
        },
      };
      await prisma.quotePaymentMilestone.deleteMany({ where: versions });
      // a storno or a final names the one before it: newest first
      for (const id of [...invoiceIds].reverse()) {
        await prisma.invoiceLine.deleteMany({ where: { invoiceId: id } });
        await prisma.invoice.deleteMany({ where: { id } });
      }
      await prisma.quoteBomItem.deleteMany({ where: versions });
      await prisma.quoteItem.updateMany({
        where: versions,
        data: { replacesItemId: null },
      });
      await prisma.quoteItem.deleteMany({ where: versions });
      await prisma.quoteBlock.deleteMany({ where: versions });
      await prisma.quoteVersion.deleteMany({
        where: { quoteId: { in: quoteIds } },
      });
      await prisma.quote.deleteMany({ where: { id: { in: quoteIds } } });
      await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
      await prisma.user.deleteMany({ where: { id: actorId } });
      rmSync(storeRoot, { recursive: true, force: true });
    });
  },
);

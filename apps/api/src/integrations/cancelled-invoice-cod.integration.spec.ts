import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { FoxpostSettlementRepository } from "./foxpost/foxpost-settlement.repository.js";
import { GlsSettlementRepository } from "./gls/gls-settlement.repository.js";

/*
  CASH ON DELIVERY FOR A CANCELLED INVOICE (b1f3377f), ON THE REAL DATABASE. Számlázz.hu's row says that an invoice mirrored from
  UNAS is cancelled; the mirror itself does not. MI PIROSÍT: az érvénytelen számlával rendezettnek látszik a sor, akár a rendelésen,
  akár a számlaszámon át; a rendelés másik, érvényes számlája is kiesik; a rendelés maga eltűnik (akkor „nincs ilyen rendelés” lenne).
*/
const gate = integrationDatabaseGate(process.env);
const PREFIX = "CICOD-";

async function removeLeftovers() {
  await prisma.externalBillingDocument.deleteMany({
    where: { externalId: { startsWith: PREFIX } },
  });
  await prisma.invoice.deleteMany({
    where: { invoiceNumber: { startsWith: PREFIX } },
  });
  await prisma.externalReference.deleteMany({
    where: { externalKey: { startsWith: PREFIX } },
  });
  await prisma.salesOrder.deleteMany({
    where: { orderNumber: { startsWith: PREFIX } },
  });
}

describe(
  "the COD settlements and an invoice cancelled at Számlázz.hu",
  { skip: gate.mode === "skip" },
  () => {
    const gls = new GlsSettlementRepository();
    const foxpost = new FoxpostSettlementRepository();
    const n = (name: string) => `${PREFIX}2026/${name}`;
    const key = (name: string) => `${PREFIX}${name}`;

    const order = async (name: string, invoices: readonly string[]) => {
      const { id } = await prisma.salesOrder.create({
        data: { orderNumber: key(name), channel: "UNAS" },
      });
      await prisma.externalReference.create({
        data: {
          system: "UNAS",
          entityType: "SalesOrder",
          entityId: id,
          externalId: key(name),
          externalKey: key(name),
        },
      });
      for (const [i, invoice] of invoices.entries())
        await prisma.invoice.create({
          data: {
            direction: "OUTBOUND",
            source: "UNAS",
            invoiceNumber: n(invoice),
            partnerName: "Kitalalt Vevo",
            salesOrderId: id,
            createdAt: new Date(Date.UTC(2026, 7, 1 + i)),
          },
        });
    };
    const outside = (number: string, cancelled: boolean) =>
      prisma.externalBillingDocument.create({
        data: {
          externalId: `${PREFIX}${number}`,
          feedMessageId: `${PREFIX}${number}`,
          feedReceivedAt: new Date("2026-08-15T10:00:00Z"),
          kindCode: "SZ",
          cancelled,
          documentNumber: number,
          electronic: true,
          issueDate: new Date("2026-08-15T00:00:00Z"),
          currency: "HUF",
          customerName: "Kitalalt Vevo",
          netAmount: new Prisma.Decimal("100"),
          vatAmount: new Prisma.Decimal("27"),
          grossAmount: new Prisma.Decimal("127"),
          lines: [],
        },
      });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      await order("VALID", ["1"]);
      await order("CANCELLED", ["2"]);
      // the wrong one was issued last: "the latest" alone would pick it
      await order("BOTH", ["3", "4"]);
      await outside(n("1"), false);
      // the feed writes the number its own way
      await outside(n("2").toLowerCase().replace("/", "/ "), true);
      await outside(n("4"), true);
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "the suite's invoices survived the cleanup",
          darab: await prisma.invoice.count({
            where: { invoiceNumber: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "the suite's orders survived the cleanup",
          darab: await prisma.salesOrder.count({
            where: { orderNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    const keys = [key("VALID"), key("CANCELLED"), key("BOTH"), key("NOBODY")];
    const numbers = ["1", "2", "3", "4"].map(n);

    it("GLS: an order keeps its valid invoices only, and stays known without one", async () => {
      assert.deepEqual(
        [...(await gls.orderInvoiceNumbers(keys))].sort(),
        [
          [key("VALID"), [n("1")]],
          [key("CANCELLED"), []],
          [key("BOTH"), [n("3")]],
        ].sort(),
      );
      assert.deepEqual(
        [...(await gls.existingInvoiceNumbers(numbers))].sort(),
        [n("1"), n("3")],
      );
    });

    it("Foxpost: the order's latest valid invoice, or none; the cancelled number is not found either", async () => {
      const rows = await foxpost.resolveLocal(keys);
      assert.deepEqual(
        rows.map((row) => [row.referenceCode, row.invoiceNumber]).sort(),
        [
          [key("VALID"), n("1")],
          [key("CANCELLED"), null],
          [key("BOTH"), n("3")],
        ].sort(),
      );
      assert.equal(
        rows.find((row) => row.referenceCode === key("CANCELLED"))?.invoiceId,
        null,
      );
      assert.deepEqual(
        (await foxpost.outboundInvoicesByNumber(numbers))
          .map((row) => row.invoiceNumber)
          .sort(),
        [n("1"), n("3")],
      );
      assert.deepEqual(
        [...(await foxpost.cancelledInvoiceNumbers(numbers))].sort(),
        [n("2"), n("4")],
      );
    });

    it("Foxpost by hand: our own storno makes the invoice dead, as at GLS; an unknown number stays acceptable", async () => {
      const own = (
        name: string,
        extra: Partial<Prisma.InvoiceUncheckedCreateInput>,
      ) =>
        prisma.invoice.create({
          data: {
            direction: "OUTBOUND",
            source: "SZAMLAZZ",
            invoiceNumber: n(name),
            partnerName: "Kitalalt Vevo",
            ...extra,
          },
        });
      const stornoed = await own("5", {});
      await own("6", {
        documentType: "STORNO",
        referencedInvoiceId: stornoed.id,
      });
      await own("7", { documentType: "PROFORMA" });
      // a storno that did not get through leaves the invoice alive
      const kept = await own("8", {});
      await own("9", {
        documentType: "STORNO",
        status: "ISSUE_FAILED",
        referencedInvoiceId: kept.id,
      });
      const dead = async (number: string) =>
        (await foxpost.deadOutboundInvoiceNumbers([number])).size > 0;
      assert.deepEqual(
        await Promise.all(
          [
            n("5"),
            n("5").toLowerCase().replace("/", "/ "),
            n("6"),
            n("7"),
            n("8"),
            n("1"),
            n("nincs-ilyen"),
          ].map(dead),
        ),
        [true, true, true, true, false, false, false],
      );
    });

    it("the automatic matching leaves out our own storno, the storno and the proforma too, and says so for the order", async () => {
      // 5 (stornoed), 6 (the storno) and 7 (the proforma) come from the test above
      assert.deepEqual(
        (
          await foxpost.outboundInvoicesByNumber(
            ["5", "6", "7", "8", "1"].map(n),
          )
        )
          .map((row) => row.invoiceNumber)
          .sort(),
        [n("1"), n("8")],
      );
      assert.deepEqual(
        [...(await gls.existingInvoiceNumbers(["5", "6", "7", "8"].map(n)))],
        [n("8")],
      );
      // the order's mirrored invoice carries the number we stornoed
      await order("OWN", ["10"]);
      const issued = await prisma.invoice.create({
        data: {
          direction: "OUTBOUND",
          source: "SZAMLAZZ",
          invoiceNumber: n("10"),
          partnerName: "Kitalalt Vevo",
        },
      });
      await prisma.invoice.create({
        data: {
          direction: "OUTBOUND",
          source: "SZAMLAZZ",
          documentType: "STORNO",
          invoiceNumber: n("11"),
          partnerName: "Kitalalt Vevo",
          referencedInvoiceId: issued.id,
        },
      });
      const [own] = await foxpost.resolveLocal([key("OWN")]);
      assert.deepEqual(
        [own?.invoiceNumber, own?.invoiceId, own?.unpayable],
        [null, null, true],
      );
    });
  },
);

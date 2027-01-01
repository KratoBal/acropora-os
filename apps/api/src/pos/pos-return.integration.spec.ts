import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { ConflictException, NotFoundException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { CreatePosSaleLineInput } from "@acropora/types";

import { BillingDocumentsRepository } from "../billing/billing-documents.repository.js";
import { BillingDocumentsService } from "../billing/billing-documents.service.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { ensureMainWarehouse } from "../common/warehouse.util.js";
import { CustomersRepository } from "../customers/customers.repository.js";
import { UnasOrderStockAuditRepository } from "../orders/unas-order-sync/unas-order-stock-audit.repository.js";
import { budapestDay } from "./pos-payment-summary.js";
import {
  PosLoyaltyShopError,
  type PosLoyaltyShop,
} from "./pos-loyalty.ports.js";
import { PosReturnLoyaltyRepository } from "./pos-return-loyalty.repository.js";
import { PosReturnLoyaltyService } from "./pos-return-loyalty.service.js";
import {
  POS_RETURN_REFERENCE_TYPE,
  PosReturnRepository,
} from "./pos-return.repository.js";
import { PosReturnService } from "./pos-return.service.js";
import { PosSaleRepository } from "./pos-sale.repository.js";
import { PosSaleService } from "./pos-sale.service.js";

/*
  THE TILL RETURN ON THE REAL DATABASE (card 0beddccf). WHAT TURNS IT RED: the stock comes back wrong, twice or not at all; two tills
  together take back more than was sold; the same request twice makes two returns; a damaged piece reaches the shelf, now or with a
  later return; the sale or the closed day changes; a number goes to the old shop for a product taken over since the sale; the order
  audit reports the return's movement as an orphan; the invoice of the sale still holds what came back.
  PAID WITH POINTS (card 3b24c63d): the points go back twice, to another account, or not at all without anyone seeing it; the till
  gives back money that was never paid.
*/
const gate = integrationDatabaseGate(process.env);
const D = (value: number | string) => new Prisma.Decimal(value);

describe(
  "a pénztári visszavétel valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const prefix = `VISSZ-${Date.now()}`;
    const variantIds: Record<string, string> = {};
    const productIds: Record<string, string> = {};
    let userId = "";
    let warehousesBefore: string[] = [];
    let keyCounter = 0;
    const sales = new PosSaleService(new PosSaleRepository());
    /** The webshop's ledger: one entry per reference, as the real one; `down` makes the next calls fail. */
    const ledger = {
      entries: new Map<string, { customerId: string; points: number }>(),
      down: null as PosLoyaltyShopError | null,
      calls: 0,
    };
    const shop = {
      adjust: async (input: {
        customerId: string;
        points: number;
        reference: string;
      }) => {
        ledger.calls += 1;
        if (ledger.down) throw ledger.down;
        const created = !ledger.entries.has(input.reference);
        if (created)
          ledger.entries.set(input.reference, {
            customerId: input.customerId,
            points: input.points,
          });
        return { entryId: `entry-${input.reference}`, balance: 0, created };
      },
    } as unknown as PosLoyaltyShop;
    const creditRows = new PosReturnLoyaltyRepository();
    const credits = new PosReturnLoyaltyService(creditRows, shop);
    const returns = new PosReturnService(new PosReturnRepository(), credits);

    const nextKey = () => `${prefix}-key-${(keyCounter += 1)}`;

    const setBundle = (key: string, parts: [string, number][]) =>
      prisma.unasProductSnapshot.upsert({
        where: { productId: productIds[key]! },
        create: {
          productId: productIds[key]!,
          rawPayload: {},
          vatRate: D(27),
          isPackageProduct: true,
          packageComponents: parts.map(([sku, qty]) => ({
            sku: `${prefix}-${sku}`,
            qty: String(qty),
          })),
        },
        update: {
          packageComponents: parts.map(([sku, qty]) => ({
            sku: `${prefix}-${sku}`,
            qty: String(qty),
          })),
        },
      });

    /** A recorded sale; `old` drops the per-line stock record, as every sale before this change has none. */
    async function sell(
      lines: (Omit<CreatePosSaleLineInput, "variantId"> & { key?: string })[],
      options: { old?: boolean; discountPercent?: number } = {},
    ) {
      const { detail } = await sales.createSale(
        {
          paymentMethod: "CARD",
          discountPercent: options.discountPercent,
          lines: lines.map(({ key, ...line }) => ({
            ...line,
            ...(key ? { variantId: variantIds[key]! } : {}),
          })),
        },
        userId,
      );
      if (options.old)
        await prisma.posSaleLineStock.deleteMany({
          where: { salesOrderLine: { orderId: detail.id } },
        });
      const lineOf = (key: string) =>
        detail.lines.find((line) => line.variantId === variantIds[key])!.id;
      return { id: detail.id, detail, lineOf };
    }

    const give = (
      saleId: string,
      lines: [string, number, boolean?][],
      over: {
        key?: string;
        note?: string;
        shown?: { money: number; points: number };
      } = {},
    ) =>
      returns.create(
        saleId,
        {
          key: over.key ?? nextKey(),
          refundMethod: "CASH",
          note: over.note,
          shown: over.shown,
          lines: lines.map(([lineId, quantity, restock = true]) => ({
            lineId,
            quantity,
            restock,
          })),
        },
        userId,
      );

    /** The sale's points, as the till's redemption leaves them behind a recorded sale. */
    async function paidWithPoints(
      sale: { id: string },
      points: number,
      over: { ledger?: "UNAS"; pointValueHuf?: number } = {},
    ) {
      const value = points * (over.pointValueHuf ?? 1);
      await prisma.salesOrder.update({
        where: { id: sale.id },
        data: { loyaltyRedeemedPoints: points, loyaltyRedeemedHuf: D(value) },
      });
      await prisma.posLoyaltyRedemption.create({
        data: {
          redeemKey: nextKey(),
          customerId: `${prefix}-os`,
          medusaCustomerId: over.ledger ? null : `cus-${sale.id}`,
          ledger: over.ledger ?? "MEDUSA",
          points,
          valueHuf: D(value),
          pointValueHuf: over.pointValueHuf ?? 1,
          state: "COMPLETED",
          salesOrderId: sale.id,
        },
      });
    }

    const stock = async () => {
      const rows = await prisma.stockItem.findMany({
        where: { variantId: { in: Object.values(variantIds) } },
        select: { variantId: true, onHand: true },
      });
      return Object.fromEntries(
        Object.entries(variantIds).flatMap(([key, id]) => {
          const row = rows.find((item) => item.variantId === id);
          return row ? [[key, row.onHand.toNumber()]] : [];
        }),
      );
    };
    /** What changed on the shelves while `run` ran; an unchanged product is not listed. */
    async function moved(run: () => Promise<unknown>) {
      const from = await stock();
      await run();
      const to = await stock();
      return Object.fromEntries(
        Object.keys(to).flatMap((key) => {
          const change = to[key]! - (from[key] ?? 0);
          return change === 0 ? [] : [[key, change]];
        }),
      );
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      warehousesBefore = (
        await prisma.warehouse.findMany({ select: { id: true } })
      ).map((row) => row.id);
      const warehouseId = (await ensureMainWarehouse(prisma)).id;
      userId = (
        await prisma.user.create({
          data: {
            email: `${prefix.toLowerCase()}@example.test`,
            displayName: `${prefix} pénztáros`,
            role: "ADMIN",
          },
        })
      ).id;
      // a, b, c: simple products; k1, k2: bundles; u: still the old shop's product
      for (const key of ["a", "b", "c", "k1", "k2", "u"]) {
        const product = await prisma.product.create({
          data: {
            name: `${prefix} ${key}`,
            catalogAuthority: key === "u" ? "UNAS" : "ACROPORA",
          },
        });
        productIds[key] = product.id;
        const variant = await prisma.productVariant.create({
          data: {
            productId: product.id,
            sku: `${prefix}-${key}`,
            vatRate: D(27),
            ...(key === "u"
              ? {}
              : { sellingGrossPrice: D(1000), sellingPriceCurrency: "HUF" }),
          },
        });
        variantIds[key] = variant.id;
        if (!key.startsWith("k"))
          await prisma.stockItem.create({
            data: { variantId: variant.id, warehouseId, onHand: D(100) },
          });
      }
      await setBundle("k1", [
        ["a", 1],
        ["b", 2],
      ]);
      await setBundle("k2", [["c", 1]]);
    });

    after(async () => {
      const ids = Object.values(variantIds);
      const orders = await prisma.salesOrder.findMany({
        where: { soldById: userId },
        select: { id: true },
      });
      const orderIds = orders.map((row) => row.id);
      await prisma.posReturn.deleteMany({
        where: { salesOrderId: { in: orderIds } },
      });
      await prisma.posLoyaltyRedemption.deleteMany({
        where: { salesOrderId: { in: orderIds } },
      });
      await prisma.auditLog.deleteMany({ where: { userId } });
      await prisma.salesOrder.deleteMany({ where: { id: { in: orderIds } } });
      await prisma.stockMovement.deleteMany({
        where: { performedById: userId },
      });
      await prisma.unasStockSyncOutbox.deleteMany({
        where: { variantId: { in: ids } },
      });
      await prisma.stockItem.deleteMany({ where: { variantId: { in: ids } } });
      await prisma.productVariant.deleteMany({ where: { id: { in: ids } } });
      await prisma.product.deleteMany({
        where: { id: { in: Object.values(productIds) } },
      });
      await prisma.user.deleteMany({ where: { id: userId } });
      await prisma.warehouse.deleteMany({
        where: { id: { notIn: warehousesBefore } },
      });
      nincsMaradek([
        {
          nev: "a teszt termékei bent maradtak",
          darab: await prisma.product.count({
            where: { name: { startsWith: prefix } },
          }),
        },
        {
          nev: "a teszt visszavételei bent maradtak",
          darab: await prisma.posReturn.count({
            where: { requestKey: { startsWith: prefix } },
          }),
        },
        {
          nev: "a teszt raktára bent maradt",
          darab: await prisma.warehouse.count({
            where: { id: { notIn: warehousesBefore } },
          }),
        },
      ]);
    });

    it("a part, then the rest: the stock and the money come back in full, the sale and its day do not change, the return has its own", async () => {
      const day = budapestDay(new Date());
      const sale = await sell(
        [{ key: "a", quantity: 3, unitGross: 1000, discountPercent: 0 }],
        { discountPercent: 15 },
      );
      const summaryBefore = await sales.paymentSummary({ from: day, to: day });
      // read before the returns, the way the detail page reads it (its sync state is derived, unlike the answer of the sale)
      const recorded = await sales.getDetail(sale.id);
      const views: Awaited<ReturnType<typeof give>>[] = [];
      assert.deepEqual(
        await moved(async () => {
          views.push(await give(sale.id, [[sale.lineOf("a"), 1]]));
        }),
        { a: 1 },
      );
      assert.deepEqual(
        await moved(async () => {
          views.push(await give(sale.id, [[sale.lineOf("a"), 2]]));
        }),
        { a: 2 },
      );
      // 3000 less 15%: 2550 paid
      assert.deepEqual(
        views.map((view) => view.totalGross),
        ["850", "1700"],
      );
      await assert.rejects(
        give(sale.id, [[sale.lineOf("a"), 1]]),
        /már minden darabot visszavettek/,
      );

      assert.deepEqual(await sales.getDetail(sale.id), recorded);
      const summary = await sales.paymentSummary({ from: day, to: day });
      assert.deepEqual(
        [summary.days[0]!.byMethod, summary.days[0]!.total],
        [summaryBefore.days[0]!.byMethod, summaryBefore.days[0]!.total],
      );
      const before = summaryBefore.days[0]!.returned;
      const now = summary.days[0]!.returned;
      assert.equal(now.total.count - before.total.count, 2);
      assert.equal(
        Number(now.byMethod.CASH!.totalGross) -
          Number(before.byMethod.CASH?.totalGross ?? 0),
        2550,
      );

      const state = await returns.forSale(sale.id);
      assert.equal(state.refusal, null);
      assert.equal(state.wholeOnly, false);
      assert.equal(state.lines[0]!.returnableQuantity, "0");
      assert.deepEqual(
        state.returns.map((row) => row.number),
        views.map((view) => view.number),
      );
      assert.equal(state.returns[0]!.performedByName, `${prefix} pénztáros`);

      const movements = await prisma.stockMovement.findMany({
        where: {
          referenceType: POS_RETURN_REFERENCE_TYPE,
          referenceId: { in: views.map((view) => view.id) },
        },
        include: { lines: true },
      });
      assert.deepEqual(
        movements.map((row) => [
          row.type,
          row.performedById,
          row.lines.length,
          row.lines[0]!.signedQuantity!.gt(0),
        ]),
        [
          ["RETURN_IN", userId, 1, true],
          ["RETURN_IN", userId, 1, true],
        ],
      );
      const orphans =
        await new UnasOrderStockAuditRepository().findOrphanStockMovementReferences();
      assert.deepEqual(
        views.filter((view) => orphans.includes(view.id)),
        [],
      );
    });

    it("two tills at once: the sold piece comes back once", async () => {
      const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
      let results: PromiseSettledResult<unknown>[] = [];
      assert.deepEqual(
        await moved(async () => {
          results = await Promise.allSettled(
            Array.from({ length: 4 }, () =>
              give(sale.id, [[sale.lineOf("a"), 1]]),
            ),
          );
        }),
        { a: 1 },
      );
      const refused = results.filter(
        (row): row is PromiseRejectedResult => row.status === "rejected",
      );
      assert.equal(refused.length, 3);
      for (const row of refused)
        assert.ok(row.reason instanceof ConflictException, String(row.reason));
    });

    it("the same request twice, also at once: one return; the key on another request is refused", async () => {
      const sale = await sell([{ key: "a", quantity: 3, unitGross: 1000 }]);
      const other = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
      const key = nextKey();
      const lines: [string, number][] = [[sale.lineOf("a"), 1]];
      let ids: string[] = [];
      assert.deepEqual(
        await moved(async () => {
          const both = await Promise.all([
            give(sale.id, lines, { key }),
            give(sale.id, lines, { key }),
          ]);
          ids = [...both, await give(sale.id, lines, { key })].map(
            (row) => row.id,
          );
        }),
        { a: 1 },
      );
      assert.equal(new Set(ids).size, 1);
      for (const run of [
        () => give(sale.id, [[sale.lineOf("a"), 2]], { key }),
        () => give(other.id, [[other.lineOf("a"), 1]], { key }),
      ])
        assert.deepEqual(
          await moved(() => assert.rejects(run(), ConflictException)),
          {},
        );
    });

    it("a bundle and its component on one receipt: each line brings back its own, whatever the bundle holds today", async () => {
      const sale = await sell([
        { key: "k1", quantity: 2, unitGross: 5000 },
        { key: "b", quantity: 1, unitGross: 1000 },
      ]);
      await setBundle("k1", [["c", 9]]);
      try {
        assert.deepEqual(
          await moved(() => give(sale.id, [[sale.lineOf("b"), 1]])),
          { b: 1 },
        );
        assert.deepEqual(
          await moved(() => give(sale.id, [[sale.lineOf("k1"), 1]])),
          { a: 1, b: 2 },
        );
        assert.deepEqual(
          await moved(() => give(sale.id, [[sale.lineOf("k1"), 1]])),
          { a: 1, b: 2 },
        );
      } finally {
        await setBundle("k1", [
          ["a", 1],
          ["b", 2],
        ]);
      }
    });

    it("an older sale whose bundle changed since: only everything at once, and it brings back what the sale took", async () => {
      const sale = await sell(
        [
          { key: "k1", quantity: 1, unitGross: 5000 },
          { key: "c", quantity: 1, unitGross: 1000 },
        ],
        { old: true },
      );
      assert.equal((await returns.forSale(sale.id)).wholeOnly, false);
      await setBundle("k1", [["a", 3]]);
      try {
        assert.equal((await returns.forSale(sale.id)).wholeOnly, true);
        await assert.rejects(
          give(sale.id, [[sale.lineOf("c"), 1]]),
          /minden megmaradt tétel egyszerre/,
        );
        assert.deepEqual(
          await moved(() =>
            give(sale.id, [
              [sale.lineOf("k1"), 1],
              [sale.lineOf("c"), 1],
            ]),
          ),
          { a: 1, b: 2, c: 1 },
        );
      } finally {
        await setBundle("k1", [
          ["a", 1],
          ["b", 2],
        ]);
      }
    });

    it("an older sale: the bundle changes AFTER a damaged piece came back; the rest comes back without the damaged one", async () => {
      const sale = await sell(
        [
          { key: "k1", quantity: 1, unitGross: 5000 },
          { key: "c", quantity: 2, unitGross: 1000 },
        ],
        { old: true },
      );
      assert.deepEqual(
        await moved(() =>
          give(sale.id, [[sale.lineOf("c"), 1, false]], { note: "törött" }),
        ),
        {},
      );
      await setBundle("k1", [["a", 3]]);
      try {
        assert.deepEqual(
          await moved(() =>
            give(sale.id, [
              [sale.lineOf("k1"), 1],
              [sale.lineOf("c"), 1],
            ]),
          ),
          { a: 1, b: 2, c: 1 },
        );
      } finally {
        await setBundle("k1", [
          ["a", 1],
          ["b", 2],
        ]);
      }
    });

    it("an older sale: a damaged simple line first, the bundle last; the damaged one stays off the shelf", async () => {
      const sale = await sell(
        [
          { key: "k1", quantity: 1, unitGross: 5000 },
          { key: "c", quantity: 1, unitGross: 1000 },
        ],
        { old: true },
      );
      await give(sale.id, [[sale.lineOf("c"), 1, false]], { note: "törött" });
      assert.deepEqual(
        await moved(() => give(sale.id, [[sale.lineOf("k1"), 1]])),
        { a: 1, b: 2 },
      );
    });

    it("an older sale with two bundles whose make-up was swapped is not split between them", async () => {
      const sale = await sell(
        [
          { key: "k1", quantity: 1, unitGross: 5000 },
          { key: "k2", quantity: 1, unitGross: 5000 },
        ],
        { old: true },
      );
      await setBundle("k1", [["c", 1]]);
      await setBundle("k2", [
        ["a", 1],
        ["b", 2],
      ]);
      try {
        await assert.rejects(
          give(sale.id, [[sale.lineOf("k1"), 1]]),
          /minden megmaradt tétel egyszerre/,
        );
        assert.deepEqual(
          await moved(() =>
            give(sale.id, [
              [sale.lineOf("k1"), 1],
              [sale.lineOf("k2"), 1],
            ]),
          ),
          { a: 1, b: 2, c: 1 },
        );
      } finally {
        await setBundle("k1", [
          ["a", 1],
          ["b", 2],
        ]);
        await setBundle("k2", [["c", 1]]);
      }
    });

    it("a damaged piece: the money goes back, the stock does not move, and the note has to say why", async () => {
      const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
      await assert.rejects(
        give(sale.id, [[sale.lineOf("a"), 1, false]], { note: "  " }),
        /mi a baja/,
      );
      let view: Awaited<ReturnType<typeof give>> | null = null;
      assert.deepEqual(
        await moved(async () => {
          view = await give(sale.id, [[sale.lineOf("a"), 1, false]], {
            note: " megrepedt ",
          });
        }),
        {},
      );
      assert.equal(view!.totalGross, "1000");
      assert.equal(view!.note, "megrepedt");
      assert.equal(
        await prisma.stockMovement.count({
          where: { referenceId: view!.id },
        }),
        0,
      );
      assert.deepEqual(
        (
          await prisma.posReturnStock.findMany({
            where: { returnId: view!.id },
          })
        ).map((row) => [row.variantId, row.quantity.toString(), row.restocked]),
        [[variantIds.a, "1", false]],
      );
    });

    it("sold while the old shop had the product, returned after the takeover: the stock comes back, no number goes there", async () => {
      const outbox = () =>
        prisma.unasStockSyncOutbox.count({
          where: { variantId: variantIds.u, sourceProcess: "POS_RETURN" },
        });
      const sale = await sell([{ key: "u", quantity: 2, unitGross: 1000 }]);
      // before the takeover it does go out: the enum value and the writer's own row
      await give(sale.id, [[sale.lineOf("u"), 1]]);
      assert.equal(await outbox(), 1);
      await prisma.product.update({
        where: { id: productIds.u },
        data: { catalogAuthority: "ACROPORA" },
      });
      assert.deepEqual(
        await moved(() => give(sale.id, [[sale.lineOf("u"), 1]])),
        { u: 1 },
      );
      assert.equal(await outbox(), 1);
    });

    it("a sale whose points cannot go back, a missing one and a webshop order are refused, and nothing is written", async () => {
      const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
      await prisma.salesOrder.update({
        where: { id: sale.id },
        data: { loyaltyRedeemedPoints: 100, loyaltyRedeemedHuf: D(100) },
      });
      assert.match((await returns.forSale(sale.id)).refusal!, /hűségponttal/);
      assert.deepEqual(
        await moved(() =>
          assert.rejects(
            give(sale.id, [[sale.lineOf("a"), 1]]),
            /hűségponttal/,
          ),
        ),
        {},
      );
      await prisma.salesOrder.update({
        where: { id: sale.id },
        data: { channel: "UNAS" },
      });
      for (const id of [sale.id, "nincs-ilyen"])
        await assert.rejects(
          give(id, [[sale.lineOf("a"), 1]]),
          NotFoundException,
        );
      assert.equal(
        await prisma.posReturn.count({ where: { salesOrderId: sale.id } }),
        0,
      );
    });

    it("paid with points: in parts the points go back to the account they came from, once each, and the rest is money", async () => {
      const sale = await sell([{ key: "a", quantity: 3, unitGross: 1000 }]);
      await paidWithPoints(sale, 1000);
      const before = await returns.forSale(sale.id);
      assert.equal(before.refusal, null);
      assert.deepEqual(before.loyalty, {
        paidGross: 3000,
        redeemedPoints: 1000,
        pointValueHuf: 1,
        returnedGross: 0,
        returnedPoints: 0,
        atOnce: false,
      });
      const line = sale.lineOf("a");

      // an old page, or one from before another till's return: nothing is written, nothing goes back
      for (const shown of [
        undefined,
        { money: 1000, points: 0 },
        { money: 668, points: 332 },
      ])
        assert.deepEqual(
          await moved(() =>
            assert.rejects(
              give(sale.id, [[line, 1]], { shown }),
              /667 Ft és 333 pont/,
            ),
          ),
          {},
        );
      assert.equal(ledger.entries.size, 0);

      const key = nextKey();
      const shown = { money: 667, points: 333 };
      const first = await give(sale.id, [[line, 1]], { key, shown });
      assert.deepEqual(
        [first.totalGross, first.refundGross, first.loyalty],
        [
          "1000",
          "667",
          { points: 333, gross: "333", state: "DONE", reason: null },
        ],
      );
      // the answer was lost: the same request shows the figures from before, and gets the same return
      assert.equal(
        (await give(sale.id, [[line, 1]], { key, shown })).id,
        first.id,
      );
      const last = await give(sale.id, [[line, 2]], {
        shown: { money: 1333, points: 667 },
      });
      assert.deepEqual(
        [...ledger.entries],
        [
          [
            `pos-return:${first.id}`,
            { customerId: `cus-${sale.id}`, points: 333 },
          ],
          [
            `pos-return:${last.id}`,
            { customerId: `cus-${sale.id}`, points: 667 },
          ],
        ],
      );
      const after = await returns.forSale(sale.id);
      assert.equal(after.loyalty!.returnedPoints, 1000);
      assert.equal(after.loyalty!.returnedGross, 3000);
      // the lists and the day's summary say the money, not what the goods are worth
      const { items } = await new PosSaleRepository().list({
        page: 1,
        pageSize: 100,
      });
      const listed = items.find((item) => item.id === sale.id)!;
      assert.equal(listed.returnedGross, "2000");
      assert.equal(listed.returnedPoints, 1000);
    });

    it("two tills at once on a sale paid with points: the second one's screen is old, it is refused", async () => {
      const sale = await sell([{ key: "a", quantity: 2, unitGross: 1000 }]);
      await paidWithPoints(sale, 999);
      const line = sale.lineOf("a");
      // 499.5 points each: whoever is second gets 500
      const outcomes = await Promise.allSettled(
        [1, 2].map(() =>
          give(sale.id, [[line, 1]], { shown: { money: 501, points: 499 } }),
        ),
      );
      assert.deepEqual(outcomes.map((row) => row.status).sort(), [
        "fulfilled",
        "rejected",
      ]);
      assert.equal(
        (await returns.forSale(sale.id)).loyalty!.returnedPoints,
        499,
      );
    });

    it("the webshop does not answer: the return stands, the points go back later, once, and not by a second try of a settled one", async () => {
      const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
      await paidWithPoints(sale, 400);
      ledger.down = new PosLoyaltyShopError("transient", "HTTP 503");
      const recorded = await give(sale.id, [[sale.lineOf("a"), 1]], {
        shown: { money: 600, points: 400 },
      });
      assert.equal(recorded.loyalty!.state, "PENDING");
      const mine = async (now: Date) =>
        (await credits.issues(now)).filter((row) => row.saleId === sale.id);
      // on its way is not an issue; an hour later it is
      assert.deepEqual(await mine(new Date()), []);
      const later = new Date(Date.now() + 2 * 60 * 60_000);
      assert.deepEqual(
        (await mine(later)).map((row) => [row.returnId, row.state, row.points]),
        [[recorded.id, "PENDING", 400]],
      );
      // tried just now: this round leaves it
      const calls = ledger.calls;
      await credits.retryPending(new Date(), 1000);
      assert.equal(ledger.calls, calls);

      ledger.down = null;
      await credits.retryPending(later, 1000);
      await credits.retryPending(later, 1000);
      const reference = `pos-return:${recorded.id}`;
      assert.equal(ledger.entries.get(reference)!.points, 400);
      assert.equal(
        (await returns.forSale(sale.id)).returns[0]!.loyalty!.state,
        "DONE",
      );
      assert.deepEqual(await mine(later), []);
    });

    it("the longest waiting is tried first, so stuck ones do not hold back a new one for ever", async () => {
      const ids: string[] = [];
      for (const triedAt of ["2020-01-03", "2020-01-01", null]) {
        const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
        await paidWithPoints(sale, 100);
        ledger.down = new PosLoyaltyShopError("transient", "HTTP 503");
        const row = await give(sale.id, [[sale.lineOf("a"), 1]], {
          shown: { money: 900, points: 100 },
        });
        await prisma.posReturn.update({
          where: { id: row.id },
          data: {
            loyaltyTriedAt: triedAt ? new Date(triedAt) : null,
            createdAt: new Date("2020-01-01"),
          },
        });
        ids.push(row.id);
      }
      ledger.down = null;
      assert.deepEqual(
        (await creditRows.pending(new Date("2020-02-01"), 1000)).filter((id) =>
          ids.includes(id),
        ),
        [ids[2], ids[1], ids[0]],
      );
      await credits.retryPending(new Date("2020-02-01"), 1000);
    });

    it("a credit that cannot go through stops with its reason; a person tries it again or settles it, by name, and it is not touched after", async () => {
      const make = async () => {
        const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
        await paidWithPoints(sale, 100);
        return give(sale.id, [[sale.lineOf("a"), 1]], {
          shown: { money: 900, points: 100 },
        });
      };
      ledger.down = new PosLoyaltyShopError("no_customer", "HTTP 404");
      const gone = await make();
      assert.deepEqual(
        [gone.loyalty!.state, gone.loyalty!.reason],
        ["DIVERGED", "NO_CUSTOMER"],
      );
      ledger.down = new PosLoyaltyShopError("conflict", "HTTP 409");
      const clash = await make();
      assert.equal(clash.loyalty!.reason, "CONFLICT");

      // the tries ran out
      ledger.down = new PosLoyaltyShopError("transient", "HTTP 503");
      const tired = await make();
      await assert.rejects(
        returns.retryLoyalty(tired.id, userId),
        ConflictException,
      );
      await prisma.posReturn.update({
        where: { id: tired.id },
        data: { loyaltyAttempts: 143, loyaltyTriedAt: new Date("2020-01-01") },
      });
      await credits.retryPending(new Date("2020-02-01"), 1000);
      const issue = (await credits.issues()).find(
        (row) => row.returnId === tired.id,
      );
      assert.equal(issue!.reason, "GAVE_UP");

      // again, from the start: while the webshop is still down it waits, with all its tries
      const waiting = await returns.retryLoyalty(tired.id, userId);
      assert.equal(waiting.loyalty!.state, "PENDING");
      assert.equal((await creditRows.find(tired.id))!.attempts, 1);
      ledger.down = null;
      assert.equal(
        (await returns.retryLoyalty(gone.id, userId)).loyalty!.state,
        "DONE",
      );

      await assert.rejects(
        returns.resolveLoyalty(clash.id, userId, "   rövid  "),
        /legalább 10/,
      );
      const settled = await returns.resolveLoyalty(
        clash.id,
        userId,
        "A vevő egyenlegén kézzel jóváírva.",
      );
      assert.equal(settled.loyalty!.state, "RESOLVED");
      await assert.rejects(
        returns.resolveLoyalty(clash.id, userId, "Még egyszer lezárnám."),
        ConflictException,
      );
      const later = new Date(Date.now() + 2 * 60 * 60_000);
      // not even looked at: settled ones would take the round's places from the waiting
      assert.equal(
        (await creditRows.pending(later, 1000)).includes(clash.id),
        false,
      );
      await credits.retryPending(later, 1000);
      assert.equal(ledger.entries.has(`pos-return:${clash.id}`), false);
      assert.deepEqual(
        (
          await prisma.auditLog.findMany({
            where: { userId, entityType: "PosReturn" },
            orderBy: { createdAt: "asc" },
            select: { action: true, entityId: true, metadata: true },
          })
        ).map((row) => [row.action, row.entityId, row.metadata]),
        [
          [
            "pos_return_loyalty.retried",
            tired.id,
            { previousReason: "GAVE_UP", points: 100 },
          ],
          [
            "pos_return_loyalty.retried",
            gone.id,
            { previousReason: "NO_CUSTOMER", points: 100 },
          ],
          [
            "pos_return_loyalty.resolved",
            clash.id,
            {
              previousReason: "CONFLICT",
              points: 100,
              note: "A vevő egyenlegén kézzel jóváírva.",
            },
          ],
        ],
      );
    });

    it(
      "the till does not wait longer than it may for the webshop",
      {
        timeout: 15_000,
      },
      async () => {
        const sale = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
        await paidWithPoints(sale, 100);
        let answer: () => void = () => undefined;
        const slow = new PosReturnLoyaltyService(creditRows, {
          adjust: () =>
            new Promise((resolve) => {
              answer = () =>
                resolve({ entryId: "late", balance: 0, created: true });
            }),
        } as unknown as PosLoyaltyShop);
        (slow as unknown as { answerMs: number }).answerMs = 20;
        const recorded = await new PosReturnService(
          new PosReturnRepository(),
          slow,
        ).create(
          sale.id,
          {
            key: nextKey(),
            refundMethod: "CASH",
            lines: [{ lineId: sale.lineOf("a"), quantity: 1, restock: true }],
            shown: { money: 900, points: 100 },
          },
          userId,
        );
        assert.equal(recorded.loyalty!.state, "PENDING");
        answer();
        for (let i = 0; i < 50; i += 1) {
          if ((await creditRows.find(recorded.id))!.state === "DONE") break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.equal((await creditRows.find(recorded.id))!.state, "DONE");
      },
    );

    it("the sale's invoice starts from what the customer kept, and there is none when everything came back", async () => {
      const billing = new BillingDocumentsService(
        new BillingDocumentsRepository(),
      );
      const sale = await sell(
        [
          { key: "a", quantity: 3, unitGross: 1000 },
          {
            description: "Beüzemelés",
            vatRatePercent: 27,
            quantity: 1,
            unitGross: 2000,
          },
        ],
        { discountPercent: 15 },
      );
      const typed = sale.detail.lines.find((line) => !line.variantId)!.id;
      const back = await give(sale.id, [
        [sale.lineOf("a"), 1],
        [typed, 1],
      ]);
      const start = await billing.posSale(sale.id);
      assert.deepEqual(
        start.lines.map((line) => [line.sku, line.quantity, line.lineGross]),
        [[`${prefix}-a`, "2", "1700"]],
      );
      assert.equal(start.refusal, null);
      // the refund and the invoice together are what was paid
      assert.equal(Number(back.totalGross) + 1700, 4250);
      await give(sale.id, [[sale.lineOf("a"), 2]]);
      const none = await billing.posSale(sale.id);
      assert.deepEqual(none.lines, []);
      assert.match(none.refusal!, /minden tételét visszavették/);
    });

    it("the invoice of a sale paid with points takes off the points that still pay for the kept goods", async () => {
      const billing = new BillingDocumentsService(
        new BillingDocumentsRepository(),
      );
      const sale = await sell([{ key: "a", quantity: 3, unitGross: 1000 }]);
      await paidWithPoints(sale, 1000);
      const descriptions = async () =>
        (await billing.posSale(sale.id)).loyaltyLines.map(
          (line) => line.description,
        );
      assert.deepEqual(await descriptions(), [
        "Hűségpont kedvezmény (1000 pont)",
      ]);
      await give(sale.id, [[sale.lineOf("a"), 1]], {
        shown: { money: 667, points: 333 },
      });
      assert.deepEqual(await descriptions(), [
        "Hűségpont kedvezmény (667 pont)",
      ]);
    });

    it("an invoice issued before the return says it still holds it; the one made after does not", async () => {
      const billing = new BillingDocumentsService(
        new BillingDocumentsRepository(),
      );
      const sale = await sell([{ key: "a", quantity: 3, unitGross: 1000 }]);
      const line = sale.detail.lines[0]!;
      const invoice = (number: string, quantity: number) =>
        prisma.invoice.create({
          data: {
            direction: "OUTBOUND",
            source: "SZAMLAZZ",
            partnerName: "Teszt",
            documentType: "INVOICE",
            status: "ISSUED",
            invoiceNumber: `${prefix}-${number}`,
            sourceType: "POS_TRANSACTION",
            sourceId: sale.id,
            grossAmount: quantity * 1000,
            lines: {
              create: {
                productId: productIds.a!,
                variantId: line.variantId,
                description: "Teszt",
                quantity,
                unitNet: 787.4,
                vatRatePercent: 27,
                netAmount: quantity * 787.4,
                vatAmount: quantity * 212.6,
                grossAmount: quantity * 1000,
              },
            },
          },
          select: { id: true },
        });
      const ids: string[] = [];
      try {
        const first = await invoice("E-1", 3);
        ids.push(first.id);
        const state = async () => (await billing.posSale(sale.id)).invoice;
        assert.equal((await state())?.holdsReturned, false);
        await give(sale.id, [[line.id, 1]]);
        assert.equal((await state())?.holdsReturned, true);
        await prisma.invoice.delete({ where: { id: first.id } });
        ids.push((await invoice("E-2", 2)).id);
        assert.deepEqual(await state(), {
          id: ids[1],
          number: `${prefix}-E-2`,
          holdsReturned: false,
        });
      } finally {
        await prisma.invoice.deleteMany({ where: { id: { in: ids } } });
      }
    });

    it("the sales list and the customer's orders say what was given back; a sale without a return says nothing", async () => {
      const customer = await prisma.customer.create({
        data: {
          displayName: `${prefix} vevő`,
          customerNumber: `${prefix}-c`,
          type: "PERSON",
        },
        select: { id: true },
      });
      const from = new Date();
      const sale = await sell([{ key: "a", quantity: 3, unitGross: 1000 }]);
      const kept = await sell([{ key: "a", quantity: 1, unitGross: 1000 }]);
      await prisma.salesOrder.updateMany({
        where: { id: { in: [sale.id, kept.id] } },
        data: { customerId: customer.id },
      });
      try {
        await give(sale.id, [[sale.lineOf("a"), 1]]);
        await give(sale.id, [[sale.lineOf("a"), 1]]);
        const list = await sales.list({
          page: 1,
          pageSize: 25,
          createdFrom: from.toISOString(),
        });
        const orders = await new CustomersRepository().orders(customer.id);
        for (const items of [list.items, orders!.items]) {
          const of = (id: string) => items.find((item) => item.id === id)!;
          assert.equal(of(sale.id).returnedGross, "2000");
          assert.equal(of(sale.id).returnedPoints, 0);
          assert.equal(Number(of(sale.id).totalGross), 3000);
          assert.equal(of(kept.id).returnedGross, null);
        }
      } finally {
        await prisma.salesOrder.updateMany({
          where: { customerId: customer.id },
          data: { customerId: null },
        });
        await prisma.customer.delete({ where: { id: customer.id } });
      }
    });

    it("the list gives the returns of the asked time, newest first", async () => {
      const from = new Date();
      const sale = await sell([{ key: "a", quantity: 2, unitGross: 1000 }]);
      const first = await give(sale.id, [[sale.lineOf("a"), 1]]);
      const second = await give(sale.id, [[sale.lineOf("a"), 1]]);
      const page = (createdFrom: Date, createdTo?: Date) =>
        returns.list({
          page: 1,
          pageSize: 20,
          createdFrom: createdFrom.toISOString(),
          createdTo: createdTo?.toISOString(),
        });
      const listed = await page(from);
      assert.deepEqual(
        listed.items.map((row) => [row.id, row.orderNumber]),
        [second, first].map((row) => [row.id, sale.detail.orderNumber]),
      );
      assert.equal(listed.pagination.totalItems, 2);
      assert.equal(
        (await page(new Date(0), from)).items.some(
          (row) => row.id === first.id,
        ),
        false,
      );
    });
  },
);

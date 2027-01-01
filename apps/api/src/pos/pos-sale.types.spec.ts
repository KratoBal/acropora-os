import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";

import {
  toPosSaleDetail,
  toPosSaleListItem,
  type SalesOrderListWithRelations,
  type SalesOrderWithRelations,
} from "./pos-sale.types.js";

describe("toPosSaleDetail", () => {
  it("maps an order and its lines, falling back to null for missing customer/cashier", () => {
    const order: SalesOrderWithRelations = {
      id: "sale-1",
      orderNumber: "POS-1",
      status: "COMPLETED",
      paymentMethod: "CASH",
      currency: "HUF",
      totalNet: new Prisma.Decimal("200"),
      totalTax: new Prisma.Decimal("54"),
      totalGross: new Prisma.Decimal("254"),
      discountPercent: new Prisma.Decimal("5"),
      createdAt: new Date("2026-07-21T10:00:00.000Z"),
      completedAt: new Date("2026-07-21T10:00:05.000Z"),
      customer: null,
      soldBy: { displayName: "Teszt Pénztáros" },
      lines: [
        {
          id: "line-1",
          variantId: "variant-1",
          sku: "REEF-SALT-01",
          description: "Reef Salt",
          quantity: new Prisma.Decimal("2"),
          unit: "db",
          unitNet: new Prisma.Decimal("100"),
          taxRate: new Prisma.Decimal("27"),
          lineGross: new Prisma.Decimal("254"),
          discountPercent: new Prisma.Decimal("10"),
          syncStatus: "OK",
          syncError: null,
        },
      ],
    };

    const detail = toPosSaleDetail(order);

    assert.equal(detail.customerName, null);
    assert.equal(detail.soldByName, "Teszt Pénztáros");
    assert.equal(detail.totalGross, "254");
    assert.equal(detail.discountPercent, "5");
    assert.equal(detail.lines.length, 1);
    assert.equal(detail.lines[0]?.productName, "Reef Salt");
    assert.equal(detail.lines[0]?.quantity, "2");
    assert.equal(detail.lines[0]?.discountPercent, "10");
  });
});

describe("toPosSaleListItem", () => {
  it("maps a list row including the line count", () => {
    const row: SalesOrderListWithRelations = {
      id: "sale-1",
      orderNumber: "POS-1",
      status: "COMPLETED",
      paymentMethod: "CARD",
      totalGross: new Prisma.Decimal("254"),
      createdAt: new Date("2026-07-21T10:00:00.000Z"),
      customer: { displayName: "Kiss Anna" },
      soldBy: null,
      posReturns: [],
      _count: { lines: 3 },
    };

    const item = toPosSaleListItem(row);

    assert.equal(item.customerName, "Kiss Anna");
    assert.equal(item.soldByName, null);
    assert.equal(item.lineCount, 3);
    assert.equal(item.paymentMethod, "CARD");
    assert.equal(item.returnedGross, null);
  });

  it("carries what was given back over all returns; a returned free line is 0, not nothing", () => {
    const row = {
      totalGross: new Prisma.Decimal("254"),
      createdAt: new Date("2026-07-21T10:00:00.000Z"),
      customer: null,
      soldBy: null,
      _count: { lines: 1 },
    } as unknown as SalesOrderListWithRelations;
    const back = (...amounts: string[]) =>
      toPosSaleListItem({
        ...row,
        posReturns: amounts.map((amount) => ({
          totalGross: new Prisma.Decimal(amount),
          loyaltyHuf: new Prisma.Decimal(0),
          loyaltyPoints: 0,
        })),
      });
    assert.equal(back("100", "27").returnedGross, "127");
    assert.equal(back("0").returnedGross, "0");
    assert.equal(back("100").totalGross, "254");
    assert.equal(back("100").returnedPoints, 0);
    const inPoints = toPosSaleListItem({
      ...row,
      posReturns: [200, 54].map((huf) => ({
        totalGross: new Prisma.Decimal(huf),
        loyaltyHuf: new Prisma.Decimal(huf),
        loyaltyPoints: huf,
      })),
    });
    assert.equal(inPoints.returnedGross, "0");
    assert.equal(inPoints.returnedPoints, 254);
  });
});

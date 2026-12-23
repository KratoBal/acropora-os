import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";

import {
  createOutboxDouble,
  type OutboxDoubleRow,
} from "../testing/unas-stock-sync-outbox.double.js";

import {
  PosSaleRepository,
  type CreatePosSaleLine,
  type CreatePosSaleParams,
  type PosSaleTransaction,
  type PosSaleDatabase,
} from "./pos-sale.repository.js";
import { TILL_SALE_PRODUCTS } from "./pos-sellable.js";

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/// Fake exercising PosSaleRepository.createSale() end to end, including the
/// shared postInventoryMovement() primitive - this repository no longer has
/// its own StockMovement/StockItem-writing or UNAS-calling code, see
/// pos-sale.repository.ts. As with the leltár/beszerzés fakes, this in-memory
/// double proves ordering and idempotency at the application level but not
/// genuine cross-statement Postgres rollback - that's covered at the shared
/// primitive level by inventory-movement-writer.spec.ts.
class FakeDb implements PosSaleDatabase {
  warehouseId = "wh-1";
  orders: Array<{ id: string; orderNumber: string }> = [];
  stockItems: Array<{ id: string; variantId: string; onHand: Prisma.Decimal }> =
    [];
  movements: Array<{ id: string; idempotencyKey: string | null }> = [];
  movementLines: Array<{ variantId: string; quantity: Prisma.Decimal }> = [];
  outbox: OutboxDoubleRow[] = [];
  lastSalesOrderFindManyArgs: any;
  lastSalesOrderCountArgs: any;
  lastSalesOrderCreateData: any;
  /// A pontbeváltás sora (4. szelet): az `updateMany` találatainak száma beállítható, hogy a kettős beváltás elbukása játszható legyen.
  redemptionClaims: any[] = [];
  redemptionMatches = 1;

  posLoyaltyRedemption = {
    updateMany: async (args: any) => {
      this.redemptionClaims.push(args);
      return { count: this.redemptionMatches };
    },
  };

  salesOrder = {
    create: async (args: any) => {
      const id = nextId("order");
      this.lastSalesOrderCreateData = args.data;
      this.orders.push({ id, orderNumber: args.data.orderNumber });
      return {
        id,
        orderNumber: args.data.orderNumber,
        status: args.data.status,
        paymentMethod: args.data.paymentMethod,
        customer: null,
        soldBy: null,
        currency: args.data.currency,
        totalNet: args.data.totalNet,
        totalTax: args.data.totalTax,
        totalGross: args.data.totalGross,
        discountPercent: args.data.discountPercent,
        loyaltyRedeemedPoints: args.data.loyaltyRedeemedPoints ?? null,
        loyaltyRedeemedHuf:
          args.data.loyaltyRedeemedHuf === undefined
            ? null
            : new Prisma.Decimal(args.data.loyaltyRedeemedHuf),
        createdAt: new Date(),
        completedAt: args.data.completedAt,
        lines: (args.data.lines?.create ?? []).map(
          (line: any, index: number) => ({
            id: `line-${index}`,
            variantId: line.variantId,
            sku: line.sku,
            productName: line.description,
            quantity: line.quantity,
            unit: line.unit,
            unitNet: line.unitNet,
            taxRate: line.taxRate,
            lineGross: line.lineGross,
            discountPercent: line.discountPercent,
            syncStatus: line.syncStatus,
            syncError: line.syncError,
          }),
        ),
      };
    },
    findMany: async (args: any) => {
      this.lastSalesOrderFindManyArgs = args;
      return [];
    },
    findUnique: async () => null,
    count: async (args: any) => {
      this.lastSalesOrderCountArgs = args;
      return 0;
    },
  };

  posReturn = { findMany: async () => [] };

  stockItem = {
    findFirst: async (args: any) => {
      const item = this.stockItems.find(
        (stockItem) => stockItem.variantId === args.where.variantId,
      );
      return item ? { id: item.id, onHand: item.onHand } : null;
    },
    update: async (args: any) => {
      const item = this.stockItems.find((s) => s.id === args.where.id)!;
      item.onHand = args.data.onHand;
      return item;
    },
    create: async (args: any) => {
      const item = {
        id: nextId("stock"),
        variantId: args.data.variantId as string,
        onHand: args.data.onHand as Prisma.Decimal,
      };
      this.stockItems.push(item);
      return item;
    },
    findMany: async () => [],
  };

  stockMovement = {
    findFirst: async (args: any) => {
      const found = this.movements.find(
        (m) => m.idempotencyKey === args.where.idempotencyKey,
      );
      return found ? { id: found.id } : null;
    },
    create: async (args: any) => {
      const movement = {
        id: nextId("movement"),
        idempotencyKey: args.data.idempotencyKey ?? null,
      };
      this.movements.push(movement);
      return movement;
    },
  };

  stockMovementLine = {
    create: async (args: any) => {
      this.movementLines.push({
        variantId: args.data.variantId,
        quantity: args.data.quantity,
      });
      return {};
    },
  };

  unasStockSyncOutbox = createOutboxDouble(this.outbox, nextId);

  async $executeRaw() {
    return 1;
  }

  warehouse = {
    findFirst: async () => ({ id: this.warehouseId, name: "Fő raktár" }),
    create: async () => ({ id: this.warehouseId, name: "Fő raktár" }),
  };

  variantRows: any[] = [];
  variantFindManyArgs: any;
  productVariant = {
    findMany: async (args: unknown) => {
      this.variantFindManyArgs = args;
      return this.variantRows;
    },
  };

  /// Typed, not `any`: `this` is what reaches the movement writer, so the
  /// compiler has to check it against the same contract the repository
  /// promises it.
  async $transaction<T>(
    operation: (transaction: PosSaleTransaction) => Promise<T>,
  ) {
    return operation(this);
  }
}

function repositoryWith(db: FakeDb) {
  return new PosSaleRepository(db as unknown as PosSaleDatabase);
}

function line(overrides: Partial<CreatePosSaleLine> = {}): CreatePosSaleLine {
  return {
    variantId: "variant-1",
    sku: "REEF-SALT-01",
    productName: "Reef Salt",
    unit: "db",
    quantity: new Prisma.Decimal("1"),
    taxRate: new Prisma.Decimal("27"),
    unitNet: new Prisma.Decimal("100"),
    lineGross: new Prisma.Decimal("127"),
    discountPercent: null,
    syncToUnas: true,
    stockComponents: [
      {
        variantId: "variant-1",
        sku: "REEF-SALT-01",
        productName: "Reef Salt",
        unit: "db",
        quantityPerSale: new Prisma.Decimal(1),
        syncToUnas: true,
      },
    ],
    ...overrides,
  };
}

function baseParams(
  overrides: Partial<CreatePosSaleParams> = {},
): CreatePosSaleParams {
  return {
    orderNumber: "POS-1",
    requestKey: null,
    warehouseId: "wh-1",
    actorUserId: "user-1",
    paymentMethod: "CASH",
    customerId: null,
    discountPercent: null,
    lines: [line()],
    totals: {
      totalNet: new Prisma.Decimal("100"),
      totalTax: new Prisma.Decimal("27"),
      totalGross: new Prisma.Decimal("127"),
    },
    ...overrides,
  };
}

describe("PosSaleRepository.createSale", () => {
  it("creates the SalesOrder and books a SALE movement reducing stock, all in one call", async () => {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("10"),
    });
    const repository = repositoryWith(db);

    const result = await repository.createSale(
      baseParams({ lines: [line({ quantity: new Prisma.Decimal("3") })] }),
    );

    assert.equal(db.orders.length, 1);
    assert.equal(db.movements.length, 1);
    assert.equal(db.movementLines.length, 1);
    assert.equal(db.movementLines[0]?.quantity.toString(), "3");
    assert.equal(db.stockItems[0]?.onHand.toString(), "7");
    assert.equal(db.outbox.length, 1);
    assert.equal(db.outbox[0]?.targetOnHand.toString(), "7");
    assert.equal(result.stockWarnings.length, 0);
    assert.equal(result.detail.status, "COMPLETED");
  });

  // A KÉZI TÉTEL (hétfői lista M3). MI PIROSÍT: ha a kézi sor készletet
  // mozgatna vagy UNAS-sort írna; ha egy csupa kézi eladás mozgást (üres
  // bizonylatot) könyvelne; ha a termékes sor mozgása a kézi mellett elveszne.
  it("a manual line books no stock and no UNAS row; the product line next to it still does", async () => {
    const manual = line({
      variantId: null,
      sku: "KÉZI",
      productName: "Akvárium beüzemelés",
      syncToUnas: false,
      stockComponents: [],
    });
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("10"),
    });
    const mixed = await repositoryWith(db).createSale(
      baseParams({ lines: [manual, line()] }),
    );
    const onlyManual = new FakeDb();
    await repositoryWith(onlyManual).createSale(
      baseParams({ orderNumber: "POS-2", lines: [manual] }),
    );
    assert.deepEqual(
      {
        mixedLines: mixed.detail.lines.map((saved) => [
          saved.variantId,
          saved.sku,
        ]),
        mixedMovementLines: db.movementLines.map((moved) => moved.variantId),
        mixedOutbox: db.outbox.length,
        onlyManualOrders: onlyManual.orders.length,
        onlyManualMovements: onlyManual.movements.length,
        onlyManualOutbox: onlyManual.outbox.length,
      },
      {
        mixedLines: [
          [null, "KÉZI"],
          ["variant-1", "REEF-SALT-01"],
        ],
        mixedMovementLines: ["variant-1"],
        mixedOutbox: 1,
        onlyManualOrders: 1,
        onlyManualMovements: 0,
        onlyManualOutbox: 0,
      },
      "POS-MANUAL-REPO",
    );
  });

  it("books a package sale against component variants instead of the package variant", async () => {
    const db = new FakeDb();
    db.stockItems.push(
      {
        id: "stock-a",
        variantId: "component-a",
        onHand: new Prisma.Decimal("10"),
      },
      {
        id: "stock-b",
        variantId: "component-b",
        onHand: new Prisma.Decimal("5"),
      },
    );

    await repositoryWith(db).createSale(
      baseParams({
        lines: [
          line({
            variantId: "package-1",
            sku: "BUNDLE-1",
            quantity: new Prisma.Decimal("2"),
            stockComponents: [
              {
                variantId: "component-a",
                sku: "COMP-A",
                productName: "Komponens A",
                unit: "db",
                quantityPerSale: new Prisma.Decimal("2"),
                syncToUnas: true,
              },
              {
                variantId: "component-b",
                sku: "COMP-B",
                productName: "Komponens B",
                unit: "db",
                quantityPerSale: new Prisma.Decimal("0.5"),
                syncToUnas: true,
              },
            ],
          }),
        ],
      }),
    );

    assert.equal(
      db.stockItems
        .find((item) => item.variantId === "component-a")
        ?.onHand.toString(),
      "6",
    );
    assert.equal(
      db.stockItems
        .find((item) => item.variantId === "component-b")
        ?.onHand.toString(),
      "4",
    );
    assert.equal(
      db.stockItems.some((item) => item.variantId === "package-1"),
      false,
    );
    assert.deepEqual(db.outbox.map((row) => row.variantId).sort(), [
      "component-a",
      "component-b",
    ]);
  });

  it("allows the resulting stock to go negative and reports it as a stockWarning, without blocking or throwing", async () => {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("1"),
    });
    const repository = repositoryWith(db);

    const result = await repository.createSale(
      baseParams({ lines: [line({ quantity: new Prisma.Decimal("3") })] }),
    );

    assert.equal(db.stockItems[0]?.onHand.toString(), "-2");
    assert.equal(result.stockWarnings.length, 1);
    assert.equal(result.stockWarnings[0]?.resultingQty, "-2");
    assert.equal(result.stockWarnings[0]?.sku, "REEF-SALT-01");
    // The sale itself must still be completed - negative stock never blocks
    // a POS sale (see docs/INVENTORY-CONSISTENCY.md, "Negatív készlet").
    assert.equal(result.detail.status, "COMPLETED");
    assert.equal(db.orders.length, 1);
  });

  it("is idempotent for a repeated call with the same orderNumber - does not double-book stock or create a second movement", async () => {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("10"),
    });
    const repository = repositoryWith(db);
    const params = baseParams({
      lines: [line({ quantity: new Prisma.Decimal("3") })],
    });

    await repository.createSale(params);
    assert.equal(db.movements.length, 1);
    assert.equal(db.stockItems[0]?.onHand.toString(), "7");

    // Same orderNumber => same idempotencyKey (POS_SALE:<orderNumber>) - the
    // shared writer's own idempotency check must catch this even though the
    // repository doesn't do its own separate check (documented limitation:
    // this only protects the *same* orderNumber being processed twice, not a
    // genuine client double-submit that would generate a fresh orderNumber -
    // see buildIdempotencyKey's doc comment).
    await repository.createSale(params);
    assert.equal(db.movements.length, 1, "no second movement was created");
    assert.equal(
      db.stockItems[0]?.onHand.toString(),
      "7",
      "stock was not double-decremented",
    );
    assert.equal(db.outbox.length, 1, "no second outbox row was created");
  });

  it("aggregates two lines for the same physical variant without losing quantity", async () => {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("10"),
    });
    const repository = repositoryWith(db);

    await repository.createSale(
      baseParams({
        lines: [
          line({ quantity: new Prisma.Decimal("2") }),
          line({ quantity: new Prisma.Decimal("3") }),
        ],
      }),
    );

    assert.equal(db.movementLines.length, 1);
    assert.equal(db.stockItems[0]?.onHand.toString(), "5");
  });

  it("sets every created SalesOrderLine's syncStatus to PENDING, never a synchronous OK/FAILED", async () => {
    const db = new FakeDb();
    const repository = repositoryWith(db);

    const result = await repository.createSale(baseParams());

    for (const detailLine of result.detail.lines) {
      assert.equal(detailLine.syncStatus, "PENDING");
    }
  });
});

describe("PosSaleRepository.createSale: the redeemed points (e295215d, 4th slice)", () => {
  const redeemed = { redemptionId: "red-1", points: 1000, valueHuf: 1000 };

  function stocked() {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("10"),
    });
    return db;
  }

  it("stores the redeemed points and forints on the order and closes the redemption row IN the sale's transaction", async () => {
    const db = stocked();
    const result = await repositoryWith(db).createSale(
      baseParams({ loyaltyRedeemed: redeemed }),
    );
    assert.equal(db.lastSalesOrderCreateData.loyaltyRedeemedPoints, 1000);
    assert.equal(db.lastSalesOrderCreateData.loyaltyRedeemedHuf, 1000);
    assert.equal(db.redemptionClaims.length, 1);
    assert.deepEqual(db.redemptionClaims[0].where, {
      id: "red-1",
      state: "DEBITED",
      salesOrderId: null,
    });
    assert.equal(db.redemptionClaims[0].data.state, "COMPLETED");
    assert.equal(db.redemptionClaims[0].data.salesOrderId, db.orders[0]!.id);
    assert.equal(result.detail.loyaltyRedeemedPoints, 1000);
    assert.equal(result.detail.loyaltyRedeemedHuf, "1000");
  });

  it("a row that is no longer open (a second sale with the same key) fails the sale with 409 BEFORE any stock is booked", async () => {
    const db = stocked();
    db.redemptionMatches = 0;
    await assert.rejects(
      () =>
        repositoryWith(db).createSale(
          baseParams({ loyaltyRedeemed: redeemed }),
        ),
      (error: unknown) =>
        (error as { getStatus?: () => number }).getStatus?.() === 409,
    );
    assert.equal(db.movements.length, 0);
    assert.equal(db.stockItems[0]!.onHand.toString(), "10");
  });

  it("a sale without a redemption touches no redemption row and carries no redeemed fields", async () => {
    const db = stocked();
    const result = await repositoryWith(db).createSale(baseParams());
    assert.equal(db.redemptionClaims.length, 0);
    assert.equal("loyaltyRedeemedPoints" in db.lastSalesOrderCreateData, false);
    assert.equal("loyaltyRedeemedPoints" in result.detail, false);
  });
});

describe("PosSaleRepository.list", () => {
  it("filters by the requested half-open date range and orders newest first", async () => {
    const db = new FakeDb();
    const repository = repositoryWith(db);

    await repository.list({
      page: 1,
      pageSize: 10,
      createdFrom: "2026-08-08T22:00:00.000Z",
      createdTo: "2026-08-09T22:00:00.000Z",
    });

    assert.deepEqual(db.lastSalesOrderFindManyArgs.where, {
      channel: "POS",
      createdAt: {
        gte: new Date("2026-08-08T22:00:00.000Z"),
        lt: new Date("2026-08-09T22:00:00.000Z"),
      },
    });
    assert.deepEqual(db.lastSalesOrderFindManyArgs.orderBy, {
      createdAt: "desc",
    });
    assert.deepEqual(
      db.lastSalesOrderCountArgs.where,
      db.lastSalesOrderFindManyArgs.where,
    );
  });
});

/*
  A KÉSZLET NÉLKÜLI, OS-BEN FELVETT TERMÉK AZ ELADÁS-ELŐKÉSZÍTÉSBEN (kártya 94f8e5d0). MI PIROSÍT: ha az Acropora-gazdájú termék nem töltődne be, vagy szám menne róla a régi boltba;
  ha az ilyen termék készlet-összetevőt vagy UNAS-szinkront kapna (készletmozgás keletkezne); ha egy UNAS-termék `untracked` jelet kapna.
*/
describe("PosSaleRepository.currentStock, a local product without stock", () => {
  const variantRow = (over: {
    catalogAuthority: "UNAS" | "ACROPORA";
    stockTracked: boolean;
  }) => ({
    id: "v1",
    sku: "SKU-1",
    name: null,
    unit: "l",
    vatRate: new Prisma.Decimal("27"),
    unasReportedStock: null,
    product: {
      name: "Termék",
      catalogAuthority: over.catalogAuthority,
      stockTracked: over.stockTracked,
      unasSnapshot: null,
    },
  });

  it("loads UNAS-mastered variants as before, and active Acropora-mastered ones", async () => {
    const db = new FakeDb();
    await new PosSaleRepository(db).currentStock(["v1"]);
    assert.deepEqual(db.variantFindManyArgs.where, {
      id: { in: ["v1"] },
      OR: [...TILL_SALE_PRODUCTS],
    });
    assert.deepEqual(TILL_SALE_PRODUCTS, [
      // the UNAS branch asks no active flag: it did not before either
      { product: { catalogAuthority: "UNAS" } },
      {
        isActive: true,
        product: { isActive: true, catalogAuthority: "ACROPORA" },
      },
    ]);
  });

  it("sells a stocked Acropora product from its own stock with no UNAS sync, and names what a priceless one lacks", async () => {
    const db = new FakeDb();
    const stocked = variantRow({
      catalogAuthority: "ACROPORA",
      stockTracked: true,
    });
    db.variantRows = [
      {
        ...stocked,
        sellingGrossPrice: new Prisma.Decimal("5000"),
        sellingPriceCurrency: "HUF",
      },
    ];
    let info = (
      await new PosSaleRepository(db).currentStock(["v1"])
    ).variants.get("v1")!;
    assert.equal(info.unsellableReason, null);
    assert.equal(info.syncToUnas, false);
    assert.deepEqual(
      info.stockComponents.map((c) => [c.variantId, c.syncToUnas]),
      [["v1", false]],
    );
    db.variantRows = [
      { ...stocked, sellingGrossPrice: null, sellingPriceCurrency: null },
    ];
    info = (await new PosSaleRepository(db).currentStock(["v1"])).variants.get(
      "v1",
    )!;
    assert.equal(info.unsellableReason, "nincs eladási ára");
  });

  it("gives the stock-free local product no stock components and no UNAS sync, and marks it untracked", async () => {
    const db = new FakeDb();
    db.variantRows = [
      variantRow({ catalogAuthority: "ACROPORA", stockTracked: false }),
    ];
    const { variants } = await new PosSaleRepository(db).currentStock(["v1"]);
    const info = variants.get("v1")!;
    assert.equal(info.untracked, true);
    assert.equal(info.syncToUnas, false);
    assert.deepEqual(info.stockComponents, []);
    assert.equal(info.vatRate?.toString(), "27");
  });

  // A CSOMAG (kártya 1010c2ee): az átvétel után minden összetevő Acropora-gazdájú. MI PIROSÍT: ha az ilyen összetevő
  // miatt a csomag fel nem oldottnak látszana, vagy szám menne róla a régi boltba; ha a készlet nélküli összetevő
  // megbuktatná a csomagot; ha az inaktív összetevő mellett a többi mozogna.
  it("resolves a package over Acropora-mastered components, and tells unresolved from nothing to move", async () => {
    const bundle = {
      ...variantRow({ catalogAuthority: "ACROPORA", stockTracked: true }),
      sellingGrossPrice: new Prisma.Decimal("9000"),
      sellingPriceCurrency: "HUF",
      product: {
        name: "Csomag",
        catalogAuthority: "ACROPORA",
        stockTracked: true,
        isPackage: true,
        unasSnapshot: null,
      },
    };
    const part = (
      sku: string,
      catalogAuthority: "UNAS" | "ACROPORA",
      stockTracked = true,
    ) => ({
      id: `v-${sku}`,
      sku,
      unit: "db",
      isActive: true,
      product: {
        name: sku,
        catalogAuthority,
        stockTracked,
        type: "PHYSICAL",
        isPackage: false,
      },
    });
    const read = async (parts: ReturnType<typeof part>[]) => {
      const db = new FakeDb();
      db.productVariant.findMany = async () => [
        {
          ...bundle,
          product: {
            ...bundle.product,
            packageComponents: parts.map((componentVariant, index) => ({
              quantity: new Prisma.Decimal(index === 0 ? 2 : 1),
              componentVariant,
            })),
          },
        },
      ];
      const info = (
        await new PosSaleRepository(db as never).currentStock(["v1"])
      ).variants.get("v1")!;
      return [
        info.packageUnresolved,
        info.stockComponents.map((c) => [c.variantId, c.syncToUnas]),
      ];
    };

    assert.deepEqual(await read([part("A", "ACROPORA"), part("B", "UNAS")]), [
      false,
      [
        ["v-A", false],
        ["v-B", true],
      ],
    ]);
    assert.deepEqual(
      await read([
        part("A", "ACROPORA"),
        { ...part("B", "ACROPORA"), isActive: false },
      ]),
      [true, []],
    );
    assert.deepEqual(
      await read([part("A", "ACROPORA", false), part("B", "ACROPORA", false)]),
      [false, []],
    );
  });

  it("a UNAS product is never untracked, whatever its stockTracked says", async () => {
    const db = new FakeDb();
    db.variantRows = [
      variantRow({ catalogAuthority: "UNAS", stockTracked: false }),
    ];
    const { variants } = await new PosSaleRepository(db).currentStock(["v1"]);
    const info = variants.get("v1")!;
    assert.equal(info.untracked, false);
    assert.equal(info.stockComponents.length, 1);
    assert.equal(info.stockComponents[0]?.syncToUnas, true);
  });
});

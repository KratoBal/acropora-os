import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";
import type {
  InventoryCountLineSyncStatus,
  InventoryCountStatus,
} from "@acropora/types";

import {
  createOutboxDouble,
  type OutboxDoubleRow,
} from "../testing/unas-stock-sync-outbox.double.js";

import {
  InventoryCountRepository,
  type InventoryCountApplyTransaction,
  type InventoryCountDatabase,
} from "./inventory-count.repository.js";

interface FakeLine {
  id: string;
  variantId: string;
  expectedQty: Prisma.Decimal;
  countedQty: Prisma.Decimal | null;
  /// The enum, not a bare string: the contract names it, and with `string` a
  /// fixture could carry a sync status the code has no branch for.
  syncStatus: InventoryCountLineSyncStatus;
  syncError: string | null;
  /// the line's counter (stock-take review point 7); the real include always returns both
  countedAt: Date | null;
  countedBy: { displayName: string } | null;
  /// a line added during the count (stock-take review point 18); the real include always returns both
  addedAt: Date | null;
  addedBy: { displayName: string } | null;
  variant: {
    sku: string;
    unit: string;
    /// the detail reads them (os-leltar-s4); the real include always returns the list
    barcodes: { code: string }[];
    product: {
      name: string;
      catalogAuthority: "UNAS" | "ACROPORA" | null;
      /// Required, not optional. The contract promises `{...} | null`, so a
      /// fixture that simply omits it hands `undefined` to code that checks
      /// for `null` - and `?? ` and `=== null` do not agree about those two.
      /// A line with no UNAS link must say so with `null`.
      unasSnapshot: { isPackageProduct: boolean } | null;
    };
  };
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/// Fake exercising InventoryCountRepository.applyCorrection() end to end,
/// including the shared postInventoryMovement() primitive (this repository
/// no longer has its own StockMovement/StockItem-writing code - it's all in
/// inventory-movement-writer.ts). Note this in-memory double can prove
/// *ordering* (e.g. the leltár is only marked CORRECTED after all lines are
/// processed) but not genuine cross-statement rollback - that's a real
/// Postgres transaction guarantee, checked instead by
/// inventory-movement-writer.spec.ts's unit tests of the shared primitive
/// plus a real DB integration test would be needed for full end-to-end
/// proof (none exists yet for this specific flow - see the checkpoint
/// report's "known limits").
class FakeDb {
  warehouseId = "wh-1";
  lines: FakeLine[] = [];
  inventoryCountLineFindManyArgs: any;
  stockItems: Array<{ id: string; variantId: string; onHand: Prisma.Decimal }> =
    [];
  movements: Array<{ id: string; idempotencyKey: string | null }> = [];
  movementLines: Array<{ variantId: string; quantity: Prisma.Decimal }> = [];
  outbox: OutboxDoubleRow[] = [];
  count = {
    id: "count-1",
    countNumber: "LELTAR-1",
    warehouseId: this.warehouseId,
    /// Typed as the enum, not a bare string. With `string` a fixture could
    /// carry a status the code has no branch for, and nothing would say so -
    /// the contract names an enum precisely so that cannot happen.
    status: "UPLOADED" as InventoryCountStatus,
    createdAt: new Date("2026-07-20T10:00:00.000Z"),
    uploadedAt: new Date("2026-07-20T10:05:00.000Z"),
    correctedAt: null as Date | null,
    // the discard (acrobot 75691); the real include always returns both
    discardedAt: null as Date | null,
  };

  inventoryCount = {
    findUnique: async () => ({
      ...this.count,
      warehouse: { name: "Fő raktár" },
      startedBy: null,
      discardedBy: null,
      lines: this.lines,
    }),
    update: async (args: any) => {
      Object.assign(this.count, args.data);
      return {
        ...this.count,
        warehouse: { name: "Fő raktár" },
        startedBy: null,
        discardedBy: null,
        lines: this.lines,
      };
    },
    create: async () => ({
      ...this.count,
      warehouse: { name: "Fő raktár" },
      startedBy: null,
      discardedBy: null,
      lines: [],
    }),
    findMany: async () => [],
    count: async () => 0,
  };

  inventoryCountLine = {
    findMany: async (args: any) => {
      this.inventoryCountLineFindManyArgs = args;
      return this.lines;
    },
    update: async (args: any) => {
      const line = this.lines.find((l) => l.id === args.where.id)!;
      Object.assign(line, args.data);
      return line;
    },
    updateMany: async () => ({ count: 0 }),
  };

  stockItem = {
    findMany: async (args: any) => {
      const ids: string[] = args.where.variantId.in;
      return this.stockItems
        .filter((item) => ids.includes(item.variantId))
        .map((item) => ({ variantId: item.variantId, onHand: item.onHand }));
    },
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
    // nothing moved while the count was open; the database suite covers the moves
    findMany: async () => [],
  };

  unasStockSyncOutbox = createOutboxDouble(this.outbox, nextId);

  /// the advisory locks, in the order they were asked for
  locks: string[] = [];
  async $executeRaw(_sql: TemplateStringsArray, ...values: unknown[]) {
    this.locks.push(String(values[0]));
    return 1;
  }

  warehouse = {
    findFirst: async () => ({ id: this.warehouseId, name: "Fő raktár" }),
    create: async () => ({ id: this.warehouseId, name: "Fő raktár" }),
  };

  variantFindManyArgs: any;
  productVariant = {
    findMany: async (args: unknown) => {
      this.variantFindManyArgs = args;
      return [];
    },
  };

  /// Typed, not `any`: `this` is what reaches the movement writer, so the
  /// compiler has to check it against the same contract the repository
  /// promises it.
  async $transaction<T>(
    operation: (transaction: InventoryCountApplyTransaction) => Promise<T>,
  ) {
    return operation(this);
  }
}

function repositoryWith(db: FakeDb) {
  return new InventoryCountRepository(db as unknown as InventoryCountDatabase);
}

describe("InventoryCountRepository.applyCorrection", () => {
  it("creates an ADJUSTMENT movement, updates StockItem, and creates exactly one outbox row when the count differs from expected", async () => {
    const db = new FakeDb();
    db.lines.push({
      id: "line-1",
      variantId: "variant-1",
      expectedQty: new Prisma.Decimal("10"),
      countedQty: new Prisma.Decimal("8"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "sku-1",
        unit: "db",
        barcodes: [],
        product: {
          name: "Reef Pump",
          catalogAuthority: "UNAS",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });

    const repository = repositoryWith(db);
    const result = await repository.applyCorrection("count-1", "user-1");

    assert.equal(db.movementLines.length, 1);
    assert.equal(db.movementLines[0]?.quantity.toString(), "2"); // stored as abs(delta)
    assert.equal(db.stockItems.length, 1);
    assert.equal(db.stockItems[0]?.onHand.toString(), "8");
    assert.equal(db.outbox.length, 1);
    assert.equal(db.outbox[0]?.targetOnHand.toString(), "8");
    assert.equal(db.lines[0]?.syncStatus, "PENDING");
    assert.equal(result.successCount, 1);
    assert.equal(result.failedCount, 0);
    assert.equal(db.count.status, "CORRECTED");
    assert.deepEqual(
      db.inventoryCountLineFindManyArgs.include.variant.select.product,
      {
        select: {
          catalogAuthority: true,
          unasSnapshot: { select: { isPackageProduct: true } },
        },
      },
      "the correction query must load catalogAuthority before deciding whether to sync to UNAS",
    );
  });

  /*
    MI PIROSÍT: a lezárás a sorok adatbázisbeli sorrendjében zár. A közös készletíró variáns szerint zár, tehát egy közben jött
    rendeléssel (vagy egy második lezárással) egymásra várnának, és az adatbázis az egyiket elbuktatja.
  */
  it("locks the products in the order every stock write uses", async () => {
    const db = new FakeDb();
    for (const key of ["c", "a", "b"])
      db.lines.push({
        id: `line-${key}`,
        variantId: `variant-${key}`,
        expectedQty: new Prisma.Decimal("10"),
        countedQty: new Prisma.Decimal("10"),
        syncStatus: "PENDING",
        syncError: null,
        countedAt: null,
        countedBy: null,
        addedAt: null,
        addedBy: null,
        variant: {
          sku: `sku-${key}`,
          unit: "db",
          barcodes: [],
          product: {
            name: key,
            catalogAuthority: "ACROPORA",
            unasSnapshot: null,
          },
        },
      });
    await repositoryWith(db).applyCorrection("count-1", "user-1");
    assert.deepEqual(db.locks.slice(0, 3), [
      "variant-a:wh-1",
      "variant-b:wh-1",
      "variant-c:wh-1",
    ]);
  });

  it("never applies an independent inventory correction to a package product", async () => {
    const db = new FakeDb();
    db.lines.push({
      id: "line-package",
      variantId: "variant-package",
      expectedQty: new Prisma.Decimal("5"),
      countedQty: new Prisma.Decimal("0"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "BUNDLE-1",
        unit: "db",
        barcodes: [],
        product: {
          name: "Csomagtermék",
          catalogAuthority: "UNAS",
          unasSnapshot: { isPackageProduct: true },
        },
      },
    });

    await repositoryWith(db).applyCorrection("count-1", "user-1");

    assert.equal(db.movementLines.length, 0);
    assert.equal(db.stockItems.length, 0);
    assert.equal(db.outbox.length, 0);
  });

  // ffe35453: the window's number follows the close: a package product is not zeroed, a line with no stock row is measured by its
  // expected quantity, and the stock row wins over the expected quantity
  it("counts the lines a close would turn to zero by the close's own rules", async () => {
    const db = new FakeDb();
    const add = (id: string, expected: string, isPackageProduct: boolean) =>
      db.lines.push({
        id: `line-${id}`,
        variantId: id,
        expectedQty: new Prisma.Decimal(expected),
        countedQty: new Prisma.Decimal("0"),
        syncStatus: "PENDING",
        syncError: null,
        countedAt: null,
        countedBy: null,
        addedAt: null,
        addedBy: null,
        variant: {
          sku: id,
          unit: "db",
          barcodes: [],
          product: {
            name: id,
            catalogAuthority: "UNAS",
            unasSnapshot: { isPackageProduct },
          },
        },
      });
    add("package", "5", true);
    add("no-stock-row", "5", false);
    add("sold-out-since", "5", false);
    add("negative", "0", false);
    db.stockItems.push(
      { id: "s-1", variantId: "sold-out-since", onHand: new Prisma.Decimal(0) },
      { id: "s-2", variantId: "negative", onHand: new Prisma.Decimal(-2) },
    );
    assert.equal(
      await repositoryWith(db).zeroedLineCount("count-1", "wh-1"),
      1,
    );
  });

  it("corrects a local product's stock without creating an UNAS outbox row", async () => {
    const db = new FakeDb();
    db.lines.push({
      id: "line-local-1",
      variantId: "variant-local-1",
      expectedQty: new Prisma.Decimal("5"),
      countedQty: new Prisma.Decimal("4"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "LOCAL-1",
        unit: "db",
        barcodes: [],
        product: {
          name: "Helyi termék",
          catalogAuthority: "ACROPORA",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });

    await repositoryWith(db).applyCorrection("count-1", "user-1");

    assert.equal(db.movementLines.length, 1);
    assert.equal(db.stockItems[0]?.onHand.toString(), "4");
    assert.equal(db.outbox.length, 0);
  });

  it("rejects (does not double-book) when the same leltár is applied a second time via a fresh call with the same idempotency key", async () => {
    const db = new FakeDb();
    db.lines.push({
      id: "line-1",
      variantId: "variant-1",
      expectedQty: new Prisma.Decimal("10"),
      countedQty: new Prisma.Decimal("8"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "sku-1",
        unit: "db",
        barcodes: [],
        product: {
          name: "Reef Pump",
          catalogAuthority: "UNAS",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });
    const repository = repositoryWith(db);
    await repository.applyCorrection("count-1", "user-1");
    assert.equal(db.movements.length, 1);

    // Simulate a second concurrent call reaching this method again for the
    // same count id before the service-layer status guard would normally
    // stop it (see inventory-count.service.ts) - the repository's own
    // idempotency check must still catch it.
    await assert.rejects(
      () => repository.applyCorrection("count-1", "user-1"),
      /már lekönyvelte/,
    );
    assert.equal(db.movements.length, 1, "no second movement was created");
    assert.equal(db.outbox.length, 1, "no second outbox row was created");
  });

  // This is the exact scenario Balázs hit: UNAS shows 4 in stock, the leltár
  // was created before any local StockItem row existed for this variant, so
  // its "current" (expected) value fell back to the UNAS-reported 4 - and
  // counting 4 too meant the naive "no numeric difference" check used to
  // skip creating a local StockItem row entirely, leaving /products stuck
  // showing "—" forever even though the product had just been counted.
  it("still creates a StockItem baseline (without a movement or outbox row) when the count matches expected but no StockItem row exists yet", async () => {
    const db = new FakeDb();
    db.lines.push({
      id: "line-1",
      variantId: "variant-1",
      expectedQty: new Prisma.Decimal("4"),
      countedQty: new Prisma.Decimal("4"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "AI-PFAN",
        unit: "db",
        barcodes: [],
        product: {
          name: "Aqua Illumination Prime hűtőventillátor",
          catalogAuthority: "UNAS",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });

    const repository = repositoryWith(db);
    const result = await repository.applyCorrection("count-1", "user-1");

    assert.equal(db.movementLines.length, 0);
    assert.equal(db.stockItems.length, 1);
    assert.equal(db.stockItems[0]?.variantId, "variant-1");
    assert.equal(db.stockItems[0]?.onHand.toString(), "4");
    assert.equal(
      db.outbox.length,
      0,
      "a baseline-only set must not publish to UNAS",
    );
    assert.equal(result.successCount, 1);
    assert.equal(result.failedCount, 0);
  });

  it("does not touch StockItem again when the count matches and a baseline already exists", async () => {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("4"),
    });
    db.lines.push({
      id: "line-1",
      variantId: "variant-1",
      expectedQty: new Prisma.Decimal("4"),
      countedQty: new Prisma.Decimal("4"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "AI-PFAN",
        unit: "db",
        barcodes: [],
        product: {
          name: "Aqua Illumination Prime hűtőventillátor",
          catalogAuthority: "UNAS",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });

    const repository = repositoryWith(db);
    await repository.applyCorrection("count-1", "user-1");

    assert.equal(db.movementLines.length, 0);
    assert.equal(db.stockItems.length, 1);
    assert.equal(db.stockItems[0]?.onHand.toString(), "4");
  });

  it("still creates a (line-less) movement and returns a movementNumber when nothing changed at all", async () => {
    const db = new FakeDb();
    db.stockItems.push({
      id: "stock-1",
      variantId: "variant-1",
      onHand: new Prisma.Decimal("4"),
    });
    db.lines.push({
      id: "line-1",
      variantId: "variant-1",
      expectedQty: new Prisma.Decimal("4"),
      countedQty: new Prisma.Decimal("4"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "sku-1",
        unit: "db",
        barcodes: [],
        product: {
          name: "Reef Pump",
          catalogAuthority: "UNAS",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });

    const repository = repositoryWith(db);
    const result = await repository.applyCorrection("count-1", "user-1");

    assert.equal(db.movements.length, 1);
    assert.ok(result.movementNumber.startsWith("KORR-"));
    assert.equal(db.outbox.length, 0);
    assert.equal(db.count.status, "CORRECTED");
  });

  it("handles a multi-line correction: each variant gets its own movement line, StockItem, and outbox row", async () => {
    const db = new FakeDb();
    db.lines.push(
      {
        id: "line-1",
        variantId: "variant-1",
        expectedQty: new Prisma.Decimal("10"),
        countedQty: new Prisma.Decimal("8"),
        syncStatus: "PENDING",
        syncError: null,
        countedAt: null,
        countedBy: null,
        addedAt: null,
        addedBy: null,
        variant: {
          sku: "sku-1",
          unit: "db",
          barcodes: [],
          product: {
            name: "A",
            catalogAuthority: "UNAS",
            /// `null`, not omitted: this line has no UNAS snapshot.
            unasSnapshot: null,
          },
        },
      },
      {
        id: "line-2",
        variantId: "variant-2",
        expectedQty: new Prisma.Decimal("3"),
        countedQty: new Prisma.Decimal("5"),
        syncStatus: "PENDING",
        syncError: null,
        countedAt: null,
        countedBy: null,
        addedAt: null,
        addedBy: null,
        variant: {
          sku: "sku-2",
          unit: "db",
          barcodes: [],
          product: {
            name: "B",
            catalogAuthority: "UNAS",
            /// `null`, not omitted: this line has no UNAS snapshot.
            unasSnapshot: null,
          },
        },
      },
    );

    const repository = repositoryWith(db);
    const result = await repository.applyCorrection("count-1", "user-1");

    assert.equal(db.movementLines.length, 2);
    assert.equal(db.stockItems.length, 2);
    assert.equal(db.outbox.length, 2);
    assert.equal(result.successCount, 2);
    assert.equal(
      db.movements.length,
      1,
      "one movement document for the whole leltár, with two lines",
    );
  });

  it("only finalizes the leltár (status CORRECTED) after every line has been processed, never leaving a half-applied state", async () => {
    const db = new FakeDb();
    db.lines.push({
      id: "line-1",
      variantId: "variant-1",
      expectedQty: new Prisma.Decimal("10"),
      countedQty: new Prisma.Decimal("8"),
      syncStatus: "PENDING",
      syncError: null,
      countedAt: null,
      countedBy: null,
      addedAt: null,
      addedBy: null,
      variant: {
        sku: "sku-1",
        unit: "db",
        barcodes: [],
        product: {
          name: "Reef Pump",
          catalogAuthority: "UNAS",
          /// `null`, not omitted: this line has no UNAS snapshot.
          unasSnapshot: null,
        },
      },
    });
    // Force a failure partway through by breaking stockMovementLine.create.
    const originalCreate = db.stockMovementLine.create;
    let calls = 0;
    db.stockMovementLine.create = async (_args: any) => {
      calls += 1;
      throw new Error("simulated failure");
    };

    const repository = repositoryWith(db);
    await assert.rejects(() => repository.applyCorrection("count-1", "user-1"));

    assert.equal(calls, 1);
    assert.notEqual(
      db.count.status,
      "CORRECTED",
      "the leltár must not be marked CORRECTED when the movement failed to post",
    );
    void originalCreate;
  });
});

/*
  A NEM KÉSZLETKEZELT TERMÉK NINCS A LELTÁRBAN (acrobot 70958). MI PIROSÍT: ha a leltár-indítás a készlet nélküli terméket (vízmérés, ozmózisvíz) is felvenné; ha a szűrő a többi feltételt (aktív
  változat, aktív termék, helyi vagy nem csomag UNAS termék) elvenné.
*/
describe("InventoryCountRepository.create", () => {
  it("counts only stock-tracked products, with the other conditions unchanged", async () => {
    const db = new FakeDb();
    // a leltár-indítás a raktár teljes készletét olvassa (a javító ág más szűrőt használ), itt nincs készlet-sor
    db.stockItem.findMany = async () => [];
    await repositoryWith(db).create("user-1");
    assert.deepEqual(db.variantFindManyArgs.where, {
      isActive: true,
      product: {
        isActive: true,
        stockTracked: true,
        // a csomag a gazdától függetlenül kimarad (kártya 1010c2ee): átvétel után is
        OR: [
          { catalogAuthority: "ACROPORA", unasSnapshot: { is: null } },
          { unasSnapshot: { isPackageProduct: false } },
        ],
      },
    });
  });

  // MI PIROSÍT: ha egy átvett termék készletsor nélkül a befagyott UNAS-számot kapná várt mennyiségnek; ha a UNAS-gazdájú
  // termék elveszítené a jelentett készletet.
  it("expects 0 for a taken-over product without a stock row, and the reported stock for a UNAS one", async () => {
    const db = new FakeDb();
    db.stockItem.findMany = async () => [];
    const row = (id: string, catalogAuthority: "UNAS" | "ACROPORA") => ({
      id,
      unasReportedStock: new Prisma.Decimal("7"),
      product: {
        catalogAuthority,
        unasSnapshot: { reportedStock: new Prisma.Decimal("7") },
      },
    });
    db.productVariant.findMany = async () =>
      [row("own", "ACROPORA"), row("unas", "UNAS")] as never[];
    let data: any;
    db.inventoryCount.create = (async (args: any) => {
      data = args.data;
      return {
        ...db.count,
        warehouse: { name: "Fő raktár" },
        startedBy: null,
        discardedBy: null,
        lines: [],
      };
    }) as never;
    await repositoryWith(db).create("user-1");
    assert.deepEqual(
      data.lines.create.map((line: any) => [
        line.variantId,
        line.expectedQty.toString(),
      ]),
      [
        ["own", "0"],
        ["unas", "7"],
      ],
    );
  });
});

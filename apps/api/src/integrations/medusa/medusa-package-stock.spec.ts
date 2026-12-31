import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma, type prisma } from "@acropora/database";

import {
  projectTargetInventory,
  resolveTargets,
  type InventoryCliDatabase,
} from "./medusa-inventory.cli.js";
import {
  inventoryDueProducts,
  type InventorySyncDatabase,
} from "./medusa-inventory-sync.js";
import { webshopStockGate } from "./webshop-stock-gate.js";

/*
  A CSOMAG BOLTI DARABSZÁMA AZ ÖSSZETEVŐKBŐL (kártya 808dbbbe). A dublő a `where` feltételeit követi, mert a szabály fele
  azon múlik, melyik sorokat kérjük le (aktív változat, összetevő cikkszáma, a csomag saját sora).
*/

const OLD = new Date("2026-12-01T00:00:00Z");
const SYNCED = new Date("2026-12-10T00:00:00Z");
const NEW = new Date("2026-12-20T00:00:00Z");

interface Component {
  sku: string;
  /** onHand, reserved; null: no stock row */
  stock?: [number, number] | null;
  active?: boolean;
  nested?: boolean;
  stockTracked?: boolean;
  stockAt?: Date;
}

function world(input: {
  parts: { sku: string; qty: number }[];
  components: Component[];
  own?: [number, number] | null;
  isPackage?: boolean;
  stockTracked?: boolean;
  categories?: { id: string; name: string }[];
}) {
  const products = [
    {
      id: "pack",
      catalogAuthority: "ACROPORA",
      stockTracked: input.stockTracked ?? true,
      type: "PHYSICAL",
      updatedAt: OLD,
      unasSnapshot: {
        isPackageProduct: input.isPackage ?? true,
        packageComponents: input.parts.map((part) => ({
          sku: part.sku,
          qty: String(part.qty),
        })),
        updatedAt: OLD,
      },
    },
    ...input.components.map((component) => ({
      id: `p-${component.sku}`,
      catalogAuthority: "ACROPORA",
      stockTracked: component.stockTracked ?? true,
      type: "PHYSICAL",
      updatedAt: OLD,
      unasSnapshot: {
        isPackageProduct: component.nested ?? false,
        packageComponents: [],
        updatedAt: OLD,
      },
    })),
  ];
  const variants = [
    {
      id: "v-pack",
      sku: "PACK",
      productId: "pack",
      isActive: true,
      updatedAt: OLD,
    },
    ...input.components.map((component) => ({
      id: `v-${component.sku}`,
      sku: component.sku,
      productId: `p-${component.sku}`,
      isActive: component.active ?? true,
      updatedAt: OLD,
    })),
  ];
  const stock = [
    ...(input.own === null
      ? []
      : [{ variantId: "v-pack", pair: input.own ?? [0, 0], updatedAt: OLD }]),
    ...input.components.flatMap((component) =>
      component.stock === null
        ? []
        : [
            {
              variantId: `v-${component.sku}`,
              pair: component.stock ?? [0, 0],
              updatedAt: component.stockAt ?? OLD,
            },
          ],
    ),
  ].map((row) => ({
    variantId: row.variantId,
    onHand: new Prisma.Decimal(row.pair[0]),
    reserved: new Prisma.Decimal(row.pair[1]),
    updatedAt: row.updatedAt,
  }));

  const variantOf = (id: string) => variants.find((row) => row.id === id)!;
  const productOf = (id: string) => products.find((row) => row.id === id)!;
  type Where = {
    id?: { in: string[] };
    productId?: string | { in: string[] };
    sku?: string | { in: string[] };
    isActive?: boolean;
    variantId?: { in: string[] };
    variant?: { sku?: { in: string[] }; productId?: { in: string[] } };
    unasSnapshot?: { isPackageProduct: boolean };
  };
  const among = (value: string, filter?: string | { in: string[] }) =>
    filter === undefined ||
    (typeof filter === "string" ? filter === value : filter.in.includes(value));

  const database = {
    product: {
      findMany: async (args: { where: Where }) =>
        products.filter(
          (row) =>
            among(row.id, args.where.id) &&
            (!args.where.unasSnapshot ||
              row.unasSnapshot.isPackageProduct ===
                args.where.unasSnapshot.isPackageProduct),
        ),
    },
    productVariant: {
      findMany: async (args: { where: Where }) =>
        variants
          .filter(
            (row) =>
              among(row.productId, args.where.productId) &&
              among(row.sku, args.where.sku) &&
              (args.where.isActive === undefined ||
                row.isActive === args.where.isActive),
          )
          .map((row) => ({ ...row, product: productOf(row.productId) })),
      findFirst: async (args: { where: Where }) =>
        variants.find(
          (row) =>
            among(row.productId, args.where.productId) &&
            among(row.sku, args.where.sku),
        ) ?? null,
    },
    stockItem: {
      findMany: async (args: { where: Where }) =>
        stock
          .filter(
            (row) =>
              among(row.variantId, args.where.variantId) &&
              among(variantOf(row.variantId).sku, args.where.variant?.sku) &&
              among(
                variantOf(row.variantId).productId,
                args.where.variant?.productId,
              ),
          )
          .map((row) => ({ ...row, variant: variantOf(row.variantId) })),
      findFirst: async (args: { where: { variantId: string } }) =>
        stock.find((row) => row.variantId === args.where.variantId) ?? null,
    },
    productCategory: {
      findMany: async () =>
        (input.categories ?? []).map((category) => ({
          productId: "pack",
          categoryId: category.id,
          createdAt: OLD,
        })),
    },
    category: {
      findMany: async () =>
        (input.categories ?? []).map((category) => ({
          ...category,
          parentId: null,
        })),
    },
    warehouse: {
      findFirst: async () => ({ id: "wh", name: "Fő raktár" }),
    },
    externalReference: {
      findMany: async (args: { where: { entityType: string } }) => [
        {
          entityId: "pack",
          externalId: "prod_pack",
          lastSyncedAt:
            args.where.entityType === "ProductInventory" ? SYNCED : null,
          metadata: null,
        },
      ],
    },
    $transaction: async (
      job: (tx: { $executeRaw: () => Promise<void> }) => unknown,
    ) => job({ $executeRaw: async () => undefined }),
  };
  return database;
}

async function packageTarget(input: Parameters<typeof world>[0]) {
  const resolved = await resolveTargets(
    "pack",
    "wh",
    world(input) as unknown as InventoryCliDatabase,
  );
  assert.ok(!("error" in resolved));
  const target = resolved[0]!;
  return {
    onHand: target.onHand.toString(),
    reserved: target.reserved.toString(),
    unresolved: target.packageUnresolved ?? false,
    allowBackorder: target.allowBackorder,
  };
}

describe("a csomag bolti darabszáma", () => {
  it("a legszűkebb összetevő dönt: floor(szabad / darab), a foglalás levonva", async () => {
    const target = await packageTarget({
      parts: [
        { sku: "A", qty: 2 },
        { sku: "B", qty: 1 },
      ],
      components: [
        { sku: "A", stock: [8, 3] },
        { sku: "B", stock: [7, 0] },
      ],
      own: [99, 0],
    });
    // A: (8 - 3) / 2 = 2,5 -> 2; a csomag saját 99 darabja nem számít
    assert.deepEqual(
      [target.onHand, target.reserved, target.unresolved],
      ["2", "0", false],
    );
  });

  it("a kétszer megnevezett összetevőből kétszer annyi kell", async () => {
    const target = await packageTarget({
      parts: [
        { sku: "A", qty: 1 },
        { sku: "A", qty: 1 },
      ],
      components: [{ sku: "A", stock: [5, 0] }],
    });
    assert.equal(target.onHand, "2");
  });

  for (const [name, component] of [
    ["negatív készletű", { sku: "B", stock: [-5, 0] }],
    ["készletsor nélküli", { sku: "B", stock: null }],
  ] as const)
    it(`${name} összetevőnél 0, figyelmeztetés nélkül`, async () => {
      const target = await packageTarget({
        parts: [
          { sku: "A", qty: 1 },
          { sku: "B", qty: 1 },
        ],
        components: [{ sku: "A", stock: [4, 0] }, component as Component],
      });
      assert.deepEqual([target.onHand, target.unresolved], ["0", false]);
    });

  for (const [name, components] of [
    ["hiányzó", [{ sku: "A", stock: [4, 0] }]],
    [
      "inaktív",
      [
        { sku: "A", stock: [4, 0] },
        { sku: "B", stock: [4, 0], active: false },
      ],
    ],
    [
      "maga is csomag",
      [
        { sku: "A", stock: [4, 0] },
        { sku: "B", stock: [4, 0], nested: true },
      ],
    ],
  ] as const)
    it(`nem feloldható (${name} összetevő): 0, és meg van jelölve`, async () => {
      const target = await packageTarget({
        parts: [
          { sku: "A", qty: 1 },
          { sku: "B", qty: 1 },
        ],
        components: components as unknown as Component[],
        own: [6, 0],
      });
      assert.deepEqual([target.onHand, target.unresolved], ["0", true]);
    });

  it("ha nincs mit számolni, a saját sor marad: készlet nélküli összetevők, nem készletkezelt csomag, nem csomag", async () => {
    const base = {
      parts: [{ sku: "A", qty: 1 }],
      own: [6, 1] as [number, number],
    };
    for (const input of [
      { ...base, components: [{ sku: "A", stockTracked: false }] },
      {
        ...base,
        components: [{ sku: "A", stock: [1, 0] as [number, number] }],
        stockTracked: false,
      },
      {
        ...base,
        components: [{ sku: "A", stock: [1, 0] as [number, number] }],
        isPackage: false,
      },
    ]) {
      const target = await packageTarget(input);
      assert.deepEqual([target.onHand, target.reserved], ["6", "1"]);
    }
  });

  // acrobot 79790: a rendelhetőség ne a mai nullákon múljon
  it("a rendelhetőség nem függ a darabszámtól: 0-s csomag rendelhető marad, WYSIWYG-ben tiltott marad", async () => {
    const zero = {
      parts: [{ sku: "A", qty: 1 }],
      components: [{ sku: "A", stock: [0, 0] as [number, number] }],
    };
    const plain = await packageTarget(zero);
    const single = await packageTarget({
      ...zero,
      categories: [{ id: "c1", name: "WYSIWYG" }],
    });
    assert.deepEqual(
      [plain.onHand, plain.allowBackorder, single.allowBackorder],
      ["0", true, false],
    );
  });

  it("a nem feloldható csomag kimegy 0-val, és a futás szól róla", async () => {
    const sent: string[] = [];
    const lines: string[] = [];
    const result = await projectTargetInventory(
      "pack",
      {
        service: {
          project: async (stock) => {
            sent.push(stock.onHand.toString());
            return { action: "stopped", reason: "x", details: "x" } as never;
          },
        },
        warehouse: { id: "wh", name: "Fő raktár" },
        database: world({
          parts: [{ sku: "NINCS", qty: 1 }],
          components: [],
        }) as unknown as InventoryCliDatabase,
      },
      { stdout: (line) => lines.push(line), stderr: () => undefined },
    );
    assert.deepEqual(sent, ["0"]);
    assert.equal(result.warnings.length, 1);
    assert.match(result.warnings[0]!, /^PACK: csomag/);
    assert.ok(lines.some((line) => line.startsWith("PACK: csomag")));
  });

  // a zár alatti friss olvasás enélkül a csomag saját (nulla) sorát írná vissza
  it("bekapcsolt készlet-elszámolásnál a zár alatti olvasás is az összetevőkből számol", async () => {
    const database = world({
      parts: [{ sku: "A", qty: 2 }],
      components: [{ sku: "A", stock: [9, 0] }],
      own: [50, 0],
    });
    const gate = webshopStockGate(
      { WEBSHOP_STOCK_SETTLE: "on" },
      database as unknown as typeof prisma,
    );
    const written = await gate(
      {
        osProductId: "pack",
        sku: "PACK",
        onHand: new Prisma.Decimal(1),
        reserved: new Prisma.Decimal(0),
      },
      async (current) => current.onHand.toString(),
    );
    assert.equal(written, "4");
  });

  it("az összetevő mozgása a csomagot is esedékessé teszi, mozgás nélkül nem", async () => {
    const due = async (stockAt: Date) =>
      (
        await inventoryDueProducts(
          world({
            parts: [{ sku: "A", qty: 1 }],
            components: [{ sku: "A", stock: [1, 0], stockAt }],
          }) as unknown as InventorySyncDatabase,
          "wh",
          10,
          NEW,
        )
      ).map((row) => row.productId);
    assert.deepEqual(await due(NEW), ["pack"]);
    assert.deepEqual(await due(OLD), []);
  });
});

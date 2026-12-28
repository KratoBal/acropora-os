import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { nincsMaradek } from "../common/takaritas-leltar.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import {
  PackageRuleConflict,
  ProductRepository,
} from "./product.repository.js";

const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A CSOMAG ÖSSZETÉTELÉNEK MENTÉSE VALÓDI ADATBÁZISON (kártya 808dbbbe). A szabály tiszta függvény (`package-composition-rules.spec.ts`); itt a TÉNYEIT adó kérdések és az írás mérődnek: a saját
 * készlet, a "más csomag összetevője" kérdés a változaton át, a lista cseréje sorrenddel, a termék `updatedAt` lépése (ettől viszi a vetítés a boltba) és hogy a változatlan lista semmit nem ír.
 */
const PREFIX = `package-edit-${Date.now()}`;
const WAREHOUSE = `${PREFIX}-wh`;
let sequence = 0;

async function newProduct() {
  sequence += 1;
  const id = `${PREFIX}-p${sequence}`;
  const product = await prisma.product.create({
    data: {
      id,
      name: `${PREFIX} termék ${sequence}`,
      origin: "LOCAL",
      catalogAuthority: "ACROPORA",
      variants: {
        create: { sku: `${PREFIX}-sku${sequence}`, unit: "db" },
      },
    },
    include: { variants: true },
  });
  return {
    id,
    variantId: product.variants[0]!.id,
    sku: `${PREFIX}-sku${sequence}`,
  };
}

const repository = new ProductRepository();

async function refusalOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof PackageRuleConflict) return error.code;
    throw error;
  }
}

const state = (id: string) =>
  prisma.product.findUniqueOrThrow({
    where: { id },
    select: {
      isPackage: true,
      updatedAt: true,
      packageComponents: {
        orderBy: { position: "asc" },
        select: { componentVariantId: true, quantity: true },
      },
    },
  });

describe("package composition writes", { skip: !runIntegration }, () => {
  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await prisma.warehouse.create({
      data: { id: WAREHOUSE, code: WAREHOUSE, name: WAREHOUSE },
    });
  });

  after(async () => {
    const products = { id: { startsWith: PREFIX } };
    await prisma.productPackageComponent.deleteMany({
      where: { packageProductId: { startsWith: PREFIX } },
    });
    await prisma.stockItem.deleteMany({ where: { warehouseId: WAREHOUSE } });
    await prisma.domainEvent.deleteMany({
      where: { aggregateId: { startsWith: PREFIX } },
    });
    await prisma.product.deleteMany({ where: products });
    await prisma.warehouse.deleteMany({ where: { id: WAREHOUSE } });
    nincsMaradek([
      {
        nev: "a suite terméke a takarítás után",
        darab: await prisma.product.count({ where: products }),
      },
      {
        nev: "a suite csomag-összetétele a takarítás után",
        darab: await prisma.productPackageComponent.count({
          where: { packageProductId: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a suite eseménye a takarítás után",
        darab: await prisma.domainEvent.count({
          where: { aggregateId: { startsWith: PREFIX } },
        }),
      },
    ]);
  });

  it("stores the list in order, moves the product, logs it, and writes nothing when unchanged", async () => {
    const [box, first, second] = [
      await newProduct(),
      await newProduct(),
      await newProduct(),
    ];
    const list = [
      { variantId: second.variantId, quantity: 3 },
      { variantId: first.variantId, quantity: 1 },
    ];
    const before = await state(box.id);
    const saved = await repository.setPackageComponents(box.id, list);
    assert.equal(saved?.isPackage, true);
    assert.deepEqual(
      saved?.packageComponents.map((row) => [row.sku, row.qty]),
      [
        [second.sku, "3"],
        [first.sku, "1"],
      ],
    );
    const after = await state(box.id);
    assert.ok(after.updatedAt > before.updatedAt);

    await repository.setPackageComponents(box.id, list);
    assert.deepEqual(await state(box.id), after);
    assert.equal(
      await prisma.domainEvent.count({ where: { aggregateId: box.id } }),
      1,
    );

    const cleared = await repository.setPackageComponents(box.id, []);
    assert.equal(cleared?.isPackage, false);
    assert.deepEqual(cleared?.packageComponents, []);
  });

  it("refuses nesting from both sides and a product with stock, and leaves the rows as they were", async () => {
    const [box, inner, outer, stocked, part] = [
      await newProduct(),
      await newProduct(),
      await newProduct(),
      await newProduct(),
      await newProduct(),
    ];
    const one = (variantId: string) => [{ variantId, quantity: 1 }];
    await repository.setPackageComponents(box.id, one(inner.variantId));

    assert.equal(
      await refusalOf(() =>
        repository.setPackageComponents(inner.id, one(part.variantId)),
      ),
      "USED_AS_COMPONENT",
    );
    assert.equal(
      await refusalOf(() =>
        repository.setPackageComponents(outer.id, one(box.variantId)),
      ),
      "NESTED",
    );
    await prisma.stockItem.create({
      data: {
        variantId: stocked.variantId,
        warehouseId: WAREHOUSE,
        onHand: new Prisma.Decimal(0),
        reserved: new Prisma.Decimal(1),
      },
    });
    assert.equal(
      await refusalOf(() =>
        repository.setPackageComponents(stocked.id, one(part.variantId)),
      ),
      "HAS_STOCK",
    );
    for (const product of [inner, outer, stocked])
      assert.equal((await state(product.id)).isPackage, false);
  });

  it("offers as candidates neither the product itself nor a package", async () => {
    const [box, inner, other] = [
      await newProduct(),
      await newProduct(),
      await newProduct(),
    ];
    await repository.setPackageComponents(box.id, [
      { variantId: inner.variantId, quantity: 1 },
    ]);
    const offered = (await repository.packageCandidates(other.id, PREFIX)).map(
      (row) => row.variantId,
    );
    assert.ok(offered.includes(inner.variantId));
    assert.ok(!offered.includes(other.variantId));
    assert.ok(!offered.includes(box.variantId));
  });
});

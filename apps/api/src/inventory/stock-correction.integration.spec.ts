import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import {
  StockCorrectionConflict,
  StockCorrectionVariantNotFound,
  postStockCorrection,
  type StockCorrectionDatabase,
} from "./stock-correction.js";
import {
  readStockCorrectionView,
  type StockCorrectionViewDatabase,
} from "./stock-correction-view.js";
import { STOCK_CORRECTION_REFERENCE_TYPE } from "./stock-count-new-shop-only.js";

const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * ONE VARIANT'S STOCK SET BY HAND, ON A REAL DATABASE (acrobot 77877). WHAT TURNS THIS RED: the correction writing anything but one
 * ADJUSTMENT of the difference on its own variant (another product's stock or ledger moving); a stale `expectedOnHand` writing at
 * all; two corrections at once both going through (the guard read outside the lock); a second correction of the same variant
 * colliding on the idempotency key; an UNAS-owned or untracked product being corrected.
 *
 * Why real Postgres: the guard is only as good as the advisory lock it reads under, and a fake transaction cannot race.
 */
const PREFIX = `stock-corr-${Date.now()}`;
const WAREHOUSE = `${PREFIX}-wh`;
let sequence = 0;
let actorId = "";

async function newProduct(
  facts: {
    origin: "LOCAL" | "UNAS";
    catalogAuthority: "ACROPORA" | "UNAS";
    stockTracked?: boolean;
  },
  onHand: string | null,
): Promise<string> {
  sequence += 1;
  const product = await prisma.product.create({
    data: {
      id: `${PREFIX}-p${sequence}`,
      name: `${PREFIX} termék ${sequence}`,
      origin: facts.origin,
      catalogAuthority: facts.catalogAuthority,
      stockTracked: facts.stockTracked ?? true,
      variants: { create: { sku: `${PREFIX}-sku${sequence}`, unit: "db" } },
    },
    include: { variants: true },
  });
  const variantId = product.variants[0]!.id;
  if (onHand !== null)
    await prisma.stockItem.create({
      data: {
        variantId,
        warehouseId: WAREHOUSE,
        onHand: new Prisma.Decimal(onHand),
      },
    });
  return variantId;
}

const onHandOf = async (variantId: string): Promise<string | null> =>
  (
    await prisma.stockItem.findFirst({
      where: {
        variantId,
        warehouseId: WAREHOUSE,
        locationId: null,
        lotId: null,
      },
      select: { onHand: true },
    })
  )?.onHand.toString() ?? null;

const movementsOf = (variantId: string) =>
  prisma.stockMovementLine.findMany({
    where: { variantId },
    select: {
      signedQuantity: true,
      movement: {
        select: {
          type: true,
          note: true,
          performedById: true,
          referenceType: true,
          referenceId: true,
          idempotencyKey: true,
        },
      },
    },
    orderBy: { movement: { createdAt: "asc" } },
  });

const correct = (
  variantId: string,
  expectedOnHand: string,
  onHand: string,
  reason = "ml-ből 100 ml-es darab",
) =>
  prisma.$transaction((tx) =>
    postStockCorrection(tx as unknown as StockCorrectionDatabase, {
      variantId,
      expectedOnHand: new Prisma.Decimal(expectedOnHand),
      onHand: new Prisma.Decimal(onHand),
      reason,
      actorUserId: actorId,
      warehouseId: WAREHOUSE,
    }),
  );

const refusal = async (run: () => Promise<unknown>): Promise<string | null> => {
  try {
    await run();
    return null;
  } catch (error) {
    if (error instanceof StockCorrectionConflict) return error.code;
    throw error;
  }
};

describe(
  "One variant's stock set by hand, on a real database",
  { skip: !runIntegration },
  () => {
    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await prisma.warehouse.create({
        data: { id: WAREHOUSE, code: WAREHOUSE, name: `${PREFIX} raktár` },
      });
      actorId = (
        await prisma.user.create({
          data: {
            email: `${PREFIX}@example.invalid`,
            displayName: `${PREFIX} raktáros`,
            role: "OWNER",
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      await prisma.stockMovement.deleteMany({
        where: { sourceWarehouseId: WAREHOUSE },
      });
      await prisma.stockItem.deleteMany({ where: { warehouseId: WAREHOUSE } });
      await prisma.product.deleteMany({
        where: { id: { startsWith: PREFIX } },
      });
      await prisma.warehouse.deleteMany({ where: { id: WAREHOUSE } });
      await prisma.user.deleteMany({
        where: { email: `${PREFIX}@example.invalid` },
      });
      nincsMaradek([
        {
          nev: "a suite terméke a takarítás után",
          darab: await prisma.product.count({
            where: { id: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite készletmozgása a takarítás után",
          darab: await prisma.stockMovement.count({
            where: { sourceWarehouseId: WAREHOUSE },
          }),
        },
        {
          nev: "a suite raktára a takarítás után",
          darab: await prisma.warehouse.count({ where: { id: WAREHOUSE } }),
        },
        {
          nev: "a suite felhasználója a takarítás után",
          darab: await prisma.user.count({
            where: { email: `${PREFIX}@example.invalid` },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    it("a taken-over product 2 -> 1: one ADJUSTMENT of -1 with the reason and the actor; another product untouched; and back 1 -> 2", async () => {
      const taken = await newProduct(
        { origin: "UNAS", catalogAuthority: "ACROPORA" },
        "2",
      );
      const other = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        "7",
      );

      const down = await correct(taken, "2", "1");
      assert.equal(down.previousOnHand, "2");
      assert.equal(down.onHand, "1");
      assert.match(down.movementNumber ?? "", /^KORR-/);
      assert.equal(await onHandOf(taken), "1");
      const lines = await movementsOf(taken);
      assert.equal(lines.length, 1);
      assert.equal(lines[0]!.signedQuantity?.toString(), "-1");
      assert.deepEqual(
        { ...lines[0]!.movement },
        {
          type: "ADJUSTMENT",
          note: "ml-ből 100 ml-es darab",
          performedById: actorId,
          referenceType: STOCK_CORRECTION_REFERENCE_TYPE,
          referenceId: taken,
          idempotencyKey: `STOCK_CORRECTION:${taken}:1`,
        },
      );
      // the control: another product's stock and ledger did not move
      assert.equal(await onHandOf(other), "7");
      assert.equal((await movementsOf(other)).length, 0);

      // back: a second correction of the same variant gets its own key, it does not collide with the first
      const up = await correct(taken, "1", "2", "visszaállítás a próba után");
      assert.ok(up.movementNumber);
      assert.equal(await onHandOf(taken), "2");
      const both = await movementsOf(taken);
      assert.deepEqual(
        both.map((l) => [
          l.signedQuantity?.toString(),
          l.movement.idempotencyKey,
        ]),
        [
          ["-1", `STOCK_CORRECTION:${taken}:1`],
          ["1", `STOCK_CORRECTION:${taken}:2`],
        ],
      );
    });

    it("a stale expectedOnHand writes nothing and says the current value; the same value is no movement", async () => {
      const variant = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        "5",
      );
      await assert.rejects(correct(variant, "6", "4"), (error: unknown) => {
        assert.ok(error instanceof StockCorrectionConflict);
        assert.equal(error.code, "STOCK_CHANGED");
        assert.equal(error.currentOnHand, "5");
        return true;
      });
      assert.equal(await onHandOf(variant), "5");
      assert.equal((await movementsOf(variant)).length, 0);

      const same = await correct(variant, "5", "5");
      assert.equal(same.movementNumber, null);
      assert.equal((await movementsOf(variant)).length, 0);
    });

    it("no stock row yet reads as 0, and the correction creates it", async () => {
      const variant = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        null,
      );
      assert.equal(
        await refusal(() => correct(variant, "1", "3")),
        "STOCK_CHANGED",
      );
      await correct(variant, "0", "3");
      assert.equal(await onHandOf(variant), "3");
    });

    it("two corrections at once from the same value: exactly one goes through, the other is STOCK_CHANGED", async () => {
      const variant = await newProduct(
        { origin: "UNAS", catalogAuthority: "ACROPORA" },
        "2",
      );
      const results = await Promise.allSettled([
        correct(variant, "2", "0"),
        correct(variant, "2", "5"),
      ]);
      const won = results.filter((r) => r.status === "fulfilled");
      const lost = results.filter((r) => r.status === "rejected");
      assert.equal(won.length, 1, JSON.stringify(results.map((r) => r.status)));
      assert.ok(lost[0]!.reason instanceof StockCorrectionConflict);
      assert.equal(
        (lost[0]!.reason as StockCorrectionConflict).code,
        "STOCK_CHANGED",
      );
      const winner = (won[0] as PromiseFulfilledResult<{ onHand: string }>)
        .value.onHand;
      assert.equal(await onHandOf(variant), winner);
      assert.equal((await movementsOf(variant)).length, 1);
    });

    it("a variant with a located or lot row in the warehouse is refused; under the reserved quantity is allowed and said", async () => {
      const lotted = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        "4",
      );
      await prisma.stockItem.create({
        data: {
          variantId: lotted,
          warehouseId: WAREHOUSE,
          lotId: `${PREFIX}-lot`,
          onHand: new Prisma.Decimal(3),
        },
      });
      assert.equal(
        await refusal(() => correct(lotted, "4", "2")),
        "LOCATED_STOCK",
      );
      assert.equal(await onHandOf(lotted), "4");
      assert.equal((await movementsOf(lotted)).length, 0);

      const reservedVariant = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        null,
      );
      await prisma.stockItem.create({
        data: {
          variantId: reservedVariant,
          warehouseId: WAREHOUSE,
          onHand: new Prisma.Decimal(5),
          reserved: new Prisma.Decimal(3),
        },
      });
      const under = await correct(reservedVariant, "5", "2");
      assert.equal(under.reserved, "3");
      assert.equal(under.belowReserved, true);
      const over = await correct(reservedVariant, "2", "3");
      assert.equal(over.belowReserved, false);
    });

    it("an UNAS-owned or untracked product is refused, an unknown variant is not found; nothing is written", async () => {
      const unasOwned = await newProduct(
        { origin: "UNAS", catalogAuthority: "UNAS" },
        "4",
      );
      const untracked = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA", stockTracked: false },
        "4",
      );
      assert.equal(
        await refusal(() => correct(unasOwned, "4", "3")),
        "NOT_ACROPORA",
      );
      assert.equal(
        await refusal(() => correct(untracked, "4", "3")),
        "NOT_TRACKED",
      );
      await assert.rejects(
        correct(`${PREFIX}-nincs`, "0", "1"),
        StockCorrectionVariantNotFound,
      );
      assert.equal(await onHandOf(unasOwned), "4");
      assert.equal(await onHandOf(untracked), "4");
      assert.equal(
        (await movementsOf(unasOwned)).length +
          (await movementsOf(untracked)).length,
        0,
      );
    });

    /*
      THE PRODUCT PAGE'S READ (card f4ee9eb6). WHAT TURNS THIS RED: the value shown not being the one the write is guarded by; a
      refusal the write would give not shown (or shown where it would accept); a package without its components' products; the
      trace missing who, how much or why. The main warehouse is the database's oldest, so the fixture's rows are written there.
    */
    const viewOf = async (
      variantId: string,
      environment?: NodeJS.ProcessEnv,
    ) => {
      const { productId } = await prisma.productVariant.findUniqueOrThrow({
        where: { id: variantId },
        select: { productId: true },
      });
      return (await readStockCorrectionView(
        prisma as unknown as StockCorrectionViewDatabase,
        productId,
        environment,
      ))!;
    };

    it("the page's read: the main warehouse's value and the trace of a correction there", async () => {
      const main = await prisma.warehouse.findFirstOrThrow({
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      const variant = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        null,
      );
      try {
        await prisma.$transaction((tx) =>
          postStockCorrection(tx as unknown as StockCorrectionDatabase, {
            variantId: variant,
            expectedOnHand: new Prisma.Decimal(0),
            onHand: new Prisma.Decimal(3),
            reason: "visszahozott termék",
            actorUserId: actorId,
            warehouseId: main.id,
          }),
        );
        const view = await viewOf(variant);
        assert.equal(view.variants[0]!.onHand, "3");
        assert.equal(view.variants[0]!.refusal, null);
        assert.deepEqual(view.packageComponents, []);
        assert.equal(view.history.length, 1);
        const row = view.history[0]!;
        assert.deepEqual(
          [row.delta, row.reason, row.performedBy, row.variantId],
          ["3", "visszahozott termék", `${PREFIX} raktáros`, variant],
        );
      } finally {
        await prisma.stockMovement.deleteMany({
          where: { referenceId: variant },
        });
        await prisma.stockItem.deleteMany({ where: { variantId: variant } });
      }
    });

    it("the page's read: the refusal the write would give, and a package's components with their products", async () => {
      const unasOwned = await newProduct(
        { origin: "UNAS", catalogAuthority: "UNAS" },
        null,
      );
      assert.equal(
        (await viewOf(unasOwned)).variants[0]!.refusal?.code,
        "NOT_ACROPORA",
      );
      // the page offers it from the instant the write accepts it, and only with a stock row to start from
      const refusalAfterSwitch = async () =>
        (
          await viewOf(unasOwned, {
            STOCK_COUNT_NEW_SHOP_ONLY_FROM: new Date(
              Date.now() - 60_000,
            ).toISOString(),
          })
        ).variants[0]!.refusal?.code ?? null;
      assert.equal(await refusalAfterSwitch(), "NO_BASELINE");
      const main = await prisma.warehouse.findFirstOrThrow({
        orderBy: { createdAt: "asc" },
        select: { id: true },
      });
      const { id: rowId } = await prisma.stockItem.create({
        data: { variantId: unasOwned, warehouseId: main.id, onHand: 3 },
        select: { id: true },
      });
      try {
        assert.equal(await refusalAfterSwitch(), null);
      } finally {
        await prisma.stockItem.delete({ where: { id: rowId } });
      }

      const component = await newProduct(
        { origin: "LOCAL", catalogAuthority: "ACROPORA" },
        null,
      );
      const { sku, productId } = await prisma.productVariant.findUniqueOrThrow({
        where: { id: component },
        select: { sku: true, productId: true },
      });
      const bundle = await newProduct(
        { origin: "UNAS", catalogAuthority: "ACROPORA" },
        null,
      );
      const bundleProduct = await prisma.productVariant.findUniqueOrThrow({
        where: { id: bundle },
        select: { productId: true },
      });
      await prisma.unasProductSnapshot.create({
        data: {
          productId: bundleProduct.productId,
          isPackageProduct: true,
          rawPayload: {},
          packageComponents: [
            { sku, qty: "2" },
            { sku: `${PREFIX}-nincs`, qty: "1" },
          ],
        },
      });
      const view = await viewOf(bundle);
      assert.equal(view.variants[0]!.refusal?.code, "PACKAGE");
      assert.deepEqual(
        view.packageComponents.map((c) => [c.sku, c.qty, c.productId]),
        [
          [sku, "2", productId],
          [`${PREFIX}-nincs`, "1", null],
        ],
      );
      assert.equal(
        await readStockCorrectionView(
          prisma as unknown as StockCorrectionViewDatabase,
          `${PREFIX}-nincs-termek`,
        ),
        null,
      );
    });
  },
);

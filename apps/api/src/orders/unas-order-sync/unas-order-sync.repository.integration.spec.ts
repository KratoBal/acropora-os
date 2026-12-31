import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";
import type { UnasApiOrder } from "@acropora/types";

import { nincsMaradek } from "../../common/takaritas-leltar.js";

import { UnasOrderSyncRepository } from "./unas-order-sync.repository.js";
import { integrationDatabaseGate } from "../../common/integration-database.js";

// This suite writes and deletes rows, so it runs only against a database named
// for testing; see integrationDatabaseGate.
const gate = integrationDatabaseGate(process.env);
const runIntegration = gate.mode !== "skip";

/**
 * A SUITE SAJAT SORAINAK ELOTAGJAI ES INDULASI IDEJE.
 *
 * Nevet kapnak, mert a takaritas-allitas MAS tengelyen szamol, mint amin a
 * torles szur: a torles azonosito-listakbol dolgozik (`productIds`, `runIds`,
 * `warehouseId`), es azok a listak URESEN is atmennek. Egy elotag vagy egy
 * idobelyeg fuggetlen attol, hogy a lista feltoltodott-e.
 */
const TEST_WAREHOUSE_PREFIX = "LOCK-TEST-";
const TEST_PRODUCT_PREFIX = "Lock test product ";
const SUITE_KEZDET = new Date();

/// The checkpoint-3 unit tests in unas-order-sync.repository.spec.ts prove
/// the DELTA MATH is correct against a FakeDb - but FakeDb's `$executeRaw`
/// is a no-op stub, so it cannot prove the actual concurrency guarantee
/// `lockUnasOrder` exists for: that two REAL, simultaneously-running
/// database transactions racing to resync the SAME UNAS order never both
/// compute their delta from the same stale "already booked" snapshot and
/// double-book it. That requires a real Postgres `pg_advisory_xact_lock`,
/// which only exists once a real connection is involved - hence this
/// separate, RUN_DB_INTEGRATION=1-gated suite, exactly like
/// unas-stock-sync-outbox.repository.integration.spec.ts's own equivalent
/// gap for `FOR UPDATE SKIP LOCKED`. Could not be executed in the sandbox
/// this was written in (see project memory on sandbox limitations - no
/// generated @prisma/client, no local Postgres reachable); must be run
/// locally (`pnpm --filter @acropora/api test:integration`) before
/// checkpoint 5 is considered verified end-to-end. NOT reported as passing
/// here - only as written and unexecuted.
/// Every order built by this fixture gets a DETERMINISTIC, key-derived
/// UNAS Id by default (`ID-<key>`) rather than a single shared constant -
/// this file previously defaulted every order to the same `id: "5000001"`
/// regardless of `key`, which made `findExternalReferenceForOrder`'s
/// primary Id-based lookup (see unas-order-sync.repository.ts) treat
/// logically distinct test orders as the SAME UNAS order once more than
/// one order had ever been imported in a test run - the exact bug this
/// integration suite exists to catch, not reproduce. Deriving the default
/// from `key` keeps the required invariants automatic: the SAME key
/// (e.g. a later resync/refresh of an already-imported order, never
/// overriding `id` itself) always yields the SAME Id, while two DIFFERENT
/// keys always yield two DIFFERENT Ids, without every call site having to
/// track its own id.
function baseOrder(overrides: Partial<UnasApiOrder> = {}): UnasApiOrder {
  return {
    key: overrides.key ?? "CONCURRENCY-TEST-1",
    id: overrides.id ?? `ID-${overrides.key ?? "CONCURRENCY-TEST-1"}`,
    internalKey: null,
    status: "Feldolgozás alatt",
    statusType: "open_normal",
    statusId: "3",
    orderedAt: "2026-07-20T14:05:00.000Z",
    customerName: "Integration Teszt",
    customerEmail: "integration@example.test",
    buyerInvoiceName: "Integration Teszt",
    buyerTaxNumber: null,
    buyerEuTaxNumber: null,
    buyerCustomerType: "private",
    buyerCountryCode: "HU",
    buyerZip: "1111",
    buyerCity: "Budapest",
    buyerAddress: "Teszt utca 1.",
    invoiceStatus: null,
    invoiceNumber: null,
    invoiceUrl: null,
    currency: "HUF",
    sumPriceGross: "6350",
    paymentName: "Bankkártya",
    paymentType: "bankcard",
    paymentStatus: "paid",
    shippingName: "GLS",
    couponCode: null,
    items: [],
    ...overrides,
    customerExternalId: overrides.customerExternalId ?? null,
  };
}

function orderWithQty(key: string, sku: string, qty: number): UnasApiOrder {
  return baseOrder({
    key,
    items: [
      {
        id: "1",
        sku,
        name: "Integration test product",
        unit: "db",
        quantity: String(qty),
        priceNet: "5000",
        priceGross: "6350",
        vatRate: "27",
      },
    ],
  });
}

describe(
  "UnasOrderSyncRepository order-level advisory lock (real Postgres) integration",
  { skip: !runIntegration },
  () => {
    const repository = new UnasOrderSyncRepository();
    let warehouseId = "";
    let variantIds: string[] = [];
    let productIds: string[] = [];
    const runIds: string[] = [];

    async function createRunningRun(): Promise<string> {
      const run = await prisma.unasOrderSyncRun.create({
        data: {
          windowStart: null,
          windowEnd: new Date(),
          activeKey: null, // deliberately not "UNAS_ORDERS" - multiple concurrent RUNNING rows are fine for this test, only the per-order advisory lock is under test here, not createRun's own single-active-run guard.
          status: "RUNNING",
          startedAt: new Date(),
        },
      });
      runIds.push(run.id);
      return run.id;
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const warehouse = await prisma.warehouse.create({
        data: {
          code: `${TEST_WAREHOUSE_PREFIX}${Date.now()}`,
          name: "Lock test warehouse",
        },
      });
      warehouseId = warehouse.id;

      const skus = [`LOCK-SKU-A-${Date.now()}`, `LOCK-SKU-B-${Date.now()}`];
      for (const sku of skus) {
        const product = await prisma.product.create({
          data: { name: `${TEST_PRODUCT_PREFIX}${sku}` },
        });
        productIds.push(product.id);
        const variant = await prisma.productVariant.create({
          data: { productId: product.id, sku },
        });
        variantIds.push(variant.id);
      }
    });

    after(async () => {
      await prisma.stockMovementLine.deleteMany({
        where: { variantId: { in: variantIds } },
      });
      await prisma.stockMovement.deleteMany({
        where: { sourceWarehouseId: warehouseId },
      });
      await prisma.unasStockSyncOutbox.deleteMany({ where: { warehouseId } });
      await prisma.stockItem.deleteMany({ where: { warehouseId } });
      /**
       * A SOROKAT A RENDELES TORLESE VISZI (`SalesOrderLine.orderId` Cascade),
       * ezert itt NINCS kulon hivas.
       *
       * 2026-09-15-ig `salesOrderLine.deleteMany({})` allt itt, argumentum
       * nelkul -- vagyis a TELJES tablat uritette, nem csak ennek a suite-nak a
       * sorait. Nem is volt szukseg ra: a lenti `salesOrder.deleteMany({ where:
       * { warehouseId } })` amugy is cascade-del viszi oket, es meg a
       * `productVariant` torlese ELOTT fut, tehat a sorrend sem valtozik.
       *
       * A szuretlen alak nem csak tul tag volt: FOLOSLEGES is.
       */
      await prisma.externalReference.deleteMany({
        where: { system: "UNAS", entityType: "SalesOrder" },
      });
      await prisma.salesOrder.deleteMany({ where: { warehouseId } });
      await prisma.unasOrderSyncRun.deleteMany({
        where: { id: { in: runIds } },
      });
      /**
       * A SAJAT KURZORA, AMIT EDDIG SENKI NEM VITT EL.
       *
       * A `unas-order-sync.repository.ts` a szinkron vegen felir egy
       * `IntegrationCursor` sort (`provider: "UNAS", stream: "ORDERS"`), ez a
       * spec viszont a tablat MEG SEM EMLITETTE -- tehat a sor minden futas utan
       * ott maradt. Merve (verify job 104337824776, ket sor-pillanatkep az
       * integracios futas korul): `IntegrationCursor +1`.
       *
       * ES A GAZDAT ELOSZOR ROSSZ HELYEN KERESTUK. A `unas-product-sync` spec
       * torol kurzort, tehat kezenfekvo volt ra gondolni -- csakhogy az a torles
       * `stream: { in: ["PRODUCTS", "STOCKS"] }` hatokoru, es az "ORDERS" KIVUL
       * ESIK rajta. Aki a tabla NEVERE keres a specekben, ott all meg; a valasz
       * arra a kerdesre jott elo, hogy MI IRJA a sort.
       */
      await prisma.integrationCursor.deleteMany({
        where: { provider: "UNAS", stream: "ORDERS" },
      });
      await prisma.productVariant.deleteMany({
        where: { id: { in: variantIds } },
      });
      await prisma.product.deleteMany({ where: { id: { in: productIds } } });
      await prisma.warehouse.delete({ where: { id: warehouseId } });
      /**
       * ES A TAKARITAS EREDMENYET MEG IS MERJUK, MAS TENGELYEN, MINT AMIN A
       * TORLES SZUR.
       *
       * A fenti hivasok tobbsege azonosito-LISTABOL dolgozik (`productIds`,
       * `runIds`, `variantIds`). Egy `{ id: { in: [] } }` feltetel nulla sorra
       * illeszkedik, es sikeresen le is fut -- vagyis ha a `before` barhol
       * elhasal a listak feltoltese elott, az egesz takaritas csendben nem
       * csinal semmit. Ugyanazokra a listakra visszaszamolva az allitas is zold
       * lenne; ezert megy a termek NEV szerint, a raktar KOD szerint, a futasok
       * pedig IDO szerint.
       *
       * A `ProductVariant`, a `SalesOrderLine`, a `StockItem` es a
       * `StockMovement*` nem kap szamlalot: mind `Cascade` egy olyan sorrol,
       * amit ez a takaritas kifejezetten torol (a valtozat a termekrol, a
       * rendeles-sorok a rendelesrol, a keszlet-sorok a raktarrol).
       *
       * A kurzor-szamlalo ugyanazt a ket mezot nezi, mint a torlese -- ott
       * nincs masodik tengely --, tehat az egy ELMARADT torlest fog meg.
       */
      nincsMaradek([
        {
          nev: "a suite termekei bent maradtak a takaritas utan",
          darab: await prisma.product.count({
            where: { name: { startsWith: TEST_PRODUCT_PREFIX } },
          }),
        },
        {
          nev: "a suite raktara bent maradt a takaritas utan",
          darab: await prisma.warehouse.count({
            where: { code: { startsWith: TEST_WAREHOUSE_PREFIX } },
          }),
        },
        {
          nev: "a suite szinkron-futasai bent maradtak a takaritas utan",
          darab: await prisma.unasOrderSyncRun.count({
            where: { createdAt: { gte: SUITE_KEZDET } },
          }),
        },
        {
          nev: "a suite kurzora bent maradt a takaritas utan",
          darab: await prisma.integrationCursor.count({
            where: { provider: "UNAS", stream: "ORDERS" },
          }),
        },
      ]);
      await prisma.$disconnect();
    });

    it(
      "posts exactly one net additional SALE(1) when two concurrent resyncs both see a 2->3 quantity change from the same starting state",
      { timeout: 30_000 },
      async () => {
        const key = `LOCK-ORDER-${Date.now()}`;
        const sku = (
          await prisma.productVariant.findUniqueOrThrow({
            where: { id: variantIds[0]! },
          })
        ).sku;

        // Establish the order at quantity 2 first (its own, uncontended import).
        const firstRun = await createRunningRun();
        const initialOrder = orderWithQty(key, sku, 2);
        await repository.apply(firstRun, [initialOrder], null, new Date());

        // The repository stores ExternalReference.externalId as the UNAS
        // Id (not the Key - see unas-order-sync.repository.ts
        // createNewOrder/findExternalReferenceForOrder and business rule 5
        // in docs/INVENTORY-CONSISTENCY.md), so the lookup must match on
        // the order's Id, never its Key.
        const reference = await prisma.externalReference.findUniqueOrThrow({
          where: {
            system_entityType_externalId: {
              system: "UNAS",
              entityType: "SalesOrder",
              externalId: initialOrder.id!,
            },
          },
        });
        const orderId = reference.entityId;

        const stockAfterFirst = await prisma.stockItem.findFirstOrThrow({
          where: {
            variantId: variantIds[0]!,
            warehouseId,
            locationId: null,
            lotId: null,
          },
        });
        assert.equal(stockAfterFirst.onHand.toString(), "-2");

        // Two concurrent sightings of the SAME order, now at quantity 3 -
        // e.g. a scheduled batch tick and a manual "Rendelés frissítése"
        // overlapping. Both are handed the identical UnasApiOrder payload;
        // only ONE of them may actually be the one that posts the +1 delta,
        // the other must re-read the ledger under the lock and no-op.
        const order3 = orderWithQty(key, sku, 3);
        // Same Key -> same Id across an order's own resync/refresh
        // sightings (business rule 5) - not a re-derivation, the actual
        // guarantee the fixture's default depends on.
        assert.equal(order3.id, initialOrder.id);
        const [resultA, resultB] = await Promise.all([
          repository.refreshOrder(orderId, order3),
          repository.refreshOrder(orderId, order3),
        ]);

        const stockAfterBoth = await prisma.stockItem.findFirstOrThrow({
          where: {
            variantId: variantIds[0]!,
            warehouseId,
            locationId: null,
            lotId: null,
          },
        });
        // 2 units sold (-2), then exactly 1 more (-1) = -3 total - NOT -4,
        // which is what double-booking the 2->3 delta would produce.
        assert.equal(stockAfterBoth.onHand.toString(), "-3");

        const movements = await prisma.stockMovement.findMany({
          where: {
            referenceType: "SalesOrder",
            referenceId: orderId,
            type: { in: ["SALE", "RETURN_IN"] },
          },
          include: { lines: true },
        });
        // Exactly 2 movements total for this order: the initial import's
        // SALE(2), and ONE resync SALE(1) - not two competing SALE(1) rows.
        assert.equal(movements.length, 2);
        const saleQuantities = (
          movements as Array<{
            type: string;
            lines: Array<{ quantity: { toString(): string } }>;
          }>
        )
          .filter((movement) => movement.type === "SALE")
          .flatMap((movement) =>
            movement.lines.map((line) => line.quantity.toString()),
          );
        assert.deepEqual(saleQuantities.sort(), ["1", "2"]);

        // Exactly one of the two concurrent refreshOrder calls should have
        // reported `updated: true` (Boolean XOR) - the other saw delta=0
        // once it acquired the lock after the first had already committed.
        assert.notEqual(resultA.updated, resultB.updated);
      },
    );

    it(
      "processes two DIFFERENT orders concurrently without deadlocking or blocking each other",
      { timeout: 30_000 },
      async () => {
        const keyA = `LOCK-PARALLEL-A-${Date.now()}`;
        const keyB = `LOCK-PARALLEL-B-${Date.now()}`;
        const skuA = (
          await prisma.productVariant.findUniqueOrThrow({
            where: { id: variantIds[0]! },
          })
        ).sku;
        const skuB = (
          await prisma.productVariant.findUniqueOrThrow({
            where: { id: variantIds[1]! },
          })
        ).sku;

        // Read "before" rather than assuming a fresh/zero starting point -
        // this suite's tests share the same two variants and Postgres
        // instance, so asserting on the DELTA this operation caused (rather
        // than a hardcoded absolute onHand) keeps the test correct
        // regardless of what earlier tests in this file already posted.
        const [onHandBeforeA, onHandBeforeB] = await Promise.all([
          prisma.stockItem.findFirst({
            where: {
              variantId: variantIds[0]!,
              warehouseId,
              locationId: null,
              lotId: null,
            },
          }),
          prisma.stockItem.findFirst({
            where: {
              variantId: variantIds[1]!,
              warehouseId,
              locationId: null,
              lotId: null,
            },
          }),
        ]);

        const orderA = orderWithQty(keyA, skuA, 1);
        const orderB = orderWithQty(keyB, skuB, 1);
        // Precondition for this test to actually exercise two DIFFERENT
        // orders (rather than accidentally re-touching the same one twice
        // under a shared fixture id): both Key and Id must differ.
        assert.notEqual(orderA.key, orderB.key);
        assert.notEqual(orderA.id, orderB.id);

        const runA = await createRunningRun();
        const runB = await createRunningRun();

        await Promise.all([
          repository.apply(runA, [orderA], null, new Date()),
          repository.apply(runB, [orderB], null, new Date()),
        ]);

        const [stockA, stockB] = await Promise.all([
          prisma.stockItem.findFirstOrThrow({
            where: {
              variantId: variantIds[0]!,
              warehouseId,
              locationId: null,
              lotId: null,
            },
          }),
          prisma.stockItem.findFirstOrThrow({
            where: {
              variantId: variantIds[1]!,
              warehouseId,
              locationId: null,
              lotId: null,
            },
          }),
        ]);
        assert.equal(
          stockA.onHand.minus(onHandBeforeA?.onHand ?? 0).toString(),
          "-1",
        );
        assert.equal(
          stockB.onHand.minus(onHandBeforeB?.onHand ?? 0).toString(),
          "-1",
        );

        // Regression guard (business rule 5): two orders with distinct
        // Key+Id pairs must resolve to two DISTINCT local SalesOrder rows
        // via two DISTINCT ExternalReference rows, keyed by the UNAS Id -
        // not the Key. Before this fixture derived a per-key Id, every
        // order in this file defaulted to the same id ("5000001"), which
        // made findExternalReferenceForOrder's primary Id-based lookup
        // (unas-order-sync.repository.ts) treat orderB as an update to
        // orderA's already-created SalesOrder instead of a new order -
        // exactly the failure this assertion would have caught.
        const [referenceA, referenceB] = await Promise.all([
          prisma.externalReference.findUniqueOrThrow({
            where: {
              system_entityType_externalId: {
                system: "UNAS",
                entityType: "SalesOrder",
                externalId: orderA.id!,
              },
            },
          }),
          prisma.externalReference.findUniqueOrThrow({
            where: {
              system_entityType_externalId: {
                system: "UNAS",
                entityType: "SalesOrder",
                externalId: orderB.id!,
              },
            },
          }),
        ]);
        assert.notEqual(referenceA.entityId, referenceB.entityId);
        assert.equal(referenceA.externalKey, keyA);
        assert.equal(referenceB.externalKey, keyB);
        assert.notEqual(referenceA.externalId, referenceB.externalId);
      },
    );

    it(
      "does not deadlock when a multi-variant order's lines are processed in reverse variantId order by a concurrent caller",
      { timeout: 30_000 },
      async () => {
        const keyC = `LOCK-MULTI-${Date.now()}`;
        const skuA = (
          await prisma.productVariant.findUniqueOrThrow({
            where: { id: variantIds[0]! },
          })
        ).sku;
        const skuB = (
          await prisma.productVariant.findUniqueOrThrow({
            where: { id: variantIds[1]! },
          })
        ).sku;
        const multiOrder = baseOrder({
          key: keyC,
          items: [
            {
              id: "1",
              sku: skuA,
              name: "A",
              unit: "db",
              quantity: "1",
              priceNet: "1000",
              priceGross: "1270",
              vatRate: "27",
            },
            {
              id: "2",
              sku: skuB,
              name: "B",
              unit: "db",
              quantity: "1",
              priceNet: "1000",
              priceGross: "1270",
              vatRate: "27",
            },
          ],
        });
        const runC = await createRunningRun();
        const runD = await createRunningRun();
        // Both concurrent calls import a DIFFERENT (but internally
        // multi-line) order to prove the writer's deterministic
        // variantId-sorted lock acquisition (inventory-movement-writer.ts)
        // never deadlocks against this order-level lock, regardless of the
        // order the two orders' own advisory locks happen to be acquired in.
        const keyD = `LOCK-MULTI-D-${Date.now()}`;
        // NOTE: deliberately NOT `{ ...multiOrder, key: keyD }` - that would
        // carry multiOrder's already-resolved `id` (derived from keyC)
        // straight through, leaving multiOrderD with keyD but orderC's Id -
        // a mismatched Key/Id pair that would collide with multiOrder on
        // the very same bug this file's other fixes address. Passing only
        // `items` lets baseOrder derive keyD's own Id fresh.
        const multiOrderD = baseOrder({ key: keyD, items: multiOrder.items });
        assert.notEqual(multiOrderD.id, multiOrder.id);
        await Promise.all([
          repository.apply(runC, [multiOrder], null, new Date()),
          repository.apply(runD, [multiOrderD], null, new Date()),
        ]);
        // Reaching this line at all (within the 30s test timeout) is the
        // actual assertion - a deadlock would hang until Postgres's own
        // deadlock_timeout kills one side with an error, which would fail
        // the test rather than hang it forever either way.
        assert.ok(
          true,
          "both concurrent multi-variant imports completed without deadlocking",
        );
      },
    );

    it("tells a missed order from a known one without writing, also by an old Key reference and by a Key given out again", async () => {
      const stamp = Date.now();
      const sku = (
        await prisma.productVariant.findUniqueOrThrow({
          where: { id: variantIds[0]! },
        })
      ).sku;
      const [byId, byKey, reused, missed] = [
        "ID",
        "KEY",
        "REUSED",
        "MISSED",
      ].map((name) => orderWithQty(`CATCH-UP-${name}-${stamp}`, sku, 1));
      await repository.apply(
        await createRunningRun(),
        [byId!, byKey!, reused!],
        null,
        new Date(),
      );
      const referenceOf = (externalId: string) =>
        prisma.externalReference.findUnique({
          where: {
            system_entityType_externalId: {
              system: "UNAS",
              entityType: "SalesOrder",
              externalId,
            },
          },
        });
      // two orders from before the Id was stored; the second was deleted in the old shop, which then gave its Key to a new order
      for (const row of [byKey!, reused!])
        await prisma.externalReference.update({
          where: { id: (await referenceOf(row.id!))!.id },
          data: { externalId: row.key },
        });
      await prisma.salesOrder.update({
        where: { id: (await referenceOf(reused!.key))!.entityId },
        data: { unasDeletedAt: new Date() },
      });

      const unknown = await repository.unknownOrders([
        byId!,
        byKey!,
        reused!,
        missed!,
      ]);

      assert.deepEqual(
        unknown.map((row) => row.key),
        [reused!.key, missed!.key],
      );
      assert.ok(await referenceOf(byKey!.key), "looking writes nothing");
    });
  },
);

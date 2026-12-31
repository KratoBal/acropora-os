import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addPriceConflictShape,
  decidePriceRetry,
  PRICE_RETRY_AFTER_MS,
  priceFailureCounts,
  priceFailureKind,
  priceConflictShape,
  priceRetryProducts,
  priceRetryState,
  recordPriceAttempt,
  markPricePending,
  storedPriceStops,
} from "./medusa-price-sync.js";

/**
 * AZ ELBUKOTT ÁR ÚJRAPRÓBÁLÁSA (329f8a2e). MI PIROSIT: egy friss kudarc vagy
 * egy siker utáni régi kudarc újrapróbál (minden körben ugyanaz a hiba); egy
 * régi kudarc nem próbál újra (a bolt a régi árat tartja); egy soha nem árazott
 * termék esedékes lesz (az a kezdő ár-kör, külön döntés); a rögzítés kudarcnál
 * elmozdítja a `lastSyncedAt`-et, vagy sikernél nem törli a kudarc-jelet.
 */
const MOST = new Date("2026-10-07T16:00:00.000Z");
const ora = (n: number) => new Date(MOST.getTime() - n * 60 * 60 * 1000);

describe("decidePriceRetry", () => {
  it("egy óránál régebbi kudarc újrapróbál, egy friss nem", () => {
    assert.equal(PRICE_RETRY_AFTER_MS, 60 * 60 * 1000);
    assert.equal(
      decidePriceRetry({ syncedAt: ora(5), failedAt: ora(2), now: MOST }),
      true,
    );
    assert.equal(
      decidePriceRetry({ syncedAt: null, failedAt: ora(1), now: MOST }),
      true,
    );
    assert.equal(
      decidePriceRetry({ syncedAt: null, failedAt: ora(0.5), now: MOST }),
      false,
    );
  });

  it("a kudarc utáni siker és a soha nem próbált termék nem próbál újra", () => {
    assert.equal(
      decidePriceRetry({ syncedAt: ora(1), failedAt: ora(3), now: MOST }),
      false,
    );
    assert.equal(
      decidePriceRetry({ syncedAt: null, failedAt: null, now: MOST }),
      false,
    );
    assert.equal(
      decidePriceRetry({ syncedAt: ora(2), failedAt: null, now: MOST }),
      false,
    );
  });
});

describe("priceRetryProducts és recordPriceAttempt", () => {
  it("a ProductPrice sorokból csak a lejárt kudarcot adja, a limitig", async () => {
    const kerdes: unknown[] = [];
    const db = {
      externalReference: {
        findMany: async (args: unknown) => {
          kerdes.push(args);
          return [
            {
              entityId: "regi",
              lastSyncedAt: null,
              metadata: { failedAt: ora(2).toISOString() },
            },
            {
              entityId: "friss",
              lastSyncedAt: null,
              metadata: { failedAt: ora(0.2).toISOString() },
            },
            { entityId: "rendben", lastSyncedAt: ora(1), metadata: {} },
            {
              entityId: "regi-2",
              lastSyncedAt: ora(9),
              metadata: { failedAt: ora(3).toISOString() },
            },
          ];
        },
        upsert: async () => ({}),
      },
    };
    assert.deepEqual(await priceRetryProducts(db, MOST, 10), [
      "regi",
      "regi-2",
    ]);
    assert.deepEqual(await priceRetryProducts(db, MOST, 1), ["regi"]);
    assert.deepEqual(kerdes[0], {
      where: { system: "MEDUSA", entityType: "ProductPrice" },
      select: { entityId: true, lastSyncedAt: true, metadata: true },
    });
  });

  it("kudarcnál a lastSyncedAt nem mozdul, sikernél a kudarc-jel törlődik", async () => {
    const irasok: Record<string, unknown>[] = [];
    const db = {
      externalReference: {
        findMany: async () => [],
        upsert: async (args: unknown) => {
          irasok.push(args as Record<string, unknown>);
          return {};
        },
      },
    };
    await recordPriceAttempt(db, {
      productId: "p",
      medusaProductId: "prod_m",
      startedAt: MOST,
      failure: "tax-inclusive-not-set",
    });
    await recordPriceAttempt(db, {
      productId: "p",
      medusaProductId: "prod_m",
      startedAt: MOST,
      failure: null,
    });
    const [kudarc, siker] = irasok as {
      where: unknown;
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }[];
    assert.deepEqual(kudarc!.where, {
      system_entityType_entityId: {
        system: "MEDUSA",
        entityType: "ProductPrice",
        entityId: "p",
      },
    });
    assert.equal("lastSyncedAt" in kudarc!.update, false);
    assert.deepEqual(kudarc!.update.metadata, {
      failedAt: MOST.toISOString(),
      reason: "tax-inclusive-not-set",
    });
    assert.equal(kudarc!.create.lastSyncedAt, null);
    assert.equal(siker!.update.lastSyncedAt, MOST);
    assert.deepEqual(siker!.update.metadata, {});
  });
});

/*
  A KUDARC FAJTÁJA A HEALTHBE (550b80d1). MI PIROSIT: a fajta helyére cikkszám vagy részlet kerül (termék-adat a
  health-ben), egy ismert alak `other`-be esik (a szám nem mondja meg az okot), vagy egy termék több változata egynek
  számít.
*/
describe("a felbeszakadt kör jele (kártya 90195257)", () => {
  it("azonnal újra megy (nem vár egy órát), és nem látszik ár-megállásként", async () => {
    const kulsok: string[] = [];
    const sorok = new Map<
      string,
      { entityId: string; lastSyncedAt: Date | null; metadata: unknown }
    >();
    const db = {
      externalReference: {
        findMany: async () => [...sorok.values()],
        upsert: async (args: unknown) => {
          const a = args as {
            create: { entityId: string; externalId: string; metadata: unknown };
          };
          kulsok.push(a.create.externalId);
          sorok.set(a.create.entityId, {
            entityId: a.create.entityId,
            lastSyncedAt: null,
            metadata: a.create.metadata,
          });
          return {};
        },
      },
    };
    await markPricePending(db, {
      productId: "uj",
      startedAt: MOST,
    });
    // a mark never carries a real shop id: a stale row of a re-linked product may still hold it, and the write must not collide
    assert.equal(kulsok[0], "pending:uj");
    assert.deepEqual(await priceRetryState(db, MOST), {
      retry: ["uj"],
      pending: ["uj"],
    });
    assert.deepEqual(await storedPriceStops(db), []);
  });
});

describe("priceFailureKind és priceFailureCounts", () => {
  it("minden ismert alakból csak a fajta kódja marad", () => {
    for (const [reason, kind] of [
      [
        "SKU-1: MEGÁLLT (own-price-missing) a saját ár üres",
        "own-price-missing",
      ],
      ["SKU-1: tax-inclusive-not-set", "tax-inclusive-not-set"],
      ["SKU-1: price-history-not-written", "price-history-not-written"],
      [
        "prod-1: nincs aktív változata (vagy nincs ilyen termék)",
        "no-active-variant",
      ],
      ["sku:AB-1: nincs ilyen cikkszámú aktív változat", "no-such-sku"],
      ["az ar-futas kivetellel allt le: TypeError", "run-threw"],
      ["az ar-futas elbukott (kod 1)", "run-failed"],
      ["valami egészen más", "other"],
    ] as const)
      assert.equal(priceFailureKind(reason), kind, reason);
  });

  it("üzenetenként számol, a termékeken át", () => {
    assert.deepEqual(
      priceFailureCounts(
        new Map([
          [
            "p1",
            [
              "SKU-1: MEGÁLLT (own-price-missing) x",
              "SKU-2: MEGÁLLT (own-price-missing) y",
            ],
          ],
          ["p2", ["SKU-3: variant-not-found"]],
        ]),
      ),
      { "own-price-missing": 2, "variant-not-found": 1 },
    );
  });
});

describe("priceConflictShape és addPriceConflictShape (550b80d1)", () => {
  it("jelenként számol, egy sor több jelben is, a jel nélküli válasz unknown", () => {
    assert.deepEqual(
      priceConflictShape([
        { price_list_id: null, rules_count: 0, min_quantity: null },
        { price_list_id: "pl", rules_count: 2 },
        { rules_count: 0, max_quantity: 10 },
        {},
      ]),
      { rows: 4, priceList: 1, rules: 1, quantity: 1, plain: 1, unknown: 1 },
    );
  });

  it("az összeg mezőnként ad össze, és az első alakot nem írja át", () => {
    const elso = priceConflictShape([{ price_list_id: "pl" }]);
    const osszeg = addPriceConflictShape(
      addPriceConflictShape(null, elso),
      priceConflictShape([{ rules_count: 1 }, {}]),
    );
    assert.deepEqual(osszeg, {
      rows: 3,
      priceList: 1,
      rules: 1,
      quantity: 0,
      plain: 0,
      unknown: 1,
    });
    assert.equal(elso.rows, 1);
  });
});

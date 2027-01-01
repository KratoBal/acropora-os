import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { CreatePosSaleInput, PosSaleStockWarning } from "@acropora/types";

import type {
  CreatePosSaleParams,
  CreatePosSaleResult,
  PosSaleRepository,
  PosSaleVariantInfo,
} from "./pos-sale.repository.js";
import type { PosLoyaltyRedemptionService } from "./pos-loyalty-redemption.service.js";
import type { PosLoyaltyService } from "./pos-loyalty.service.js";
import { PosSaleService } from "./pos-sale.service.js";

/**
 * A TESZT SAJAT MENNYISEGE, ES MIERT NEM A TIPUSBOL JON.
 *
 * A `currentQty` 2026-08-31-ig a PosSaleVariantInfo mezoje volt, es a
 * termeleskodban SENKI nem olvasta: az egyetlen olvasojat a 819c833 vette ki
 * 2026-07-29-en, amikor a tranzakcio elotti becslest lecsereltek a zar alatt
 * szamitott ertekre. A mezo torolve lett; a hamis repository viszont tovabbra
 * is szimulalni akarja, MIT jelentene vissza az igazi, ezert sajat fixturaban
 * tartja a mennyiseget. Igy a teszt szandeka valtozatlan, es a termeleskod nem
 * hordoz olyan mezot, amit csak tesztek olvasnak.
 */
type TestVariantInfo = PosSaleVariantInfo & { currentQty: Prisma.Decimal };

function variant(overrides: Partial<TestVariantInfo> = {}): TestVariantInfo {
  return {
    variantId: "variant-1",
    sku: "REEF-SALT-01",
    productName: "Reef Salt",
    unit: "db",
    vatRate: new Prisma.Decimal("27"),
    currentQty: new Prisma.Decimal("10"),
    syncToUnas: true,
    untracked: false,
    unsellableReason: null,
    packageUnresolved: false,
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

/// A repository VALASZA, ahogy egy sikeres mentes utan kinez. Kulon fuggveny,
/// mert nemcsak az alapertelmezett hamis repository hasznalja: az utkozest
/// jatszo tesztek is ezt adjak vissza a masodik kiserletnel.
function fakeSaleResult(
  params: CreatePosSaleParams,
  variants: Map<string, TestVariantInfo>,
): CreatePosSaleResult {
  const stockWarnings: PosSaleStockWarning[] = [];
  for (const line of params.lines) {
    // a kézi tételnek nincs készlete, tehát figyelmeztetése sem
    if (line.variantId === null) continue;
    const info = variants.get(line.variantId);
    const resultingQty = (info?.currentQty ?? new Prisma.Decimal(0)).minus(
      line.quantity,
    );
    if (resultingQty.isNegative()) {
      stockWarnings.push({
        sku: line.sku,
        productName: line.productName,
        resultingQty: resultingQty.toString(),
      });
    }
  }

  return {
    detail: {
      id: "sale-1",
      orderNumber: params.orderNumber,
      status: "COMPLETED",
      paymentMethod: params.paymentMethod,
      customerName: null,
      soldByName: null,
      currency: "HUF",
      totalNet: params.totals.totalNet.toString(),
      totalTax: params.totals.totalTax.toString(),
      totalGross: params.totals.totalGross.toString(),
      discountPercent: params.discountPercent?.toString() ?? null,
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
      lines: params.lines.map((line, index) => ({
        id: `line-${index}`,
        variantId: line.variantId,
        sku: line.sku,
        productName: line.productName,
        quantity: line.quantity.toString(),
        unit: line.unit,
        unitNet: line.unitNet.toString(),
        taxRate: line.taxRate.toString(),
        lineGross: line.lineGross.toString(),
        discountPercent: line.discountPercent?.toString() ?? null,
        syncStatus: "PENDING" as const,
        syncError: null,
      })),
    },
    stockWarnings,
  };
}

function buildService(options: {
  variants: Map<string, TestVariantInfo>;
  warehouseId?: string;
  loyalty?: PosLoyaltyService;
  redemption?: PosLoyaltyRedemptionService;
  unas?: ConstructorParameters<typeof PosSaleService>[3];
  unasRedemption?: ConstructorParameters<typeof PosSaleService>[4];
  createSale?: (params: CreatePosSaleParams) => Promise<CreatePosSaleResult>;
  /** Only a request with a key is looked up; without this option such a request fails the test. */
  findByRequestKey?: (key: string) => Promise<unknown>;
}) {
  let capturedCreateSaleParams: CreatePosSaleParams | undefined;
  let currentStockCallCount = 0;
  // No UnasApiClient/UnasAuthService dependency anymore - PosSaleService no
  // longer talks to UNAS synchronously at all (see pos-sale.service.ts
  // constructor comment). The default fake createSale below stands in for
  // PosSaleRepository.createSale, whose real implementation now computes
  // stockWarnings from postInventoryMovement's actual, under-lock resulting
  // onHand rather than a pre-transaction read - this fake mirrors that by
  // computing resultingQty from the variant's currentQty at "call time"
  // (still a simplification vs. the real lock-serialized writer, but
  // sufficient to prove the service no longer computes warnings itself).
  const repository = {
    currentStock: async () => {
      currentStockCallCount += 1;
      return {
        warehouseId: options.warehouseId ?? "warehouse-1",
        variants: options.variants,
      };
    },
    createSale: async (params: CreatePosSaleParams) => {
      capturedCreateSaleParams = params;
      if (options.createSale) return options.createSale(params);
      return fakeSaleResult(params, options.variants);
    },
    findByRequestKey: options.findByRequestKey,
  } as unknown as PosSaleRepository;
  const service = new PosSaleService(
    repository,
    options.loyalty,
    options.redemption,
    options.unas,
    options.unasRedemption,
  );
  return {
    service,
    getCapturedCreateSaleParams: () => capturedCreateSaleParams,
    getCurrentStockCallCount: () => currentStockCallCount,
  };
}

function baseInput(
  overrides: Partial<CreatePosSaleInput> = {},
): CreatePosSaleInput {
  return {
    paymentMethod: "CASH",
    lines: [{ variantId: "variant-1", quantity: 1, unitGross: 127 }],
    ...overrides,
  };
}

describe("PosSaleService.createSale", () => {
  it("rejects an unknown variant", async () => {
    const { service } = buildService({ variants: new Map() });
    await assert.rejects(() => service.createSale(baseInput(), "user-1"));
  });

  /*
    A KÉSZLET NÉLKÜLI, OS-BEN FELVETT TERMÉK ELADHATÓ (Balázs, 2026-12-12 12:27 UTC; kártya 94f8e5d0). MI PIROSÍT: ha az ilyen termék eladása elutasított maradna; ha készlet-összetevőt
    vagy UNAS-szinkront kapna (készletmozgás keletkezne); ha ÁFA-kulcs nélkül is menne; ha a készletkezelt helyi termék is átmenne ezen a kapun; ha az ára és a neve nem a sorba kerülne.
  */
  it("sells a local product without stock: no stock components, no UNAS sync, the line in the total", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([
        [
          "variant-water",
          variant({
            variantId: "variant-water",
            sku: "ACR-L-000200",
            productName: "Ozmózisvíz",
            unit: "l",
            syncToUnas: false,
            untracked: true,
            stockComponents: [],
          }),
        ],
      ]),
    });
    await service.createSale(
      baseInput({
        lines: [{ variantId: "variant-water", quantity: 5, unitGross: 127 }],
      }),
      "user-1",
    );
    const line = getCapturedCreateSaleParams()!.lines[0]!;
    assert.equal(line.variantId, "variant-water");
    assert.equal(line.sku, "ACR-L-000200");
    assert.equal(line.unit, "l");
    assert.equal(line.syncToUnas, false);
    assert.equal(line.stockComponents.length, 0);
    assert.equal(line.lineGross.toString(), "635");
  });

  it("still needs a VAT rate for a local product without stock", async () => {
    const { service } = buildService({
      variants: new Map([
        [
          "variant-water",
          variant({
            variantId: "variant-water",
            sku: "ACR-L-000200",
            syncToUnas: false,
            untracked: true,
            stockComponents: [],
            vatRate: null,
          }),
        ],
      ]),
    });
    await assert.rejects(() =>
      service.createSale(
        baseInput({
          lines: [{ variantId: "variant-water", quantity: 1, unitGross: 127 }],
        }),
        "user-1",
      ),
    );
  });

  // MI PIROSÍT: ha a fel nem oldott csomag eladható lenne; ha a csak készlet nélküli összetevőkből álló csomag
  // (nincs mit mozgatni) elutasítást kapna.
  it("rejects an unresolved package, and sells a package with nothing to move", async () => {
    const sell = async (packageUnresolved: boolean) => {
      const { service } = buildService({
        variants: new Map([
          [
            "variant-package",
            variant({
              variantId: "variant-package",
              sku: "PKG-1",
              syncToUnas: false,
              stockComponents: [],
              packageUnresolved,
            }),
          ],
        ]),
      });
      return service.createSale(
        baseInput({
          lines: [
            { variantId: "variant-package", quantity: 1, unitGross: 127 },
          ],
        }),
        "user-1",
      );
    };
    await assert.rejects(() => sell(true), /nem oldhatók fel/);
    await sell(false);
  });

  it("sells a stocked Acropora product and sends nothing about it to the old shop", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([
        [
          "variant-local",
          variant({ variantId: "variant-local", syncToUnas: false }),
        ],
      ]),
    });
    await service.createSale(
      baseInput({
        lines: [{ variantId: "variant-local", quantity: 1, unitGross: 127 }],
      }),
      "user-1",
    );
    const line = getCapturedCreateSaleParams()!.lines[0]!;
    assert.equal(line.syncToUnas, false);
    assert.equal(line.stockComponents.length, 1);
  });

  it("refuses a product that lacks its own price, naming what is missing, whatever price the cart carries", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([
        [
          "variant-local",
          variant({
            variantId: "variant-local",
            sku: "LOCAL-1",
            syncToUnas: false,
            unsellableReason: "nincs eladási ára",
          }),
        ],
      ]),
    });
    await assert.rejects(
      service.createSale(
        baseInput({
          lines: [{ variantId: "variant-local", quantity: 1, unitGross: 127 }],
        }),
        "user-1",
      ),
      /nincs eladási ára: LOCAL-1/,
    );
    assert.equal(getCapturedCreateSaleParams(), undefined);
  });

  it("rejects a variant with no configured VAT rate", async () => {
    const { service } = buildService({
      variants: new Map([["variant-1", variant({ vatRate: null })]]),
    });
    await assert.rejects(() => service.createSale(baseInput(), "user-1"));
  });

  it("rejects a non-positive quantity", async () => {
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });
    await assert.rejects(() =>
      service.createSale(
        baseInput({
          lines: [{ variantId: "variant-1", quantity: 0, unitGross: 127 }],
        }),
        "user-1",
      ),
    );
  });

  it("splits a 27% VAT gross price into net/tax correctly", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });

    await service.createSale(
      baseInput({
        lines: [{ variantId: "variant-1", quantity: 2, unitGross: 127 }],
      }),
      "user-1",
    );

    const params = getCapturedCreateSaleParams();
    assert.equal(params?.totals.totalNet.toString(), "200");
    assert.equal(params?.totals.totalTax.toString(), "54");
    assert.equal(params?.totals.totalGross.toString(), "254");
  });

  it("applies the line discount before the order discount and persists both percentages", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });

    await service.createSale(
      baseInput({
        discountPercent: 20,
        lines: [
          {
            variantId: "variant-1",
            quantity: 2,
            unitGross: 127,
            discountPercent: 10,
          },
        ],
      }),
      "user-1",
    );

    const params = getCapturedCreateSaleParams();
    assert.equal(params?.lines[0]?.discountPercent?.toString(), "10");
    assert.equal(params?.lines[0]?.lineGross.toString(), "228.6");
    assert.equal(params?.discountPercent?.toString(), "20");
    assert.equal(params?.totals.totalNet.toString(), "144");
    assert.equal(params?.totals.totalTax.toString(), "38.88");
    assert.equal(params?.totals.totalGross.toString(), "182.88");
  });

  /*
    A KÉZI TÉTEL (hétfői lista M3): megnevezés, darabszám, bruttó ár, készlet
    nélkül. MI PIROSÍT: ha a kézi sor terméket vagy készlet-összetevőt kapna; ha
    kimaradna a végösszegből; ha nem a kosár sorrendjében állna; ha a választott
    ÁFA helyett más kulccsal bontana.
  */
  it("a manual line: no product, no stock, in the total, in the cart's order", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });
    await service.createSale(
      baseInput({
        lines: [
          {
            description: "  Akvárium beüzemelés  ",
            vatRatePercent: 18,
            quantity: 2,
            unitGross: 5900,
          },
          { variantId: "variant-1", quantity: 1, unitGross: 127 },
        ],
      }),
      "user-1",
    );
    const params = getCapturedCreateSaleParams()!;
    assert.deepEqual(
      {
        lines: params.lines.map((prepared) => [
          prepared.variantId,
          prepared.sku,
          prepared.productName,
          prepared.taxRate.toString(),
          prepared.unitNet.toString(),
          prepared.lineGross.toString(),
          prepared.stockComponents.length,
          prepared.syncToUnas,
        ]),
        totalGross: params.totals.totalGross.toString(),
        totalNet: params.totals.totalNet.toString(),
      },
      {
        lines: [
          [
            null,
            "KÉZI",
            "Akvárium beüzemelés",
            "18",
            "5000",
            "11800",
            0,
            false,
          ],
          [
            "variant-1",
            "REEF-SALT-01",
            "Reef Salt",
            "27",
            "100",
            "127",
            1,
            true,
          ],
        ],
        totalGross: "11927",
        totalNet: "10100",
      },
      "POS-MANUAL-LINE",
    );
  });

  it("a manual line needs a name and one of the offered VAT rates, and is never also a product", async () => {
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });
    const refused = async (line: CreatePosSaleInput["lines"][number]) =>
      service.createSale(baseInput({ lines: [line] }), "user-1").then(
        () => "accepted",
        (error: { status?: number; message: string }) =>
          `${error.status}: ${error.message}`,
      );
    assert.deepEqual(
      await Promise.all([
        refused({
          description: "  ",
          vatRatePercent: 27,
          quantity: 1,
          unitGross: 100,
        }),
        refused({
          description: "Munkadíj",
          vatRatePercent: 10,
          quantity: 1,
          unitGross: 100,
        }),
        refused({ description: "Munkadíj", quantity: 1, unitGross: 100 }),
        refused({
          variantId: "variant-1",
          description: "Munkadíj",
          vatRatePercent: 27,
          quantity: 1,
          unitGross: 100,
        }),
        refused({ quantity: 1, unitGross: 100 }),
        refused({
          description: "Munkadíj",
          vatRatePercent: 27,
          quantity: 0,
          unitGross: 100,
        }),
      ]),
      [
        "400: A kézi tételnek megnevezés kell.",
        "400: A kézi tétel ÁFA-kulcsa 27, 18, 5% lehet: Munkadíj.",
        "400: A kézi tétel ÁFA-kulcsa 27, 18, 5% lehet: Munkadíj.",
        "400: Egy tétel vagy termék, vagy kézi tétel (megnevezéssel).",
        "400: Egy tétel vagy termék, vagy kézi tétel (megnevezéssel).",
        "400: Érvénytelen mennyiség: Munkadíj.",
      ],
      "POS-MANUAL-REJECT",
    );
  });

  it("rejects discounts outside the 0-100 percent range", async () => {
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });

    await assert.rejects(() =>
      service.createSale(
        baseInput({
          lines: [
            {
              variantId: "variant-1",
              quantity: 1,
              unitGross: 127,
              discountPercent: 101,
            },
          ],
        }),
        "user-1",
      ),
    );
    await assert.rejects(() =>
      service.createSale(baseInput({ discountPercent: -1 }), "user-1"),
    );
  });

  it("does not compute resultingQty/warnings itself anymore - it just forwards lines and returns whatever the repository (i.e. the writer) reports back", async () => {
    const { service } = buildService({
      variants: new Map([
        ["variant-1", variant({ currentQty: new Prisma.Decimal("1") })],
      ]),
    });

    const result = await service.createSale(
      baseInput({
        lines: [{ variantId: "variant-1", quantity: 3, unitGross: 127 }],
      }),
      "user-1",
    );

    assert.equal(result.stockWarnings.length, 1);
    assert.equal(result.stockWarnings[0]?.resultingQty, "-2");
  });

  it("negative stock never blocks the sale - the warning is informational and the sale still completes", async () => {
    const { service } = buildService({
      variants: new Map([
        ["variant-1", variant({ currentQty: new Prisma.Decimal("0") })],
      ]),
    });

    const result = await service.createSale(
      baseInput({
        lines: [{ variantId: "variant-1", quantity: 5, unitGross: 127 }],
      }),
      "user-1",
    );

    assert.equal(result.detail.status, "COMPLETED");
    assert.equal(result.stockWarnings.length, 1);
  });

  it("merges duplicate variantId cart lines into a single quantity", async () => {
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });

    await service.createSale(
      baseInput({
        lines: [
          { variantId: "variant-1", quantity: 1, unitGross: 100 },
          { variantId: "variant-1", quantity: 2, unitGross: 110 },
        ],
      }),
      "user-1",
    );

    const params = getCapturedCreateSaleParams();
    assert.equal(params?.lines.length, 1);
    assert.equal(params?.lines[0]?.quantity.toString(), "3");
  });

  it("always reports successCount = line count and failedCount = 0 - a real posting failure now throws and rolls back the whole transaction instead of a per-line synchronous UNAS failure (see pos-sale.repository.ts)", async () => {
    const { service } = buildService({
      variants: new Map([
        ["variant-1", variant({ sku: "REEF-SALT-01" })],
        ["variant-2", variant({ variantId: "variant-2", sku: "PUMP-XL" })],
      ]),
    });

    const result = await service.createSale(
      baseInput({
        lines: [
          { variantId: "variant-1", quantity: 1, unitGross: 127 },
          { variantId: "variant-2", quantity: 1, unitGross: 127 },
        ],
      }),
      "user-1",
    );

    assert.equal(result.successCount, 2);
    assert.equal(result.failedCount, 0);
  });

  it("propagates a repository-level failure (e.g. a rolled-back transaction) instead of swallowing it into a per-line failedCount", async () => {
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      createSale: async () => {
        throw new Error("simulated posting failure");
      },
    });

    await assert.rejects(() => service.createSale(baseInput(), "user-1"));
  });
  /**
   * AZ ELADAS SZAMANAK UTKOZESE. A POS a legnagyobb forgalmu csalad: ket
   * eladas eshet ugyanabba a masodpercbe, es huzhatja ugyanazt a negyjegyu
   * veget. Ma a masodik hibaval vegzodik, es az eladonak kell ujraprobalnia,
   * a vevo elott.
   */
  it("mints a new order number when the first one is already taken", async () => {
    const seen: string[] = [];
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      createSale: async (params) => {
        seen.push(params.orderNumber);
        if (seen.length === 1)
          throw { code: "P2002", meta: { target: ["orderNumber"] } };
        return fakeSaleResult(params, new Map([["variant-1", variant()]]));
      },
    });

    const result = await service.createSale(baseInput(), "user-1");

    assert.equal(seen.length, 2);
    // A masodik kiserlet MAS szamot visz be. Ha a szam a lezaron kivul
    // keletkezne, itt ketszer ugyanaz allna.
    assert.notEqual(seen[0], seen[1]);
    assert.equal(result.detail.orderNumber, seen[1]);
  });

  /**
   * AMI A LEZAR MERETET ORZI. Az ujraprobalas csak a MENTEST ismetli meg. Az
   * arazas, a keszlet-lekerdezes es az ellenorzesek folotte valtozatlanul
   * egyszer futnak.
   */
  it("repeats only the write, not the pricing above it", async () => {
    const seen: string[] = [];
    const { service, getCurrentStockCallCount } = buildService({
      variants: new Map([["variant-1", variant()]]),
      createSale: async (params) => {
        seen.push(params.orderNumber);
        if (seen.length <= 2)
          throw { code: "P2002", meta: { target: ["orderNumber"] } };
        return fakeSaleResult(params, new Map([["variant-1", variant()]]));
      },
    });

    await service.createSale(baseInput(), "user-1");

    assert.equal(seen.length, 3);
    assert.equal(getCurrentStockCallCount(), 1);
  });

  /**
   * AMIT SZANDEKOSAN ATENGED. A keszlet-mozgas szama a repository sajat
   * tranzakciojaban keletkezik, es az ottani burkolat dolga. Ez a reteg nem
   * huz hozza ujra eladas-szamot: az egy dragabb ujrafuttatas lenne ugyanarra
   * a hibara.
   */
  it("does not retry a movement-number violation at this layer", async () => {
    let calls = 0;
    const error = { code: "P2002", meta: { target: ["movementNumber"] } };
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      createSale: async () => {
        calls += 1;
        throw error;
      },
    });

    await assert.rejects(
      () => service.createSale(baseInput(), "user-1"),
      (thrown) => thrown === error,
    );

    assert.equal(calls, 1);
  });

  /**
   * A HATAR. Az otodik kiserlet utan az eredeti adatbazis-hiba megy tovabb,
   * valtozatlanul - vagyis a legrosszabb eset pontosan a mai viselkedes.
   */
  it("gives the original error back when every attempt loses", async () => {
    let calls = 0;
    const error = { code: "P2002", meta: { target: ["orderNumber"] } };
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      createSale: async () => {
        calls += 1;
        throw error;
      },
    });

    await assert.rejects(
      () => service.createSale(baseInput(), "user-1"),
      (thrown) => thrown === error,
    );

    assert.equal(calls, 5);
  });
});

describe("PosSaleService.createSale: the customer's loyalty points (e295215d, 3rd slice)", () => {
  const withLoyalty = (
    accrue: (sale: {
      id: string;
      orderNumber: string;
      customerId: string;
      totalGross: string;
    }) => Promise<unknown>,
  ) => {
    const seen: unknown[] = [];
    const loyalty = {
      accrueForSale: async (sale: {
        id: string;
        orderNumber: string;
        customerId: string;
        totalGross: string;
      }) => {
        seen.push(sale);
        return accrue(sale);
      },
    } as unknown as PosLoyaltyService;
    return { loyalty, seen };
  };

  it("a sale with a customer asks for the points on the sale's gross, after the sale, and returns what came of it", async () => {
    const { loyalty, seen } = withLoyalty(async () => ({
      state: "ACCRUED",
      points: 3,
      reason: null,
    }));
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
    });
    const result = await service.createSale(
      baseInput({ customerId: "os-cus-1" }),
      "user-1",
    );
    assert.deepEqual(result.loyalty, {
      state: "ACCRUED",
      points: 3,
      reason: null,
    });
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0], {
      id: "sale-1",
      orderNumber: (seen[0] as { orderNumber: string }).orderNumber,
      customerId: "os-cus-1",
      totalGross: "127",
      // what tells a sale item from the others
      lines: [
        {
          id: result.detail.lines[0]!.id,
          variantId: "variant-1",
          lineGross: "127",
        },
      ],
      orderDiscountPercent: null,
      paidShare: new Prisma.Decimal(1),
    });
  });

  it("a sale with no customer has no loyalty part and never asks", async () => {
    const { loyalty, seen } = withLoyalty(async () => ({
      state: "ACCRUED",
      points: 3,
      reason: null,
    }));
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
    });
    const result = await service.createSale(baseInput(), "user-1");
    assert.equal("loyalty" in result, false);
    assert.equal(seen.length, 0);
  });

  it("a loyalty failure never fails the sale: the sale is made, without a loyalty part", async () => {
    const { loyalty } = withLoyalty(async () => {
      throw new Error("loyalty table gone");
    });
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
    });
    const result = await service.createSale(
      baseInput({ customerId: "os-cus-1" }),
      "user-1",
    );
    assert.equal(result.detail.id, "sale-1");
    assert.equal("loyalty" in result, false);
  });

  it("a hanging web shop does not hold the till: after the time limit the sale answers PENDING, and a late failure of the attempt is not unhandled", async () => {
    let rejectLate: (reason: Error) => void = () => undefined;
    const hanging = new Promise<never>((_resolve, reject) => {
      rejectLate = reject;
    });
    const { loyalty, seen } = withLoyalty(() => hanging);
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
    });
    Object.assign(service, { loyaltyTimeoutMs: 20 });
    const started = Date.now();
    const result = await service.createSale(
      baseInput({ customerId: "os-cus-1" }),
      "user-1",
    );
    assert.ok(
      Date.now() - started < 1500,
      "the answer did not wait for the hanging call",
    );
    assert.deepEqual(result.loyalty, {
      state: "PENDING",
      points: 0,
      reason: null,
    });
    assert.equal(result.detail.id, "sale-1");
    assert.equal(seen.length, 1);
    rejectLate(new Error("late failure")); // the lost attempt failing later must not crash the process
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

  it("a fast answer is the answer: the time limit does not turn it into PENDING", async () => {
    const { loyalty } = withLoyalty(async () => ({
      state: "ACCRUED",
      points: 3,
      reason: null,
    }));
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
    });
    Object.assign(service, { loyaltyTimeoutMs: 5_000 });
    const result = await service.createSale(
      baseInput({ customerId: "os-cus-1" }),
      "user-1",
    );
    assert.deepEqual(result.loyalty, {
      state: "ACCRUED",
      points: 3,
      reason: null,
    });
  });

  it("without the loyalty service (the older wiring) the sale works as before", async () => {
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
    });
    const result = await service.createSale(
      baseInput({ customerId: "os-cus-1" }),
      "user-1",
    );
    assert.equal("loyalty" in result, false);
  });
});

describe("PosSaleService.createSale: the points spent at the till (e295215d, 4th slice)", () => {
  const redeem = { points: 1000, key: "kulcs-0001-aaaa" };
  const gross12700 = {
    lines: [{ variantId: "variant-1", quantity: 1, unitGross: 12700 }],
  };

  function withRedemption(
    options: { reserve?: () => Promise<unknown>; accrued?: unknown[] } = {},
  ) {
    const reserved: unknown[] = [];
    const released: string[] = [];
    const redemption = {
      reserve: async (input: unknown) => {
        reserved.push(input);
        if (options.reserve) return options.reserve();
        return { id: "red-1", points: 1000, valueHuf: 1000 };
      },
      release: async (id: string) => {
        released.push(id);
      },
    } as unknown as PosLoyaltyRedemptionService;
    const accrued = options.accrued ?? [];
    const loyalty = {
      accrueForSale: async (sale: unknown) => {
        accrued.push(sale);
        return { state: "ACCRUED", points: 0, reason: null };
      },
    } as unknown as PosLoyaltyService;
    return { redemption, loyalty, reserved, released, accrued };
  }

  it("reserves on the sale's gross BEFORE the sale, passes the redemption to the write, and the points accrue only on what was paid", async () => {
    const { redemption, loyalty, reserved, released, accrued } =
      withRedemption();
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
      redemption,
    });
    await service.createSale(
      baseInput({
        ...gross12700,
        customerId: "os-cus-1",
        loyaltyRedeem: redeem,
      }),
      "user-1",
    );
    assert.deepEqual(reserved, [
      {
        customerId: "os-cus-1",
        key: "kulcs-0001-aaaa",
        points: 1000,
        payableGross: 12700,
      },
    ]);
    assert.deepEqual(getCapturedCreateSaleParams()!.loyaltyRedeemed, {
      redemptionId: "red-1",
      points: 1000,
      valueHuf: 1000,
    });
    assert.equal(
      (accrued[0] as { totalGross: string }).totalGross,
      "11700",
      "a pontra fizetett rész nem gyűjt",
    );
    assert.equal(
      Number(
        (accrued[0] as { paidShare: Prisma.Decimal }).paidShare.times(127),
      ),
      117,
    );
    assert.deepEqual(released, [], "a sikeres eladásnál nincs visszaírás");
  });

  it("a sale without a redemption asks nothing and carries nothing", async () => {
    const { redemption, loyalty, reserved } = withRedemption();
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
      redemption,
    });
    await service.createSale(baseInput({ customerId: "os-cus-1" }), "user-1");
    assert.equal(reserved.length, 0);
    assert.equal("loyaltyRedeemed" in getCapturedCreateSaleParams()!, false);
  });

  it("a refused reservation stops the sale before any write", async () => {
    const { redemption } = withRedemption({
      reserve: async () => {
        throw new BadRequestException("A vevő egyenlege kevesebb.");
      },
    });
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
      redemption,
    });
    await assert.rejects(
      () =>
        service.createSale(
          baseInput({ customerId: "os-cus-1", loyaltyRedeem: redeem }),
          "user-1",
        ),
      /egyenlege/,
    );
    assert.equal(getCapturedCreateSaleParams(), undefined);
  });

  it("a failed write writes the points back, once, and gives the ORIGINAL error back", async () => {
    const { redemption, released } = withRedemption();
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      redemption,
      createSale: async () => {
        throw new Error("a tranzakció visszagörgetve");
      },
    });
    await assert.rejects(
      () =>
        service.createSale(
          baseInput({
            ...gross12700,
            customerId: "os-cus-1",
            loyaltyRedeem: redeem,
          }),
          "user-1",
        ),
      /visszagörgetve/,
    );
    assert.deepEqual(released, ["red-1"]);
  });

  /*
    THE REPEATED REQUEST (53db2255). WHAT TURNS IT RED: the repeat of a sale paid with points asks for the points again and is refused as
    closed; the first request, still running when the second came, is not found after the second was refused; an unrelated error swallowed.
  */
  describe("the repeated request", () => {
    const input = baseInput({
      ...gross12700,
      key: "eladas-0001",
      customerId: "os-cus-1",
      loyaltyRedeem: redeem,
    });
    const known = () => {
      const { detail } = fakeSaleResult(
        {
          orderNumber: "POS-1",
          paymentMethod: "CASH",
          lines: [],
          totals: { totalNet: 10000, totalTax: 2700, totalGross: 12700 },
        } as unknown as CreatePosSaleParams,
        new Map(),
      );
      return {
        detail,
        row: {
          paymentMethod: "CASH",
          customerId: "os-cus-1",
          discountPercent: null,
          loyaltyRedeemedPoints: 1000,
          loyaltyRedeemedHuf: new Prisma.Decimal(1000),
          lines: [
            {
              variantId: "variant-1",
              description: "x",
              quantity: new Prisma.Decimal(1),
              taxRate: new Prisma.Decimal(27),
              lineGross: new Prisma.Decimal(12700),
              discountPercent: null,
            },
          ],
        },
      };
    };

    it("is answered before the points and the stock are asked for, and reports the points of the recorded sale", async () => {
      const { redemption, loyalty, reserved, accrued } = withRedemption();
      const asked: string[] = [];
      const { service, getCurrentStockCallCount, getCapturedCreateSaleParams } =
        buildService({
          variants: new Map([["variant-1", variant()]]),
          loyalty,
          redemption,
          findByRequestKey: async (key) => {
            asked.push(key);
            return known();
          },
        });
      const result = await service.createSale(input, "user-1");
      assert.equal(result.detail.orderNumber, "POS-1");
      assert.equal(result.loyalty?.state, "ACCRUED");
      assert.equal(
        (accrued[0] as { totalGross: string }).totalGross,
        "11700",
        "a pontra fizetett rész most sem gyűjt",
      );
      assert.deepEqual(asked, ["eladas-0001"]);
      assert.deepEqual(reserved, []);
      assert.equal(getCurrentStockCallCount(), 0);
      assert.equal(getCapturedCreateSaleParams(), undefined);
    });

    it("finds the sale its twin recorded meanwhile, whether the points or the write refused it", async () => {
      for (const refusedAt of ["points", "write"] as const) {
        const { redemption, released } = withRedemption({
          reserve: async () => {
            if (refusedAt === "points")
              throw new ConflictException("Ez a kísérlet már lezárult.");
            return { id: "red-1", points: 1000, valueHuf: 1000 };
          },
        });
        let looks = 0;
        const { service } = buildService({
          variants: new Map([["variant-1", variant()]]),
          redemption,
          findByRequestKey: async () => ((looks += 1) === 1 ? null : known()),
          createSale: async () => {
            throw new Error("unique: posRequestKey");
          },
        });
        const result = await service.createSale(input, "user-1");
        assert.equal(result.detail.orderNumber, "POS-1", refusedAt);
        assert.equal(looks, 2);
        assert.deepEqual(released, refusedAt === "write" ? ["red-1"] : []);
      }
    });

    it("a failure without a recorded twin stays that failure, and the key goes into the write", async () => {
      const { redemption } = withRedemption();
      const { service, getCapturedCreateSaleParams } = buildService({
        variants: new Map([["variant-1", variant()]]),
        redemption,
        findByRequestKey: async () => null,
        createSale: async () => {
          throw new Error("a tranzakció visszagörgetve");
        },
      });
      await assert.rejects(
        () => service.createSale(input, "user-1"),
        /visszagörgetve/,
      );
      assert.equal(getCapturedCreateSaleParams()!.requestKey, "eladas-0001");
    });
  });

  it("a redemption without a customer, or without the redemption service, is a 400 and nothing is reserved", async () => {
    const { redemption, reserved } = withRedemption();
    const withService = buildService({
      variants: new Map([["variant-1", variant()]]),
      redemption,
    });
    await assert.rejects(
      () =>
        withService.service.createSale(
          baseInput({ loyaltyRedeem: redeem }),
          "user-1",
        ),
      /vevő kell/,
    );
    const without = buildService({
      variants: new Map([["variant-1", variant()]]),
    });
    await assert.rejects(
      () =>
        without.service.createSale(
          baseInput({ customerId: "os-cus-1", loyaltyRedeem: redeem }),
          "user-1",
        ),
      /nem érhető el/,
    );
    assert.equal(reserved.length, 0);
  });
});

describe("PosSaleService.createSale: the points on the UNAS balance (c6607f50)", () => {
  function withUnas(answer: unknown, enabled = true) {
    const seen: unknown[] = [];
    const unas = {
      config: {
        enabled,
        writeRequested: false,
        write: false,
        approval: null,
        percent: 3,
      },
      accrueForSaleLines: async (sale: unknown) => {
        seen.push(sale);
        return answer;
      },
    } as unknown as NonNullable<
      ConstructorParameters<typeof PosSaleService>[3]
    >;
    const medusa: unknown[] = [];
    const loyalty = {
      accrueForSale: async (sale: unknown) => {
        medusa.push(sale);
        return { state: "ACCRUED", points: 0, reason: null };
      },
    } as unknown as PosLoyaltyService;
    return { unas, seen, loyalty, medusa };
  }

  it("goes to the UNAS with the sale's lines (variant and line gross), not to the webshop ledger", async () => {
    const { unas, seen, loyalty, medusa } = withUnas({
      state: "DRY_RUN",
      points: 3,
      reason: "WRITE_OFF",
      balanceBefore: 10,
      balanceAfter: 13,
    });
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
      unas,
    });
    const result = await service.createSale(
      baseInput({ customerId: "os-cus-1" }),
      "user-1",
    );
    assert.equal(medusa.length, 0);
    assert.equal(seen.length, 1);
    const sale = seen[0] as {
      customerId: string;
      lines: Array<{ variantId: string | null; lineGross: string }>;
    };
    assert.equal(sale.customerId, "os-cus-1");
    assert.deepEqual(
      sale.lines.map((line) => line.variantId),
      ["variant-1"],
    );
    assert.deepEqual(result.loyalty, {
      state: "DRY_RUN",
      points: 3,
      reason: "WRITE_OFF",
    });
  });

  it("passes the receipt's discount on with the lines", async () => {
    const { unas, seen } = withUnas({
      state: "DONE",
      points: 1,
      reason: null,
      balanceBefore: 0,
      balanceAfter: 1,
    });
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      unas,
    });
    await service.createSale(
      baseInput({ customerId: "os-cus-1", discountPercent: 10 }),
      "user-1",
    );
    assert.equal(
      String(
        (seen[0] as { orderDiscountPercent: unknown }).orderDiscountPercent,
      ),
      "10",
    );
  });

  it("maps DONE to ACCRUED, keeps the reason of SKIPPED and DIVERGED, and drops it for PENDING", async () => {
    for (const [answer, expected] of [
      [
        { state: "DONE", points: 3, reason: null },
        { state: "ACCRUED", points: 3, reason: null },
      ],
      [
        { state: "SKIPPED", points: 3, reason: "NO_UNAS_ACCOUNT" },
        { state: "SKIPPED", points: 3, reason: "NO_UNAS_ACCOUNT" },
      ],
      [
        { state: "DIVERGED", points: 3, reason: "READBACK_MISMATCH" },
        { state: "DIVERGED", points: 3, reason: "READBACK_MISMATCH" },
      ],
      [
        { state: "PENDING", points: 3, reason: null },
        { state: "PENDING", points: 3, reason: null },
      ],
    ] as const) {
      const { unas } = withUnas({
        ...answer,
        balanceBefore: null,
        balanceAfter: null,
      });
      const { service } = buildService({
        variants: new Map([["variant-1", variant()]]),
        unas,
      });
      const result = await service.createSale(
        baseInput({ customerId: "os-cus-1" }),
        "user-1",
      );
      assert.deepEqual(result.loyalty, expected);
    }
  });

  it("switched off, the webshop ledger path runs as before", async () => {
    const { unas, seen, loyalty, medusa } = withUnas(undefined, false);
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      loyalty,
      unas,
    });
    await service.createSale(baseInput({ customerId: "os-cus-1" }), "user-1");
    assert.equal(seen.length, 0);
    assert.equal(medusa.length, 1);
  });

  /** The webshop (Medusa) redemption, counting its calls: in UNAS mode it must not be asked. */
  function medusaRedemption() {
    const calls: string[] = [];
    const redemption = {
      reserve: async () => {
        calls.push("reserve");
        return { id: "red-medusa", points: 1000, valueHuf: 1000 };
      },
      release: async () => {
        calls.push("release");
      },
    } as unknown as PosLoyaltyRedemptionService;
    return { redemption, calls };
  }

  /** The UNAS redemption (e295215d), recording what it was asked. */
  function unasRedeem() {
    const calls: Array<[string, unknown]> = [];
    const unasRedemption = {
      reserve: async (request: unknown) => {
        calls.push(["reserve", request]);
        return { id: "red-unas", points: 1000, valueHuf: 1000 };
      },
      release: async (id: string) => {
        calls.push(["release", id]);
      },
    } as unknown as NonNullable<
      ConstructorParameters<typeof PosSaleService>[4]
    >;
    return { unasRedemption, calls };
  }

  it("in UNAS mode without the UNAS redemption, refuses before any sale is written and never asks the webshop ledger", async () => {
    const { unas } = withUnas(undefined);
    const medusa = medusaRedemption();
    let wrote = false;
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      redemption: medusa.redemption,
      unas,
      createSale: async () => {
        wrote = true;
        throw new Error("must not write");
      },
    });
    await assert.rejects(
      service.createSale(
        baseInput({
          customerId: "os-cus-1",
          loyaltyRedeem: { points: 1000, key: "kulcs-0001-aaaa" },
        }),
        "user-1",
      ),
      /nem érhető el/,
    );
    assert.equal(wrote, false);
    assert.deepEqual(medusa.calls, []);
  });

  it("in UNAS mode the redemption takes from the UNAS balance: the sale carries it, the paid share earns, the webshop ledger is not asked", async () => {
    const { unas, seen } = withUnas({
      state: "DRY_RUN",
      points: 0,
      reason: "WRITE_OFF",
    });
    const medusa = medusaRedemption();
    const redeem = unasRedeem();
    const { service, getCapturedCreateSaleParams } = buildService({
      variants: new Map([["variant-1", variant()]]),
      redemption: medusa.redemption,
      unas,
      unasRedemption: redeem.unasRedemption,
    });
    const input = baseInput({
      customerId: "os-cus-1",
      loyaltyRedeem: { points: 1000, key: "kulcs-0002-aaaa" },
    });
    await service.createSale(input, "user-1");
    assert.equal(redeem.calls.length, 1);
    assert.deepEqual(redeem.calls[0]![1], {
      customerId: "os-cus-1",
      key: "kulcs-0002-aaaa",
      points: 1000,
      payableGross: (redeem.calls[0]![1] as { payableGross: number })
        .payableGross,
    });
    assert.deepEqual(getCapturedCreateSaleParams()?.loyaltyRedeemed, {
      redemptionId: "red-unas",
      points: 1000,
      valueHuf: 1000,
    });
    assert.deepEqual(medusa.calls, []);
    const payable = (redeem.calls[0]![1] as { payableGross: number })
      .payableGross;
    assert.equal(
      String((seen[0] as { paidShare: unknown }).paidShare),
      PosSaleService.paidShare(payable, 1000).toString(),
    );
  });

  it("in UNAS mode a sale that is not written gives the UNAS debit back, not the webshop's", async () => {
    const { unas } = withUnas(undefined);
    const medusa = medusaRedemption();
    const redeem = unasRedeem();
    const { service } = buildService({
      variants: new Map([["variant-1", variant()]]),
      redemption: medusa.redemption,
      unas,
      unasRedemption: redeem.unasRedemption,
      createSale: async () => {
        throw new Error("the sale failed");
      },
    });
    await assert.rejects(
      service.createSale(
        baseInput({
          customerId: "os-cus-1",
          loyaltyRedeem: { points: 1000, key: "kulcs-0003-aaaa" },
        }),
        "user-1",
      ),
      /the sale failed/,
    );
    assert.deepEqual(
      redeem.calls.map(([what, arg]) =>
        what === "release" ? [what, arg] : [what],
      ),
      [["reserve"], ["release", "red-unas"]],
    );
    assert.deepEqual(medusa.calls, []);
  });

  it("the paid share: 1 without points, the money's share with them, 0 when points paid it all", () => {
    assert.equal(PosSaleService.paidShare("10000", 0).toString(), "1");
    assert.equal(PosSaleService.paidShare("40000", 10000).toString(), "0.75");
    assert.equal(PosSaleService.paidShare("30000", 30000).toString(), "0");
  });
});

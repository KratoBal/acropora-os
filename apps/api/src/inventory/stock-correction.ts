import { Prisma } from "@acropora/database";
import type { StockCorrectionResult } from "@acropora/types";

import { generateCode } from "../common/code-generator.util.js";
import {
  lockVariantWarehouse,
  postInventoryMovement,
  type InventoryMovementDatabase,
} from "../common/inventory-movement-writer.js";
import {
  isStockCountNewShopOnly,
  STOCK_CORRECTION_REFERENCE_TYPE,
} from "./stock-count-new-shop-only.js";

/**
 * ONE VARIANT'S STOCK SET BY HAND, WITH THE CURRENT VALUE AS THE GUARD (acrobot 77877, 2026-12-22).
 *
 * Why not a leltár: applying a count needs EVERY line filled, and each filled line is measured against the stock at the moment of
 * applying, so a line filled with the count's expected value takes back a sale made in between. A one-product change (the
 * triton_Ca100 recount from ml to 100 ml pieces) would need a whole-warehouse count in a still window.
 *
 * This does one variant: the caller says what it believes the stock is NOW (`expectedOnHand`) and what it should be (`onHand`).
 * Under the same advisory lock every stock writer takes, the current value is read; if it moved since the caller looked, nothing is
 * written (STOCK_CHANGED, with the current value). Otherwise one ADJUSTMENT movement through the shared writer carries the
 * difference, the reason as its note. A retried request is safe: after it went through, the stock no longer equals its
 * `expectedOnHand` (or equals the target: nothing to do).
 *
 * AN ACROPORA-OWNED PRODUCT (taken over from UNAS included), AND, once the stock counts go to the new shop only
 * (stock-count-new-shop-only.ts), AN UNAS-OWNED ONE TOO: a mistake of the count has to be put right one by one until the takeover. The old
 * shop does not get it, as it did not get the count. Before that instant an UNAS-owned product is refused: the change would stay out of the
 * old shop, which still sells from its own number. Not a package (its stock is its parts'), not a product without stock tracking, not an
 * inactive variant.
 *
 * ONLY THE WAREHOUSE-LEVEL ROW (barracuda on #3636): the guard and the movement read and write the row with no location and no lot,
 * like every shared writer. A variant that also has a located or lot row in the warehouse is refused (LOCATED_STOCK): its total
 * would be wrong. Setting the stock under the reserved quantity is allowed (a count does the same) and said in the answer
 * (`belowReserved`): the free stock goes negative.
 */

/** A located or lot row beside the warehouse-level one: the screen and the write say the same. */
export const LOCATED_STOCK_DETAIL =
  "A változat készlete helyhez vagy tételhez kötött sorban is áll: így a teljes készlet nem állítható egy összeggel.";

export type StockCorrectionCode =
  | "NOT_ACROPORA"
  | "NOT_TRACKED"
  | "PACKAGE"
  | "NOT_STOCKED"
  | "INACTIVE_VARIANT"
  | "LOCATED_STOCK"
  | "NO_BASELINE"
  | "STOCK_CHANGED";

export class StockCorrectionConflict extends Error {
  constructor(
    readonly code: StockCorrectionCode,
    readonly detail: string,
    readonly currentOnHand: string | null = null,
  ) {
    super(detail);
  }
}

export class StockCorrectionVariantNotFound extends Error {}

export interface StockCorrectionFacts {
  catalogAuthority: string | null;
  stockTracked: boolean;
  type: string;
  isPackageProduct: boolean;
  variantActive: boolean;
  /** the stock counts go to the new shop only by now (`isStockCountNewShopOnly`) */
  newShopOnly: boolean;
}

/** May this variant's stock be set by hand? `null`: yes; otherwise the reason, in the owner's words. */
export function stockCorrectionVerdict(
  facts: StockCorrectionFacts,
): { code: StockCorrectionCode; detail: string } | null {
  if (
    facts.catalogAuthority !== "ACROPORA" &&
    !(facts.catalogAuthority === "UNAS" && facts.newShopOnly)
  )
    return {
      code: "NOT_ACROPORA",
      detail:
        "A termék készletét a UNAS adja: itt kézzel nem állítható, a következő tükrözés felülírná.",
    };
  if (facts.type === "SERVICE")
    return {
      code: "NOT_STOCKED",
      detail: "Szolgáltatásnak nincs készlete.",
    };
  if (!facts.stockTracked)
    return {
      code: "NOT_TRACKED",
      detail: "A termék nem készletkezelt.",
    };
  if (facts.isPackageProduct)
    return {
      code: "PACKAGE",
      detail: "Csomagtermék: a készletét a részei adják.",
    };
  if (!facts.variantActive)
    return {
      code: "INACTIVE_VARIANT",
      detail: "A változat inaktív.",
    };
  return null;
}

/**
 * A UNAS-OWNED VARIANT WITHOUT A WAREHOUSE-LEVEL ROW HAS NO KNOWN STOCK HERE (barracuda on #3846): the correction would start from an
 * invented 0 and leave a row behind, and the next sale would send the old shop a number short by that whole correction. The stock count
 * sets the start at the shop's own number first; this does not. An Acropora-owned product goes nowhere: its missing row is a true 0.
 */
export function missingBaselineVerdict(
  catalogAuthority: string | null,
  hasStockRow: boolean,
): { code: StockCorrectionCode; detail: string } | null {
  return catalogAuthority === "ACROPORA" || hasStockRow
    ? null
    : {
        code: "NO_BASELINE",
        detail:
          "Ennek a terméknek még nincs készlete az OS-ben, csak a régi boltban, ezért itt nem állítható. Leltárban kap készletet.",
      };
}

export type StockCorrectionDatabase = InventoryMovementDatabase & {
  productVariant: { findUnique(args: unknown): Promise<unknown> };
  stockItem: InventoryMovementDatabase["stockItem"] & {
    count(args: unknown): Promise<number>;
  };
  stockMovement: InventoryMovementDatabase["stockMovement"] & {
    count(args: unknown): Promise<number>;
  };
};

export interface StockCorrectionInput {
  variantId: string;
  expectedOnHand: Prisma.Decimal;
  onHand: Prisma.Decimal;
  reason: string;
  actorUserId: string;
  warehouseId: string;
  now?: Date;
}

export type { StockCorrectionResult };

interface VariantRow {
  id: string;
  sku: string;
  unit: string;
  isActive: boolean;
  product: {
    type: string;
    catalogAuthority: string | null;
    stockTracked: boolean;
    unasSnapshot: { isPackageProduct: boolean } | null;
  };
}

/** The correction, in the caller's transaction. Throws `StockCorrectionConflict` or `StockCorrectionVariantNotFound`; writes nothing then. */
export async function postStockCorrection(
  tx: StockCorrectionDatabase,
  input: StockCorrectionInput,
): Promise<StockCorrectionResult> {
  const variant = (await tx.productVariant.findUnique({
    where: { id: input.variantId },
    select: {
      id: true,
      sku: true,
      unit: true,
      isActive: true,
      product: {
        select: {
          type: true,
          catalogAuthority: true,
          stockTracked: true,
          unasSnapshot: { select: { isPackageProduct: true } },
        },
      },
    },
  })) as VariantRow | null;
  if (!variant) throw new StockCorrectionVariantNotFound();
  const now = input.now ?? new Date();
  const refused = stockCorrectionVerdict({
    catalogAuthority: variant.product.catalogAuthority,
    stockTracked: variant.product.stockTracked,
    type: variant.product.type,
    isPackageProduct: variant.product.unasSnapshot?.isPackageProduct ?? false,
    variantActive: variant.isActive,
    newShopOnly: isStockCountNewShopOnly(now),
  });
  if (refused) throw new StockCorrectionConflict(refused.code, refused.detail);

  // the same lock every stock writer takes: from here to the commit nobody else moves this variant's stock
  await lockVariantWarehouse(tx, variant.id, input.warehouseId);
  const item = await tx.stockItem.findFirst({
    where: {
      variantId: variant.id,
      warehouseId: input.warehouseId,
      locationId: null,
      lotId: null,
    },
    select: { id: true, onHand: true, reserved: true },
  });
  const located = await tx.stockItem.count({
    where: {
      variantId: variant.id,
      warehouseId: input.warehouseId,
      OR: [{ locationId: { not: null } }, { lotId: { not: null } }],
    },
  });
  if (located > 0)
    throw new StockCorrectionConflict("LOCATED_STOCK", LOCATED_STOCK_DETAIL);
  const unknown = missingBaselineVerdict(
    variant.product.catalogAuthority,
    item !== null,
  );
  if (unknown) throw new StockCorrectionConflict(unknown.code, unknown.detail);
  const current = new Prisma.Decimal(item?.onHand ?? 0);
  if (!current.equals(input.expectedOnHand))
    throw new StockCorrectionConflict(
      "STOCK_CHANGED",
      `A készlet közben változott: most ${current.toString()}, nem ${input.expectedOnHand.toString()}. Nézd meg újra, és a mostani értékkel küldd.`,
      current.toString(),
    );
  const reserved = new Prisma.Decimal(item?.reserved ?? 0);
  const result = {
    variantId: variant.id,
    sku: variant.sku,
    previousOnHand: current.toString(),
    onHand: input.onHand.toString(),
    reserved: reserved.toString(),
    belowReserved: input.onHand.lessThan(reserved),
  };
  if (current.equals(input.onHand)) return { ...result, movementNumber: null };

  // under the lock a stable sequence: how many corrections this variant already has
  const sequence =
    (await tx.stockMovement.count({
      where: {
        referenceType: STOCK_CORRECTION_REFERENCE_TYPE,
        referenceId: variant.id,
      },
    })) + 1;
  const movementNumber = generateCode("KORR");
  await postInventoryMovement(tx, {
    idempotencyKey: `STOCK_CORRECTION:${variant.id}:${sequence}`,
    movementNumber,
    type: "ADJUSTMENT",
    warehouseId: input.warehouseId,
    referenceType: STOCK_CORRECTION_REFERENCE_TYPE,
    referenceId: variant.id,
    performedById: input.actorUserId,
    occurredAt: now,
    note: input.reason,
    // nothing goes to UNAS (see above), so no outbox row carries this; the nearest existing process is the count
    sourceProcess: "INVENTORY_COUNT",
    lines: [
      {
        variantId: variant.id,
        sku: variant.sku,
        unit: variant.unit,
        quantityDelta: input.onHand.minus(current),
        syncToUnas: false,
      },
    ],
  });
  return { ...result, movementNumber };
}

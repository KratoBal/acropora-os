import { Prisma } from "@acropora/database";
import type { BillingLineStockOutcome } from "@acropora/types";

import {
  resolvePackageStock,
  type PackageComponentFacts,
} from "../common/package-stock.js";
import { isUnasMasteredVariant } from "../products/catalog-authority.js";

/**
 * A KIÁLLÍTOTT SZÁMLA KÉSZLETHATÁSA (Balázs kérése, 2026-09-30 18:09 UTC,
 * acrobot döntései 25245 és 25249): a számlán kiszámlázott készletezett termék
 * készlete csökken az OS-ben, és a központi írón (`postInventoryMovement`) át
 * a UNAS-ban is. A Medusa ugyanazt kapja, mint a bevételezés: ma semmit
 * magától (a vetítés parancssori).
 *
 * TISZTA TERV: sorokra bontja, mi mozog és mi nem, és MIÉRT NEM. Az ok
 * soronként tárolódik (`InvoiceLine.stockOutcome`), és a részleteken látszik,
 * mert utólag a termék megváltozhat (új változatot kaphat), és akkor a mai
 * döntés már nem számolható vissza.
 */

/** Csak a számla és a végszámla mozgat: a díjbekérő és az előleg nem ad ki
 *  árut, a szállítólevél után pedig a számla jönne, és kétszer vonnánk le. A
 *  végszámla az előleges lánc egyetlen árut kiadó bizonylata (acrobot 28782,
 *  2026-10-12): ugyanazzal a forrás-szabállyal von le, mint a számla. */
export const STOCK_MOVING_TYPES: ReadonlySet<string> = new Set([
  "INVOICE",
  "FINAL_INVOICE",
]);

/** Ezekből a forrásokból a készlet MÁR mozgott (UNAS rendelés-import, POS
 *  eladás); mérve 2026-09-30: a munkalap és a projekt nem von le. */
export const SOURCES_THAT_ALREADY_MOVED: ReadonlySet<string> = new Set([
  "SALES_ORDER",
  "POS_TRANSACTION",
]);

export interface StockVariant {
  id: string;
  sku: string;
  unit: string;
}

export interface StockProduct {
  id: string;
  type: string;
  /** `Product.stockTracked`: a hamis (vízmérés, ozmózisvíz) terméken az eladás nem mozgat készletet; hiányzó = készletkezelt */
  stockTracked?: boolean;
  catalogAuthority: "UNAS" | "ACROPORA" | null;
  variants: StockVariant[];
  isPackageProduct: boolean;
  packageComponents: Prisma.JsonValue | null;
}

export interface StockComponentVariant
  extends StockVariant, PackageComponentFacts {
  catalogAuthority: "UNAS" | "ACROPORA" | null;
}

export interface StockPlanLine {
  id: string;
  kind: string;
  productId: string | null;
  /** A sor változata (kártya 705768fc); több változatú terméknél ez dönt. */
  variantId: string | null;
  quantity: Prisma.Decimal;
}

export interface PlannedMovementLine {
  variantId: string;
  sku: string;
  unit: string;
  quantityDelta: Prisma.Decimal;
  syncToUnas: boolean;
}

export interface StockPlan {
  /** Soronként az eredmény; a mozgó soroké `MOVED`. */
  outcomes: Map<string, BillingLineStockOutcome>;
  /** Változatonként összevonva, negatív előjellel. */
  movement: PlannedMovementLine[];
  /**
   * The lines of a package whose parts are all without stock (their outcome is `NOT_STOCKED`): the package resolved, there is
   * simply nothing to move. Not the same as a line that could not be booked, so the webshop side says nothing about it and
   * releases its reservation like a moved one.
   */
  nothingToMove: Set<string>;
}

export function planInvoiceStock(input: {
  documentType: string;
  sourceType: string | null;
  lines: readonly StockPlanLine[];
  products: ReadonlyMap<string, StockProduct>;
  componentsBySku: ReadonlyMap<string, StockComponentVariant>;
}): StockPlan {
  const outcomes = new Map<string, BillingLineStockOutcome>();
  const byVariant = new Map<string, PlannedMovementLine>();
  const nothingToMove = new Set<string>();
  const add = (variant: StockVariant, delta: Prisma.Decimal, sync: boolean) => {
    const existing = byVariant.get(variant.id);
    if (existing) existing.quantityDelta = existing.quantityDelta.plus(delta);
    else
      byVariant.set(variant.id, {
        variantId: variant.id,
        sku: variant.sku,
        unit: variant.unit,
        quantityDelta: delta,
        syncToUnas: sync,
      });
  };

  for (const line of input.lines) {
    if (line.kind !== "ITEM" || !line.productId) {
      outcomes.set(line.id, "NOT_STOCKED");
      continue;
    }
    if (!STOCK_MOVING_TYPES.has(input.documentType)) {
      outcomes.set(line.id, "NOT_A_STOCK_DOCUMENT");
      continue;
    }
    if (input.sourceType && SOURCES_THAT_ALREADY_MOVED.has(input.sourceType)) {
      outcomes.set(line.id, "MOVED_BY_SOURCE");
      continue;
    }
    const product = input.products.get(line.productId);
    if (
      !product ||
      product.type === "SERVICE" ||
      product.stockTracked === false
    ) {
      outcomes.set(line.id, "NOT_STOCKED");
      continue;
    }
    if (product.variants.length === 0) {
      outcomes.set(line.id, "NO_VARIANT");
      continue;
    }
    // A SOR VÁLTOZATA DÖNT (kártya 705768fc, Balázs 2026-09-30-i kérése): ha
    // a sor megnevez egyet, és az a termék aktív változata, az mozog. Ha nem
    // nevez meg, és egynél több van, nem találgatunk (acrobot (c)); egy idegen
    // vagy inaktív változat sem mozog, ugyanazzal az okkal.
    const variant = line.variantId
      ? product.variants.find((v) => v.id === line.variantId)
      : product.variants.length === 1
        ? product.variants[0]
        : undefined;
    if (!variant) {
      outcomes.set(line.id, "VARIANT_NOT_CHOSEN");
      continue;
    }
    const sold = line.quantity.negated();

    if (product.isPackageProduct) {
      // A POS-szal azonosan (`package-stock.ts`): a csomag az összetevőit mozgatja, és ha
      // bármelyik nem oldható fel biztonságosan, egyiket sem.
      const stock = resolvePackageStock(
        product.packageComponents,
        input.componentsBySku,
      );
      if (stock.kind === "unresolved") {
        outcomes.set(line.id, "PACKAGE_UNRESOLVED");
        continue;
      }
      for (const part of stock.parts)
        add(part.variant, sold.times(part.quantityPerSale), part.syncToUnas);
      outcomes.set(line.id, stock.parts.length ? "MOVED" : "NOT_STOCKED");
      if (!stock.parts.length) nothingToMove.add(line.id);
      continue;
    }

    add(
      variant,
      sold,
      isUnasMasteredVariant({
        product: { catalogAuthority: product.catalogAuthority },
      }),
    );
    outcomes.set(line.id, "MOVED");
  }

  return {
    outcomes,
    nothingToMove,
    movement: [...byVariant.values()].filter(
      (line) => !line.quantityDelta.isZero(),
    ),
  };
}

/** Egy számla egy mozgás: az újrapróbált kiállítás nem von le kétszer. */
export const invoiceStockIdempotencyKey = (invoiceId: string) =>
  `BILLING_INVOICE:${invoiceId}`;

/** A sztornó visszavételének kulcsa: egy számla eladása egyszer jön vissza. */
export const invoiceStornoStockIdempotencyKey = (invoiceId: string) =>
  `BILLING_INVOICE_STORNO:${invoiceId}`;

import { Prisma, type prisma } from "@acropora/database";

import { startOfBudapestDay } from "../dashboard/budapest-day.js";
import { planInvoiceStock } from "./billing-document-stock.js";
import { stockPlanContext } from "./billing-document-stock.repository.js";

/**
 * A WEBSHOP-ELADÁS LEVONÁSA A KÉSZLETBŐL (task t-20261223-webshop-keszlet-levonas, kártya 24a40d20).
 *
 * Kikapcsolva (alapállapot) a webshop-számla sorain NINCS termék, tehát nem mozgat készletet. Bekapcsolva a tételek
 * cikkszám szerint termékhez kötődnek. A kapcsoló a sorra kerülő terméket is fogja: enélkül a számla levonna, a bolt
 * foglalása pedig megmaradna, és a darab kétszer esne ki (barracuda 8865, 5. kötés).
 */
export const webshopStockSettleEnabled = (
  env: NodeJS.ProcessEnv = process.env,
): boolean => env.WEBSHOP_STOCK_SETTLE === "on";

/**
 * From when the settlement counts: the sweep books and asks the shop only for invoices of this moment or later, and the
 * order page warns about issued invoices only from then (barracuda: an older order's stock was settled by hand, a
 * warning there invites a second deduction). Unset or unreadable: the sweep does not run, and no issued warning shows.
 */
export const webshopStockSettleSince = (
  env: NodeJS.ProcessEnv = process.env,
): Date | null => {
  if (!webshopStockSettleEnabled(env)) return null;
  const value = env.WEBSHOP_STOCK_SETTLE_SINCE?.trim();
  if (!value) return null;
  const since = new Date(value);
  return Number.isNaN(since.getTime()) ? null : since;
};

/**
 * The first instant of the start's Budapest day. `issueDate` is not one shape: today's issue writes the instant of the
 * issue, an earlier day's writes its UTC midnight, and the day's Budapest midnight is at or before all of them.
 */
export const webshopStockSinceDay = (since: Date): Date =>
  startOfBudapestDay(since);

export interface WebshopStockProduct {
  productId: string;
  variantId: string;
}

/** The OS product of each webshop SKU: an active variant only (SKUs are unique). */
export async function webshopStockProducts(
  database: typeof prisma,
  skus: readonly string[],
): Promise<Map<string, WebshopStockProduct>> {
  const unique = [...new Set(skus.filter(Boolean))];
  if (!unique.length) return new Map();
  const variants = await database.productVariant.findMany({
    where: { sku: { in: unique }, isActive: true },
    select: { id: true, sku: true, productId: true },
  });
  return new Map(
    variants.map((variant) => [
      variant.sku,
      { productId: variant.productId, variantId: variant.id },
    ]),
  );
}

export interface WebshopStockLine {
  /** The line's name as the warning shows it. */
  title: string;
  sku: string | null;
  quantity: number;
}

/**
 * MELYIK TÉTELT NEM VONJA LE A SZÁMLA, ÉS MIÉRT: ugyanaz a tiszta terv (`planInvoiceStock`), amivel a kiállítás könyvel,
 * tehát a figyelmeztetés nem térhet el attól, ami történni fog. A nem készletkezelt termék (vízmérés, szolgáltatás)
 * nem figyelmeztet: annál ez a helyes.
 */
export async function webshopStockWarnings(
  database: typeof prisma,
  lines: readonly WebshopStockLine[],
): Promise<string[]> {
  if (!lines.length) return [];
  const found = await webshopStockProducts(
    database,
    lines.flatMap((line) => line.sku ?? []),
  );
  const context = await stockPlanContext(
    database,
    [...found.values()].map((product) => product.productId),
  );
  const planned = planInvoiceStock({
    documentType: "INVOICE",
    sourceType: "WEBSHOP_ORDER",
    products: context.products,
    componentsBySku: context.componentsBySku,
    lines: lines.map((line, index) => {
      const product = line.sku ? found.get(line.sku) : undefined;
      return {
        id: String(index),
        kind: "ITEM",
        productId: product?.productId ?? null,
        variantId: product?.variantId ?? null,
        quantity: new Prisma.Decimal(line.quantity),
      };
    }),
  });
  return lines.flatMap((line, index) => {
    const product = line.sku ? found.get(line.sku) : undefined;
    const outcome = planned.outcomes.get(String(index));
    // nothing to move is not "we do not deduct this item": a package whose parts are all without stock is complete as it is
    if (outcome === "MOVED" || planned.nothingToMove.has(String(index)))
      return [];
    if (!product)
      return [
        `„${line.title}”: ezt a tételt az OS készletéből nem vonjuk le, nincs ilyen cikkszámú aktív termék az OS-ben.`,
      ];
    const known = context.products.get(product.productId);
    if (known?.stockTracked === false || known?.type === "SERVICE") return [];
    return [
      `„${line.title}”: ezt a tételt az OS készletéből nem vonjuk le${
        outcome === "PACKAGE_UNRESOLVED"
          ? ", a csomag összetevői nem oldhatók fel"
          : ""
      }.`,
    ];
  });
}

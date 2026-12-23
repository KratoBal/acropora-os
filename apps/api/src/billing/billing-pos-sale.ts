import { posSalePaidLineGross, type BillingPosSale } from "@acropora/types";
import { Prisma } from "@acropora/database";

import { budapestDayKey } from "../dashboard/budapest-day.js";

/** The recorded till sale as the invoice needs it (`BillingDocumentsRepository.posSale`). */
export interface PosSaleRow {
  id: string;
  orderNumber: string;
  channel: string;
  status: string;
  customerId: string | null;
  paymentMethod: BillingPosSale["paymentMethod"];
  discountPercent: Prisma.Decimal | null;
  totalGross: Prisma.Decimal;
  loyaltyRedeemedHuf: Prisma.Decimal | null;
  createdAt: Date;
  completedAt: Date | null;
  lines: {
    variantId: string | null;
    sku: string;
    description: string;
    quantity: Prisma.Decimal;
    unit: string;
    taxRate: Prisma.Decimal;
    lineGross: Prisma.Decimal;
    variant: { productId: string } | null;
  }[];
}

/** An issued or issuing invoice of the sale; `cancelled`: its OS storno is out, or it was cancelled on the Számlázz.hu site. */
export interface PosSaleInvoiceFact {
  id: string;
  number: string | null;
  cancelled: boolean;
}

/** The draft as the rule reads it: the lines before saving and the stored lines both fit. */
export interface PosSaleDraftFacts {
  documentType: string;
  lines: readonly {
    kind: string;
    productId: string | null;
    variantId: string | null;
    description: string;
    quantity: { toString(): string };
  }[];
}

/**
 * CAN AN INVOICE BE MADE FROM THIS SALE AT ALL (card 159ffef1). The `POS_TRANSACTION` source switches the invoice's stock movement
 * off, so the server does not take the client's word for it: the sale must exist, be a completed till sale, and have no live invoice.
 * A sale partly paid with loyalty points waits for its own invoicing rule: the invoice would ask for money that was not paid.
 */
export function posSaleRefusal(
  sale: PosSaleRow | null,
  invoices: readonly PosSaleInvoiceFact[],
): string | null {
  if (!sale || sale.channel !== "POS")
    return "A pénztári eladás nem található, ezért a számla nem köthető hozzá.";
  if (sale.status !== "COMPLETED")
    return `A(z) ${sale.orderNumber} eladás nincs lezárva, ezért számla nem készíthető belőle.`;
  const live = invoices.find((invoice) => !invoice.cancelled);
  if (live)
    return `A(z) ${sale.orderNumber} eladásról már van számla (${live.number ?? "kiállítás alatt"}). Egy eladásról egy számla készül; ha hibás, előbb sztornózd.`;
  if (sale.loyaltyRedeemedHuf?.gt(0))
    return `A(z) ${sale.orderNumber} eladás egy részét hűségponttal fizették. Ilyen eladásból itt még nem készíthető számla.`;
  return null;
}

/**
 * THE INVOICE HOLDS NO MORE GOODS THAN THE SALE (card 159ffef1): the source switches the movement off for EVERY line, so a product
 * added in the editor would leave the shop without ever leaving the stock. Fewer goods, a changed text or price and a line without a
 * product are the person's decision. Only an invoice: the goods are handed over and paid, there is nothing to ask an advance for.
 */
export function posSaleDraftProblem(
  sale: PosSaleRow,
  draft: PosSaleDraftFacts,
): string | null {
  if (draft.documentType !== "INVOICE")
    return `A(z) ${sale.orderNumber} pénztári eladásból csak számla készíthető.`;
  const add = (
    map: Map<string, Prisma.Decimal>,
    key: string,
    amount: { toString(): string },
  ) =>
    map.set(
      key,
      (map.get(key) ?? new Prisma.Decimal(0)).plus(amount.toString()),
    );
  const soldByProduct = new Map<string, Prisma.Decimal>();
  const soldByVariant = new Map<string, Prisma.Decimal>();
  for (const line of sale.lines) {
    if (line.variantId) add(soldByVariant, line.variantId, line.quantity);
    if (line.variant) add(soldByProduct, line.variant.productId, line.quantity);
  }
  const byProduct = new Map<string, Prisma.Decimal>();
  const byVariant = new Map<string, Prisma.Decimal>();
  for (const line of draft.lines) {
    if (line.kind !== "ITEM" || !line.productId) continue;
    add(byProduct, line.productId, line.quantity);
    if (line.variantId) add(byVariant, line.variantId, line.quantity);
    const over =
      byProduct
        .get(line.productId)!
        .gt(soldByProduct.get(line.productId) ?? 0) ||
      (Boolean(line.variantId) &&
        byVariant
          .get(line.variantId!)!
          .gt(soldByVariant.get(line.variantId!) ?? 0));
    if (over)
      return `A(z) „${line.description}” tételből több van a számlán, mint amennyit a(z) ${sale.orderNumber} eladáson eladtak. Ez a számla nem von le készletet, mert az eladás már levonta: a többit külön számlázd.`;
  }
  return null;
}

/** What the new invoice form starts from (`GET /billing/documents/pos-sale/:saleId`). */
export function billingPosSaleOf(
  sale: PosSaleRow,
  invoices: readonly PosSaleInvoiceFact[],
  draft: { id: string } | null,
): BillingPosSale {
  const paid = posSalePaidLineGross(
    sale.lines.map((line) => ({ lineGross: line.lineGross.toString() })),
    sale.discountPercent?.toString() ?? null,
    sale.totalGross.toString(),
  );
  const live = invoices.find((invoice) => !invoice.cancelled);
  return {
    saleId: sale.id,
    orderNumber: sale.orderNumber,
    customerId: sale.customerId,
    soldOn: budapestDayKey(sale.completedAt ?? sale.createdAt),
    paymentMethod: sale.paymentMethod,
    lines: sale.lines.map((line, index) => ({
      productId: line.variant?.productId ?? null,
      variantId: line.variant ? line.variantId : null,
      sku: line.sku,
      description: line.description,
      quantity: line.quantity.toString(),
      unit: line.unit,
      vatRatePercent: line.taxRate.toString(),
      lineGross: paid[index]!,
    })),
    invoice: live ? { id: live.id, number: live.number } : null,
    draft: live ? null : draft,
    refusal: posSaleRefusal(sale, invoices),
  };
}

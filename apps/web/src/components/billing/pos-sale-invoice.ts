import type { BillingPosSale, PosPaymentMethod } from "@acropora/types";

import {
  emptyLine,
  withLineGross,
  type EditorState,
} from "./billing-editor-state";

/**
 * THE INVOICE OF A RECORDED TILL SALE (card 159ffef1). Unlike the till's own "Számlázás" button (`pos-invoice-handoff.ts`: no sale is
 * recorded, the invoice moves the stock), here the sale already moved it. Only the sale's id travels in the address: the lines, the
 * paid price and whether an invoice can still be made come from the server, so a reload or a copied link starts from the same data.
 */
export const POS_SALE_INVOICE_PARAM = "eladas";

export const posSaleInvoicePath = (saleId: string) =>
  `/penzugy/szamlazas/uj?${POS_SALE_INVOICE_PARAM}=${encodeURIComponent(saleId)}`;

/** The till's payment as the invoice prints it; `CASH` and `CASH_DESK` are both cash in the drawer. */
const PAYMENT_METHOD: Record<PosPaymentMethod, string> = {
  CASH: "Készpénz",
  CASH_DESK: "Készpénz",
  CARD: "Bankkártya",
  TRANSFER: "Átutalás",
};

/** The new invoice's state from the sale. Paid at the counter: due today; a transfer keeps the form's own due date. */
export function withPosSale(
  state: EditorState,
  sale: BillingPosSale,
  today: string,
): EditorState {
  const paidAtCounter =
    sale.paymentMethod !== null && sale.paymentMethod !== "TRANSFER";
  return {
    ...state,
    documentType: "INVOICE",
    sourceType: "POS_TRANSACTION",
    sourceId: sale.saleId,
    reference: sale.orderNumber,
    fulfillmentDate: sale.soldOn,
    ...(paidAtCounter ? { dueDate: today, dueDateTouched: true } : {}),
    paymentMethod: sale.paymentMethod
      ? PAYMENT_METHOD[sale.paymentMethod]
      : state.paymentMethod,
    // the till sells in forints
    currency: "HUF",
    lines: [
      ...sale.lines.map((line) =>
        withLineGross(
          emptyLine({
            productId: line.productId,
            variantId: line.variantId,
            productLabel: line.productId ? `${line.sku} · termék` : null,
            description: line.description,
            quantity: line.quantity,
            unit: line.unit,
            vatRatePercent: line.vatRatePercent,
          }),
          line.lineGross,
          "HUF",
        ),
      ),
      // the points it was paid with, as the server divided them over the VAT rates (card 3b24c63d)
      ...sale.loyaltyLines.map((line) => emptyLine({ ...line, quantity: "1" })),
    ],
  };
}

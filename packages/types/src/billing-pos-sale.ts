import { szamlazzDocumentTotals } from "./billing-szamlazz-amounts.js";
import type { PosPaymentMethod } from "./pos.js";

/**
 * THE INVOICE OF A RECORDED TILL SALE (card 159ffef1). The sale already took the goods off the stock; an invoice typed by hand
 * afterwards had the source `MANUAL` and took them again. The invoice made from the sale has the source `POS_TRANSACTION`, which the
 * stock rule already treats as moved, and carries the price the customer paid.
 */
export interface BillingPosSaleLine {
  /** `null`: the till's hand-typed line, no product behind it. */
  productId: string | null;
  variantId: string | null;
  sku: string;
  description: string;
  quantity: string;
  unit: string;
  vatRatePercent: string;
  /** What was paid for the whole line, with the line's and the receipt's discount, in whole forints. */
  lineGross: string;
}

/**
 * The points the sale was paid with, as the invoice's negative lines, ready to print (card 3b24c63d): the server divides them over
 * the VAT rates, by the rule of the webshop order's invoice.
 */
export interface BillingPosSaleLoyaltyLine {
  description: string;
  unit: string;
  /** Negative; the quantity is one. */
  unitNet: string;
  vatRatePercent: string;
}

/** `GET /billing/documents/pos-sale/:saleId`: what the new invoice form starts from, and whether an invoice can be made at all. */
export interface BillingPosSale {
  saleId: string;
  orderNumber: string;
  customerId: string | null;
  /** The calendar day of the sale in Budapest: the invoice's fulfilment date. */
  soldOn: string;
  paymentMethod: PosPaymentMethod | null;
  lines: BillingPosSaleLine[];
  /** What the points still pay for of the kept goods; empty: no points. */
  loyaltyLines: BillingPosSaleLoyaltyLine[];
  /**
   * The sale's live invoice (issued, or being issued); a cancelled one is not live. `holdsReturned`: goods of it came back at the till
   * since, so it has to be cancelled and made again (card 0beddccf).
   */
  invoice: {
    id: string;
    number: string | null;
    holdsReturned: boolean;
  } | null;
  /** The newest unfinished draft of this sale, to be continued instead of a second one. */
  draft: { id: string } | null;
  /** Why no invoice can be made from the sale; `null`: it can. */
  refusal: string | null;
}

const wholeForint = (amount: string): number =>
  Number(
    szamlazzDocumentTotals(
      [{ netAmount: "0", vatAmount: "0", grossAmount: amount }],
      "HUF",
    ).grossAmount,
  );

/**
 * THE PAID GROSS OF EACH LINE, IN WHOLE FORINTS, SUMMING TO WHAT THE CUSTOMER PAID. Számlázz.hu rounds a forint invoice line by
 * line, so rounding each line alone can end a forint or two off the receipt (two lines of 1000.50 are 2001 on the receipt and 2002
 * line by line). The difference goes on the largest line, where it is the smallest change.
 */
export function posSalePaidLineGross(
  lines: readonly { lineGross: string }[],
  orderDiscountPercent: string | null,
  totalGross: string,
): string[] {
  const factor = 1 - Number(orderDiscountPercent ?? 0) / 100;
  const rounded = lines.map((line) =>
    wholeForint((Number(line.lineGross) * factor).toFixed(6)),
  );
  const difference =
    wholeForint(Number(totalGross).toFixed(6)) -
    rounded.reduce((sum, gross) => sum + gross, 0);
  if (difference !== 0 && rounded.length > 0) {
    const largest = rounded.indexOf(Math.max(...rounded));
    rounded[largest] = rounded[largest]! + difference;
  }
  return rounded.map(String);
}

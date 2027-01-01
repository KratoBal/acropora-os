import {
  szamlazzUnitNetFromGross,
  type BillingDocumentLineInput,
} from "@acropora/types";

import type { LoyaltyInvoiceShape } from "../orders/webshop-orders/webshop-order-credits.rules.js";

/**
 * THE POINTS A CUSTOMER PAID WITH, AS INVOICE LINES: one rule for the webshop order and the till sale (card 3b24c63d), so the two
 * invoices of the same points cannot differ. The shape is the same switch for both (`loyaltyInvoiceShapeOf`).
 */
export type LoyaltyInvoiceLine = BillingDocumentLineInput;

const line = (
  description: string,
  unitNet: string,
  rate: number,
): LoyaltyInvoiceLine => ({
  productId: null,
  description,
  quantity: "1",
  // a credit line counts once: "db", said here, since the issue no longer fills an empty unit (L5, c37ea343)
  unit: "db",
  unitNet: `-${unitNet}`,
  vatRatePercent: String(rate),
  discountPercent: null,
  comment: null,
});

/** A kedvezmény-sor neve: „Hűségpont kedvezmény” (a régi bolt „kedvezmény”-t írt); több ÁFA-kulcsnál a kulcs is áll rajta. */
const discountDescription = (
  points: number | null,
  rate: number,
  rateCount: number,
) =>
  `Hűségpont kedvezmény (${[points ? `${points} pont` : null, rateCount > 1 ? `${rate}% ÁFA` : null].filter(Boolean).join(", ")})`.replace(
    / \(\)$/,
    "",
  );

/**
 * The lines and what they take off together (`gross`, a positive amount as the invoice will count it). `null`: there is nothing to
 * divide a discount over.
 */
export function loyaltyInvoiceLines(input: {
  shape: LoyaltyInvoiceShape;
  points: number | null;
  amount: number;
  /** The item lines' gross, with their VAT rate. */
  parts: readonly { rate: number; gross: number }[];
  currency: string;
}): { lines: LoyaltyInvoiceLine[]; gross: number } | null {
  const { points, amount, currency } = input;
  if (input.shape === "payment")
    return {
      lines: [
        line(
          points
            ? `Hűségpontból kifizetve (${points} pont)`
            : "Hűségpontból kifizetve",
          String(amount),
          0,
        ),
      ],
      gross: amount,
    };
  // ÁRENGEDMÉNY: kulcsonként, a tételek bruttójának arányában; az utolsó kulcs viszi a kerekítési maradékot
  const byRate = new Map<number, number>();
  for (const part of input.parts)
    byRate.set(part.rate, (byRate.get(part.rate) ?? 0) + part.gross);
  const rates = [...byRate.keys()]
    .filter((rate) => byRate.get(rate)! > 0)
    .sort((a, b) => a - b);
  const base = rates.reduce((sum, rate) => sum + byRate.get(rate)!, 0);
  if (!(base > 0)) return null;
  // a forint invoice is rounded line by line: two halves of a forint would take one more or one less off than the points
  const step = currency === "HUF" ? 1 : 100;
  const lines: LoyaltyInvoiceLine[] = [];
  let left = amount;
  let gross = 0;
  rates.forEach((rate, index) => {
    const share =
      index === rates.length - 1
        ? left
        : Math.round(((amount * byRate.get(rate)!) / base) * step) / step;
    left = Math.round((left - share) * 100) / 100;
    if (!(share > 0)) return;
    const amounts = rate
      ? szamlazzUnitNetFromGross({
          grossAmount: String(share),
          quantity: "1",
          vatRatePercent: String(rate),
          currency,
        })
      : null;
    lines.push(
      line(
        discountDescription(points, rate, rates.length),
        amounts?.ok ? amounts.unitNet : String(share),
        rate,
      ),
    );
    gross += amounts?.ok ? Number(amounts.grossAmount) : share;
  });
  return { lines, gross: Math.round(gross * 100) / 100 };
}

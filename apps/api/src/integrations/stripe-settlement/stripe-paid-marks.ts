import { prisma, Prisma } from "@acropora/database";
import { budapestDayKey } from "../../dashboard/budapest-day.js";
import type { PaymentMarkInput } from "../szamlazz/outgoing-payment-marks.js";
import type {
  PaidMarkException,
  PaidMarkPlan,
} from "../../billing/paid-marks/paid-marks-auto.js";
import {
  STRIPE_PAYMENT_TYPES,
  STRIPE_REFUND_TYPES,
} from "./stripe-resolution.js";

/**
 * WHICH WEBSHOP CARD (STRIPE) INVOICES A STRIPE PAYMENT PAID, AND MAY BE MARKED PAID IN SZÁMLÁZZ.HU (acrobot 77664, E8 of the
 * cutover plan). A card order's invoice goes out UNPAID (`fizetve` only settles a paid proforma), and the card is captured after
 * the invoice, on the webshop side; the SimplePay source reads the old SimplePay settlement, so nothing marked a Stripe invoice.
 *
 * The Stripe settlement (A9) already ties each payment line to its orders and their live invoices (`stripe-resolution.ts`): this
 * source only reads its RESOLVED payment lines, and marks each named invoice with its own gross, dated the Budapest day Stripe
 * took the money. A line is MARKED only when all hold:
 *   1. HUF;
 *   2. its PaymentIntent has no refund line the OS holds: a refund needs a person (a corrective, maybe a partial payment), as
 *      with SimplePay; a full refund that left no live invoice names none, and is only counted;
 *   3. every named invoice is still LIVE now (issued, no issued or in-flight storno): a storno after the payout was resolved must
 *      not be marked paid;
 *   4. the invoices' gross adds up to the amount Stripe took, to the forint (a mixed cart is two orders, two invoices, one
 *      payment), and no invoice is named by a second payment line.
 * Anything else is a line for a person; the shared writer then checks each mark against Számlázz.hu's feed (already paid,
 * not found) and its own log (written before).
 */
export interface StripePaidMarkLineInput {
  readonly transactionId: string;
  readonly paymentIntentId: string | null;
  readonly currency: string;
  /** As stored; the sign is not trusted, the type says the direction. */
  readonly amount: Prisma.Decimal;
  readonly stripeCreatedAt: Date;
  readonly invoiceNumbers: readonly string[];
  /** The PaymentIntent has a refund line in any payout the OS holds. */
  readonly refunded: boolean;
}

export interface StripeLiveInvoiceInput {
  readonly grossAmount: Prisma.Decimal | null;
  readonly currency: string;
}

const exception = (
  reference: string,
  reason: string,
  attention: boolean,
  detail: string,
): PaidMarkException => ({ reference, reason, attention, detail });

export function stripePaidMarkPlanFrom(input: {
  lines: readonly StripePaidMarkLineInput[];
  /** invoice number -> the invoice, only the LIVE ones */
  liveInvoices: ReadonlyMap<string, StripeLiveInvoiceInput>;
}): PaidMarkPlan {
  const marks: PaymentMarkInput[] = [];
  const exceptions: PaidMarkException[] = [];
  const namedBy = new Map<string, number>();
  for (const line of input.lines)
    for (const number of new Set(line.invoiceNumbers))
      namedBy.set(number, (namedBy.get(number) ?? 0) + 1);
  for (const line of input.lines) {
    const ref = line.paymentIntentId ?? line.transactionId;
    const numbers = [...new Set(line.invoiceNumbers)].sort();
    const taken = line.amount.abs();
    const about = `Stripe ${ref}, ${taken.toFixed(0)} ${line.currency.toUpperCase()}`;
    if (numbers.length === 0) {
      exceptions.push(exception(ref, "NO_INVOICE", false, about));
      continue;
    }
    if (line.refunded) {
      exceptions.push(
        exception(
          ref,
          "REFUNDED",
          true,
          `${about}; visszatérítés: ${numbers.join(", ")} kézzel`,
        ),
      );
      continue;
    }
    if (line.currency.toUpperCase() !== "HUF") {
      exceptions.push(exception(ref, "FOREIGN_CURRENCY", true, about));
      continue;
    }
    const notLive = numbers.filter((n) => !input.liveInvoices.has(n));
    if (notLive.length > 0) {
      exceptions.push(
        exception(
          ref,
          "INVOICE_NOT_LIVE",
          true,
          `${about}; nem élő számla: ${notLive.join(", ")}`,
        ),
      );
      continue;
    }
    const several = numbers.filter((n) => (namedBy.get(n) ?? 0) > 1);
    if (several.length > 0) {
      exceptions.push(
        exception(
          ref,
          "SEVERAL_PAYMENTS",
          true,
          `${about}; több fizetés nevezi meg: ${several.join(", ")}`,
        ),
      );
      continue;
    }
    const invoices = numbers.map((n) => input.liveInvoices.get(n)!);
    if (
      invoices.some(
        (i) => i.grossAmount === null || i.currency.toUpperCase() !== "HUF",
      )
    ) {
      exceptions.push(
        exception(
          ref,
          "INVOICE_AMOUNT_UNKNOWN",
          true,
          `${about}; ${numbers.join(", ")}`,
        ),
      );
      continue;
    }
    const billed = invoices.reduce(
      (sum, i) => sum.plus(i.grossAmount!),
      new Prisma.Decimal(0),
    );
    if (!billed.toDecimalPlaces(0).equals(taken.toDecimalPlaces(0))) {
      exceptions.push(
        exception(
          ref,
          "AMOUNT_MISMATCH",
          true,
          `${about}; a számlák (${numbers.join(", ")}) összesen ${billed.toFixed(0)} HUF`,
        ),
      );
      continue;
    }
    const date = budapestDayKey(line.stripeCreatedAt);
    numbers.forEach((invoiceNumber, i) =>
      marks.push({
        invoiceNumber,
        date,
        amount: invoices[i]!.grossAmount!.toFixed(0),
        title: "bankkártya",
        note: `Stripe, ${date}, PaymentIntent: ${ref}`,
        sourceRef: line.transactionId,
      }),
    );
  }
  return { source: "STRIPE", marks, exceptions };
}

/**
 * The RESOLVED Stripe payment lines since `from` (by the day Stripe took the money), whether their PaymentIntent has a refund
 * line, and the named invoices that are LIVE now (the reading of `liveInvoicesByOrder`). Read only.
 */
export async function loadStripePaidMarkInputs(from: string): Promise<{
  lines: StripePaidMarkLineInput[];
  liveInvoices: Map<string, StripeLiveInvoiceInput>;
}> {
  const rows = await prisma.stripeTransactionLine.findMany({
    where: {
      type: { in: [...STRIPE_PAYMENT_TYPES] },
      status: "RESOLVED",
      stripeCreatedAt: { gte: new Date(`${from}T00:00:00Z`) },
    },
    orderBy: [{ stripeCreatedAt: "asc" }, { stripeTransactionId: "asc" }],
    select: {
      stripeTransactionId: true,
      paymentIntentId: true,
      currency: true,
      amount: true,
      stripeCreatedAt: true,
      invoiceNumbers: true,
    },
  });
  const intents = [
    ...new Set(
      rows
        .map((r) => r.paymentIntentId)
        .filter((id): id is string => id !== null),
    ),
  ];
  const refunded = new Set(
    intents.length === 0
      ? []
      : (
          await prisma.stripeTransactionLine.findMany({
            where: {
              type: { in: [...STRIPE_REFUND_TYPES] },
              paymentIntentId: { in: intents },
            },
            select: { paymentIntentId: true },
          })
        ).map((r) => r.paymentIntentId),
  );
  const numbers = [...new Set(rows.flatMap((r) => r.invoiceNumbers))];
  const live =
    numbers.length === 0
      ? []
      : await prisma.invoice.findMany({
          where: {
            invoiceNumber: { in: numbers },
            direction: "OUTBOUND",
            documentType: "INVOICE",
            status: "ISSUED",
            correctionInvoices: {
              none: {
                documentType: "STORNO",
                status: { in: ["ISSUED", "ISSUING"] },
              },
            },
          },
          select: { invoiceNumber: true, grossAmount: true, currency: true },
        });
  return {
    lines: rows.map((r) => ({
      transactionId: r.stripeTransactionId,
      paymentIntentId: r.paymentIntentId,
      currency: r.currency,
      amount: r.amount,
      stripeCreatedAt: r.stripeCreatedAt,
      invoiceNumbers: r.invoiceNumbers,
      refunded: r.paymentIntentId !== null && refunded.has(r.paymentIntentId),
    })),
    liveInvoices: new Map(
      live
        .filter((i) => i.invoiceNumber !== null)
        .map((i) => [
          i.invoiceNumber!,
          { grossAmount: i.grossAmount, currency: i.currency },
        ]),
    ),
  };
}

export async function stripePaidMarkPlan(from: string): Promise<PaidMarkPlan> {
  return stripePaidMarkPlanFrom(await loadStripePaidMarkInputs(from));
}

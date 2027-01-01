import {
  formatMoney,
  posSalePaidLineGross,
  type BillingPosSale,
} from "@acropora/types";
import { Prisma } from "@acropora/database";

import { budapestDayKey } from "../dashboard/budapest-day.js";
import type { LoyaltyInvoiceShape } from "../orders/webshop-orders/webshop-order-credits.rules.js";
import { loyaltyInvoiceLines } from "./loyalty-invoice-lines.js";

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
  /** The points the sale was paid with, and their worth at the sale. */
  loyaltyRedeemedPoints: number | null;
  loyaltyRedeemedHuf: Prisma.Decimal | null;
  /** The points that went back with the returned goods, at the same worth (card 3b24c63d). */
  posReturns: { loyaltyPoints: number; loyaltyHuf: Prisma.Decimal }[];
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
    /** What came back of the line since the sale (card 0beddccf). */
    posReturnLines: { quantity: Prisma.Decimal; gross: Prisma.Decimal }[];
  }[];
}

const returnedOf = (line: PosSaleRow["lines"][number]) =>
  line.posReturnLines.reduce(
    (sum, row) => ({
      quantity: sum.quantity.plus(row.quantity),
      gross: sum.gross.plus(row.gross),
    }),
    { quantity: new Prisma.Decimal(0), gross: new Prisma.Decimal(0) },
  );

/** The pieces the customer kept: sold, less what was returned. */
const keptQuantity = (line: PosSaleRow["lines"][number]): Prisma.Decimal =>
  line.quantity.minus(returnedOf(line).quantity);

/** The points that still pay for the kept goods: redeemed at the sale, less what went back with a return. */
const keptLoyaltyOf = (sale: PosSaleRow) =>
  sale.posReturns.reduce(
    (left, back) => ({
      points: left.points - back.loyaltyPoints,
      huf: left.huf.minus(back.loyaltyHuf),
    }),
    {
      points: sale.loyaltyRedeemedPoints ?? 0,
      huf: sale.loyaltyRedeemedHuf ?? new Prisma.Decimal(0),
    },
  );

/** An issued or issuing invoice of the sale; `cancelled`: its OS storno is out, or it was cancelled on the Számlázz.hu site. */
export interface PosSaleInvoiceFact {
  id: string;
  number: string | null;
  cancelled: boolean;
  /** What it was made out for: a return since may have left more on it than the customer kept. */
  currency: string;
  grossAmount: Prisma.Decimal | null;
  lines: PosSaleDraftFacts["lines"];
}

/** The draft as the rule reads it: the lines before saving and the stored lines both fit. */
export interface PosSaleDraftFacts {
  documentType: string;
  currency: string;
  grossAmount: { toString(): string } | null;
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
  if (
    sale.lines.length > 0 &&
    sale.lines.every((line) => keptQuantity(line).lte(0))
  )
    return `A(z) ${sale.orderNumber} eladás minden tételét visszavették, nincs mit számlázni.`;
  return null;
}

/** The first line with which the invoice holds more of a product than the customer kept; `null`: none. */
function lineOverKept(
  sale: PosSaleRow,
  lines: PosSaleDraftFacts["lines"],
): (PosSaleDraftFacts["lines"][number] & { productId: string }) | null {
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
    const kept = keptQuantity(line);
    if (line.variantId) add(soldByVariant, line.variantId, kept);
    if (line.variant) add(soldByProduct, line.variant.productId, kept);
  }
  const byProduct = new Map<string, Prisma.Decimal>();
  const byVariant = new Map<string, Prisma.Decimal>();
  for (const line of lines) {
    const { productId, variantId } = line;
    if (line.kind !== "ITEM" || !productId) continue;
    add(byProduct, productId, line.quantity);
    if (variantId) add(byVariant, variantId, line.quantity);
    if (
      byProduct.get(productId)!.gt(soldByProduct.get(productId) ?? 0) ||
      (variantId !== null &&
        byVariant.get(variantId)!.gt(soldByVariant.get(variantId) ?? 0))
    )
      return { ...line, productId };
  }
  return null;
}

/** One name for the same goods, however it was typed. */
const nameOf = (description: string) =>
  description.trim().replace(/\s+/g, " ").toLocaleLowerCase("hu");

const paidWithPoints = (sale: PosSaleRow): boolean =>
  sale.loyaltyRedeemedHuf?.gt(0) ?? false;

/**
 * THE WAY OUT OF A DRAFT THAT NO LONGER FITS A SALE PAID WITH POINTS: its points' lines were counted for the goods it began with, so
 * rewriting a quantity does not put it right, and the sale's page offers a new invoice only when the draft is gone.
 */
const BEGIN_AGAIN =
  "Ponttal fizetett eladásnál a számla tételeit nem lehet átírni: töröld ezt a vázlatot, és kezdj új számlát az eladás lapjáról.";

/**
 * NO MORE MONEY THAN WAS PAID FOR WHAT WAS KEPT: on a sale with a return, and on one paid with points (card 3b24c63d), where the
 * points' negative lines have to stay on the invoice. Other sales are not asked: a changed price there is the person's decision.
 *
 * `exact`, for the draft of a sale paid with points: NOR LESS. The points' lines stay as they were when goods are taken off, or came
 * back since the draft began, and the invoice would then take off points that no longer pay for anything on it (barracuda, #3855).
 */
function otherThanWasPaid(
  sale: PosSaleRow,
  draft: Pick<PosSaleDraftFacts, "currency" | "grossAmount" | "lines">,
  exact: boolean,
): string | null {
  const returned = sale.lines.reduce(
    (sum, line) => sum.plus(returnedOf(line).gross),
    new Prisma.Decimal(0),
  );
  const anyReturned = sale.lines.some((line) => line.posReturnLines.length > 0);
  const byPoints = paidWithPoints(sale);
  if (!anyReturned && !byPoints) return null;
  if (draft.currency !== "HUF")
    return byPoints
      ? `A(z) ${sale.orderNumber} eladás egy részét hűségponttal fizették, ezért a számlája csak forintban készülhet: a pont értéke forintban áll.`
      : `A(z) ${sale.orderNumber} eladásból visszavettek, ezért a számlája csak forintban készülhet: abban fizettek, és abban kapták vissza a pénzt.`;
  const keptMoney = sale.totalGross
    .minus(returned)
    .minus(keptLoyaltyOf(sale).huf);
  // a line is rounded to a whole forint, and a typed unit price holds two decimals
  const rounding = draft.lines
    .filter((line) => line.kind === "ITEM")
    .reduce(
      (sum, line) =>
        sum
          .plus(1)
          .plus(new Prisma.Decimal(line.quantity.toString()).times("0.01")),
      new Prisma.Decimal(0),
    );
  const asked = new Prisma.Decimal(draft.grossAmount?.toString() ?? 0);
  const more = asked.gt(keptMoney.plus(rounding));
  const less = exact && byPoints && asked.lt(keptMoney.minus(rounding));
  if (!more && !less) return null;
  const sums = `A számla végösszege (${formatMoney(asked.toString(), "HUF")}) ${more ? "több" : "kevesebb"}, mint amennyit a vevő a(z) ${sale.orderNumber} eladásért`;
  const paid = formatMoney(keptMoney.toString(), "HUF");
  return byPoints
    ? `${sums} pénzben fizetett (${paid}), a többit hűségponttal fizette. ${BEGIN_AGAIN}`
    : `${sums} a visszavétel után fizetett (${paid}). Vedd ki, amit visszahozott, vagy kezdj új számlát az eladás lapjáról.`;
}

/**
 * WHAT CAME BACK, ON A LINE WITHOUT A PRODUCT (barracuda, #3666): a typed line, or one whose product was cleared, has no product to
 * count by. Two limits: no more under the same name than was kept, and no more money than the customer paid less the refund
 * (`otherThanWasPaid`), which also holds a renamed line and a rewritten price. The draft's own content is read, not its
 * time: the editor saves a draft right before it issues it, so an old draft is never older than the return. An issued invoice is read
 * by the same rule (`invoiceHoldsReturned`).
 */
function returnedStillAsked(
  sale: PosSaleRow,
  draft: Pick<PosSaleDraftFacts, "currency" | "grossAmount" | "lines">,
  exact: boolean,
): string | null {
  const returned = sale.lines.filter((line) => line.posReturnLines.length > 0);
  const items = draft.lines.filter((line) => line.kind === "ITEM");
  for (const name of new Set(
    returned.map((line) => nameOf(line.description)),
  )) {
    const kept = sale.lines
      .filter((line) => nameOf(line.description) === name)
      .reduce(
        (sum, line) => sum.plus(keptQuantity(line)),
        new Prisma.Decimal(0),
      );
    const typed = items.filter(
      (line) => !line.productId && nameOf(line.description) === name,
    );
    const onDraft = typed.reduce(
      (sum, line) => sum.plus(line.quantity.toString()),
      new Prisma.Decimal(0),
    );
    if (onDraft.gt(kept))
      return `A(z) „${typed[0]!.description}” tételből több van a számlán, mint amennyi a(z) ${sale.orderNumber} eladásból a vevőnél maradt: visszavették, vagy egy részét. ${paidWithPoints(sale) ? BEGIN_AGAIN : "Vedd ki a tételt, vagy írd át a mennyiséget."}`;
  }
  return otherThanWasPaid(sale, draft, exact);
}

/**
 * THE INVOICE WENT OUT BEFORE THE RETURN: it still holds goods the customer brought back, so it has to be cancelled and made again
 * from the sale. Told from what is on it, by the rule of the draft, not from the times: an invoice made after the return is right,
 * whenever its draft began.
 */
const invoiceHoldsReturned = (
  sale: PosSaleRow,
  invoice: PosSaleInvoiceFact,
): boolean =>
  sale.lines.some((line) => line.posReturnLines.length > 0) &&
  (lineOverKept(sale, invoice.lines) !== null ||
    returnedStillAsked(sale, invoice, false) !== null);

/**
 * THE INVOICE HOLDS NO MORE GOODS THAN THE SALE (card 159ffef1): the source switches the movement off for EVERY line, so a product
 * added in the editor would leave the shop without ever leaving the stock. Fewer goods, a changed text or price and a line without a
 * product are the person's decision, except on a sale paid with points, whose sum is given (`otherThanWasPaid`). What was returned since is not on the sale any more (card 0beddccf). Only an invoice: the goods
 * are handed over and paid, there is nothing to ask an advance for.
 */
export function posSaleDraftProblem(
  sale: PosSaleRow,
  draft: PosSaleDraftFacts,
): string | null {
  if (draft.documentType !== "INVOICE")
    return `A(z) ${sale.orderNumber} pénztári eladásból csak számla készíthető.`;
  // the goods were taken off and the points' lines stayed (card 3b24c63d): no document goes out with a negative sum
  if (Math.round(Number(draft.grossAmount?.toString() ?? 0)) < 0)
    return `A számla végösszege negatív (${formatMoney(draft.grossAmount!.toString(), "HUF")})${
      paidWithPoints(sale)
        ? `: a „Hűségpont” sor több, mint a tételek. Negatív számla nem állítható ki. ${BEGIN_AGAIN}`
        : ". Negatív számla nem állítható ki."
    }`;
  const over = lineOverKept(sale, draft.lines);
  if (!over) return returnedStillAsked(sale, draft, true);
  const partlyReturned = sale.lines.some(
    (sold) =>
      sold.variant?.productId === over.productId &&
      sold.posReturnLines.length > 0,
  );
  return partlyReturned
    ? `A(z) „${over.description}” tételből több van a számlán, mint amennyi a(z) ${sale.orderNumber} eladásból a vevőnél maradt: visszavették, vagy egy részét. ${paidWithPoints(sale) ? BEGIN_AGAIN : "Írd át a mennyiséget, vagy kezdj új számlát az eladás lapjáról."}`
    : `A(z) „${over.description}” tételből több van a számlán, mint amennyit a(z) ${sale.orderNumber} eladáson eladtak. Ez a számla nem von le készletet, mert az eladás már levonta: a többit külön számlázd.`;
}

/** What the new invoice form starts from (`GET /billing/documents/pos-sale/:saleId`). */
export function billingPosSaleOf(
  sale: PosSaleRow,
  invoices: readonly PosSaleInvoiceFact[],
  draft: { id: string } | null,
  loyaltyShape: LoyaltyInvoiceShape,
): BillingPosSale {
  const paid = posSalePaidLineGross(
    sale.lines.map((line) => ({ lineGross: line.lineGross.toString() })),
    sale.discountPercent?.toString() ?? null,
    sale.totalGross.toString(),
  );
  const live = invoices.find((invoice) => !invoice.cancelled);
  // what the customer kept, at what it cost: the paid price less what the returned pieces were worth
  const lines = sale.lines.flatMap((line, index) => {
    const kept = keptQuantity(line);
    if (kept.lte(0)) return [];
    return [
      {
        productId: line.variant?.productId ?? null,
        variantId: line.variant ? line.variantId : null,
        sku: line.sku,
        description: line.description,
        quantity: kept.toString(),
        unit: line.unit,
        vatRatePercent: line.taxRate.toString(),
        lineGross: new Prisma.Decimal(paid[index]!)
          .minus(returnedOf(line).gross)
          .toString(),
      },
    ];
  });
  const loyalty = keptLoyaltyOf(sale);
  const worth = lines.reduce(
    (sum, line) => sum.plus(line.lineGross),
    new Prisma.Decimal(0),
  );
  return {
    saleId: sale.id,
    orderNumber: sale.orderNumber,
    customerId: sale.customerId,
    soldOn: budapestDayKey(sale.completedAt ?? sale.createdAt),
    // paid wholly with points: "Készpénz", as on the webshop's wholly covered order (`invoicePaymentMethodOf`)
    paymentMethod:
      loyalty.huf.gt(0) && worth.minus(loyalty.huf).lt(1)
        ? "CASH"
        : sale.paymentMethod,
    lines,
    loyaltyLines: loyalty.huf.gt(0)
      ? (
          loyaltyInvoiceLines({
            shape: loyaltyShape,
            points: loyalty.points,
            amount: loyalty.huf.toNumber(),
            parts: lines.map((line) => ({
              rate: Number(line.vatRatePercent),
              gross: Number(line.lineGross),
            })),
            currency: "HUF",
          })?.lines ?? []
        ).map(({ description, unit, unitNet, vatRatePercent }) => ({
          description,
          unit: unit ?? "db",
          unitNet,
          vatRatePercent,
        }))
      : [],
    invoice: live
      ? {
          id: live.id,
          number: live.number,
          holdsReturned: invoiceHoldsReturned(sale, live),
        }
      : null,
    draft: live ? null : draft,
    refusal: posSaleRefusal(sale, invoices),
  };
}

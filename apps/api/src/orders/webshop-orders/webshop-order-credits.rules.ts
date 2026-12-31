import type { WebshopOrderCredit } from "@acropora/types";

import type { MedusaOrderDetailRow } from "../../integrations/medusa/medusa-admin.client.js";

/**
 * A RENDELÉS JÓVÁÍRÁSAI (kártya e62a1a64; mérve a teszt OS-en 2026-11-24: egy 400 pontot beváltó rendelésre a számla 422-vel
 * megállt, mert a tételek 41 100 Ft-ot adtak, a végösszeg 40 700 volt, és a rendelés-nézet a pontot nem mutatta).
 *
 * A Medusa a kosárra és a rendelésre `credit_lines` sorokat tesz: a beváltott hűségpont (`reference` `loyalty_points`, a pontok száma a
 * sor metaadatában) és az ajándékkártya (`gift_card`). A `total` ezek UTÁN számolt összeg (az adó után vonódik le), tehát a tételek és a
 * szállítás összege `total + a jóváírások`. Ismeretlen hivatkozású jóváírást NEM találgatunk: `other`-ként jön vissza, és a számla
 * megtagadja, mert nem tudjuk, adóalapot csökkent-e.
 *
 * A KONSTANSOK a webshop (acropora-commerce) `loyalty-credit.ts` és `gift-card-credit.ts` fájljának értékei; ha ott változnak, itt is.
 */
export const LOYALTY_CREDIT_REFERENCE = "loyalty_points";
export const GIFT_CARD_CREDIT_REFERENCE = "gift_card";

const money = (value: unknown): number => {
  if (value === null || value === undefined) return 0;
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  const raw = value as { numeric?: unknown; value?: unknown };
  return Number(raw.numeric ?? raw.value ?? 0);
};

const cents = (value: number) => Math.round(value * 100) / 100;

/** One payer of an order: a gift card, or the points of a customer. */
const payerOf = (line: {
  reference?: string | null;
  reference_id?: string | null;
}) => `${line.reference}:${line.reference_id ?? ""}`;

/**
 * WHAT WAS WRITTEN BACK TO EACH GIFT CARD, AND TO THE CUSTOMER'S POINTS (cards d305e78a, b5677bad): when the order costs less than they
 * paid on it (an item removed), the shop gives the surplus back and records it as a NEGATIVE line naming the same card or customer. Read
 * as one with the payer's own line, so the view, the "paid" sum and the invoice all carry what was really paid with it.
 */
function writtenBackByPayer(
  lines: NonNullable<MedusaOrderDetailRow["credit_lines"]>,
): Map<string, number> {
  const returned = new Map<string, number>();
  for (const line of lines) {
    const amount = money(line.amount);
    if (
      (line.reference === GIFT_CARD_CREDIT_REFERENCE ||
        line.reference === LOYALTY_CREDIT_REFERENCE) &&
      line.reference_id &&
      amount < 0
    )
      returned.set(
        payerOf(line),
        cents((returned.get(payerOf(line)) ?? 0) - amount),
      );
  }
  return returned;
}

export function orderCreditsOf(
  order: Pick<MedusaOrderDetailRow, "credit_lines">,
): WebshopOrderCredit[] {
  const credits: WebshopOrderCredit[] = [];
  const returned = writtenBackByPayer(order.credit_lines ?? []);
  for (const line of order.credit_lines ?? []) {
    const amount = money(line.amount);
    if (!(amount > 0)) continue;
    const payer = payerOf(line);
    const back = Math.min(amount, returned.get(payer) ?? 0);
    if (back > 0) returned.set(payer, cents(returned.get(payer)! - back));
    const paid = cents(amount - back);
    if (!(paid > 0)) continue;
    if (line.reference === LOYALTY_CREDIT_REFERENCE) {
      const points = Number(line.metadata?.points);
      credits.push({
        id: line.id,
        kind: "loyalty",
        label: "Hűségpont",
        amount: paid,
        // a point is worth the same on both lines
        points:
          Number.isInteger(points) && points > 0
            ? Math.round((points * paid) / amount)
            : null,
        ...(back > 0 ? { returned: back } : {}),
      });
    } else if (line.reference === GIFT_CARD_CREDIT_REFERENCE) {
      credits.push({
        id: line.id,
        kind: "gift_card",
        label: "Ajándékkártya",
        amount: paid,
        points: null,
        ...(back > 0 ? { returned: back } : {}),
      });
    } else {
      credits.push({
        id: line.id,
        kind: "other",
        label: creditLabelOf(line.reference),
        amount,
        points: null,
      });
    }
  }
  return credits;
}

/**
 * `payment_collection` is Medusa's own reference on the credit line it books for a refund (a cancel, or a refund without a
 * reason): the paid money credited against the total. It does not say the money went back, so neither does the name.
 */
const creditLabelOf = (reference: string | null | undefined): string => {
  if (reference === "payment_collection") return "Befizetés jóváírása";
  return reference ? `Jóváírás (${reference})` : "Jóváírás";
};

export const creditTotalOf = (credits: readonly WebshopOrderCredit[]): number =>
  Math.round(credits.reduce((sum, credit) => sum + credit.amount, 0) * 100) /
  100;

/**
 * A JÓVÁÍRÁSOKKAL TELJESEN KIFIZETETT RENDELÉS (kártya 50df4bfe; a teszt boltban a #332: 10 700 Ft ajándékkártya, végösszeg 0): nincs mit
 * fizetni, tehát fizetett, akármit mond a webshop fizetési gyűjtője (nincs, vagy üres és örökké vár). A mód a jóváírásé. Ismeretlen
 * jóváírásnál nem találgatunk. A végösszeg egész forintra kerekítve nulla (a Medusa -6,1e-21 alakú maradékot is ad).
 */
export function creditCoverOf(
  total: number,
  paid: { giftCard: number; loyalty: number },
): { method: "Ajándékkártya" | "Hűségpont"; amount: number } | null {
  if (!Number.isFinite(total) || Math.round(total) > 0) return null;
  const amount = paid.giftCard + paid.loyalty;
  if (!(amount > 0)) return null;
  return {
    method: paid.giftCard > 0 ? "Ajándékkártya" : "Hűségpont",
    amount: Math.round(amount * 100) / 100,
  };
}

/** A jóváírások fajtánként, a `creditCoverOf`-hoz; ismeretlen hivatkozásnál mindkettő nulla (nem mondunk fizetettet). */
export function creditsPaidOf(credits: readonly WebshopOrderCredit[]): {
  giftCard: number;
  loyalty: number;
} {
  if (credits.some((credit) => credit.kind === "other"))
    return { giftCard: 0, loyalty: 0 };
  const sumOf = (kind: WebshopOrderCredit["kind"]) =>
    creditTotalOf(credits.filter((credit) => credit.kind === kind));
  return { giftCard: sumOf("gift_card"), loyalty: sumOf("loyalty") };
}

/** PÉNZ ÁLL A RENDELÉSEN: valamelyik fizetési gyűjtőn levont, visszatérített vagy zárolt összeg van. A puszta kért összeg nem pénz. */
export function moneyOnOrder(
  collections: MedusaOrderDetailRow["payment_collections"] | undefined,
): boolean {
  return (collections ?? []).some(
    (collection) =>
      money(collection.captured_amount) > 0 ||
      money(collection.refunded_amount) > 0 ||
      money(collection.authorized_amount) > 0,
  );
}

/**
 * NINCS MIT FIZETNI (kártya 50df4bfe): a végösszeg egész forintra nulla, mert jóváírás vagy kedvezmény mindent fedez, és a
 * rendelésen nem áll pénz. A lemondott rendelés és az ismeretlen jóváírás nem ilyen. A hiányzó végösszeg nem nulla.
 * `giftCard`: a fedezetben ajándékkártya is van.
 */
export function nothingToPayOf(
  order: Pick<
    MedusaOrderDetailRow,
    | "total"
    | "status"
    | "discount_total"
    | "credit_lines"
    | "payment_collections"
  >,
): { giftCard: boolean } | null {
  if (order.total === null || order.total === undefined) return null;
  const total = money(order.total);
  if (!Number.isFinite(total) || Math.round(total) > 0) return null;
  if (order.status === "canceled" || moneyOnOrder(order.payment_collections))
    return null;
  const credits = orderCreditsOf(order);
  if (credits.some((credit) => credit.kind === "other")) return null;
  const paid = creditsPaidOf(credits);
  if (!(paid.giftCard + paid.loyalty > 0) && !(money(order.discount_total) > 0))
    return null;
  return { giftCard: paid.giftCard > 0 };
}

/**
 * A HŰSÉGPONT SORÁNAK ALAKJA A SZÁMLÁN (lásd `creditLinesOf` a `webshop-order-invoice.rules.ts`-ben): `discount` (ALAP, A: árengedmény,
 * az ÁFA-alap csökken) vagy `payment` (B: fizetés, az ÁFA a teljes árból marad). BALÁZS DÖNTÖTT, 2026-11-24 13:10 UTC (Eldöntendő szál,
 * msg 1574774095386775627): az UNAS-ban a beváltott pont külön tételként „kedvezmény” sorként került a számlára (10 000 Ft bruttó kosár,
 * 1000 pont: „kedvezmény 1000 Ft”, a végösszeg 9000), tehát az A az alap. A B kapcsolható marad: `WEBSHOP_LOYALTY_INVOICE_SHAPE=payment`.
 * Bármi más érték vagy a hiánya `discount`.
 */
export type LoyaltyInvoiceShape = "payment" | "discount";
export const LOYALTY_INVOICE_SHAPE_ENV = "WEBSHOP_LOYALTY_INVOICE_SHAPE";
export const loyaltyInvoiceShapeOf = (
  env: Record<string, string | undefined> = process.env,
): LoyaltyInvoiceShape =>
  env[LOYALTY_INVOICE_SHAPE_ENV]?.trim().toLowerCase() === "payment"
    ? "payment"
    : "discount";

/**
 * AZ AJÁNDÉKKÁRTYA SZÁMLA-ALAKJA, EGY HELYEN (kártya fc2b3d19, S5; a könyvelő megerősítése még nincs, a K1 komment kéri, hogy egy
 * válasz után egy helyen változzon). A kártya egycélú utalvány: az ÁFA az eladáskor fizetendő (Balázs, OS szál 2026-12-12 17:36:06 UTC,
 * msg 1581364035792670853; az élő boltban minden kitöltött kulcs 27%, acrobot mérése a K1 kommentben).
 *   `advance` (ALAP, az A változat; acrobot 72148, 2026-12-14): a kártya eladása ELŐLEGSZÁMLA a kártya összegéről, a beváltás rendes
 *     számla az áruval, és egy negatív levonási sor viszi le a beváltott részt, az előlegszámla számával.
 *   `voucher` (a C változat): a kártya eladása rendes számla, a beváltás levonási sora „utalvánnyal fizetve, ÁFA az eladáskor
 *     elszámolva”. A számlák alakja ugyanaz, csak a bizonylat típusa és a sor szövege más.
 * A beváltás nem a Számlázz.hu végszámlájával megy: az előlegenként egy végszámlát enged, és a teljes előleget vonja le, egy kártyát
 * viszont részben, több rendelésben is be lehet váltani (a felmérés: fc2b3d19, 8429-es komment).
 */
export type GiftCardInvoiceShape = "advance" | "voucher";
export const GIFT_CARD_INVOICE_SHAPE: GiftCardInvoiceShape = "advance";

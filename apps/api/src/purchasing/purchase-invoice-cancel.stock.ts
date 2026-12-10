import { Prisma } from "@acropora/database";

/**
 * WHAT A CANCEL DOES TO ONE PRODUCT'S STOCK, decided in one place (2026-12-10, Luca's half-recorded invoice: the cancel stopped for good because one product stood at -9 before the
 * receipt, and the stock is not real until the stocktake: every product started from 0 while the goods were on the shelf, Balázs's rule in memory 340).
 *
 *   ok        the stock is there, and nobody else holds any of it
 *   negative  the stock is below what arrived and nobody else holds any: the cancel would leave the product below zero. It goes ahead only with the person's yes
 *             (`confirmNegativeStock`), which names the product and the number, and the reason it is logged under says so
 *   refuse    somebody else holds part of the stock (another project's reservation): going below zero there would break THEIR hold, so it stays refused, whatever the yes
 *
 * The negative case is the only one that changed; the foreign-hold sentences are the old ones, word for word.
 */
export interface CancelStockInput {
  name: string;
  sku: string;
  /** The whole-warehouse stock row's on-hand (zero when there is no row, as the old check read it). */
  onHand: Prisma.Decimal;
  /** What OTHERS hold: the row's reserved minus this invoice's own active reservations. */
  others: Prisma.Decimal;
  /** What this invoice brought in. */
  arrived: Prisma.Decimal;
}

export interface NegativeStockItem {
  name: string;
  sku: string;
  onHand: string;
  arrived: string;
  resulting: string;
}

export type CancelStockVerdict =
  | { kind: "ok" }
  | { kind: "negative"; item: NegativeStockItem }
  | { kind: "refuse"; message: string };

export function judgeCancelStock(input: CancelStockInput): CancelStockVerdict {
  const { name, sku, onHand, others, arrived } = input;
  const free = onHand.minus(others);
  const foreignHold = others.greaterThan(0);
  if (foreignHold && onHand.lessThan(arrived))
    return {
      kind: "refuse",
      message: `A(z) ${name} készlete már kevesebb, mint amennyi ezzel a számlával érkezett (${arrived.toString()}), ezért a számla nem sztornózható.`,
    };
  if (foreignHold && free.lessThan(arrived))
    return {
      kind: "refuse",
      message: `A(z) ${name} készletéből ${others.toString()} darabot más foglalás köt le, így csak ${free.toString()} vehető ki a beérkezett ${arrived.toString()} helyett, ezért a számla nem sztornózható.`,
    };
  if (onHand.lessThan(arrived))
    return {
      kind: "negative",
      item: {
        name,
        sku,
        onHand: onHand.toString(),
        arrived: arrived.toString(),
        resulting: onHand.minus(arrived).toString(),
      },
    };
  return { kind: "ok" };
}

const LISTED = 6;

/** The sentence the 409 and the confirmation panel show: every product, what it has now, what arrived and what the stock would be. The words "készlete már kevesebb" stay: the old refusal's own. */
export function negativeStockSentence(items: NegativeStockItem[]): string {
  const part = (item: NegativeStockItem) =>
    `${item.name} (${item.sku}): készlete már kevesebb, mint amennyi ezzel a számlával érkezett (${item.arrived}), most ${item.onHand}, a sztornó után ${item.resulting} lenne`;
  const shown = items.slice(0, LISTED).map(part).join("; ");
  const more =
    items.length > LISTED ? `; és még ${items.length - LISTED} termék` : "";
  return `A sztornó után a készlet nulla alá menne: ${shown}${more}. Ha a készlet a leltárig nem valós, megerősítéssel a sztornó így is elvégezhető.`;
}

/** What goes after the reason in the log: who stood where, so the stored cancel reason itself says it was confirmed. */
export function negativeStockLogNote(items: NegativeStockItem[]): string {
  return `[negatív készlet megerősítve: ${items.map((i) => `${i.sku} ${i.onHand} -> ${i.resulting}`).join(", ")}]`;
}

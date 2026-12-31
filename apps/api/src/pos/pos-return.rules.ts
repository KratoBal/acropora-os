import {
  posReturnLineGross,
  posSalePaidLineGross,
  type PosSaleReturnableLine,
} from "@acropora/types";
import { Prisma } from "@acropora/database";

/*
  THE TILL RETURN'S RULES (card 0beddccf; approved plan: penztar-visszaru-javaslat v3). Pure: the repository loads the facts under the
  sale's lock and writes what comes out of here.

  "ACCOUNTED" is what earlier returns brought back AND what they marked as not sellable. Every limit counts with it: counting only
  what went back to the stock would put an earlier, damaged piece on the shelf with the last return.
*/

export interface VariantQuantity {
  variantId: string;
  quantity: Prisma.Decimal;
  unit: string;
}

/** A sold line, as the return sees it. */
export interface ReturnSaleLine {
  id: string;
  variantId: string | null;
  description: string;
  quantity: Prisma.Decimal;
  unit: string;
  lineGross: Prisma.Decimal;
  /** What the line took off the stock (`PosSaleLineStock`); empty on a sale from before that table, and where nothing moved. */
  stock: readonly VariantQuantity[];
  /**
   * TODAY'S facts of the line's product, only read for a sale from before `PosSaleLineStock`. `null`: a hand-typed line, or its product
   * is gone. `bundle`: what one bundle moves today, `"unresolved"` when that cannot be told; `null` when it is not a bundle.
   */
  product: {
    bundle: readonly VariantQuantity[] | "unresolved" | null;
    stockTracked: boolean;
  } | null;
}

export interface ReturnSale {
  orderNumber: string;
  discountPercent: Prisma.Decimal | null;
  totalGross: Prisma.Decimal;
  /** In the invoice's order (`BillingDocumentsRepository.posSale`): the paid price's rounding goes on the first largest line. */
  lines: readonly ReturnSaleLine[];
  /** What the sale's stock movement took, one row per variant. */
  movement: readonly VariantQuantity[];
}

export interface EarlierReturn {
  lines: readonly {
    saleLineId: string;
    quantity: Prisma.Decimal;
    gross: Prisma.Decimal;
  }[];
  /** `saleLineId` is `null` where everything left came back at once and the pieces belong to no line. */
  stock: readonly (VariantQuantity & { saleLineId: string | null })[];
}

export interface ReturnRequestLine {
  lineId: string;
  quantity: Prisma.Decimal.Value;
  restock: boolean;
}

export interface PlannedReturnLine {
  saleLineId: string;
  quantity: Prisma.Decimal;
  gross: number;
  restock: boolean;
  stock: VariantQuantity[];
}

export type ReturnPlan =
  | {
      ok: true;
      lines: PlannedReturnLine[];
      /** Comes back to the stock without belonging to a line (`wholeOnly`). */
      unassignedStock: VariantQuantity[];
      totalGross: number;
    }
  | { ok: false; error: string };

const ZERO = new Prisma.Decimal(0);

const sumByVariant = (
  rows: readonly VariantQuantity[],
): Map<string, VariantQuantity> => {
  const sums = new Map<string, VariantQuantity>();
  for (const row of rows) {
    const existing = sums.get(row.variantId);
    sums.set(row.variantId, {
      ...row,
      quantity: (existing?.quantity ?? ZERO).plus(row.quantity),
    });
  }
  return sums;
};

const sameQuantities = (
  a: ReadonlyMap<string, VariantQuantity>,
  b: ReadonlyMap<string, VariantQuantity>,
): boolean =>
  a.size === b.size &&
  [...a].every(([id, row]) => b.get(id)?.quantity.eq(row.quantity));

/**
 * WHICH LINE TOOK WHAT. A new sale says it itself. For an older one it is only believed when it adds up to EXACTLY what the movement
 * took and at most one line can be a bundle: the make-up of two bundles may have swapped since, and the sum would not show it.
 * `null`: cannot be told, only everything that is left can come back.
 */
export function lineFootprints(
  sale: ReturnSale,
): Map<string, readonly VariantQuantity[]> | null {
  if (
    sale.movement.length === 0 ||
    sale.lines.some((line) => line.stock.length > 0)
  )
    return new Map(sale.lines.map((line) => [line.id, line.stock]));

  const moved = sumByVariant(sale.movement);
  const footprints = new Map<string, readonly VariantQuantity[]>();
  let possibleBundles = 0;
  for (const line of sale.lines) {
    const bundle = line.product?.bundle ?? null;
    if (bundle === "unresolved") return null;
    const own = line.variantId ? moved.get(line.variantId) : undefined;
    // a tracked product the movement does not know may have been a bundle on the day of the sale
    if (bundle || (!own && line.product?.stockTracked)) possibleBundles += 1;
    footprints.set(
      line.id,
      bundle
        ? bundle.map((part) => ({
            ...part,
            quantity: part.quantity.times(line.quantity).toDecimalPlaces(6),
          }))
        : own
          ? [{ ...own, quantity: line.quantity }]
          : [],
    );
  }
  if (possibleBundles > 1) return null;
  return sameQuantities(sumByVariant([...footprints.values()].flat()), moved)
    ? footprints
    : null;
}

interface LineState {
  line: ReturnSaleLine;
  paidGross: number;
  returnedQuantity: Prisma.Decimal;
  returnedGross: Prisma.Decimal;
  left: Prisma.Decimal;
}

function lineStates(
  sale: ReturnSale,
  earlier: readonly EarlierReturn[],
): LineState[] {
  // the same rounding as the sale's invoice, so the refund and the invoice of what was kept add up to what was paid
  const paid = posSalePaidLineGross(
    sale.lines.map((line) => ({ lineGross: line.lineGross.toString() })),
    sale.discountPercent?.toString() ?? null,
    sale.totalGross.toString(),
  );
  return sale.lines.map((line, index) => {
    const back = earlier.flatMap((row) =>
      row.lines.filter((returned) => returned.saleLineId === line.id),
    );
    const returnedQuantity = back.reduce(
      (sum, row) => sum.plus(row.quantity),
      ZERO,
    );
    return {
      line,
      paidGross: Number(paid[index]!),
      returnedQuantity,
      returnedGross: back.reduce((sum, row) => sum.plus(row.gross), ZERO),
      left: Prisma.Decimal.max(ZERO, line.quantity.minus(returnedQuantity)),
    };
  });
}

const grossFor = (state: LineState, quantity: Prisma.Decimal): number =>
  posReturnLineGross({
    paidGross: state.paidGross,
    soldQuantity: state.line.quantity.toNumber(),
    returnedQuantity: state.returnedQuantity.toNumber(),
    returnedGross: state.returnedGross.toNumber(),
    quantity: quantity.toNumber(),
  });

/** What can still come back, line by line. */
export function returnableLines(
  sale: ReturnSale,
  earlier: readonly EarlierReturn[],
): PosSaleReturnableLine[] {
  return lineStates(sale, earlier).map((state) => ({
    lineId: state.line.id,
    quantity: state.line.quantity.toString(),
    returnedQuantity: state.returnedQuantity.toString(),
    returnableQuantity: state.left.toString(),
    paidGross: String(state.paidGross),
    returnableGross: state.left.isZero()
      ? "0"
      : String(grossFor(state, state.left)),
  }));
}

const refuse = (error: string): ReturnPlan => ({ ok: false, error });

export function planPosReturn(input: {
  sale: ReturnSale;
  earlier: readonly EarlierReturn[];
  request: readonly ReturnRequestLine[];
}): ReturnPlan {
  const { sale, earlier, request } = input;
  if (request.length === 0)
    return refuse("Legalább egy tétel kell a visszavételhez.");
  const states = new Map(
    lineStates(sale, earlier).map((state) => [state.line.id, state]),
  );
  const asked = new Map<
    string,
    { state: LineState; quantity: Prisma.Decimal; restock: boolean }
  >();
  for (const row of request) {
    const state = states.get(row.lineId);
    if (!state) return refuse("A tétel nem ennek az eladásnak a része.");
    if (asked.has(row.lineId))
      return refuse("Egy tétel csak egyszer szerepelhet.");
    const quantity = new Prisma.Decimal(row.quantity);
    if (!quantity.isFinite() || quantity.lte(0))
      return refuse("A visszavett darab legyen pozitív.");
    if (quantity.decimalPlaces() > 6)
      return refuse("A visszavett darab legfeljebb hat tizedesjegyű lehet.");
    if (quantity.gt(state.left))
      return refuse(
        state.left.isZero()
          ? `A(z) „${state.line.description}” tételből már minden darabot visszavettek.`
          : `A(z) „${state.line.description}” tételből legfeljebb ${state.left.toString()} ${state.line.unit} vehető vissza.`,
      );
    asked.set(row.lineId, { state, quantity, restock: row.restock });
  }

  const accounted = sumByVariant(earlier.flatMap((row) => row.stock));
  const footprints = lineFootprints(sale);
  const lines: PlannedReturnLine[] = [];
  let unassignedStock: VariantQuantity[] = [];

  if (!footprints) {
    const everything = [...states.values()].every(
      (state) =>
        state.left.isZero() ||
        asked.get(state.line.id)?.quantity.eq(state.left),
    );
    if (!everything)
      return refuse(
        "Ennél a régebbi eladásnál a készlet nem bontható tételekre (csomag volt benne), ezért csak minden megmaradt tétel egyszerre vehető vissza.",
      );
    if ([...asked.values()].some((row) => !row.restock))
      return refuse(
        "Ennél a régebbi eladásnál a „nem adható el” nem választható: minden visszakerül a készletre. A sérült darabot utána a pénztár „Belső felhasználás” gombjával vezesd ki.",
      );
    unassignedStock = [...sumByVariant(sale.movement).values()]
      .map((row) => ({
        ...row,
        quantity: row.quantity.minus(
          accounted.get(row.variantId)?.quantity ?? ZERO,
        ),
      }))
      .filter((row) => row.quantity.gt(0));
  }

  let totalGross = 0;
  for (const [saleLineId, { state, quantity, restock }] of asked) {
    const gross = grossFor(state, quantity);
    totalGross += gross;
    const before = sumByVariant(
      earlier.flatMap((row) =>
        row.stock.filter((part) => part.saleLineId === saleLineId),
      ),
    );
    const back = state.returnedQuantity.plus(quantity);
    lines.push({
      saleLineId,
      quantity,
      gross,
      restock,
      // counted together with the earlier parts, like the money: the last part closes the line exactly
      stock: (footprints?.get(saleLineId) ?? [])
        .map((part) => ({
          ...part,
          quantity: part.quantity
            .times(back)
            .dividedBy(state.line.quantity)
            .toDecimalPlaces(6)
            .minus(before.get(part.variantId)?.quantity ?? ZERO),
        }))
        .filter((part) => part.quantity.gt(0)),
    });
  }

  // THE CEILING, on every path: of no variant does more come back than the sale took, less what is accounted for already
  const moved = sumByVariant(sale.movement);
  const coming = sumByVariant([
    ...lines.flatMap((line) => line.stock),
    ...unassignedStock,
  ]);
  for (const [variantId, row] of coming) {
    const limit = (moved.get(variantId)?.quantity ?? ZERO).minus(
      accounted.get(variantId)?.quantity ?? ZERO,
    );
    if (row.quantity.gt(limit))
      return refuse(
        "A visszavétel több árut tenne vissza a készletre, mint amennyit az eladás levont, ezért nem rögzíthető.",
      );
  }
  return { ok: true, lines, unassignedStock, totalGross };
}

/** The money given back over a sale's returns, for the lists; `null`: nothing came back (a free line gives 0). */
export const posReturnedGross = (
  returns: readonly { totalGross: Prisma.Decimal }[],
): string | null =>
  returns.length === 0
    ? null
    : returns
        .reduce((sum, row) => sum.plus(row.totalGross), new Prisma.Decimal(0))
        .toString();

/** Why nothing can be returned from this sale at all; `null`: it can. */
export function posReturnRefusal(sale: {
  orderNumber: string;
  status: string;
  loyaltyRedeemedHuf: Prisma.Decimal | null;
}): string | null {
  if (sale.status !== "COMPLETED")
    return `A(z) ${sale.orderNumber} eladás nincs lezárva, ezért nem vehető vissza belőle semmi.`;
  if (sale.loyaltyRedeemedHuf?.gt(0))
    return `A(z) ${sale.orderNumber} eladás egy részét hűségponttal fizették. Ilyen eladás visszavétele itt még nem rögzíthető.`;
  return null;
}

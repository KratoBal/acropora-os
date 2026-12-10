import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { PurchaseInvoiceLineCorrection } from "@acropora/types";

/**
 * WHAT A CORRECTION OF A RECORDED INVOICE'S LINES DOES, decided in one place and without the database (2026-12-10, Luca's half-recorded invoice: 9 of 39 lines were linked to a
 * product, 30 were not, and the cancel was refused because one product stood at -9 before the receipt).
 *
 *   link       a line with no product gets one: its whole `actualQuantity` is received now (stock +, cost, UNAS push as at the recording)
 *   quantity   a linked line's `actualQuantity` changes: the DIFFERENCE moves the stock (more: a receipt, less: a take-out)
 *   rename     an unlinked line's quantity changes: nothing moved, nothing to move
 *
 * Refused, with a sentence a person can act on: a product swap on a linked line (that is a cancel and a new recording), a quantity change on a line a project holds stock for (the hold
 * would follow a different quantity), a package product (not received as stock of its own), a product whose catalogue authority is unclear.
 */
export interface CorrectableLine {
  id: string;
  variantId: string | null;
  actualQuantity: Prisma.Decimal;
  unit: string;
  /** Active or consumed project reservations that came from this line. */
  reservations: number;
}

export interface CorrectionVariant {
  sku: string;
  unit: string;
  catalogAuthority: "UNAS" | "ACROPORA" | null;
  isPackageProduct: boolean;
}

export interface PlannedLineChange {
  lineId: string;
  /** The line's product after the change. */
  variantId: string | null;
  sku: string | null;
  /** True when this change gives the line its product. */
  link: boolean;
  quantityBefore: string;
  quantityAfter: string;
  /** The stock change for the product: positive receipt, negative take-out, zero none. */
  delta: Prisma.Decimal;
  unit: string;
  syncToUnas: boolean;
}

/**
 * `draft`: the invoice has moved no stock yet, so the lines are free to edit (Balázs and Luca, 2026-12-10: until the receiving is closed the lines can be edited and linked): a linked
 * line's product may be swapped, no change carries a stock difference (`delta` is zero), and there is no hold to respect. The close takes the FINAL lines.
 */
export function planLineCorrections(
  lines: readonly CorrectableLine[],
  corrections: readonly PurchaseInvoiceLineCorrection[],
  variants: ReadonlyMap<string, CorrectionVariant>,
  options: { draft?: boolean } = {},
): PlannedLineChange[] {
  const draft = options.draft === true;
  const none = new Prisma.Decimal(0);
  const byId = new Map(lines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  const planned: PlannedLineChange[] = [];
  for (const [index, correction] of corrections.entries()) {
    const nth = `A(z) ${index + 1}. javított tétel`;
    const line = byId.get(correction.lineId);
    if (!line)
      throw new BadRequestException(`${nth} nem ehhez a számlához tartozik.`);
    if (seen.has(line.id))
      throw new BadRequestException(`${nth} kétszer szerepel.`);
    seen.add(line.id);
    if (
      correction.variantId === undefined &&
      correction.actualQuantity === undefined
    )
      throw new BadRequestException(
        `${nth}: sem a termék, sem a mennyiség nincs megadva.`,
      );
    if (
      correction.actualQuantity !== undefined &&
      !(
        Number.isFinite(correction.actualQuantity) &&
        correction.actualQuantity >= 0
      )
    )
      throw new BadRequestException(`${nth}: érvénytelen mennyiség.`);
    const after =
      correction.actualQuantity === undefined
        ? line.actualQuantity
        : new Prisma.Decimal(correction.actualQuantity);

    // on a draft, naming the product the line already has is no change of product
    const productChange =
      correction.variantId !== undefined &&
      !(draft && correction.variantId === line.variantId);
    if (productChange) {
      if (line.variantId && !draft)
        throw new BadRequestException(
          `${nth} már termékhez kötött: a terméke itt nem cserélhető (sztornó és új rögzítés kell).`,
        );
      const variant = variants.get(correction.variantId!);
      if (!variant) throw new BadRequestException(`${nth}: ismeretlen termék.`);
      if (
        variant.catalogAuthority !== "UNAS" &&
        variant.catalogAuthority !== "ACROPORA"
      )
        throw new BadRequestException(
          `A termék Product Master besorolása nem egyértelmű: ${variant.sku}.`,
        );
      if (variant.isPackageProduct)
        throw new BadRequestException(
          `A csomagtermék nem vételezhető be önálló készletként; válaszd az összetevőket: ${variant.sku}.`,
        );
      planned.push({
        lineId: line.id,
        variantId: correction.variantId!,
        sku: variant.sku,
        link: true,
        quantityBefore: line.actualQuantity.toString(),
        quantityAfter: after.toString(),
        delta: draft ? none : after,
        unit: line.unit.trim() || variant.unit,
        syncToUnas: variant.catalogAuthority === "UNAS",
      });
      continue;
    }

    // a quantity change only
    const delta = after.minus(line.actualQuantity);
    if (delta.isZero()) continue;
    if (draft) {
      const variant = line.variantId ? variants.get(line.variantId) : undefined;
      if (line.variantId && !variant)
        throw new BadRequestException(`${nth}: a tétel terméke nem található.`);
      planned.push({
        lineId: line.id,
        variantId: line.variantId,
        sku: variant?.sku ?? null,
        link: false,
        quantityBefore: line.actualQuantity.toString(),
        quantityAfter: after.toString(),
        delta: none,
        unit: line.unit,
        syncToUnas: variant?.catalogAuthority === "UNAS",
      });
      continue;
    }
    if (!line.variantId) {
      planned.push({
        lineId: line.id,
        variantId: null,
        sku: null,
        link: false,
        quantityBefore: line.actualQuantity.toString(),
        quantityAfter: after.toString(),
        delta: new Prisma.Decimal(0),
        unit: line.unit,
        syncToUnas: false,
      });
      continue;
    }
    if (line.reservations > 0)
      throw new ConflictException(
        `${nth} mennyisége nem javítható: projektfoglalás tartozik hozzá (sztornó és új rögzítés kell).`,
      );
    const variant = variants.get(line.variantId);
    if (!variant)
      throw new BadRequestException(`${nth}: a tétel terméke nem található.`);
    planned.push({
      lineId: line.id,
      variantId: line.variantId,
      sku: variant.sku,
      link: false,
      quantityBefore: line.actualQuantity.toString(),
      quantityAfter: after.toString(),
      delta,
      unit: line.unit,
      syncToUnas: variant.catalogAuthority === "UNAS",
    });
  }
  if (planned.length === 0)
    throw new BadRequestException("Nincs mit javítani: semmi nem változik.");
  return planned;
}

/** The stock change per product (the sum of the planned lines of one product): positive receipts and negative take-outs, zero left out. */
export function stockDeltasOf(planned: readonly PlannedLineChange[]): Array<{
  variantId: string;
  sku: string;
  delta: Prisma.Decimal;
  unit: string;
  syncToUnas: boolean;
}> {
  const sum = new Map<
    string,
    { sku: string; delta: Prisma.Decimal; unit: string; syncToUnas: boolean }
  >();
  for (const change of planned) {
    if (!change.variantId || !change.sku || change.delta.isZero()) continue;
    const seen = sum.get(change.variantId);
    sum.set(change.variantId, {
      sku: change.sku,
      delta: (seen?.delta ?? new Prisma.Decimal(0)).plus(change.delta),
      unit: seen?.unit ?? change.unit,
      syncToUnas: change.syncToUnas,
    });
  }
  return [...sum.entries()]
    .filter(([, value]) => !value.delta.isZero())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([variantId, value]) => ({ variantId, ...value }));
}

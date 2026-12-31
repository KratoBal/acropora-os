import { Prisma } from "@acropora/database";
import type {
  CreatePosInternalUseInput,
  CreatePosSaleInput,
} from "@acropora/types";

/*
  IS THE STORED RECORD THE ANSWER TO THIS REQUEST? (card 53db2255). The till sends the same key again when the answer was lost, and gets
  the record that is there. A key that comes back with something else must not look like success: the second cart would be missing, and
  nobody would know. Only what the till sent is compared, never the catalogue: a price list or a product changed since does not matter.
*/

type Numeric = Prisma.Decimal | number | string;

/** As the column stores it: both sides rounded alike, or a repeated third of a forint would read as another cart. */
const stored = (value: Numeric, scale: number) =>
  new Prisma.Decimal(value).toFixed(scale);

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length &&
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

export interface StoredSale {
  paymentMethod: string | null;
  customerId?: string | null;
  discountPercent: Prisma.Decimal | null;
  loyaltyRedeemedPoints?: number | null;
  lines: ReadonlyArray<{
    variantId: string | null;
    description: string;
    quantity: Prisma.Decimal;
    taxRate: Prisma.Decimal;
    lineGross: Prisma.Decimal;
    discountPercent: Prisma.Decimal | null;
  }>;
}

/** What a sale line is compared by; a product by its id, a manual line by its name and VAT rate. */
const saleLine = (line: {
  product: string | null;
  manual: string;
  vat: Numeric;
  quantity: Numeric;
  gross: Numeric;
  discountPercent: Numeric;
}) =>
  JSON.stringify([
    line.product ?? [line.manual, stored(line.vat, 2)],
    stored(line.quantity, 6),
    stored(line.gross, 4),
    stored(line.discountPercent, 2),
  ]);

/** `products`: the request's product lines, already merged per variant, as they are recorded. */
export function isSameSale(
  sale: StoredSale,
  input: CreatePosSaleInput,
  products: ReadonlyMap<
    string,
    { quantity: number; unitGross: number; discountPercent: number }
  >,
): boolean {
  const gross = (line: {
    quantity: number;
    unitGross: number;
    discountPercent: number;
  }) =>
    new Prisma.Decimal(line.unitGross)
      .times(line.quantity)
      .times(
        new Prisma.Decimal(1).minus(
          new Prisma.Decimal(line.discountPercent).dividedBy(100),
        ),
      );
  const asked = [
    ...[...products].map(([variantId, line]) =>
      saleLine({
        ...line,
        product: variantId,
        manual: "",
        vat: 0,
        gross: gross(line),
      }),
    ),
    ...input.lines
      .filter((line) => line.variantId === undefined)
      .map((line) => {
        const discountPercent = line.discountPercent ?? 0;
        return saleLine({
          product: null,
          manual: (line.description ?? "").trim(),
          vat: line.vatRatePercent ?? 0,
          quantity: line.quantity,
          discountPercent,
          gross: gross({ ...line, discountPercent }),
        });
      }),
  ];
  return (
    sale.paymentMethod === input.paymentMethod &&
    (sale.customerId ?? null) === (input.customerId ?? null) &&
    stored(sale.discountPercent ?? 0, 2) ===
      stored(input.discountPercent ?? 0, 2) &&
    (sale.loyaltyRedeemedPoints ?? null) ===
      (input.loyaltyRedeem?.points ?? null) &&
    sameSet(
      asked,
      sale.lines.map((line) =>
        saleLine({
          product: line.variantId,
          manual: line.description,
          vat: line.taxRate,
          quantity: line.quantity,
          gross: line.lineGross,
          discountPercent: line.discountPercent ?? 0,
        }),
      ),
    )
  );
}

export function isSameInternalUse(
  record: {
    note: string;
    lines: ReadonlyArray<{ variantId: string; quantity: string }>;
  },
  input: Pick<CreatePosInternalUseInput, "note">,
  quantities: ReadonlyMap<string, number>,
): boolean {
  const line = (variantId: string, quantity: Numeric) =>
    `${variantId} ${stored(quantity, 6)}`;
  return (
    record.note === input.note.trim() &&
    sameSet(
      [...quantities].map(([variantId, quantity]) => line(variantId, quantity)),
      record.lines.map((row) => line(row.variantId, row.quantity)),
    )
  );
}

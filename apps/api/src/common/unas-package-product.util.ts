import { Prisma } from "@acropora/database";

export interface ParsedUnasPackageComponent {
  sku: string;
  qty: Prisma.Decimal;
}

/**
 * Reads the normalized [{sku, qty}] JSON persisted on
 * UnasProductSnapshot, for the UNAS sync writing `ProductPackageComponent`
 * (`unas-package-composition.ts`). Stock and shop readers never read this
 * JSON: they read the stored rows. Invalid rows are ignored here; raw provider
 * payload is never trusted directly by inventory writers.
 */
export function parseUnasPackageComponents(
  value: Prisma.JsonValue | null | undefined,
): ParsedUnasPackageComponent[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const record = item as Record<string, Prisma.JsonValue>;
    const sku = record.sku;
    const rawQty = record.qty;
    if (
      typeof sku !== "string" ||
      !sku.trim() ||
      (typeof rawQty !== "string" && typeof rawQty !== "number")
    )
      return [];
    try {
      const qty = new Prisma.Decimal(rawQty);
      // `isPositive()` is true for zero, and a zero quantity divides the shop's package number by zero
      return qty.greaterThan(0) ? [{ sku: sku.trim(), qty }] : [];
    } catch {
      return [];
    }
  });
}

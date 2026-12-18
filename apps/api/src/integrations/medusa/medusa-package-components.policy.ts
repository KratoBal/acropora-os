/**
 * WHAT OF A PACKAGE PRODUCT'S CONTENTS GOES TO THE SHOP'S METADATA (card b89be7de, K4 2026-12-18).
 *
 * A UNAS package product is a bundle whose sellable quantity comes from its components (`UnasProductSnapshot.packageComponents`,
 * `[{ sku, qty }]`). Medusa has no product-to-product relation (measured on 2.19.0 on 2026-09-04 and again on 2.24.2 on 2026-12-18: the
 * product module's models are the same twelve, none holds a component), so the shop could not say what a package contains. The
 * carrier is the same as for the similar and accessory lists: a `metadata` key we own (the `unas_` prefix, so a run that does not
 * write it also takes it off the shop's side), holding ids, with the storefront fetching the components by a second query.
 *
 * VALUE SHAPE: `medusaProductId:qty` pairs joined by commas, in the order of the UNAS component rows, e.g.
 * `prod_01ABC:1,prod_01DEF:2`. A component needs a positive whole quantity and a Medusa product id; one without either is left out and
 * counted in `missing`, never guessed. The reader splits on the comma and on the LAST colon.
 *
 * WHY NO ALL-OR-NOTHING: a partial list takes nothing away that someone else put there (the key is ours), it only shows fewer
 * components, and an unprojected component is an expected state (it is not in the shop yet). The same rule as the similar list.
 */
export const MEDUSA_PACKAGE_COMPONENTS_KEY = "unas_package_components";

const SEPARATOR = ",";
const PAIR_SEPARATOR = ":";

export interface PackageComponentRow {
  sku: string;
  qty: string;
}

export type PackageComponentsDecision =
  | { kind: "none"; entries: PackageEntry[]; missing: string[] }
  | { kind: "complete"; entries: PackageEntry[]; missing: string[] }
  | { kind: "incomplete"; entries: PackageEntry[]; missing: string[] };

export interface PackageEntry {
  medusaProductId: string;
  qty: number;
}

/** A positive whole number from the UNAS quantity text ("1", "2", "3.0"), or null. */
export function wholeQuantity(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+(?:[.,]0+)?$/.test(trimmed)) return null;
  const value = Number(trimmed.replace(",", "."));
  return Number.isSafeInteger(value) && value >= 1 && value <= 9999
    ? value
    : null;
}

/**
 * THE DECISION. State in, decision out: no network, no database.
 *
 * `productIdBySku` maps a component's SKU (as UNAS writes it, compared case-insensitively) to the Acropora OS product id;
 * `medusaIdByProductId` maps that to the Medusa product id (`MedusaProductLinkRepository.findManyByProductIds`).
 */
export function decidePackageComponents(
  components: readonly PackageComponentRow[],
  productIdBySku: ReadonlyMap<string, string>,
  medusaIdByProductId: ReadonlyMap<string, string>,
): PackageComponentsDecision {
  if (components.length === 0)
    return { kind: "none", entries: [], missing: [] };
  const entries: PackageEntry[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const row of components) {
    const qty = wholeQuantity(row.qty);
    const productId = productIdBySku.get(row.sku.trim().toLowerCase());
    const medusaProductId = productId
      ? medusaIdByProductId.get(productId)
      : undefined;
    if (qty === null || !medusaProductId) {
      missing.push(row.sku);
      continue;
    }
    // the same component twice: the first row counts, so two runs give the same value
    if (seen.has(medusaProductId)) continue;
    seen.add(medusaProductId);
    entries.push({ medusaProductId, qty });
  }
  return {
    kind: missing.length > 0 ? "incomplete" : "complete",
    entries,
    missing,
  };
}

/** The metadata value; an empty list gives "" and the caller leaves the key out. */
export function packageComponentsMetadataValue(
  entries: readonly PackageEntry[],
): string {
  return entries
    .map((entry) => `${entry.medusaProductId}${PAIR_SEPARATOR}${entry.qty}`)
    .join(SEPARATOR);
}

/**
 * SKU -> OS product id, from the variants a case-insensitive search found. `ProductVariant.sku` is unique only in its exact
 * spelling, so two variants may differ only in case ("ABC" and "abc"): which one a lookup returned then depended on the query's row
 * order, and the written value could alternate between runs (barracuda, #3605). A SKU that maps to two different products is left OUT
 * of the lookup, so the component counts as missing instead of pointing at either one.
 */
export function buildSkuLookup(
  variants: readonly { sku: string; productId: string }[],
): Map<string, string> {
  const lookup = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const variant of variants) {
    const key = variant.sku.trim().toLowerCase();
    const known = lookup.get(key);
    if (known !== undefined && known !== variant.productId) ambiguous.add(key);
    else lookup.set(key, variant.productId);
  }
  for (const key of ambiguous) lookup.delete(key);
  return lookup;
}

/** The one line the projection prints when components are left out; the count matters, not the list. */
export function describeMissingPackageComponents(
  productId: string,
  missing: number,
  total: number,
): string {
  return `${productId}: ${missing} of ${total} package components are not in the shop yet (they join on their own projection round)`;
}

/** The package rows from the snapshot's JSON column, tolerant of a bad shape (a non-array or a malformed row is skipped). */
export function packageComponentRows(value: unknown): PackageComponentRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const { sku, qty } = item as Record<string, unknown>;
    return typeof sku === "string" &&
      sku.trim() &&
      (typeof qty === "string" || typeof qty === "number")
      ? [{ sku, qty: String(qty) }]
      : [];
  });
}

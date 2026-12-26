import { buildProductDescription } from "@acropora/rich-text";

import {
  plainText,
  AI_PRODUCT_SEARCH_TEXT_VERSION,
} from "./ai-product-search.text.js";

/**
 * WHICH DESCRIPTION COUNTS, AND WHO SAYS SO.
 *
 * A product can carry two sets of descriptions: our own, on the product
 * (`description`, the short one, and `descriptionLong`), and the mirrored ones
 * in the UNAS snapshot. The rule is ownership and nothing else:
 *
 *     catalogAuthority = ACROPORA -> "acropora"
 *     otherwise                   -> "unas"
 *
 * THE FROZEN MIRROR NEVER COMES BACK FOR A PRODUCT WE OWN, not even when our
 * text is empty (acrobot 82944, 2026-12-26). Until then an empty short text of
 * ours brought the old shop's texts back, so a text somebody deleted here would
 * have gone on speaking to the customer.
 *
 * The answer SAYS which one it used. Without that a stored judgement about an
 * answer cannot be read back - "the description was wrong" means one thing if
 * it came from the shop and another if somebody edited it here.
 */
export type AiDescriptionSource = "acropora" | "unas";

export interface DescribableProduct {
  catalogAuthority: string | null;
  description: string | null;
  descriptionLong: string | null;
  unasSnapshot: {
    descriptionShort: string | null;
    descriptionLong: string | null;
  } | null;
}

export interface ChosenDescription {
  source: AiDescriptionSource;
  short: string | null;
  long: string | null;
}

/**
 * Our two texts as the shop's page shows them: joined by the projection's own
 * rule (`buildProductDescription`), so what the other text repeats is said once.
 * Each stays in its own band, because the index weighs the short one higher; a
 * text the other holds whole is null.
 */
function ownTexts(
  short: string | null,
  long: string | null,
): { short: string | null; long: string | null } {
  const page = buildProductDescription(short, long).description;
  if (page === short || page === null)
    return { short: plainText(page), long: null };
  // what stands before the long text is the short one without the paragraphs the long one repeats
  const before = long !== null ? page.slice(0, page.length - long.length) : "";
  return { short: plainText(before), long: plainText(long) };
}

export function chooseDescription(
  product: DescribableProduct,
): ChosenDescription {
  if (product.catalogAuthority === "ACROPORA")
    return {
      source: "acropora",
      ...ownTexts(product.description, product.descriptionLong),
    };

  return {
    source: "unas",
    short: plainText(product.unasSnapshot?.descriptionShort),
    long: plainText(product.unasSnapshot?.descriptionLong),
  };
}

/**
 * WHERE THE PARAMETERS COME FROM, AND WHY MOST OF THE FROZEN ONES STAY BEHIND (T7a, card ec5ba51e).
 *
 * For a product the shop still owns, the band is the mirror's `parameters`, whole. For one WE own the mirror is
 * FROZEN, and our own facts (`knowledge`) cover only a few products yet (test OS, 2026-12-23: 5 of 1983 have one the
 * AI may see). So the frozen parameters travel, under their own source name, but only the names on a CLOSED LIST.
 *
 * WHY A LIST: a parameter is not always a lasting property. Of the twelve names on the live catalogue (2026-12-23)
 * six are a price portal's (`Olcsóbbat.hu ...`), among them the product's price with shipping, on 105 products, and
 * one is a text about the prices of live animals. Passed on whole, the old price would reach the model through this
 * band. A name nobody has looked at stays out.
 *
 * AND THE FROZEN TWIN OF A FIELD WE FILL STAYS OUT TOO (the brand, the maker's part number): once somebody corrects
 * ours, the two would contradict each other.
 *
 * "none" is said, not left silent: it means we have nothing to build the band from, not that the product has no
 * parameters.
 */
export type AiParameterSource = "unas" | "unas_frozen" | "none";

export interface ChosenParameters {
  source: AiParameterSource;
  /** The raw payload for a caller that shows it; null when there is no source. */
  value: unknown;
  /** The searchable text; empty when there is no source. */
  words: string;
}

const PART_NUMBER_PARAMETER = "Gyártói cikkszám";
const BRAND_PARAMETER = "brand";

/** The frozen parameters that do not go stale. */
export const LASTING_PARAMETERS: readonly string[] = [
  PART_NUMBER_PARAMETER,
  BRAND_PARAMETER,
  "Szín",
  "Kiszerelés",
  "Google Product Category",
];

/** The comparison the UNAS import uses for a parameter's name (`brandValueFromParameters`). */
const sameName = (left: string, right: string): boolean =>
  left.trim().localeCompare(right, "hu", { sensitivity: "base" }) === 0;

function lastingParameters(
  parameters: unknown,
  own: { brand: boolean; partNumber: boolean },
): unknown[] {
  // the import stores a list; any other shape has no names to check, so nothing of it goes on
  if (!Array.isArray(parameters)) return [];
  const names = LASTING_PARAMETERS.filter(
    (name) =>
      !(own.brand && name === BRAND_PARAMETER) &&
      !(own.partNumber && name === PART_NUMBER_PARAMETER),
  );
  return parameters.filter((entry: unknown) => {
    if (!entry || typeof entry !== "object") return false;
    const { name, value } = entry as { name?: unknown; value?: unknown };
    return (
      typeof name === "string" &&
      typeof value === "string" &&
      value.trim() !== "" &&
      names.some((allowed) => sameName(name, allowed))
    );
  });
}

export function chooseParameters(
  product: Pick<DescribableProduct, "catalogAuthority"> & {
    brand: { name: string } | null;
    variants: ReadonlyArray<{ manufacturerPartNumber: string | null }>;
    unasSnapshot: { parameters?: unknown } | null;
  },
): ChosenParameters {
  const value = product.unasSnapshot?.parameters ?? null;

  if (product.catalogAuthority === "ACROPORA") {
    const lasting = lastingParameters(value, {
      brand: Boolean(product.brand?.name.trim()),
      partNumber: product.variants.some((variant) =>
        Boolean(variant.manufacturerPartNumber?.trim()),
      ),
    });
    return lasting.length === 0
      ? { source: "none", value: null, words: "" }
      : {
          source: "unas_frozen",
          value: lasting,
          words: parameterWords(lasting),
        };
  }

  return { source: "unas", value, words: parameterWords(value) };
}

/**
 * The recipe that builds one search document.
 *
 * It travels with the row in `documentVersion`, so a rebuild in progress is
 * visible rather than guessed at: rows carrying the old number have not been
 * rebuilt yet. Change this when the bands below change, and not otherwise.
 */
export const AI_PRODUCT_SEARCH_DOCUMENT_VERSION = 4;

export interface DocumentSourceProduct extends DescribableProduct {
  id: string;
  name: string;
  isActive: boolean;
  mirrorState: string | null;
  brand: { name: string } | null;
  categories: Array<{ category: { name: string } }>;
  /**
   * Every article number a person might type. They live on the VARIANT, and
   * they are not interchangeable: our own SKU, the maker's part number, the
   * barcode on the box, and what each supplier calls the same thing on their
   * own invoice. A customer service call quotes whichever one the caller is
   * holding.
   */
  variants: Array<{
    sku: string;
    manufacturerPartNumber: string | null;
    barcodes: Array<{ code: string }>;
    supplierProducts: Array<{ supplierSku: string }>;
  }>;
  unasSnapshot:
    (DescribableProduct["unasSnapshot"] & { parameters: unknown }) | null;
}

export interface BuiltDocument {
  productId: string;
  title: string;
  skus: string;
  facets: string;
  descriptionShort: string;
  descriptionLong: string;
  parameters: string;
  isSearchable: boolean;
  documentVersion: number;
}

/**
 * Flattens the structured parameter block into searchable words.
 *
 * Kept deliberately dumb: it takes names and values and drops the structure.
 * The parameters sit in the LOWEST weight band, so what matters here is that
 * the words exist at all, not that their shape survives.
 */
function parameterWords(value: unknown): string {
  if (value === null || value === undefined) return "";

  const seen: string[] = [];

  const walk = (node: unknown): void => {
    if (node === null || node === undefined) return;
    if (typeof node === "string" || typeof node === "number") {
      seen.push(String(node));
      return;
    }
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node === "object") {
      Object.entries(node as Record<string, unknown>).forEach(([key, item]) => {
        seen.push(key);
        walk(item);
      });
    }
  };

  walk(value);

  return seen.join(" ").slice(0, 20000);
}

/**
 * EVERY ARTICLE NUMBER IN ONE A-WEIGHT BAND, AND WHY THEY BELONG TOGETHER.
 *
 * The four kinds answer the same question - "which product is this?" - and a
 * caller quotes whichever one is in front of them: the barcode on the box, the
 * number on the maker's datasheet, the line on a supplier invoice, or our own
 * SKU. Splitting them across weights would rank one holder of the same fact
 * above another for no reason anyone could state.
 *
 * DEDUPLICATED, and not for tidiness: the same string legitimately appears as
 * both a supplier SKU and our own, and a repeat raises that product's rank for
 * a term without any new information. Order follows the variants, so a rebuild
 * of an unchanged product produces the same text.
 *
 * NOTHING HERE IS AUTHORITY-SENSITIVE. These are our own columns, written by
 * our own paths, and they say nothing about the UNAS snapshot - which is why
 * they are the identifiers that CAN be added today.
 */
export function collectArticleNumbers(
  variants: DocumentSourceProduct["variants"],
): string {
  const seen = new Set<string>();

  for (const variant of variants) {
    const candidates = [
      variant.sku,
      variant.manufacturerPartNumber,
      ...variant.barcodes.map((barcode) => barcode.code),
      ...variant.supplierProducts.map((entry) => entry.supplierSku),
    ];

    for (const candidate of candidates) {
      const value = candidate?.trim();
      if (value) seen.add(value);
    }
  }

  return [...seen].join(" ");
}

export function buildDocument(product: DocumentSourceProduct): BuiltDocument {
  const chosen = chooseDescription(product);
  const parameters = chooseParameters(product);

  return {
    productId: product.id,
    title: product.name,
    skus: collectArticleNumbers(product.variants),
    facets: [
      product.brand?.name ?? "",
      ...product.categories.map((entry) => entry.category.name),
    ]
      .filter((value) => value.length > 0)
      .join(" "),
    descriptionShort: chosen.short ?? "",
    descriptionLong: chosen.long ?? "",
    parameters: parameters.words,
    /**
     * The row survives a product going away; only this flag drops.
     *
     * Two separate statements have to hold: the product is active FOR US, and
     * it has not gone missing from the source it is mirrored from. A search
     * hit is an implicit "we have this", so both are required - and a deleted
     * product keeps its row, because "we used to sell this" is knowledge
     * worth keeping.
     *
     * THE TEST IS "NOT MISSING", NOT "IS ACTIVE", and the difference is a
     * whole class of products. `mirrorState` is NULL for anything created
     * here (`origin = LOCAL`), because there is no source to mirror. Written
     * as `=== "ACTIVE"` this flag would be false for every locally created
     * product, and the search would silently answer only about the mirrored
     * catalogue - with every test green. CONFLICT stays searchable on
     * purpose: the data is disputed, but "we have this" is still true.
     *
     * FOR A PRODUCT WE OWN THE MIRROR DOES NOT SPEAK AT ALL (T7a): it is frozen, nothing would ever set a MISSING
     * back, and the product may well be in our own shop. `balance()` counts by the same condition.
     */
    isSearchable:
      product.isActive &&
      (product.catalogAuthority === "ACROPORA" ||
        product.mirrorState !== "MISSING"),
    documentVersion: AI_PRODUCT_SEARCH_DOCUMENT_VERSION,
  };
}

/** What the document was built from, for the answer to declare. */
export const AI_PRODUCT_SEARCH_RECIPE = {
  document: AI_PRODUCT_SEARCH_DOCUMENT_VERSION,
  text: AI_PRODUCT_SEARCH_TEXT_VERSION,
} as const;

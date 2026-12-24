/**
 * What one product looks like when it travels to the AI.
 *
 * This is the VERSIONED search projection Balazs's decision asks for, in its
 * first shape. Three rules decided what is in it, and each of them came from
 * a measurement rather than from taste.
 *
 * **1. The source is the raw UNAS snapshot, not our own mirror.** The long
 * description, the parameters and the images live there; the mirror carries
 * only a short description. A projection built on the mirror would silently
 * lose most of what the model could say.
 *
 * **2. Price and stock are STRUCTURED fields, never text.** What a model
 * receives as prose it will rephrase: "12 900 Ft" comes back as "around 13
 * thousand", rounded, or in the wrong currency. A structured field the
 * surface renders is not rephrased by anyone. The argument holds even if the
 * price never changes - it is about the nature of text, not about staleness.
 *
 * **3. The freshness travels with the data.** `lastSyncedAt` and
 * `mirrorState` are part of the projection, because a search result that
 * cannot say how old it is turns a stopped sync into a confident answer.
 *
 * And one thing that is deliberately ABSENT: nothing from `ProductExtension`.
 * That table sits next to the product and holds purchase price and preferred
 * supplier. Whatever enters this projection must be treated as spoken aloud,
 * and those two must never be.
 *
 * **A second absence, recorded here because until now nothing recorded it.**
 * `UnasProductSnapshot` - the table this projection reads from - carries three
 * URL columns: `productUrl` and `sefUrl` (our own shop page) and
 * `manufacturerUrl` (the maker's site). None of them travels, and that is not
 * an oversight to be tidied up later: what the model receives it may repeat,
 * and whether this assistant hands out a link at all is an open business rule
 * rather than a field mapping.
 *
 * `productUrl` in particular is the obvious next addition - a surface will
 * want to link to the product - so the absence needs a sentence rather than
 * silence. **Adding any of the three is a decision against that rule, not a
 * widening of the projection.** A test holds the current state, so the
 * conversation happens before the field does.
 */
export interface AiProductSearchHit {
  productId: string;
  /** The primary variant's SKU. Null when the product has no variant. */
  sku: string | null;
  name: string;
  brand: string | null;
  categories: string[];
  descriptionShort: string | null;
  descriptionLong: string | null;
  /** Raw UNAS parameter block, as stored. Shape is the source's, not ours. */
  /**
   * MELYIK LEIRAS-FORRAST hasznalta ez a talalat: a sajatunkat vagy a
   * tukrozottet. Kimondva, mert enelkul egy helyi szerkesztes hatasa
   * lathatatlan, es egy tarolt itelet nem olvashato vissza.
   */
  descriptionSource: "acropora" | "unas";
  parameters: unknown;
  /**
   * HONNAN JON A PARAMETER-BLOKK, es miert nem eleg, hogy ures.
   *
   * "unas" -- a tukorbol, egeszben. "unas_frozen" -- atvett termek befagyott
   * tukrebol, CSAK a nem avulo nevek (`LASTING_PARAMETERS`). "none" -- nincs
   * mibol epitenunk.
   *
   * A "none" NEM azt jelenti, hogy a termeknek nincsenek parameterei. Jeloles
   * nelkul a hivo a rosszabbik allitast hiszi el, es az nem igaz.
   */
  parametersSource: "unas" | "unas_frozen" | "none";
  variants: Array<{
    sku: string;
    name: string | null;
    /** Our own field, only on a product WE own: the frozen parameter of the same meaning is then left out. */
    manufacturerPartNumber?: string | null;
  }>;
  /**
   * Structured, never folded into the text. Null when we have no price to say
   * - which is a different statement from "it is free". For a product WE own
   * the price is ours (`ownPrice` lists when that is null), never the frozen
   * mirror's.
   *
   * SOURCE AND TIME TRAVEL WITH THE VALUE, and not because it is tidier. The
   * row already carries `lastSyncedAt`, and until now that one field stood for
   * everything on the row. It stops being enough the moment the stock comes
   * from somewhere else than the snapshot: a three-day-old price and a
   * two-minute-old stock would both report the same age, and the reader has no
   * way to tell which number the timestamp belongs to.
   *
   * `source` names whose price it is: "acropora" for a product we own, "unas"
   * for one the shop still does.
   */
  price: {
    net: number | null;
    gross: number | null;
    currency: string | null;
    source: "acropora" | "unas";
    /** "unas": when the sync last wrote it. "acropora": the moment of the answer, read from our live table. */
    at: string | null;
  } | null;
  /**
   * Which number this is matters as much as the number itself, so the source
   * travels with it. The POS already answers "which one counts" in a fixed
   * order - our own stock first, then what UNAS reported. Here the OWNER
   * decides: our own stock (`ownStock`) for a product we own, UNAS's number
   * for the rest. Null means "we do not know", never "none left"; our own
   * zero is said only for variants a stocktake has counted.
   */
  stock: {
    quantity: number | null;
    source: "acropora" | "unas" | "unknown";
    /**
     * When this quantity was last true, per its own source - NOT when the row
     * was written. The snapshot already keeps these apart
     * (`reportedStockSyncedAt` is its own column), and the projection now
     * carries that distinction instead of flattening it.
     */
    at: string | null;
  } | null;
  /**
   * THE SHOP TAKES AN ORDER FOR IT WITH NONE IN STOCK: its page then says "Rendelhető" (Balázs, 2026-08-27). The same rule the shop's own
   * projection sets by (`decideWysiwygBackorder`): everything but a one-off piece. It is no promise of a delivery date, and none in stock is
   * still what `stock` says.
   */
  orderableWhenOut: boolean;
  /**
   * When this product was last written by the sync. This and the two mirror
   * fields below are null for a product WE own: its mirror is frozen, and an
   * old sync date or a MISSING would say something about it that is not true.
   */
  lastSyncedAt: string | null;
  /** ACTIVE, MISSING or CONFLICT - see `missingSince`. */
  mirrorState: string | null;
  /**
   * Set when the product has disappeared from UNAS. Present in the
   * projection on purpose: "we used to carry this, and have not since X" is
   * knowledge, and dropping it silently would throw that knowledge away.
   */
  missingSince: string | null;
  /**
   * THE PRODUCT'S ACCEPTED KNOWLEDGE (Product Knowledge, card 85c38ab1): the
   * product-level, VERIFIED facts whose definition is `aiVisible`, e.g. the
   * three dosing states (`dosingMode`, `dosing`, `dosingGuidance`,
   * `dosingTests`). A rule's fact travels too, marked (acrobot 34936: the rule
   * exists for the AI; the shop gets only a person's).
   *
   * NO URL: `source` is the kind of source (`MANUFACTURER_PAGE`, ...), never
   * its address, and the values are cleaned of any address written in them.
   * The answer names the source by its kind ("a gyártó oldala szerint").
   */
  knowledge: AiProductKnowledgeFact[];
}

export interface AiProductKnowledgeFact {
  field: string;
  value: string;
  unit: string | null;
  /** The evidence's kind (`MANUFACTURER_PAGE`, `SUPPLIER_PAGE`, ...); no address. */
  source: string | null;
  /** A person accepted it (`false`: the rule did, AUTO_V1, not yet confirmed). */
  confirmed: boolean;
}

/**
 * One search, and everything the surface needs to show what was used.
 *
 * The extra fields are not decoration. The internal test surface exists to
 * judge answers, and a judgement is only interpretable if the judge can see
 * what the answer was built from: which products, how many were left out, how
 * old the oldest one is, and which projection shape produced it.
 */
export interface AiProductSearchResult {
  /** Echoed back, so a stored judgement can be read without the request. */
  query: string;
  hits: AiProductSearchHit[];
  /**
   * How many products matched in total, which may exceed `hits.length`.
   * Without it, "no more results" and "we cut the list" look identical.
   */
  totalMatched: number;
  /**
   * The oldest `lastSyncedAt` among the hits. One number that answers "how
   * stale can this answer be at worst". Null when every hit is ours.
   */
  oldestSyncedAt: string | null;
  /** The shape version of this projection. */
  projectionVersion: string;
  /**
   * Whether external addresses were taken out of the descriptions and the parameters' text (card 9d060f5c, R3,
   * behind `AI_PRODUCT_SEARCH_STRIP_LINKS`). A stored judgement about an answer reads it: "the model linked out"
   * means one thing if the text handed it an address, and another if it did not.
   */
  externalLinks: "stripped" | "kept";
}

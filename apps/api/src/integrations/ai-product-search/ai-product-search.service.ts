import { Injectable } from "@nestjs/common";

import {
  AI_PRODUCT_SEARCH_MAX_HITS,
  AI_PRODUCT_SEARCH_PROJECTION_VERSION,
} from "./ai-product-search.config.js";
import {
  AiProductSearchRepository,
  type ProductSearchRow,
} from "./ai-product-search.repository.js";
import {
  chooseDescription,
  chooseParameters,
} from "./ai-product-search.document.js";
import {
  stripExternalLinks,
  stripExternalLinksDeep,
  stripLinksEnabled,
} from "./ai-product-search.links.js";
import { ownPrice, ownStock } from "./ai-product-search.own-offer.js";
import { plainText } from "./ai-product-search.text.js";
import type {
  AiProductSearchHit,
  AiProductSearchResult,
} from "./ai-product-search.types.js";

/** Prisma `Decimal` and friends: anything with a numeric string form. */
function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;

  const parsed = Number(value);

  return Number.isFinite(parsed) ? parsed : null;
}

@Injectable()
export class AiProductSearchService {
  constructor(private readonly repository: AiProductSearchRepository) {}

  async search(input: {
    query: string;
    limit?: number;
  }): Promise<AiProductSearchResult> {
    const query = input.query.trim();
    const limit = Math.min(
      Math.max(input.limit ?? AI_PRODUCT_SEARCH_MAX_HITS, 1),
      AI_PRODUCT_SEARCH_MAX_HITS,
    );

    const { rows, totalMatched } = await this.repository.search(query, limit);
    const strip = stripLinksEnabled();
    const now = new Date();
    const hits = rows.map((row) => this.project(row, now, strip));

    return {
      query,
      hits,
      totalMatched,
      oldestSyncedAt: oldestOf(hits),
      projectionVersion: AI_PRODUCT_SEARCH_PROJECTION_VERSION,
      externalLinks: strip ? "stripped" : "kept",
    };
  }

  /**
   * One row into one projected hit.
   *
   * Written as its own method rather than inline, so that "what the AI is
   * given" is a thing a test can call. A projection that only exists inside a
   * request handler is a projection nobody measures - and this one carries
   * the rule that price and stock stay structured, which is exactly the kind
   * of rule that erodes quietly.
   */
  private project(
    row: ProductSearchRow,
    now: Date,
    strip = false,
  ): AiProductSearchHit {
    const snapshot = row.unasSnapshot;
    /**
     * WE OWN IT: its price and stock are ours, and its mirror is frozen (T7a), so nothing the mirror says about the
     * present (price, stock, sync time, MISSING) goes on as current.
     */
    const ours = row.catalogAuthority === "ACROPORA";
    const chosen = chooseDescription(row);
    const parameters = chooseParameters(row);
    /**
     * R3 (card 9d060f5c): the text the model reads loses every address that is not our own, AFTER the HTML cleaner
     * (an address in an attribute is already gone with its tag). A description left empty by it is null, like one
     * that had nothing to say.
     */
    const text = (value: string | null) => {
      if (!strip || value === null) return value;
      const stripped = stripExternalLinks(value).text;
      return stripped === "" ? null : stripped;
    };
    const net = toNumber(snapshot?.netPrice);
    const gross = toNumber(snapshot?.grossPrice);
    const reported = toNumber(snapshot?.reportedStock);

    return {
      productId: row.id,
      sku: row.variants[0]?.sku ?? null,
      name: row.name,
      brand: row.brand?.name ?? null,
      categories: row.categories.map((entry) => entry.category.name),
      /**
       * Cleaned here rather than passed through, because this is the first
       * place the description leaves our side. What travels from here is
       * treated as spoken aloud, and until now that included the markup:
       * measured on the live catalogue, 774 products carry literal tags
       * while claiming to be plain text. `plainText` looks at the content
       * instead of at that claim - see its own file for why.
       */
      descriptionShort: text(chosen.short),
      descriptionLong: text(chosen.long),
      /**
       * MELYIK LEIRAST HASZNALTUK. A ket forras kozott a tulajdonjog dont, es
       * ha a valasz nem mondja meg, melyiket olvasta, egy tarolt itelet
       * utolag ertelmezhetetlen: "a leiras rossz volt" mast jelent, ha a
       * boltbol jott, es mast, ha valaki itt szerkesztette.
       */
      descriptionSource: chosen.source,
      parameters: strip
        ? stripExternalLinksDeep(parameters.value)
        : parameters.value,
      /**
       * HONNAN JONNEK A PARAMETEREK -- ES MIERT NEM ELEG, HOGY URESEK.
       *
       * Atvett terméknel "unas_frozen" (a befagyott tukor nem avulo nevei)
       * vagy "none": nem azert nincs parameter, mert a termeknek nincsenek,
       * hanem mert nincs mibol epitenunk. A ket allitasbol mas kovetkezik.
       */
      parametersSource: parameters.source,
      variants: row.variants.map((variant) => ({
        sku: variant.sku,
        name: variant.name,
        ...(ours
          ? { manufacturerPartNumber: variant.manufacturerPartNumber }
          : {}),
      })),
      /**
       * Null when the snapshot carries no price at all, which is a different
       * statement from "it costs zero" - and the only one of the two that is
       * honest when we simply do not know.
       */
      price: ours
        ? ownPrice(row.variants, now)
        : net === null && gross === null
          ? null
          : {
              net,
              gross,
              currency: snapshot?.currency ?? null,
              source: "unas" as const,
              at: snapshot?.updatedAt?.toISOString() ?? null,
            },
      /**
       * Our own stock for a product we own; the UNAS-reported quantity for
       * the rest, and the projection SAYS so rather than presenting it as
       * ours.
       *
       * THE TIME IS THE SNAPSHOT'S OWN STOCK TIME, not the row's. Those are
       * two different moments: a sync can rewrite the row while the reported
       * quantity stays as old as it was, and `reportedStockSyncedAt` exists
       * precisely because the schema already made that distinction. Reading
       * `lastSyncedAt` here would quietly report the newer of the two.
       */
      stock: ours
        ? ownStock(
            {
              stockTracked: row.stockTracked,
              isPackage: snapshot?.isPackageProduct ?? false,
            },
            row.variants,
            now,
          )
        : reported === null
          ? null
          : {
              quantity: reported,
              source: "unas" as const,
              at: snapshot?.reportedStockSyncedAt?.toISOString() ?? null,
            },
      orderableWhenOut: !row.uniquePiece,
      lastSyncedAt: ours ? null : (row.lastSyncedAt?.toISOString() ?? null),
      mirrorState: ours ? null : row.mirrorState,
      missingSince: ours ? null : (row.missingSince?.toISOString() ?? null),
      knowledge: (row.knowledgeFacts ?? []).flatMap((fact) => {
        // cleaned like a description, and no address written in it either
        const cleaned = plainText(fact.value)
          ?.replace(/https?:\/\/\S+|www\.\S+/gi, "")
          .replace(/\s+/g, " ")
          .trim();
        // R3: with the switch on, the full recognition too (a bare domain, a bracketed one), our own kept
        const value =
          strip && cleaned ? stripExternalLinks(cleaned).text : cleaned;
        return value
          ? [
              {
                field: fact.field,
                value,
                unit: fact.unit,
                source: fact.fieldResult.sourceType,
                confirmed: fact.acceptedByRule === null,
              },
            ]
          : [];
      }),
    };
  }
}

/**
 * The oldest sync time among the hits.
 *
 * One number that answers "how stale can this answer be at worst". A stopped
 * sync otherwise produces confident answers from old data, and nothing on the
 * screen would show it.
 */
function oldestOf(hits: AiProductSearchHit[]): string | null {
  const stamps = hits
    .map((hit) => hit.lastSyncedAt)
    .filter((value): value is string => value !== null)
    .sort();

  return stamps[0] ?? null;
}

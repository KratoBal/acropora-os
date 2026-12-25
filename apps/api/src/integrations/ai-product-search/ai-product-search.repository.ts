import { Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";

import { findMainWarehouse } from "../../common/warehouse.util.js";
import { CORRECTED_COUNT_LINE } from "../../inventory/counted-variant.js";
import { AI_PRODUCT_SEARCH_MAX_HITS } from "./ai-product-search.config.js";
import {
  asksOnlyAboutServices,
  everyWord,
  onlyAsks,
  piecesFirst,
  questionPieces,
  sizedDevice,
  type QuestionPiece,
} from "./ai-product-search.query.js";
import {
  acceptedPages,
  doseStands,
  type DoseResult,
} from "./ai-product-search.disputed-dose.js";
import {
  modeAllowsDose,
  type LatestModeResult,
  type ModeFact,
} from "./ai-product-search.dosing-mode.js";
import type { OwnOfferVariant } from "./ai-product-search.own-offer.js";

/**
 * One product row, exactly as much of it as the projection needs.
 *
 * The select list IS the boundary of this feature, the same way it is in
 * `AiUserContextRepository`. What is not selected cannot be returned by
 * accident, and here that matters more than usual: `ProductExtension` sits
 * one relation away and holds purchase price and preferred supplier. A
 * generous `include` would carry both into a model context, and whatever
 * reaches a model context must be treated as spoken aloud.
 */
export interface ProductSearchRow {
  id: string;
  name: string;
  /** A forrásválasztás két bemenete - lásd `chooseDescription`. */
  catalogAuthority: string | null;
  description: string | null;
  mirrorState: string | null;
  missingSince: Date | null;
  lastSyncedAt: Date | null;
  brand: { name: string } | null;
  categories: Array<{ category: { name: string } }>;
  /** Without stock tracking the product has no stock to say. */
  stockTracked: boolean;
  variants: Array<
    OwnOfferVariant & {
      sku: string;
      name: string | null;
      manufacturerPartNumber: string | null;
    }
  >;
  unasSnapshot: {
    isPackageProduct: boolean;
    descriptionShort: string | null;
    descriptionLong: string | null;
    parameters: unknown;
    netPrice: unknown;
    grossPrice: unknown;
    currency: string | null;
    reportedStock: unknown;
    /** When the reported quantity was last synced - its own time, not the row's. */
    reportedStockSyncedAt: Date | null;
    /** When the snapshot row was last written; the price's time. */
    updatedAt: Date;
  } | null;
  /**
   * The accepted facts the projection may show (VERIFIED, product-level, an
   * `aiVisible` definition, and no disputed `dosing`, see `withoutTheirDose`);
   * absent in a row built before Product Knowledge.
   */
  knowledgeFacts?: Array<{
    field: string;
    value: string | null;
    unit: string | null;
    acceptedByRule: string | null;
    fieldResult: { sourceType: string | null };
  }>;
}

/** The finished checks' results of a field, as the knowledge service reads them. */
const finishedResultsOf = (field: string, productIds: readonly string[]) =>
  ({
    field,
    check: {
      productId: { in: [...productIds] },
      run: { status: { in: ["COMPLETED", "LIMIT_REACHED"] } },
    },
  }) satisfies Prisma.ProductEnrichmentFieldResultWhereInput;
const NEWEST_FIRST = [
  { check: { checkedAt: "desc" } },
  { id: "desc" },
] satisfies Prisma.ProductEnrichmentFieldResultOrderByWithRelationInput[];

@Injectable()
export class AiProductSearchRepository extends Repository {
  constructor() {
    super(prisma);
  }

  /**
   * Finds products whose name or description mentions the query.
   *
   * **This is deliberately the simplest possible matcher, and it is going to
   * be replaced.** Balazs's decision names PostgreSQL full-text as the first
   * search engine, with the requirement that it stay swappable for a vector
   * or hybrid search later. That engine is not built yet: the extension
   * inventory on the live instance is still being measured, and building a
   * matcher against an unmeasured instance is how one ends up with a migration
   * nobody can run.
   *
   * What matters is that the ENDPOINT and the PROJECTION do not care. A
   * caller sees the same shape whichever matcher is behind it, which is
   * exactly what "swappable" has to mean in practice - otherwise the word is
   * a promise rather than a property.
   */
  async search(
    query: string,
    limit: number,
  ): Promise<{ rows: ProductSearchRow[]; totalMatched: number }> {
    /**
     * THE ENGINE, BEHIND ITS OWN BOUNDARY.
     *
     * What comes back from here is a ranked list of `{ productId, score }`
     * and nothing else - the engine never sees a price, a stock level or a
     * purchase cost, and the projection never learns HOW a product was found.
     * A different engine tomorrow answers the same two questions.
     */
    const ranked = await this.rank(query, limit);

    if (ranked.rows.length === 0)
      return { rows: [], totalMatched: ranked.totalMatched };

    const order = new Map(
      ranked.rows.map((row, index) => [row.productId, index]),
    );

    /**
     * Only what the shop can actually be asked about.
     *
     * `isActive` and `mirrorState` are two different statements: a product
     * can be active for us and missing from the source. A search result must
     * satisfy both, because it is an implicit "we have this".
     */
    const where = { id: { in: ranked.rows.map((row) => row.productId) } };

    // read only: with no warehouse yet there is no stock row either, and nothing is created here
    const warehouse = await findMainWarehouse(this.database);

    const select = {
      id: true,
      name: true,
      stockTracked: true,
      /**
       * A forrásválasztáshoz, nem a válaszhoz: ez a kettő dönti el, hogy a
       * SAJÁT leírásunk vagy a tükrözött megy-e a modell elé.
       */
      catalogAuthority: true,
      description: true,
      mirrorState: true,
      missingSince: true,
      lastSyncedAt: true,
      brand: { select: { name: true } },
      categories: { select: { category: { select: { name: true } } } },
      variants: {
        select: {
          sku: true,
          name: true,
          manufacturerPartNumber: true,
          // the own price and stock (`ownPrice`, `ownStock`); named one by one, like everything in this list
          sellingGrossPrice: true,
          sellingPriceCurrency: true,
          sellingSaleGrossPrice: true,
          sellingSaleStartsAt: true,
          sellingSaleEndsAt: true,
          vatRate: true,
          stockItems: {
            where: {
              warehouseId: warehouse?.id ?? "",
              locationId: null,
              lotId: null,
            },
            select: { onHand: true, reserved: true },
          },
          // only whether there is one: a zero is said only for a counted variant
          inventoryCountLines: {
            where: CORRECTED_COUNT_LINE,
            select: { id: true },
            take: 1,
          },
        },
        where: { isActive: true },
        orderBy: { sku: "asc" as const },
      },
      // Product Knowledge (card 85c38ab1): the accepted facts, product-level and
      // VERIFIED; the source's KIND only, never its address (`sourceRef`)
      knowledgeFacts: {
        where: { scopeKey: "", status: "VERIFIED" },
        orderBy: { field: "asc" as const },
        select: {
          field: true,
          value: true,
          unit: true,
          acceptedByRule: true,
          fieldResult: { select: { sourceType: true } },
        },
      },
      unasSnapshot: {
        select: {
          descriptionShort: true,
          descriptionLong: true,
          parameters: true,
          netPrice: true,
          grossPrice: true,
          currency: true,
          reportedStock: true,
          reportedStockSyncedAt: true,
          isPackageProduct: true,
          updatedAt: true,
        },
      },
    };

    /**
     * The total is counted separately, and it is not decoration: without it,
     * "there were no more results" and "we cut the list at ten" look
     * identical to the surface, and the person judging the answer cannot tell
     * a thin catalogue from a narrow window.
     */
    const [found, visible] = await Promise.all([
      this.database.product.findMany({ where, select }),
      // only what the definitions let the AI see (`aiVisible`), today
      this.database.attributeDefinition.findMany({
        where: { aiVisible: true, isActive: true },
        select: { key: true },
      }),
    ]);
    const aiKeys = new Set(visible.map((d) => d.key));
    const shown = (found as ProductSearchRow[]).map((row) => ({
      ...row,
      knowledgeFacts: (row.knowledgeFacts ?? []).filter((f) =>
        aiKeys.has(f.field),
      ),
    }));
    const doses = shown.flatMap((row) =>
      row.knowledgeFacts
        .filter((f) => f.field === "dosing")
        .map((f) => ({ id: row.id, byRule: f.acceptedByRule !== null })),
    );
    const noDose = await this.withoutTheirDose(
      doses.map((d) => d.id),
      doses.filter((d) => d.byRule).map((d) => d.id),
    );
    const rows = shown.map((row) =>
      noDose.has(row.id)
        ? {
            ...row,
            knowledgeFacts: row.knowledgeFacts.filter(
              (f) => f.field !== "dosing",
            ),
          }
        : row,
    );

    /**
     * A MOTOR SORRENDJE DÖNT, NEM AZ ADATBÁZISÉ.
     *
     * A `findMany` az azonosítókra szűr, és a visszaadott sorrendje nem
     * definiált. Ha itt nem rendeznénk vissza, a rangsor - a lépés egyetlen
     * érdemi terméke - némán elveszne, és a találatok látszólag helyesek
     * maradnának.
     */
    const ordered = [...(rows as ProductSearchRow[])].sort(
      (left, right) =>
        (order.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(right.id) ?? Number.MAX_SAFE_INTEGER),
    );

    return { rows: ordered, totalMatched: ranked.totalMatched };
  }

  /**
   * Of the products with a dose to say, the ones it must not be said for: their
   * `dosingMode` is disputed (`modeAllowsDose`), or a later run disputes a dose
   * only the rule accepted (`doseStands`). The select above reads only VERIFIED
   * facts, and shows neither.
   */
  private async withoutTheirDose(
    productIds: readonly string[],
    byRule: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (productIds.length === 0) return new Set();
    const [disputedMode, disputedDose] = await Promise.all([
      this.withDisputedMode(productIds),
      this.withDisputedDose(byRule),
    ]);
    return new Set([...disputedMode, ...disputedDose]);
  }

  private async withDisputedMode(
    productIds: readonly string[],
  ): Promise<string[]> {
    const [facts, results] = await Promise.all([
      this.database.productKnowledgeFact.findMany({
        where: {
          productId: { in: [...productIds] },
          scopeKey: "",
          field: "dosingMode",
        },
        select: {
          productId: true,
          status: true,
          value: true,
          acceptedByRule: true,
        },
      }),
      this.database.productEnrichmentFieldResult.findMany({
        where: finishedResultsOf("dosingMode", productIds),
        orderBy: NEWEST_FIRST,
        select: {
          status: true,
          value: true,
          check: { select: { productId: true } },
        },
      }),
    ]);
    const fact = new Map<string, ModeFact>(facts.map((f) => [f.productId, f]));
    // a run that found no mode says nothing of it: it does not end a dispute
    const latest = new Map<string, LatestModeResult>();
    for (const result of results)
      if (result.status !== "MISSING" && !latest.has(result.check.productId))
        latest.set(result.check.productId, result);
    return productIds.filter(
      (id) => !modeAllowsDose(fact.get(id) ?? null, latest.get(id) ?? null),
    );
  }

  private async withDisputedDose(
    productIds: readonly string[],
  ): Promise<string[]> {
    if (productIds.length === 0) return [];
    const [facts, results] = await Promise.all([
      this.database.productKnowledgeFact.findMany({
        where: {
          productId: { in: [...productIds] },
          scopeKey: "",
          field: "dosing",
        },
        select: {
          productId: true,
          value: true,
          acceptedByRule: true,
          // the pages' addresses stay here: only the decision leaves
          fieldResult: { select: { evidence: true } },
        },
      }),
      this.database.productEnrichmentFieldResult.findMany({
        where: finishedResultsOf("dosing", productIds),
        orderBy: NEWEST_FIRST,
        select: {
          status: true,
          value: true,
          check: {
            select: {
              productId: true,
              fetches: {
                where: { outcome: "FETCHED" },
                select: { url: true },
              },
            },
          },
        },
      }),
    ]);
    const byProduct = new Map<string, DoseResult[]>();
    for (const { status, value, check } of results)
      byProduct.set(check.productId, [
        ...(byProduct.get(check.productId) ?? []),
        { status, value, read: check.fetches.map((f) => f.url) },
      ]);
    return facts
      .filter(
        (fact) =>
          !doseStands(
            {
              value: fact.value,
              acceptedByRule: fact.acceptedByRule,
              pages: acceptedPages(fact.fieldResult.evidence),
            },
            byProduct.get(fact.productId) ?? [],
          ),
      )
      .map((fact) => fact.productId);
  }

  /**
   * A rangsor, és semmi más.
   *
   * Nyers SQL, mert a Prisma nem ismeri a `tsvector` típust és a
   * `ts_rank_cd` függvényt. A rendezés harmadik és negyedik kulcsa nem
   * díszítés: azonos pontszámnál a sorrendnek megismételhetőnek kell lennie,
   * különben két futás összehasonlíthatatlan - és a belső tesztfelület
   * pontosan összehasonlításra való.
   */
  private async rank(
    query: string,
    limit: number,
  ): Promise<{
    rows: Array<{ productId: string; score: number }>;
    totalMatched: number;
  }> {
    const terms = everyWord(query);

    /**
     * Üres kérdésre üres válasz, hívás nélkül. A `to_tsquery` egy üres
     * kifejezésre hibát dob, és egy hibaüzenet ugyanolyan üres eredmény,
     * csak drágábban és zajosabban.
     */
    if (terms.length === 0 || onlyAsks(query) || asksOnlyAboutServices(query))
      return { rows: [], totalMatched: 0 };

    /**
     * MINDEN SZO PREFIXKENT MEGY BE, ES EZ EGY MERT HIANYT POTOL.
     *
     * A magyar Snowball szotar ugyanannak a szonak a ket alakjabol KET
     * KULONBOZO tovet kepez, mert a szovegi `-m`-et is ragnak nezi:
     *
     *     to_tsvector('acropora_hu','Akvarium')  -> 'akvariu'
     *     to_tsvector('acropora_hu','Akvariumi') -> 'akvarium'
     *
     * Pontos toillesztessel tehat az „akvarium" kerdes NEM talalja meg az
     * „Akvariumi kavics" terméket - a hiba pedig nema, mert a kereses ilyenkor
     * is ad talalatokat, csak kevesebbet. Mérve a proba-katalóguson: pontos
     * illesztéssel 2, prefixszel 4, és a katalógusból KÜLÖN számolt szám is 4.
     *
     * A prefix a szó VÉGÉT hagyja szabadon, tehát pontosan azt a ragozást
     * fedi le, amit a szótár egyenetlenül vág le. Ára van: a rövid szó tágabb
     * halmazt fog. Ezt vállaljuk, mert a modell teljes szavakat ír be, és egy
     * termékkeresésnél a kimaradó találat drágább, mint egy tágabb lista.
     */
    const expression = terms.map((word) => `${word}:*`).join(" & ");
    const take = Math.min(limit, AI_PRODUCT_SEARCH_MAX_HITS);

    // "hűtő 300 literhez": the coolers made for so many, when there are any
    const sized = sizedDevice(query);
    if (sized.length > 0) {
      const made = await this.matchPieces(sized, take);
      if (made.totalMatched > 0) return made;
    }

    // the words that ask are not the product's, and a size is one word or two: without the first and with both ways of the second, first
    const first = piecesFirst(query);
    if (first.length > 0) {
      const beside = await this.matchPieces(first, take);
      if (beside.totalMatched > 0) return beside;
    }

    const found = await this.match(
      Prisma.sql`to_tsquery('acropora_hu', ${expression})`,
      take,
    );
    if (found.totalMatched > 0) return found;

    // nothing holds every word: its pieces, split the way the index splits them, unless the same ones were just asked for
    const pieces = questionPieces(query);
    if (pieces.length === 0 || JSON.stringify(pieces) === JSON.stringify(first))
      return found;
    return this.matchPieces(pieces, take);
  }

  /** The products that hold every piece. */
  private async matchPieces(
    pieces: readonly QuestionPiece[],
    take: number,
  ): Promise<{
    rows: Array<{ productId: string; score: number }>;
    totalMatched: number;
  }> {
    return this.match(
      Prisma.join(
        pieces.map(
          (piece) =>
            Prisma.sql`(${Prisma.join(
              [
                ...piece.texts.map(
                  (text) => Prisma.sql`plainto_tsquery('acropora_hu', ${text})`,
                ),
                Prisma.sql`to_tsquery('acropora_hu', ${piece.beginnings})`,
              ],
              " || ",
            )})`,
        ),
        " && ",
      ),
      take,
    );
  }

  /** The ranked rows of one search expression, and how many there are in all. */
  private async match(
    expression: Prisma.Sql,
    take: number,
  ): Promise<{
    rows: Array<{ productId: string; score: number }>;
    totalMatched: number;
  }> {
    const [rows, counted] = await Promise.all([
      this.database.$queryRaw<Array<{ productId: string; score: number }>>`
        SELECT "productId", ts_rank_cd("searchVector", query) AS score
        FROM "AiProductSearchDocument", (SELECT ${expression} AS query) AS asked
        WHERE "isSearchable" AND "searchVector" @@ query
        ORDER BY score DESC, title ASC, "productId" ASC
        LIMIT ${take}
      `,
      this.database.$queryRaw<Array<{ total: bigint }>>`
        SELECT count(*) AS total
        FROM "AiProductSearchDocument", (SELECT ${expression} AS query) AS asked
        WHERE "isSearchable" AND "searchVector" @@ query
      `,
    ]);

    return {
      rows,
      totalMatched: Number(counted[0]?.total ?? 0),
    };
  }
}

import { Inject, Injectable, Optional } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import {
  huLayoutScanCandidate,
  type PosProductSearchResult,
} from "@acropora/types";

import { everyWordIn, searchWords } from "../common/search-words.js";
import {
  ensureMainWarehouse,
  type WarehouseLookupDatabase,
} from "../common/warehouse.util.js";
import { availableToSell } from "../inventory/available-to-sell.js";
import type { MirrorPriceRow } from "../integrations/medusa/medusa-price-source.js";
import {
  TILL_OWN_PRICE_SELECT,
  TILL_SEARCH_PRODUCTS,
  tillMirrorPrice,
  tillOwnPrice,
  type TillOwnPriceFacts,
} from "./pos-sellable.js";

const SEARCH_RESULT_LIMIT = 20;

/**
 * Az egyetlen találat `exactSku`, ha a keresett szöveg pontosan a cikkszáma vagy az egyik vonalkódja (kis-nagybetű nélkül). Több találatnál sosem, akkor sem, ha ugyanaz a vonalkód
 * több változaton áll: a felület nem találgat, melyiket tegye a kosárba (kártya c25099cd). Ár nélküli (vagy 0 forintos) tétel sem megy a kosárba magától.
 */
function markExactSku(
  results: PosProductSearchResult[],
  typed: string,
  barcodes: readonly string[],
): PosProductSearchResult[] {
  const wanted = typed.trim().toLowerCase();
  // egy el nem adható találat nem megy a kosárba magától: a listában marad, a hiányával
  if (
    results.length !== 1 ||
    ![results[0]!.sku, ...barcodes].some(
      (code) => code.toLowerCase() === wanted,
    ) ||
    results[0]!.unsellableReason ||
    // no price is not 0 Ft: only an Acropora-mastered one says why, a UNAS-mastered one just has none
    !Number(results[0]!.grossPrice)
  )
    return results;
  return [{ ...results[0]!, exactSku: true }];
}

export interface PosProductSearchDatabase extends WarehouseLookupDatabase {
  productVariant: {
    findMany(args: unknown): Promise<
      Array<
        TillOwnPriceFacts & {
          id: string;
          productId: string;
          sku: string;
          name: string | null;
          unit: string;
          vatRate: Prisma.Decimal | null;
          barcodes?: Array<{ code: string }>;
          unasReportedStock: Prisma.Decimal | null;
          unasVariantExtraGrossPrice: Prisma.Decimal | null;
          product: {
            name: string;
            catalogAuthority: "UNAS" | "ACROPORA" | null;
            stockTracked: boolean;
            unasSnapshot:
              | (MirrorPriceRow & {
                  vatRate: Prisma.Decimal | null;
                  reportedStock: Prisma.Decimal | null;
                  isPackageProduct: boolean;
                })
              | null;
          };
        }
      >
    >;
  };
  stockItem: {
    findMany(args: unknown): Promise<
      Array<{
        variantId: string;
        onHand: Prisma.Decimal;
        reserved?: Prisma.Decimal;
      }>
    >;
  };
}

export const POS_PRODUCT_SEARCH_DATABASE = Symbol(
  "POS_PRODUCT_SEARCH_DATABASE",
);

@Injectable()
export class PosProductSearchRepository extends Repository {
  private readonly searchDatabase: PosProductSearchDatabase;

  constructor(
    @Optional()
    @Inject(POS_PRODUCT_SEARCH_DATABASE)
    searchDatabase?: PosProductSearchDatabase,
  ) {
    super(prisma);
    this.searchDatabase =
      searchDatabase ?? (prisma as unknown as PosProductSearchDatabase);
  }

  /**
   * A KERESÉS, ÉS A PÉNZTÁRI OLVASÓ (QR-lap, Balázs 2026-12-12 19:21 UTC). A magyar kiosztású Macen az amerikai olvasó a `0` helyén `ö`-t, a `-` helyén `ü`-t ír (`huLayoutScanCandidate`, acrobot 65688): a
   * `ACR-L-000123` cikkszám `ACRüLüööö123` alakban érkezik. A beírt szöveget keressük először; ha nincs találat, a visszafordított alakkal próbáljuk. Ha a (visszafordított) szöveg PONTOSAN egy változat
   * cikkszáma, az a találat `exactSku`: a felület ezt az egyet rögtön a kosárba teszi (csippantás = egy sor).
   */
  async search(query: string): Promise<PosProductSearchResult[]> {
    const direct = await this.searchOnce(query);
    if (direct.length > 0) return direct;
    const candidate = huLayoutScanCandidate(query);
    if (candidate === null) return [];
    return this.searchOnce(candidate);
  }

  private async searchOnce(query: string): Promise<PosProductSearchResult[]> {
    const words = searchWords(query);
    if (words.length === 0) return [];

    const warehouse = await ensureMainWarehouse(this.searchDatabase);

    const variants = await this.searchDatabase.productVariant.findMany({
      where: {
        isActive: true,
        // mit talál a pénztár: `pos-sellable.ts`
        OR: [...TILL_SEARCH_PRODUCTS],
        // word by word (card 2c24953c): a stored double space or zero-width space no longer hides a name typed with single spaces
        AND: everyWordIn<Prisma.ProductVariantWhereInput>(words, (word) => [
          { sku: { contains: word, mode: "insensitive" } },
          { product: { name: { contains: word, mode: "insensitive" } } },
          { barcodes: { some: { code: { contains: word } } } },
        ]),
      },
      select: {
        id: true,
        productId: true,
        sku: true,
        name: true,
        unit: true,
        vatRate: true,
        ...TILL_OWN_PRICE_SELECT,
        unasReportedStock: true,
        unasVariantExtraGrossPrice: true,
        barcodes: { select: { code: true } },
        product: {
          select: {
            name: true,
            catalogAuthority: true,
            stockTracked: true,
            unasSnapshot: {
              select: {
                grossPrice: true,
                currency: true,
                saleGrossPrice: true,
                saleStartsAt: true,
                saleEndsAt: true,
                vatRate: true,
                reportedStock: true,
                isPackageProduct: true,
              },
            },
          },
        },
      },
      orderBy: { sku: "asc" },
      take: SEARCH_RESULT_LIMIT,
    });
    if (variants.length === 0) return [];

    const stockItems = await this.searchDatabase.stockItem.findMany({
      where: {
        warehouseId: warehouse.id,
        locationId: null,
        lotId: null,
        variantId: { in: variants.map((variant) => variant.id) },
      },
      select: { variantId: true, onHand: true, reserved: true },
    });
    const availableByVariant = new Map(
      stockItems.map((item) => [item.variantId, availableToSell(item)]),
    );

    const now = new Date();
    const results = variants.map((variant) => {
      // készletsor nélkül a UNAS jelentése csak a UNAS-gazdájú terméknél él; az átvetté befagyott, ott 0
      const currentStock =
        availableByVariant.get(variant.id) ??
        (variant.product.catalogAuthority === "ACROPORA"
          ? null
          : (variant.unasReportedStock ??
            variant.product.unasSnapshot?.reportedStock)) ??
        new Prisma.Decimal(0);
      const vatRate =
        variant.vatRate ?? variant.product.unasSnapshot?.vatRate ?? null;
      const untracked =
        variant.product.catalogAuthority === "ACROPORA" &&
        !variant.product.stockTracked;
      // Acropora-gazdájú: a SAJÁT ár (átvett terméknél a tükör befagyott). UNAS-gazdájú: a régi bolt mai ára, a futó akcióval és a felárral.
      const own =
        variant.product.catalogAuthority === "ACROPORA"
          ? tillOwnPrice(variant, vatRate, now)
          : null;
      const price =
        own ??
        tillMirrorPrice(
          variant.product.unasSnapshot,
          variant.unasVariantExtraGrossPrice,
          now,
        );
      return {
        variantId: variant.id,
        productId: variant.productId,
        sku: variant.sku,
        productName: variant.name ?? variant.product.name,
        unit: variant.unit,
        vatRate: vatRate ? vatRate.toString() : null,
        grossPrice: price.grossPrice?.toString() ?? null,
        ...(price.regularGrossPrice
          ? { regularGrossPrice: price.regularGrossPrice.toString() }
          : {}),
        currentStock: currentStock.toString(),
        // Exactly the flag used by PosSaleRepository.currentStock when
        // resolving stockComponents; do not infer packages from SKU/name.
        isPackageProduct: Boolean(
          variant.product.unasSnapshot?.isPackageProduct,
        ),
        ...(untracked ? { stockTracked: false } : {}),
        ...(own?.unsellableReason
          ? { unsellableReason: own.unsellableReason }
          : {}),
      };
    });
    return markExactSku(
      results,
      query,
      (variants[0]!.barcodes ?? []).map((barcode) => barcode.code),
    );
  }
}

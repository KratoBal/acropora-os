import { Inject, Injectable, Optional } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import type { PosProductSearchResult } from "@acropora/types";

import { everyWordIn, searchWords } from "../common/search-words.js";
import {
  ensureMainWarehouse,
  type WarehouseLookupDatabase,
} from "../common/warehouse.util.js";
import { availableToSell } from "../inventory/available-to-sell.js";

const SEARCH_RESULT_LIMIT = 20;

export interface PosProductSearchDatabase extends WarehouseLookupDatabase {
  productVariant: {
    findMany(args: unknown): Promise<
      Array<{
        id: string;
        productId: string;
        sku: string;
        name: string | null;
        unit: string;
        vatRate: Prisma.Decimal | null;
        unasReportedStock: Prisma.Decimal | null;
        product: {
          name: string;
          unasSnapshot: {
            grossPrice: Prisma.Decimal | null;
            vatRate: Prisma.Decimal | null;
            reportedStock: Prisma.Decimal | null;
            isPackageProduct: boolean;
          } | null;
        };
      }>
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

  async search(query: string): Promise<PosProductSearchResult[]> {
    const words = searchWords(query);
    if (words.length === 0) return [];

    const warehouse = await ensureMainWarehouse(this.searchDatabase);

    const variants = await this.searchDatabase.productVariant.findMany({
      where: {
        isActive: true,
        // A helyi termék POS-csatornája még nincs külön engedélyezhetően
        // modellezve. Addig csak az UNAS-kezelésű webshoptermékek jelenhetnek
        // meg a POS-ban; a beszerzési kereső ettől függetlenül mindkettőt
        // látja.
        product: { isActive: true, catalogAuthority: "UNAS" },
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
        unasReportedStock: true,
        product: {
          select: {
            name: true,
            unasSnapshot: {
              select: {
                grossPrice: true,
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

    return variants.map((variant) => {
      const currentStock =
        availableByVariant.get(variant.id) ??
        variant.unasReportedStock ??
        variant.product.unasSnapshot?.reportedStock ??
        new Prisma.Decimal(0);
      const vatRate =
        variant.vatRate ?? variant.product.unasSnapshot?.vatRate ?? null;
      return {
        variantId: variant.id,
        productId: variant.productId,
        sku: variant.sku,
        productName: variant.name ?? variant.product.name,
        unit: variant.unit,
        vatRate: vatRate ? vatRate.toString() : null,
        grossPrice:
          variant.product.unasSnapshot?.grossPrice?.toString() ?? null,
        currentStock: currentStock.toString(),
        // Exactly the flag used by PosSaleRepository.currentStock when
        // resolving stockComponents; do not infer packages from SKU/name.
        isPackageProduct: Boolean(
          variant.product.unasSnapshot?.isPackageProduct,
        ),
      };
    });
  }
}

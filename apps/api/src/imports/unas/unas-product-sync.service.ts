import { Injectable } from "@nestjs/common";
import type {
  CanonicalUnasProduct,
  UnasApiCategory,
  UnasApiStock,
  UnasProductSyncSummary,
} from "@acropora/types";

import { unasVariantKey } from "../../common/unas-variant.util.js";

import { UnasApiClient } from "./unas-api.client.js";
import { UnasProductCanonicalizer } from "./unas-product-canonicalizer.js";
import { UnasProductSyncDiffEngine } from "./unas-product-sync-diff.engine.js";
import { UnasProductSyncRepository } from "./unas-product-sync.repository.js";
import { assertUnasImportOn } from "./unas-import-switch.js";

const OVERLAP_MS = 120_000;
const DEFAULT_PAGE_SIZE = 500;

@Injectable()
export class UnasProductSyncService {
  constructor(
    private readonly api: UnasApiClient,
    private readonly canonicalizer: UnasProductCanonicalizer,
    private readonly diffEngine: UnasProductSyncDiffEngine,
    private readonly repository: UnasProductSyncRepository,
  ) {}

  /**
   * A TELJES OSSZEVETES NEM UJ MECHANIZMUS, HANEM EGY MEGLEVO AG ELERHETOVE TETELE.
   *
   * A `kind: cursor ? "INCREMENTAL" : "FULL"` sor ota letezik a teljes ag: ha
   * nincs kurzor, a `windowStart` `null` lesz, es a letoltes `timeStart` nelkul
   * megy, tehat MINDENT vegignez. Csak epp egyetlen modon allt elo, az ELSO
   * futaskor -- egy egyszer felallt rendszerben tehat soha tobbe nem futott le.
   *
   * MIERT KELL, ES MIERT NEM A TORLES MIATT. A diff motor a `canonicalHash`
   * mezot hasonlitja, es az a TELJES `UnasApiProduct` objektumbol keszul. Amikor
   * MI MAGUNK bovitjuk a kliens kinyereset egy uj mezovel -- ami minden
   * migracios szeletnel megtortenik --, egyszerre mozdul el MINDEN termek hash-e.
   * A napi futas viszont csak azokat hozza be, amik az ablakba esnek: a tobbi
   * tukor-sor REGI marad, hatarido nelkul, es a kovetkezmeny nem hibauzenet,
   * hanem egy hihetoen kitoltott mezo, ami ervenyesnek latszik.
   *
   * MIERT KAPCSOLO ES NEM A KURZOR TORLESE. A kurzor-sor torlese ALLAPOT-IRAS:
   * ha a futas kozben elhasal, a kurzor mar nincs meg, tehat a KOVETKEZO
   * UTEMEZETT futas is teljes lenne, keretlenul. Ez a kapcsolo nem nyul a tarolt
   * allapothoz.
   *
   * ES SEHOVA NINCS BEKOTVE. Nincs utemezes es nincs indulaskori futas: az
   * alapertelmezes a mai viselkedes, es teljes futas CSAK akkor indul, ha valaki
   * kifejezetten azt keri. A ket teves irany ara nem egyforma -- egy elmaradt
   * teljes futas HANGOS (valaki eszreveszi, hogy regi az adat), egy keretlen
   * viszont tobbszoros terhelest tesz az UNAS fele olyankor, amikor senki nem
   * szamit ra.
   */
  async runIncremental(
    token: string,
    windowEnd = new Date(),
    pageSize = DEFAULT_PAGE_SIZE,
    teljesOsszevetes = false,
  ): Promise<UnasProductSyncSummary> {
    assertUnasImportOn();
    const cursor = teljesOsszevetes ? null : await this.repository.getCursor();
    const stockCursor = teljesOsszevetes
      ? null
      : await this.repository.getStockCursor();
    const windowStart = cursor ? new Date(cursor.getTime() - OVERLAP_MS) : null;
    const stockWindowStart = stockCursor
      ? new Date(stockCursor.getTime() - OVERLAP_MS)
      : null;
    const runId = await this.repository.createRun({
      kind: cursor ? "INCREMENTAL" : "FULL",
      windowStart,
      windowEnd,
    });
    try {
      const categories = await this.downloadCategories(
        runId,
        token,
        windowStart,
        windowEnd,
        pageSize,
      );
      const products = await this.downloadProducts(
        runId,
        token,
        windowStart,
        windowEnd,
        pageSize,
        "live",
      );
      const deletedProducts = await this.downloadProducts(
        runId,
        token,
        windowStart,
        windowEnd,
        pageSize,
        "deleted",
      );
      const stocks = await this.downloadStocks(
        runId,
        token,
        stockWindowStart,
        pageSize,
      );
      this.assertUniqueSourceIdentity(products);
      const snapshots = await this.repository.identitySnapshots();
      const diffs = this.diffEngine.diff(products, snapshots);
      if (diffs.some((diff) => diff.action === "CONFLICT"))
        throw new Error("UNAS_PRODUCT_IDENTITY_CONFLICT");
      return await this.repository.apply(
        runId,
        diffs,
        windowStart,
        windowEnd,
        categories,
        deletedProducts.map((product) => product.externalId),
        stocks,
      );
    } catch (error) {
      const errorCode =
        error instanceof Error ? error.message : "UNAS_PRODUCT_SYNC_FAILED";
      await this.repository.markFailed(runId, errorCode);
      throw error;
    }
  }

  private async downloadStocks(
    runId: string,
    token: string,
    windowStart: Date | null,
    pageSize: number,
  ): Promise<UnasApiStock[]> {
    const byIdentity = new Map<string, UnasApiStock>();
    for (let limitStart = 0; ; limitStart += pageSize) {
      const page = await this.api.getStockPage(token, {
        timeStart: windowStart
          ? Math.floor(windowStart.getTime() / 1000)
          : undefined,
        limitStart,
        limitNum: pageSize,
      });
      for (const stock of page)
        byIdentity.set(
          `${stock.externalId}:${unasVariantKey(stock.variantValues)}`,
          stock,
        );
      await this.repository.heartbeat(runId);
      if (page.length < pageSize) break;
    }
    return [...byIdentity.values()];
  }

  private async downloadProducts(
    runId: string,
    token: string,
    windowStart: Date | null,
    windowEnd: Date,
    pageSize: number,
    state: "live" | "deleted",
  ) {
    const byId = new Map<string, CanonicalUnasProduct>();
    for (let limitStart = 0; ; limitStart += pageSize) {
      const page = await this.api.getProductPage(token, {
        timeStart: windowStart
          ? Math.floor(windowStart.getTime() / 1000)
          : undefined,
        timeEnd: Math.floor(windowEnd.getTime() / 1000),
        limitStart,
        limitNum: pageSize,
        state,
        contentType: "full",
      });
      for (const item of page) {
        const product = this.canonicalizer.canonicalize(item);
        const previous = byId.get(product.externalId);
        if (previous && previous.canonicalHash !== product.canonicalHash)
          throw new Error("DUPLICATE_UNAS_ID_WITH_DIFFERENT_PAYLOAD");
        byId.set(product.externalId, product);
      }
      await this.repository.heartbeat(runId);
      if (page.length < pageSize) break;
    }
    return [...byId.values()];
  }

  private async downloadCategories(
    runId: string,
    token: string,
    windowStart: Date | null,
    windowEnd: Date,
    pageSize: number,
  ): Promise<UnasApiCategory[]> {
    const byId = new Map<string, UnasApiCategory>();
    for (let limitStart = 0; ; limitStart += pageSize) {
      const page = await this.api.getCategoryPage(token, {
        timeStart: windowStart
          ? Math.floor(windowStart.getTime() / 1000)
          : undefined,
        timeEnd: Math.floor(windowEnd.getTime() / 1000),
        limitStart,
        limitNum: pageSize,
        contentType: "normal",
      });
      for (const category of page) byId.set(category.externalId, category);
      await this.repository.heartbeat(runId);
      if (page.length < pageSize) break;
    }
    return [...byId.values()];
  }

  private assertUniqueSourceIdentity(
    products: readonly CanonicalUnasProduct[],
  ) {
    const skuToId = new Map<string, string>();
    for (const product of products) {
      const existingId = skuToId.get(product.sku);
      if (existingId && existingId !== product.externalId)
        throw new Error("DUPLICATE_UNAS_SKU");
      skuToId.set(product.sku, product.externalId);
    }
  }
}

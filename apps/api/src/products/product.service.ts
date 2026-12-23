import { createHash } from "node:crypto";

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@acropora/database";
import { sanitizeRichHtml } from "@acropora/rich-text";
import type {
  PosQrSheetItem,
  PosQrSheetResponse,
  ProductCatalogAuthority,
} from "@acropora/types";

import type { CreateProductDto } from "./dto/create-product.dto.js";
import type { ProductListQueryDto } from "./dto/product-list-query.dto.js";
import type {
  SetProductImageAltDto,
  SetProductImageOrderDto,
} from "./dto/product-image.dto.js";
import type { SetVariantPriceDto } from "./dto/set-variant-price.dto.js";
import type { SetVariantSaleDto } from "./dto/set-variant-sale.dto.js";
import type { UpdateProductDto } from "./dto/update-product.dto.js";
import type { UpdateProductNamesDto } from "./dto/update-product-names.dto.js";
import {
  homepageStorefrontUrl,
  richTextImageHosts,
} from "../homepage-content/homepage-content.service.js";
import { createAssetQrSvg } from "../service-assets/qr-svg.js";
import {
  detectImageContentType,
  imageFileNameFor,
} from "../integrations/medusa/image-content-type.js";
import { projectKnowledgeEnabled } from "../integrations/medusa/medusa-product-knowledge.service.js";
import { productImageDocumentId } from "../integrations/medusa/product-image-storage-key.js";
import {
  assertStorageKeyMatches,
  storageKeyFor,
} from "../service-assets/document-store/document-storage-key.js";
import {
  documentUnavailableMessage,
  type DocumentKey,
  type DocumentStore,
} from "../service-assets/document-store/document-store.js";
import {
  DOCUMENT_STORE,
  documentStoreEnabled,
} from "../service-assets/document-store/document-store.provider.js";
import {
  ProductRepository,
  StockRuleConflict,
  WebshopRuleConflict,
  VariantSaleConflict,
  PackageRuleConflict,
} from "./product.repository.js";
import { unasImportState } from "../imports/unas/unas-import-switch.js";
import { WebshopSlugService } from "./slug/webshop-slug.service.js";

/**
 * A FELTÖLTÖTT KÉP AZONOSÍTÓJA A `url` MEZŐBEN (T4.1-D3, 6. szelet). A tárolókulcs
 * a `url` lenyomatából jön (`productImageDocumentId`), és a vetítés a tárolóból
 * tölti fel a képet a boltba, tehát a mező nem webcím, hanem a tartalom
 * lenyomata. Ugyanaz a fájl másodszor ugyanazt az azonosítót kapja, és a
 * `[productId, url]` egyedi kulcs megfogja.
 */
export const UPLOADED_IMAGE_URL_PREFIX = "os-upload:";

export function uploadedImageUrl(bytes: Uint8Array): string {
  return `${UPLOADED_IMAGE_URL_PREFIX}${createHash("sha256").update(bytes).digest("hex")}`;
}

/** A feltöltés fájlja, amennyi belőle kell (a multer `File`-ja ennél több). */
export interface ProductImageUpload {
  originalname: string;
  buffer: Buffer;
}

/** The environment the description's image hosts come from (`RICH_TEXT_IMAGE_HOSTS`). */
export const PRODUCT_ENVIRONMENT = Symbol("PRODUCT_ENVIRONMENT");

/**
 * A LEIRAS A TELJES PROFIL TISZTITOJAN AT TAROLODIK (Balazs dontese,
 * 2026-10-25 22:30 UTC, msg 1564043552525389924: a termekleiras a teljes
 * szerkesztot kapja).
 *
 * AZ OS SAJAT IROI (letrehozas es modositas) ezen at tarolnak: ugyanaz a
 * tisztito fut itt, mint a szerkeszto elonezeteben, es amit a szerkeszto
 * eloallit, azt valtozatlanul engedi at (allitas a web tesztjei kozott). A
 * `null` es a hianyzo mezo erintetlen marad.
 *
 * NEM EZ AZ EGYETLEN VEDELMI HATAR, es ezt ki kell mondani (barracuda, #1893
 * review): a UNAS-import a UNAS HTML-jet valtozatlanul tarolja
 * (`unas-product-sync.repository`, `unas-apply.repository`), mert a kirakat
 * tisztitoja (acropora-commerce `sanitize-description.ts`) epp arra a HTML-re
 * van hangolva (stilusok, tablazatok). Ezert MINDEN kirajzolas is tisztit: az OS
 * termeklapja es a JEV-attekintes `sanitizeDescriptionHtml`-lel, a kirakat
 * `sanitizeDescription`-nel. Mert 2026-10-26.
 *
 * A KEP CSAK A `RICH_TEXT_IMAGE_HOSTS` HOSZTJAIROL jon, mint a kezdolapon es a
 * cikkben (barracuda, #1875/#1877): egy idegen hoszt kepe a boltban harmadik
 * feles betoltes. Az ures lista egy kepet sem enged at.
 */
function withSanitizedDescriptions<
  T extends { description?: string | null; descriptionLong?: string | null },
>(input: T, imageHosts: readonly string[]): T {
  const out = { ...input };
  // both texts, by the same cleaner: the short and the long one stand on the same shop page
  for (const field of ["description", "descriptionLong"] as const) {
    const html = input[field];
    if (typeof html === "string")
      out[field] = sanitizeRichHtml(html, {
        profile: "full",
        allowedImageHosts: imageHosts,
      });
  }
  return out;
}

/** A QR-lapra egyszerre kérhető termékek felső határa: 4 oldal (oldalanként 10). */
export const POS_QR_SHEET_MAX = 40;

@Injectable()
export class ProductService {
  private readonly logger = new Logger(ProductService.name);

  constructor(
    private readonly products: ProductRepository,
    @Optional()
    @Inject(PRODUCT_ENVIRONMENT)
    private readonly environment: NodeJS.ProcessEnv = process.env,
    @Optional()
    @Inject(DOCUMENT_STORE)
    private readonly documentStore?: DocumentStore,
    // the exact class, not a Pick or `| null`: with @Optional() anything else is injected as a silent undefined
    @Optional()
    private readonly webshopSlugs?: WebshopSlugService,
  ) {}

  /**
   * A LÉTREHOZÁS, ÉS UTÁNA A WEBSHOPOS TERMÉK SLUGJA (kártya 94f8e5d0, `WebshopSlugService.slugForNewProduct`). A slug a termék
   * tranzakciója UTÁN keletkezik, mert az egyediségét a saját útja dönti el (újrapróbálással). Ha elhasal, a termék megmarad, és a
   * slug a vetítés első körében keletkezik, ahogy eddig (D2): a létrehozás ezért nem bukik el, a hiba kódja a naplóba megy.
   */
  async createProduct(input: CreateProductDto, actorUserId?: string) {
    const product = await this.products.create(
      withSanitizedDescriptions(input, richTextImageHosts(this.environment)),
      actorUserId,
    );
    let slug: string | null = null;
    try {
      slug = (await this.webshopSlugs?.slugForNewProduct(product.id)) ?? null;
    } catch (error) {
      this.logger.warn(
        `Új termék (${product.id}): a webshop-slug most nem keletkezett (${error instanceof Error ? error.name : "ismeretlen"}); a vetítés első köre pótolja.`,
      );
    }
    // the answer carries the listing the slug just made: the page shows the URL without a reload
    return slug
      ? ((await this.products.findById(product.id)) ?? product)
      : product;
  }

  /**
   * A BOLTI TERMÉKEK QR-LAPJA (Balázs 2026-12-12 19:21 UTC). A kód a cikkszám: a pénztár keresője a cikkszámra már keres, és a magyar kiosztású gépen az amerikai olvasó `ö`-t és `ü`-t ír a `0` és a `-`
   * helyett, amit a kereső visszafordít (`huLayoutScanCandidate`). Csak a bolti termékre készül kód (OS-ben felvett, Acropora-gazdájú, készlet nélküli): ennek az eladása a pénztáron működik, a többié nem,
   * és egy kinyomtatott kód, ami a pénztáron nem találna, rosszabb a semminél. A sorrend a kérésé; a kihagyott termék okával együtt jön vissza.
   */
  async posQrSheet(ids: string[]): Promise<PosQrSheetResponse> {
    const unique = [...new Set(ids.filter((id) => id.trim() !== ""))];
    if (unique.length === 0 || unique.length > POS_QR_SHEET_MAX)
      throw new BadRequestException({
        code: "POS_QR_SHEET_IDS",
        message: `Legalább egy, legfeljebb ${POS_QR_SHEET_MAX} termék adható meg.`,
      });
    const rows = new Map(
      (await this.products.posQrSheetRows(unique)).map((row) => [row.id, row]),
    );
    const items: PosQrSheetItem[] = [];
    const skipped: PosQrSheetResponse["skipped"] = [];
    for (const productId of unique) {
      const row = rows.get(productId);
      if (!row) skipped.push({ productId, reason: "NOT_FOUND" });
      else if (
        row.origin !== "LOCAL" ||
        row.catalogAuthority !== "ACROPORA" ||
        row.stockTracked
      )
        skipped.push({ productId, reason: "NOT_SHOP_ONLY" });
      else if (!row.variants[0])
        skipped.push({ productId, reason: "NO_VARIANT" });
      else {
        const variant = row.variants[0];
        items.push({
          productId,
          name: row.name,
          sku: variant.sku,
          grossPrice: variant.sellingGrossPrice
            ? variant.sellingGrossPrice.toFixed(0)
            : null,
          qrSvg: createAssetQrSvg(variant.sku),
        });
      }
    }
    return { items, skipped };
  }

  async updateProduct(id: string, input: UpdateProductDto) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    // AZ ISMERETLEN MÁRKA 400, nem az idegenkulcs-hiba 500-a (kártya 94f8e5d0, S2): a márka-választó a márka-listából kínál, de a szerver nem bízhat a hívóban. A `null` törli a márkát.
    if (typeof input.brandId === "string") {
      const brands = await this.products.listBrandOptions();
      if (!brands.some((brand) => brand.id === input.brandId))
        throw new BadRequestException({
          code: "PRODUCT_BRAND_NOT_FOUND",
          message: "Ilyen márka nincs a márkalistában.",
        });
    }
    return this.products
      .update(
        id,
        withSanitizedDescriptions(input, richTextImageHosts(this.environment)),
      )
      .catch(webshopRuleToHttp);
  }

  /**
   * A WEBSHOPRA FELVÉTEL / KIZÁRÁS (kártya 94f8e5d0, S1, acrobot 71091). A felvétel után a termék webshop-slugja keletkezik (a `WebshopSlugService`, a termék tranzakciója UTÁN, mert az egyediségét a saját
   * útja dönti el). Ha a slug most nem sikerül, a felvétel megmarad, és a vetítés első köre pótolja, ahogy a létrehozásnál; a vásárolhatóvá tételt addig a szabály úgyis megtartja (nincs webshop-slug).
   */
  async setWebshopExcluded(
    id: string,
    excluded: boolean,
    actorUserId?: string,
  ) {
    await this.requireProduct(id);
    const updated = await this.products
      .setWebshopExcluded(id, excluded, actorUserId)
      .catch(webshopRuleToHttp);
    if (!updated) throw new NotFoundException("A termék nem található.");
    if (excluded) return updated;
    let slug: string | null = null;
    try {
      slug = (await this.webshopSlugs?.slugForNewProduct(id)) ?? null;
    } catch (error) {
      this.logger.warn(
        `Webshopra felvett termék (${id}): a webshop-slug most nem keletkezett (${error instanceof Error ? error.name : "ismeretlen"}); a vetítés első köre pótolja.`,
      );
    }
    return slug ? ((await this.products.findById(id)) ?? updated) : updated;
  }

  /**
   * AZ OS ELREJTI A TERMÉKET A WEBSHOPBÓL, BÁRMELY GAZDÁJÚ TERMÉKEN (task os-webshop-kategoria-felulir, acrobot 74679). NINCS `assertLocallyManaged`: a mező Acropora-tulajdonú, a UNAS-szinkron nem írja, ezért a
   * UNAS-gazdájú terméken is írható (a teljes szerkesztés ott 409). A hiányzó termék 404.
   */
  async setWebshopHidden(id: string, hidden: boolean, actorUserId?: string) {
    await this.requireProduct(id);
    const updated = await this.products.setWebshopHidden(
      id,
      hidden,
      actorUserId,
    );
    if (!updated) throw new NotFoundException("A termék nem található.");
    return updated;
  }

  /**
   * AZ OS SAJAT RENDELESI KORLATA (acrobot 77810, kartya 53e6be68). NINCS `assertLocallyManaged`: a ket mezo Acropora-tulajdonu, a UNAS-szinkron nem
   * irja, ezert a UNAS-gazdaju termeken is irhato. A hianyzo termek 404.
   */
  async setOrderLimits(
    id: string,
    limits: {
      minimumOrderQuantity: number | null;
      orderQuantityStep: number | null;
    },
    actorUserId?: string,
  ) {
    const product = await this.requireProduct(id);
    // a minimum above the maximum the shop applies (the mirror's: there is no own maximum) would let an order through above the maximum
    // (the storefront takes the minimum then; barracuda on #3633): named at the save, not found in the shop
    const maximum = Number(product.unasMirror?.maximumOrderQuantity ?? NaN);
    if (
      limits.minimumOrderQuantity !== null &&
      Number.isFinite(maximum) &&
      limits.minimumOrderQuantity > maximum
    )
      throw new BadRequestException({
        code: "ORDER_LIMIT_ABOVE_MAXIMUM",
        message: `A legkisebb rendelhető mennyiség (${limits.minimumOrderQuantity}) nagyobb, mint a legnagyobb (${maximum}).`,
        maximum,
      });
    const updated = await this.products.setOrderLimits(id, limits, actorUserId);
    if (!updated) throw new NotFoundException("A termék nem található.");
    return updated;
  }

  /**
   * A NEVEK (kartya 20b0dd47): a magyar, angol es nemet nev az adatlapon. NINCS `assertLocallyManaged`: a nevek
   * Acropora-tulajdonuak, a UNAS-szinkron nem irja oket, ezert a UNAS-gazdaju termeken is irhatok (a termek tobbi
   * mezoje ott tovabbra is 409). A termek sorat az iras nem erinti, tehat a boltba sem viszi (lasd a repository metodust).
   * A hianyzo termek 404; a nev nelkuli torzs 400 (nincs mit irni).
   */
  async updateProductNames(
    id: string,
    input: UpdateProductNamesDto,
    actorUserId?: string,
  ) {
    if (
      input.magyarNev === undefined &&
      input.angolNev === undefined &&
      input.nemetNev === undefined
    )
      throw new BadRequestException("Legalább egy nevet adj meg.");
    const detail = await this.products.updateDatasheetNames(
      id,
      input,
      actorUserId ?? null,
    );
    if (!detail) throw new NotFoundException("A termék nem található.");
    return {
      ...detail,
      descriptionImageHosts: richTextImageHosts(this.environment),
      descriptionShopOrigin: homepageStorefrontUrl(this.environment),
    };
  }

  /**
   * A változat saját eladási ára (T4.1-D3). Csak az OS-gazdájú terméknél:
   * UNAS-gazdánál az árat a tükör adja, és a saját ár ott nem kerül a boltba,
   * tehát egy itt beírt szám csak megtévesztene (409, ugyanaz, mint a többi
   * törzsadat-írásnál).
   */
  async setVariantPrice(
    id: string,
    variantId: string,
    input: SetVariantPriceDto,
    actorUserId?: string,
    now: Date = new Date(),
  ) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const updated = await this.products
      .setVariantSellingPrice(
        id,
        variantId,
        new Prisma.Decimal(input.grossPrice),
        actorUserId,
        now,
      )
      .catch(saleConflictToHttp);
    if (!updated)
      throw new NotFoundException({
        code: "PRODUCT_VARIANT_NOT_FOUND",
        message: "A változat nem ehhez a termékhez tartozik.",
      });
    return updated;
  }

  /**
   * A HELYI TERMÉK KÉSZLETKEZELÉSE (kártya 94f8e5d0, acrobot 71040). Nincs `assertLocallyManaged`: a szabály maga mondja ki, hogy csak az OS-ben felvett termék kapcsolható
   * (a UNAS- és az átvett termék 409 `NOT_LOCAL`-lal), és hogy készlet vagy mozgás mellett miért nem.
   */
  async setStockTracked(
    id: string,
    stockTracked: boolean,
    actorUserId?: string,
  ) {
    await this.requireProduct(id);
    const updated = await this.products
      .setStockTracked(id, stockTracked, actorUserId)
      .catch(stockRuleToHttp);
    if (!updated) throw new NotFoundException("A termék nem található.");
    return updated;
  }

  /** A helyi termék változatának mértékegysége (kártya 94f8e5d0, acrobot 71040): ugyanaz a szabály-út, mint a készletkezelésnél. */
  async setVariantUnit(
    id: string,
    variantId: string,
    unit: string,
    actorUserId?: string,
  ) {
    await this.requireProduct(id);
    const updated = await this.products
      .setVariantUnit(id, variantId, unit.trim(), actorUserId)
      .catch(stockRuleToHttp);
    if (!updated)
      throw new NotFoundException({
        code: "PRODUCT_VARIANT_NOT_FOUND",
        message: "A változat nem ehhez a termékhez tartozik.",
      });
    return updated;
  }

  /**
   * A VÁLTOZAT ÁFA-KULCSA (kártya f95615b5). Csak az OS-gazdájú terméknél: UNAS-gazdánál a kulcsot a tükör adja (409,
   * ugyanaz, mint a többi törzsadat-írásnál). Az ÁFA nélküli termék a pénztárban nem adható el, és az árajánlat kihagyja;
   * a számlasorból felvett terméknél a kulcs a sorból jön, de EU-s vagy kulcs nélküli sornál itt kell megadni.
   */
  async setVariantVatRate(
    id: string,
    variantId: string,
    vatRate: number | null,
    actorUserId?: string,
  ) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const updated = await this.products.setVariantVatRate(
      id,
      variantId,
      vatRate === null ? null : new Prisma.Decimal(vatRate),
      actorUserId,
    );
    if (!updated)
      throw new NotFoundException({
        code: "PRODUCT_VARIANT_NOT_FOUND",
        message: "A változat nem ehhez a termékhez tartozik.",
      });
    return updated;
  }

  /**
   * A VÁLTOZAT SAJÁT AKCIÓJA (T4.1-D3, akciós ár 1. szelet). Csak OS-gazdájú
   * terméknél (UNAS-gazdánál a tükör akciója áll). A vég a kezdet után, és a
   * jövőben kell legyen: egy már lejárt akció beállítása elírás. Az akció a
   * saját eladási árnál olcsóbb (a tranzakció méri, 409).
   */
  async setVariantSale(
    id: string,
    variantId: string,
    input: SetVariantSaleDto,
    actorUserId?: string,
    now: Date = new Date(),
  ) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (!(startsAt < endsAt))
      throw new BadRequestException({
        code: "PRODUCT_SALE_WINDOW_EMPTY",
        message: "Az akció vége a kezdete után legyen.",
      });
    if (!(endsAt > now))
      throw new BadRequestException({
        code: "PRODUCT_SALE_ALREADY_OVER",
        message: "Az akció vége már elmúlt.",
      });
    const updated = await this.products
      .setVariantSale(
        id,
        variantId,
        { grossPrice: new Prisma.Decimal(input.grossPrice), startsAt, endsAt },
        actorUserId,
        now,
      )
      .catch(saleConflictToHttp);
    if (!updated) throw variantNotFound();
    return updated;
  }

  /** Az akció törlése; egy akció nélküli változaton is rendben (nincs mit venni). */
  async clearVariantSale(id: string, variantId: string, actorUserId?: string) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const updated = await this.products.setVariantSale(
      id,
      variantId,
      null,
      actorUserId,
    );
    if (!updated) throw variantNotFound();
    return updated;
  }

  /**
   * KÉP ALT-SZÖVEGE ÉS SORRENDJE (T4.1-D3, 4. szelet). Csak OS-gazdájú terméknél:
   * UNAS-gazdánál a szinkron minden futásnál újraírja a képeket (409, mint a többi
   * törzsadat-írásnál). Az üres alt null: a kirakat a nevet adja helyette.
   */
  async setImageAlt(
    id: string,
    imageId: string,
    input: SetProductImageAltDto,
    actorUserId?: string,
  ) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const altText = input.altText?.trim() ? input.altText.trim() : null;
    const updated = await this.products.setImageAltText(
      id,
      imageId,
      altText,
      actorUserId,
    );
    if (!updated)
      throw new NotFoundException({
        code: "PRODUCT_IMAGE_NOT_FOUND",
        message: "A kép nem ehhez a termékhez tartozik.",
      });
    return updated;
  }

  async setImageOrder(
    id: string,
    input: SetProductImageOrderDto,
    actorUserId?: string,
  ) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const updated = await this.products.setImageOrder(
      id,
      input.imageIds,
      actorUserId,
    );
    if (!updated)
      throw new BadRequestException({
        code: "PRODUCT_IMAGE_ORDER_MISMATCH",
        message:
          "A sorrendnek a termék minden képét pontosan egyszer kell tartalmaznia.",
      });
    return updated;
  }

  /**
   * KÉP FELTÖLTÉSE (T4.1-D3, 6. szelet). Csak OS-gazdájú terméknél, és csak a
   * tartalmából felismert képet (JPEG, PNG, GIF, WebP: amit a vetítés is
   * felismer). A sorrend nem cserélhető: előbb a TÁROLÓ, aztán a SOR, mert a sor
   * azt állítja, hogy a fájl megvan (a másoló mintája), és mindkettő a termék
   * zárja alatt fut. Ha a sor nem jön létre, a fájl takarítása is a zár alatt
   * fut, és csak akkor töröl, ha nincs rá sor: ha ugyanez a kép már a termék
   * képe, az a sor használja ugyanazt a fájlt.
   */
  async uploadImage(
    id: string,
    file: ProductImageUpload | undefined,
    actorUserId?: string,
  ) {
    if (!file?.buffer?.length)
      throw new BadRequestException({
        code: "PRODUCT_IMAGE_FILE_REQUIRED",
        message: "A feltöltendő kép kötelező.",
      });
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const contentType = detectImageContentType(file.buffer);
    if (!contentType)
      throw new BadRequestException({
        code: "PRODUCT_IMAGE_NOT_AN_IMAGE",
        message: "Csak JPEG, PNG, GIF vagy WebP kép tölthető fel.",
      });
    const store = this.imageStore();
    const url = uploadedImageUrl(file.buffer);
    const key = imageKey(id, url);
    try {
      return await this.products.addUploadedImage(
        id,
        {
          url,
          storageKey: storageKeyFor(key),
          fileName: imageFileNameFor(
            safeFileName(file.originalname),
            contentType,
          ),
        },
        () => store.put(key, file.buffer),
        actorUserId,
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new ConflictException({
          code: "PRODUCT_IMAGE_DUPLICATE",
          message: "Ez a kép már a termék képei között van.",
        });
      await this.discardImageFile(id, url);
      throw error;
    }
  }

  /**
   * KÉP TÖRLÉSE (T4.1-D3, 6. szelet). A sor a tranzakcióban megy, a fájl utána:
   * egy elhasaló fájltörlés árva fájlt hagy (az egyeztetés megtalálja), nem
   * fájl nélküli sort. A boltból a következő vetítés veszi ki.
   */
  async deleteImage(id: string, imageId: string, actorUserId?: string) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    const result = await this.products.removeImage(id, imageId, actorUserId);
    if (!result)
      throw new NotFoundException({
        code: "PRODUCT_IMAGE_NOT_FOUND",
        message: "A kép nem ehhez a termékhez tartozik.",
      });
    // csak a sor saját fájlja megy: ha a tárolt kulcs nem a számított, nem találgatunk
    const key = imageKey(id, result.removed.url);
    if (result.removed.storageKey === storageKeyFor(key))
      await this.discardImageFile(id, result.removed.url);
    return result.product;
  }

  /**
   * EGY KÉP FÁJLJA A TÁROLÓBÓL (a feltöltött képnek nincs webcíme, a felület
   * innen mutatja). Bármelyik gazdájú terméknél olvasható, ha a fájl megvan.
   */
  async imageFile(id: string, imageId: string) {
    const image = await this.products.findImage(id, imageId);
    if (!image)
      throw new NotFoundException({
        code: "PRODUCT_IMAGE_NOT_FOUND",
        message: "A kép nem ehhez a termékhez tartozik.",
      });
    if (!image.storageKey)
      throw new NotFoundException({
        code: "PRODUCT_IMAGE_NOT_STORED",
        message: "A kép még nincs a tárolóban.",
      });
    const key = imageKey(id, image.url);
    assertStorageKeyMatches(image.storageKey, key);
    const bytes = await this.imageStore().get(key);
    if (!bytes)
      throw new ServiceUnavailableException(documentUnavailableMessage());
    const contentType = detectImageContentType(bytes);
    if (!contentType)
      throw new ServiceUnavailableException(
        "A tárolt fájl tartalma nem ismerhető fel képként.",
      );
    return {
      bytes: Buffer.from(bytes),
      contentType,
      fileName: image.fileName ?? imageFileNameFor("kep", contentType),
    };
  }

  /**
   * A tároló, ha valóban be van állítva. A memóriabeli tároló `ready`, de egy
   * újraindulás elvinné a bájtjait (`documentStoreEnabled`), tehát éles képet
   * nem tehetünk bele.
   */
  private imageStore(): DocumentStore {
    if (!this.documentStore || !documentStoreEnabled(this.environment))
      throw new ServiceUnavailableException(
        "A dokumentum-tároló nincs beállítva ebben a példányban.",
      );
    return this.documentStore;
  }

  /** A fájl takarítása a termék zárja alatt, és csak ha már nincs rá sor. */
  private async discardImageFile(productId: string, url: string) {
    const key = imageKey(productId, url);
    try {
      await this.products.releaseImageFileIfUnused(productId, url, async () => {
        await this.documentStore?.delete(key);
      });
    } catch (error) {
      this.logger.warn(
        `A termékkép fájlja nem törlődött (${storageKeyFor(key)}): ${String(error)}`,
      );
    }
  }

  async archiveProduct(id: string) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    return this.products.archive(id);
  }

  /**
   * A törzsadat gazdájának átvétele: UNAS -> ACROPORA, egy irányban.
   *
   * Ez az a pont, ahol a webshop-szinkron leáll a terméken. Nem "beállítás",
   * hanem döntés: az átvétel után egy UNAS oldali javítás NEM érkezik meg
   * ide, és ezt a felhasználónak a művelet előtt kell tudnia.
   *
   * Visszafelé NINCS út ebben a körben, és ez szándékos. Egy visszaadás
   * ugyanis nem az ellenkező irányú kapcsoló: a UNAS a következő szinkronnál
   * felülírná a nevet és a leírást, amit itt közben megszerkesztettek. Amíg
   * nincs eldöntve, mi történjen az így elvesző szerkesztésekkel, a
   * visszaadás nem létezik.
   *
   * Feloldatlan (null) authority esetén ugyanaz a fail-closed válasz jön,
   * mint az írásnál: nem tudjuk, kié a termék, tehát nem adjuk oda.
   */
  async takeCatalogAuthority(id: string, actorUserId?: string) {
    const product = await this.requireProduct(id);
    if (product.catalogAuthority === null)
      throw new ConflictException("PRODUCT_CATALOG_AUTHORITY_UNRESOLVED");
    const { product: updated } = await this.products.takeCatalogAuthority(
      id,
      actorUserId,
    );
    return updated;
  }

  /**
   * The detail, with what its description editor has to know: the image hosts
   * it may use, the shop its links point into, and whether the shop shows an
   * approved text in place of ours.
   */
  async getProduct(id: string) {
    const product = await this.requireProduct(id);
    return {
      ...product,
      descriptionImageHosts: richTextImageHosts(this.environment),
      descriptionShopOrigin: homepageStorefrontUrl(this.environment),
      shopShowsApprovedCopy:
        product.catalogAuthority === "ACROPORA" &&
        !product.webshopExcluded &&
        projectKnowledgeEnabled(this.environment) &&
        (await this.products.hasApprovedCopyFor(id, product.catalogAuthority)),
      unasOrderImportEnabled:
        this.environment.UNAS_ORDER_SYNC_ENABLED === "true" &&
        unasImportState(this.environment) === "on",
    };
  }

  /**
   * THE COMPOSITION OF A PACKAGE (card 808dbbbe): only for an Acropora-mastered product; a UNAS-mastered one gets its
   * composition from the UNAS sync, which would overwrite what is saved here.
   */
  async setPackageComponents(
    id: string,
    components: readonly { variantId: string; quantity: number }[],
    actorUserId?: string,
  ) {
    const product = await this.requireProduct(id);
    this.assertLocallyManaged(product);
    if (
      new Set(components.map((row) => row.variantId)).size !== components.length
    )
      throw new BadRequestException({
        code: "PRODUCT_PACKAGE_DUPLICATE",
        message: "Ugyanaz az összetevő kétszer szerepel a listában.",
      });
    const updated = await this.products
      .setPackageComponents(id, components, actorUserId)
      .catch(packageRuleToHttp);
    if (!updated) throw new NotFoundException("A termék nem található.");
    return updated;
  }

  async packageCandidates(id: string, query: string) {
    await this.requireProduct(id);
    return this.products.packageCandidates(id, query);
  }

  listProducts(query: ProductListQueryDto) {
    return this.products.list(query);
  }

  listCategoryOptions() {
    return this.products.listCategoryOptions();
  }

  listBrandOptions() {
    return this.products.listBrandOptions();
  }

  private async requireProduct(id: string) {
    const product = await this.products.findById(id);
    if (!product) {
      throw new NotFoundException("A termék nem található.");
    }
    return product;
  }

  private assertLocallyManaged(product: {
    catalogAuthority: ProductCatalogAuthority | null;
  }) {
    if (product.catalogAuthority === "UNAS")
      throw new ConflictException("PRODUCT_MANAGED_BY_UNAS");
    if (product.catalogAuthority !== "ACROPORA")
      throw new ConflictException("PRODUCT_CATALOG_AUTHORITY_UNRESOLVED");
  }
}

function imageKey(productId: string, url: string): DocumentKey {
  return {
    owner: "product",
    ownerId: productId,
    documentId: productImageDocumentId(url),
  };
}

/** A feltöltött fájl neve tárolható alakban (a dokumentum-felvétel szabálya). */
function safeFileName(name: string): string {
  const safe = name
    .normalize("NFKC")
    .replace(/[\\/\u0000-\u001f\u007f]/g, "-")
    .slice(0, 180)
    .trim();
  return safe || "kep";
}

function variantNotFound() {
  return new NotFoundException({
    code: "PRODUCT_VARIANT_NOT_FOUND",
    message: "A változat nem ehhez a termékhez tartozik.",
  });
}

/** A rule that refuses a composition is a 409 with the sentence of the rule. */
function packageRuleToHttp(error: unknown): never {
  if (!(error instanceof PackageRuleConflict)) throw error;
  throw new ConflictException({
    code: `PRODUCT_PACKAGE_${error.code}`,
    message: error.detail,
  });
}

/** Az akció és a rendes ár ütközése 409, a két árral együtt. */
function stockRuleToHttp(error: unknown): never {
  if (!(error instanceof StockRuleConflict)) throw error;
  throw new ConflictException({
    code: `PRODUCT_STOCK_${error.code}`,
    message: error.detail,
  });
}

/** A webshop-kapcsoló tiltása 409, a szabály magyar mondatával. */
function webshopRuleToHttp(error: unknown): never {
  if (!(error instanceof WebshopRuleConflict)) throw error;
  throw new ConflictException({
    code: `PRODUCT_WEBSHOP_${error.code}`,
    message: error.detail,
  });
}

function saleConflictToHttp(error: unknown): never {
  if (!(error instanceof VariantSaleConflict)) throw error;
  if (error.code === "own-price-missing")
    throw new ConflictException({
      code: "PRODUCT_SALE_OWN_PRICE_MISSING",
      message: "Előbb a saját eladási árat kell megadni, az akció ahhoz mér.",
    });
  if (error.code === "sale-start-locked")
    throw new ConflictException({
      code: "PRODUCT_SALE_START_LOCKED",
      message:
        "A futó akció kezdete nem módosítható: az ár és a vég igen. Új kezdethez töröld az akciót, és állíts be újat.",
    });
  throw new ConflictException({
    code: "PRODUCT_SALE_NOT_LOWER",
    message: `Az akciós ár (${error.saleGrossPrice} Ft) csak a rendes ár (${error.sellingGrossPrice} Ft) alatt lehet.`,
    sellingGrossPrice: error.sellingGrossPrice,
    saleGrossPrice: error.saleGrossPrice,
  });
}

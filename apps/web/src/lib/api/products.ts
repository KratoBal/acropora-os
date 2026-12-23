import type {
  AddProductBarcodeInput,
  CatalogOption,
  ProductBarcodeListResponse,
  ProductBarcodeSummary,
  ProductCreateInput,
  ProductCopyBlock,
  ProductDetail,
  ProductPackageCandidate,
  ProductEnrichmentReview,
  ProductKnowledge,
  ProductManualEvidenceInput,
  ProductManualEvidenceResult,
  ProductQualityQueueFilter,
  ProductQualityQueuePage,
  ProductExtensionDetail,
  ProductExtensionUpdateInput,
  ProductHusbandry,
  ProductHusbandryInput,
  ProductDiscontinuation,
  PosQrSheetResponse,
  ProductStoreCategories,
  ProductStoreCategoryAssignment,
  StoreCategoryOption,
  ProductListApiQuery,
  ProductListResponse,
  ProductUpdateInput,
  SetProductDiscontinuationInput,
} from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiRequest } from "./client";

function productQueryString(query: ProductListApiQuery): string {
  const params = new URLSearchParams();
  if (query.page) params.set("page", String(query.page));
  if (query.pageSize) params.set("pageSize", String(query.pageSize));
  if (query.search) params.set("search", query.search);
  if (query.active !== undefined) params.set("active", String(query.active));
  if (query.categoryId) params.set("categoryId", query.categoryId);
  if (query.shipping) params.set("shipping", query.shipping);
  if (query.husbandry) params.set("husbandry", query.husbandry);
  if (query.brandId) params.set("brandId", query.brandId);
  if (query.shopOnly) params.set("shopOnly", "true");
  if (query.noShopCategory) params.set("noShopCategory", "true");
  if (query.listedOn) params.set("listedOn", query.listedOn);
  return params.toString();
}

/** A negy kezzel gondozott szallitasi jelzo. Mind kotelezo: reszleges iras nincs. */
export interface ProductShippingProfileInput {
  pickupOnly: boolean;
  foxpostForbidden: boolean;
  isHeavy: boolean;
  isFrozen: boolean;
  /** Csomagautomatába nem fér (a82ed229): csak kézi, a UNAS nem ismeri. */
  lockerUnsuitable?: boolean;
}

/** Egy jelző forrása: a UNAS-szinkroné, vagy kézzel írt (a #1654 óta). */
export type ShippingFlagSource = "UNAS" | "MANUAL";

export interface ProductShippingProfileDetail extends ProductShippingProfileInput {
  productId: string;
  updatedAt: string;
  lockerUnsuitable?: boolean;
  sources?: Partial<
    Record<
      "pickupOnly" | "foxpostForbidden" | "isHeavy" | "isFrozen",
      ShippingFlagSource
    >
  >;
}

export const productApi = {
  list(token: string, query: ProductListApiQuery) {
    return apiRequest<ProductListResponse>(
      `/products?${productQueryString(query)}`,
      token,
    );
  },
  detail(token: string, id: string) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}`,
      token,
    );
  },
  /** The catalogue data-quality queue (PD-013): one page, filtered on the server. */
  qualityQueue(
    token: string,
    filter: ProductQualityQueueFilter,
    cursor: string | null,
  ) {
    const query = new URLSearchParams({ filter });
    if (cursor) query.set("cursor", cursor);
    return apiRequest<ProductQualityQueuePage>(
      `/products/enrichment/queue?${query}`,
      token,
    );
  },
  /**
   * The JEV data review of one product, read only
   * (docs/jev-product-intelligence/v1-discovery.md §11/1): the availability
   * for this user and the latest stored shadow run (PD-013).
   */
  enrichment(token: string, id: string) {
    return apiRequest<ProductEnrichmentReview>(
      `/products/${encodeURIComponent(id)}/enrichment`,
      token,
    );
  },
  /**
   * PRODUCT KNOWLEDGE (#1431): the accepted facts and the customer copy. The
   * writes need `products.knowledge.approve`; the server checks it.
   */
  knowledge(token: string, id: string) {
    return apiRequest<ProductKnowledge>(
      `/products/${encodeURIComponent(id)}/knowledge`,
      token,
    );
  },
  addKnowledgeEvidence(
    token: string,
    id: string,
    input: ProductManualEvidenceInput,
  ) {
    return apiRequest<ProductManualEvidenceResult>(
      `/products/${encodeURIComponent(id)}/knowledge/evidence`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  acceptKnowledge(token: string, id: string, fieldResultId: string) {
    return apiRequest<ProductKnowledge>(
      `/products/${encodeURIComponent(id)}/knowledge/accept`,
      token,
      { method: "POST", body: JSON.stringify({ fieldResultId }) },
    );
  },
  saveKnowledgeCopy(
    token: string,
    id: string,
    block: ProductCopyBlock,
    body: string,
    usedFields: string[],
  ) {
    return apiRequest<ProductKnowledge>(
      `/products/${encodeURIComponent(id)}/knowledge/copy/${block}`,
      token,
      { method: "PUT", body: JSON.stringify({ body, usedFields }) },
    );
  },
  approveKnowledgeCopy(token: string, id: string, block: ProductCopyBlock) {
    return apiRequest<ProductKnowledge>(
      `/products/${encodeURIComponent(id)}/knowledge/copy/${block}/approve`,
      token,
      { method: "POST" },
    );
  },
  /**
   * Takes the master data of a webshop product over to Acropora OS. One
   * direction only, and the direction is in the path rather than in a body:
   * there is no decided answer yet for what should happen to local edits if
   * the product were ever handed back.
   */
  /**
   * A SZALLITASI PROFIL HIANYA `null`, ES A HIVO EZT LATJA.
   *
   * Nem negy hamisra esunk vissza: a sor hianya azt jelenti, hogy a termeket
   * MEG SENKI NEM NEZTE MEG, es ez mas allapot, mint egy megvizsgalt termek,
   * amelyikre egyik jelzo sem all.
   */
  getShippingProfile(token: string, productId: string) {
    return apiRequest<ProductShippingProfileDetail | null>(
      `/products/${encodeURIComponent(productId)}/shipping-profile`,
      token,
    );
  },
  saveShippingProfile(
    token: string,
    productId: string,
    input: ProductShippingProfileInput,
  ) {
    return apiRequest<ProductShippingProfileDetail>(
      `/products/${encodeURIComponent(productId)}/shipping-profile`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  /**
   * CSOPORTOS SZÁLLÍTÁSI SZERKESZTÉS (a82ed229, 2c): csak a megadott jelzők változnak, a többi marad, ahogy a
   * terméken áll. Egy hívásban legfeljebb 500 termék.
   */
  bulkShippingProfiles(
    token: string,
    productIds: readonly string[],
    changes: Partial<ProductShippingProfileInput>,
  ) {
    return apiRequest<{
      updated: number;
      notFound: string[];
      /** a nem sikerült írások; `conflict`: párhuzamos mentés ütközött, újrapróbálható */
      failed?: { productId: string; reason: "conflict" | "error" }[];
    }>("/products/shipping-profiles/bulk", token, {
      method: "POST",
      body: JSON.stringify({ productIds, changes }),
    });
  },
  /** A véglegesen megszűnt jelölő (V4.2): `null`, ha senki nem jelölte meg. */
  getDiscontinuation(token: string, productId: string) {
    return apiRequest<ProductDiscontinuation | null>(
      `/products/${encodeURIComponent(productId)}/discontinuation`,
      token,
    );
  },
  /** A teljes állapot: a hiányzó helyettesítő a régit is törli. */
  setDiscontinuation(
    token: string,
    productId: string,
    input: SetProductDiscontinuationInput,
  ) {
    return apiRequest<ProductDiscontinuation>(
      `/products/${encodeURIComponent(productId)}/discontinuation`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  removeDiscontinuation(token: string, productId: string) {
    return apiRequest<void>(
      `/products/${encodeURIComponent(productId)}/discontinuation`,
      token,
      { method: "DELETE" },
    );
  },
  /** A változat saját bruttó ára (T4.1-D3); csak OS-gazdájú terméknél, a szerver 409-cel utasítja el a többit. */
  /**
   * Az OS-ben felvett termék készletkezelése (kártya 94f8e5d0, acrobot 71040): ha a készlet vagy a mozgás miatt nem egyértelmű, a szerver 409-et ad, és az üzenete az OK (a felület kiírja).
   */
  /** The variants that can be picked as components of this product's package. */
  packageCandidates(
    token: string,
    id: string,
    q: string,
    signal?: AbortSignal,
  ) {
    return apiRequest<ProductPackageCandidate[]>(
      `/products/${encodeURIComponent(id)}/package-candidates?${new URLSearchParams({ q })}`,
      token,
      { signal },
    );
  },
  /** The whole composition at once; an empty list: the product is no package. */
  setPackageComponents(
    token: string,
    id: string,
    components: Array<{ variantId: string; quantity: number }>,
  ) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/package-components`,
      token,
      { method: "PUT", body: JSON.stringify({ components }) },
    );
  },
  setStockTracked(token: string, id: string, stockTracked: boolean) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/stock-tracked`,
      token,
      { method: "PUT", body: JSON.stringify({ stockTracked }) },
    );
  },
  /** A webshop-kategóriafa a választóhoz (kártya 94f8e5d0, S2b). */
  storeCategoryOptions(token: string) {
    return apiRequest<StoreCategoryOption[]>("/store-categories", token);
  },
  /** Az OS-ben felvett termék webshop-kategóriái; a `editable` hamis a UNAS-terméknél. */
  storeCategories(token: string, id: string) {
    return apiRequest<ProductStoreCategories>(
      `/products/${encodeURIComponent(id)}/store-categories`,
      token,
    );
  },
  /** A lista cseréje; a szabály (legfeljebb tíz, aktív, pontosan egy elsődleges) szerveroldali, a hiba üzenete az OK. */
  setStoreCategories(
    token: string,
    id: string,
    assignments: ProductStoreCategoryAssignment[],
  ) {
    return apiRequest<ProductStoreCategories>(
      `/products/${encodeURIComponent(id)}/store-categories`,
      token,
      { method: "PUT", body: JSON.stringify({ assignments }) },
    );
  },
  /** A bolti termékek QR-lapja (Balázs 2026-12-12): a kért termékek kódja (cikkszám QR-ben), a kihagyottak okával. */
  posQrSheet(token: string, ids: string[]) {
    return apiRequest<PosQrSheetResponse>(
      `/products/pos-qr-sheet?ids=${ids.map(encodeURIComponent).join(",")}`,
      token,
    );
  },
  /** A webshop-slug kézi cseréje (kártya 94f8e5d0, S2): a régi cím előzménybe kerül és átirányítást kap; kizárt termékre és foglalt slugra 409. */
  setWebshopSlug(token: string, id: string, slug: string) {
    return apiRequest<{ slug: string }>(
      `/products/${encodeURIComponent(id)}/webshop-slug`,
      token,
      { method: "PUT", body: JSON.stringify({ slug }) },
    );
  },
  /**
   * Az OS-ben felvett termék webshopra felvétele (`excluded: false`) vagy kizárása (kártya 94f8e5d0, S1): vásárolható vagy már kivetített terméket nem lehet kizárni, a szerver 409-et ad, és az
   * üzenete az OK (a felület kiírja).
   */
  setWebshopExcluded(token: string, id: string, excluded: boolean) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/webshop-excluded`,
      token,
      { method: "PUT", body: JSON.stringify({ excluded }) },
    );
  },
  /** Az OS-ben felvett termék változatának mértékegysége (kártya 94f8e5d0): csak készlet nélkül, különben 409 és az ok. */
  setVariantUnit(token: string, id: string, variantId: string, unit: string) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}/unit`,
      token,
      { method: "PUT", body: JSON.stringify({ unit }) },
    );
  },
  /** A változat ÁFA-kulcsa (kártya f95615b5): 27, 18, 5, vagy `null` (nincs megadva). */
  setVariantVatRate(
    token: string,
    id: string,
    variantId: string,
    vatRate: number | null,
  ) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}/vat-rate`,
      token,
      { method: "PUT", body: JSON.stringify({ vatRate }) },
    );
  },
  setVariantPrice(
    token: string,
    id: string,
    variantId: string,
    grossPrice: string,
  ) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}/price`,
      token,
      { method: "PUT", body: JSON.stringify({ grossPrice }) },
    );
  },
  /**
   * A változat saját akciója (T4.1-D3): ár és félig nyitott ablak (`[startsAt, endsAt)`, ISO időzónával). 409, ha
   * nincs saját ár, vagy az akció nem olcsóbb nála; 400, ha az ablak üres vagy már véget ért.
   */
  setVariantSale(
    token: string,
    id: string,
    variantId: string,
    sale: { grossPrice: string; startsAt: string; endsAt: string },
  ) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}/sale`,
      token,
      { method: "PUT", body: JSON.stringify(sale) },
    );
  },
  /** A változat saját akciójának törlése (T4.1-D3). */
  clearVariantSale(token: string, id: string, variantId: string) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/variants/${encodeURIComponent(variantId)}/sale`,
      token,
      { method: "DELETE" },
    );
  },
  /** Egy kép alt-szövege (T4.1-D3); üres: nincs kézi alt, a kirakat a nevet adja. */
  setImageAlt(token: string, id: string, imageId: string, altText: string) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}`,
      token,
      { method: "PATCH", body: JSON.stringify({ altText }) },
    );
  },
  /** A képek sorrendje: a termék minden képe, pontosan egyszer (T4.1-D3). */
  setImageOrder(token: string, id: string, imageIds: string[]) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/images/order`,
      token,
      { method: "PUT", body: JSON.stringify({ imageIds }) },
    );
  },
  /** Egy kép feltöltése a lista végére (T4.1-D3); a mező neve `file`, mint a szerveren. */
  uploadImage(token: string, id: string, file: File) {
    const body = new FormData();
    body.append("file", file);
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/images`,
      token,
      { method: "POST", body },
    );
  },
  /** Egy kép törlése (T4.1-D3); a fájlt a szerver a sor után viszi el. */
  deleteImage(token: string, id: string, imageId: string) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}`,
      token,
      { method: "DELETE" },
    );
  },
  /** A tárolt kép fájlja: a feltöltött képnek nincs webcíme, a lap innen mutatja. */
  async downloadImage(token: string, id: string, imageId: string) {
    const response = await fetch(
      `${API_PREFIX}/products/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}/file`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw new Error("A kép nem tölthető be.");
    return response.blob();
  },
  takeCatalogAuthority(token: string, id: string) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/catalog-authority/acropora`,
      token,
      { method: "POST" },
    );
  },
  updateExtension(
    token: string,
    variantId: string,
    input: ProductExtensionUpdateInput,
  ) {
    return apiRequest<ProductExtensionDetail>(
      `/product-extensions/${encodeURIComponent(variantId)}`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  addBarcode(token: string, variantId: string, input: AddProductBarcodeInput) {
    return apiRequest<ProductBarcodeSummary>(
      `/product-barcodes/${encodeURIComponent(variantId)}`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  setPrimaryBarcode(token: string, variantId: string, barcodeId: string) {
    return apiRequest<ProductBarcodeListResponse>(
      `/product-barcodes/${encodeURIComponent(variantId)}/${encodeURIComponent(barcodeId)}/primary`,
      token,
      { method: "PATCH" },
    );
  },
  removeBarcode(token: string, variantId: string, barcodeId: string) {
    return apiRequest<ProductBarcodeListResponse>(
      `/product-barcodes/${encodeURIComponent(variantId)}/${encodeURIComponent(barcodeId)}`,
      token,
      { method: "DELETE" },
    );
  },
  /**
   * AZ OS "ÚJ TERMÉK" (kártya 94f8e5d0): a termék és a változata egy hívásban; a szerver adja a cikkszámot, és a webshopot kihagyja.
   */
  create(token: string, input: ProductCreateInput) {
    return apiRequest<ProductDetail>("/products", token, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  /**
   * A termék üzleti mezőinek módosítása. A szerver csak akkor engedi, ha a
   * törzsadat gazdája az Acropora OS; UNAS-gazdájú terméknél 409-cel válaszol.
   * A tiltás nem itt van, hanem a szolgáltatásban.
   */
  update(token: string, id: string, input: ProductUpdateInput) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}`,
      token,
      { method: "PATCH", body: JSON.stringify(input) },
    );
  },
  /**
   * A nevek kozvetlen irasa (kartya 20b0dd47): a UNAS-gazdaju termeken is megy (a nevek Acropora-tulajdonuak), a termek
   * tobbi mezoje nem erintett. A valasz a frissitett reszletes nezet.
   */
  updateNames(
    token: string,
    id: string,
    input: Pick<ProductUpdateInput, "magyarNev" | "angolNev" | "nemetNev">,
  ) {
    return apiRequest<ProductDetail>(
      `/products/${encodeURIComponent(id)}/names`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /** A tartasi blokk (V2.2, kartya d2fc06e7): a tenyek, az ellenorzes es a hianyzo kotelezo mezok. */
  husbandry(token: string, id: string) {
    return apiRequest<ProductHusbandry>(
      `/products/${encodeURIComponent(id)}/husbandry`,
      token,
    );
  },
  /** A tartasi tenyek irasa; csak az adott kulcsok irodnak, `null` torol, `ellenorizve: true` ellenoriz. */
  updateHusbandry(token: string, id: string, input: ProductHusbandryInput) {
    return apiRequest<ProductHusbandry>(
      `/products/${encodeURIComponent(id)}/husbandry`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  categoryOptions(token: string) {
    return apiRequest<CatalogOption[]>("/categories/options", token);
  },
  brandOptions(token: string) {
    return apiRequest<CatalogOption[]>("/brands/options", token);
  },
};

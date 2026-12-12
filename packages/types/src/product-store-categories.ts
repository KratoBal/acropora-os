/**
 * A WEBSHOP-KATEGÓRIÁK AZ OS-BEN FELVETT TERMÉKEN (kártya 94f8e5d0, S2b, acrobot 71348). A Medusa-vetítés a termék kategóriáit a webshop-kategóriafából (`StoreCategory`)
 * veszi, ha a terméknek van ilyen sora (egyébként a UNAS-fából): eddig ezt csak a betöltő parancs írta. Itt a terméklapon kapja meg az OS-ben felvett termék.
 */
export const PRODUCT_STORE_CATEGORY_MAX = 10;

/** A kategóriafa egy sora a választóhoz; a `label` a szülőkkel együtt ("Akvarisztika › Vízkezelés"). */
export interface StoreCategoryOption {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  label: string;
  isActive: boolean;
}

export interface ProductStoreCategoryAssignment {
  storeCategoryId: string;
  isPrimary: boolean;
}

export interface ProductStoreCategoryRow extends ProductStoreCategoryAssignment {
  label: string;
}

export interface ProductStoreCategories {
  productId: string;
  /** csak az OS-ben felvett, Acropora-gazdájú termék szerkeszthető; a UNAS-termék kategóriáit a betöltő parancs adja */
  editable: boolean;
  assignments: ProductStoreCategoryRow[];
}

export interface SetProductStoreCategoriesInput {
  assignments: ProductStoreCategoryAssignment[];
}

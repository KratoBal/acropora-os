import type { BrandFact, BrandGalleryImage } from "./brand-template.js";

export type BrandStatusFilter = "ACTIVE" | "ARCHIVED" | "ALL";

export interface BrandAlias {
  id: string;
  alias: string;
  normalizedAlias: string;
  source: string;
  sourceExternalId?: string;
  isPreferred: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BrandExternalMapping {
  id: string;
  system: string;
  externalId: string;
  externalKey?: string;
}

export interface BrandUsage {
  productCount: number;
  reviewReferenceCount: number;
}

export interface BrandSummary {
  id: string;
  name: string;
  normalizedName: string;
  slug: string;
  isActive: boolean;
  archivedAt?: string;
  aliases: BrandAlias[];
  externalMappings: BrandExternalMapping[];
  usage: BrandUsage;
  createdAt: string;
  updatedAt: string;
}

/**
 * Where the brand's own page in the webshop stands (card 5f75af52). `carried`: the shop holds what is saved here; `waiting`: a run is on its way;
 * `failed`: the shop did not take it, the next round tries again; `archived` and `no-product`: the shop shows no page of it; `off`: this
 * environment sends nothing to the shop.
 */
export type BrandShopPage =
  | { state: "off" | "archived" | "no-product" | "waiting" }
  | { state: "carried"; carriedAt?: string }
  | { state: "failed"; failedAt: string };

export interface BrandDetail extends BrandSummary {
  shopPage?: BrandShopPage;
  description?: string;
  websiteUrl?: string;
  logoUrl?: string;
  /** SEO P0 PR 11: the brand page's title, description and intro. */
  seoTitle?: string;
  metaDescription?: string;
  intro?: string;
  /** The Merchant feed's brand name, when it differs from `name`. */
  merchantBrandName?: string;
  /** The brand page template's fields (card 15b5ad54); all optional, an empty one is not drawn. The about text is `intro`. */
  accentColor?: string;
  heroImageUrl?: string;
  heroImageMobileUrl?: string;
  tagline?: string;
  facts?: BrandFact[];
  gallery?: BrandGalleryImage[];
  categoryImages?: Record<string, string>;
  showTileSection?: boolean;
  metadata?: Record<string, unknown>;
}

/**
 * A MÁRKÁK LISTÁJÁNAK RENDEZHETŐ OSZLOPAI (Balázs kérése, kártya 2f6369a4). A lista lapozott, ezért a rendezés a szerveren történik.
 * Három oszlop rendezhető: a név, a termékek száma (a kapcsolat saját darabszáma, ugyanaz, amit a lap kiír) és a frissítés ideje.
 * Nem rendezhető: a "Státusz" (kétállapotú jelző, szűrője van), az "Aliasok" (több érték) és az "UNAS" (a külső hozzárendelésből
 * következő felirat). Az alap sorrend a név.
 */
export const BRAND_LIST_SORT_FIELDS = [
  "name",
  "productCount",
  "updatedAt",
] as const;
export type BrandListSortField = (typeof BRAND_LIST_SORT_FIELDS)[number];

export interface BrandListResponse {
  items: BrandSummary[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface CreateBrandInput {
  name: string;
  description?: string;
  websiteUrl?: string;
  logoUrl?: string;
  aliases?: Array<{
    alias: string;
    source?: string;
    sourceExternalId?: string;
    isPreferred?: boolean;
  }>;
  unasExternalId?: string;
}

export interface UpdateBrandInput {
  name?: string;
  description?: string | null;
  websiteUrl?: string | null;
  logoUrl?: string | null;
  seoTitle?: string | null;
  metaDescription?: string | null;
  intro?: string | null;
  merchantBrandName?: string | null;
  // the brand page template's fields (card 15b5ad54): absent = unchanged, `null` = cleared; the rules are `brandTemplateErrors`
  accentColor?: string | null;
  heroImageUrl?: string | null;
  heroImageMobileUrl?: string | null;
  tagline?: string | null;
  facts?: BrandFact[] | null;
  gallery?: BrandGalleryImage[] | null;
  categoryImages?: Record<string, string> | null;
  showTileSection?: boolean;
  expectedUpdatedAt: string;
}

export interface BrandAliasInput {
  alias: string;
  source?: string;
  sourceExternalId?: string;
  isPreferred?: boolean;
  expectedUpdatedAt?: string;
}

export interface BrandMutationResponse {
  brand: BrandDetail;
  message: string;
}

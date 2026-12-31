/**
 * THE BRAND AS THE COMMERCE BRAND MODULE STORES IT (SEO P0 PR 11, C7).
 *
 * The OS `Brand` is the owner; the commerce `brand` module is a read model
 * that only keeps what it is sent. The field names are the commerce module's
 * own (`apps/backend/src/api/admin/brands/validators.ts` in
 * acropora-commerce), not Medusa's: there is no Medusa brand entity.
 *
 * The collection projection (`medusa-brand.policy.ts`) stays as it is for
 * now: the storefront brand page still lists its products by collection, so
 * both are written until the listing moves to the link. Dropping the link is
 * the rollback; the collection is untouched by it.
 *
 * THE BRAND PAGE TEMPLATE'S FIELDS (card 15b5ad54, O3) travel with the record:
 * colour, the two hero pictures, tagline, facts, gallery, category pictures and
 * the tile switch. The shop stores an empty list as `[]` and an empty map as
 * `{}`, so the comparison treats `null` and the empty value as the same thing
 * (otherwise a brand without a template would look "different" on every run
 * and be written again and again).
 */
export type MedusaBrandRecord = {
  name: string;
  handle: string;
  description: string | null;
  intro: string | null;
  seo_title: string | null;
  meta_description: string | null;
  logo_url: string | null;
  website_url: string | null;
  accent_color: string | null;
  hero_image_url: string | null;
  hero_image_mobile_url: string | null;
  tagline: string | null;
  facts: { value: string; label: string }[];
  gallery: { url: string; alt: string }[];
  category_images: Record<string, string>;
  show_tile_section: boolean;
};

export type OsBrandForShop = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  intro: string | null;
  seoTitle: string | null;
  metaDescription: string | null;
  logoUrl: string | null;
  websiteUrl: string | null;
  accentColor: string | null;
  heroImageUrl: string | null;
  heroImageMobileUrl: string | null;
  tagline: string | null;
  /** JSON columns: read defensively (`readFacts`, `readGallery`, `readCategoryImages`). */
  facts: unknown;
  gallery: unknown;
  categoryImages: unknown;
  showTileSection: boolean;
  isActive: boolean;
  archivedAt: Date | null;
};

/** The columns the projection reads, in one place for the query and the test. */
export const OS_BRAND_FOR_SHOP_SELECT = {
  id: true,
  name: true,
  slug: true,
  description: true,
  intro: true,
  seoTitle: true,
  metaDescription: true,
  logoUrl: true,
  websiteUrl: true,
  accentColor: true,
  heroImageUrl: true,
  heroImageMobileUrl: true,
  tagline: true,
  facts: true,
  gallery: true,
  categoryImages: true,
  showTileSection: true,
  isActive: true,
  archivedAt: true,
} as const;

/**
 * A brand that is switched off or archived does not get a shop page, so its
 * products go out without a brand link rather than pointing at a page that
 * should not exist. The collection side has its own rule and is not touched.
 */
export function brandIsShown(brand: OsBrandForShop | null): boolean {
  return Boolean(brand && brand.isActive && !brand.archivedAt);
}

/** Blank strings travel as `null`: the storefront falls back on `null` only. */
function orNull(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The stored facts as the shop takes them: only well-formed rows, trimmed, at most four. */
export function readFacts(value: unknown): { value: string; label: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((row) =>
      isObject(row) &&
      typeof row.value === "string" &&
      typeof row.label === "string" &&
      row.value.trim() &&
      row.label.trim()
        ? [{ value: row.value.trim(), label: row.label.trim() }]
        : [],
    )
    .slice(0, 4);
}

/** The stored gallery as the shop takes it: a picture needs its address and its alt text; at most three. */
export function readGallery(value: unknown): { url: string; alt: string }[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((row) =>
      isObject(row) &&
      typeof row.url === "string" &&
      typeof row.alt === "string" &&
      row.url.trim() &&
      row.alt.trim()
        ? [{ url: row.url.trim(), alt: row.alt.trim() }]
        : [],
    )
    .slice(0, 3);
}

/** The stored category pictures as the shop takes them: handle to address, text values only. */
export function readCategoryImages(value: unknown): Record<string, string> {
  if (!isObject(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([handle, url]) =>
      handle.trim() && typeof url === "string" && url.trim()
        ? [[handle.trim(), url.trim()] as const]
        : [],
    ),
  );
}

export function brandRecord(brand: OsBrandForShop): MedusaBrandRecord {
  return {
    name: brand.name,
    handle: brand.slug,
    description: orNull(brand.description),
    intro: orNull(brand.intro),
    seo_title: orNull(brand.seoTitle),
    meta_description: orNull(brand.metaDescription),
    logo_url: orNull(brand.logoUrl),
    website_url: orNull(brand.websiteUrl),
    accent_color: orNull(brand.accentColor),
    hero_image_url: orNull(brand.heroImageUrl),
    hero_image_mobile_url: orNull(brand.heroImageMobileUrl),
    tagline: orNull(brand.tagline),
    facts: readFacts(brand.facts),
    gallery: readGallery(brand.gallery),
    category_images: readCategoryImages(brand.categoryImages),
    show_tile_section: brand.showTileSection,
  };
}

const RECORD_KEYS: readonly (keyof MedusaBrandRecord)[] = [
  "name",
  "handle",
  "description",
  "intro",
  "seo_title",
  "meta_description",
  "logo_url",
  "website_url",
  "accent_color",
  "hero_image_url",
  "hero_image_mobile_url",
  "tagline",
];

/**
 * A field the shop does not send back counts as a difference, not a match. The template's lists and the switch are compared as the shop stores them:
 * a missing list is the empty one, a missing switch is "on" (the default), so an old shop record that never heard of the template is NOT mistaken for a match
 * of a brand that has template content, and a brand with none is not rewritten forever.
 */
export function brandRecordDiffers(
  current: Partial<MedusaBrandRecord> | null,
  wanted: MedusaBrandRecord,
): boolean {
  if (!current) return true;
  if (RECORD_KEYS.some((key) => (current[key] ?? null) !== wanted[key]))
    return true;
  // the rows are compared by their VALUES in a fixed key order: the shop's JSON storage may hand a row back as {label, value} (jsonb orders keys by length, then alphabetically),
  // and a key order is not a difference (barracuda on #3518: it would rewrite the record on every round)
  if (
    JSON.stringify(factRows(current.facts)) !==
    JSON.stringify(factRows(wanted.facts))
  )
    return true;
  if (
    JSON.stringify(galleryRows(current.gallery)) !==
    JSON.stringify(galleryRows(wanted.gallery))
  )
    return true;
  if (
    JSON.stringify(sortedEntries(current.category_images ?? {})) !==
    JSON.stringify(sortedEntries(wanted.category_images))
  )
    return true;
  return (current.show_tile_section ?? true) !== wanted.show_tile_section;
}

const factRows = (rows: { value: string; label: string }[] | undefined) =>
  (rows ?? []).map((row) => [row.value, row.label]);

const galleryRows = (rows: { url: string; alt: string }[] | undefined) =>
  (rows ?? []).map((row) => [row.url, row.alt]);

const sortedEntries = (map: Record<string, string>) =>
  Object.entries(map).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

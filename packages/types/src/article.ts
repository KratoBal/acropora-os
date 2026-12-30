/**
 * THE ARTICLE BODY of a content item on the ARTICLE channel (acrobot's
 * decision, 2026-10-26, msg 36158, variant A): the approval path, the comments
 * and the "waiting on" lists stay with the `ContentItem`; this is only what an
 * article needs on top: excerpt, body, cover, channels, SEO, linked products
 * and taxa.
 *
 * The body is rich text in the shared sanitizer's `full` profile; the API
 * sanitizes it on save (this package does not depend on the sanitizer). A
 * strict parse here, like the home page's: an unknown field, a bad slug, a
 * non-https image or a duplicate link is refused before the store.
 */

/** Where an article shows. The storefront side draws it later. */
export const ARTICLE_CHANNELS = ["WEBSHOP_BLOG", "REEFCLUB"] as const;
export type ArticleChannel = (typeof ARTICLE_CHANNELS)[number];

/**
 * THE CONTENT CHANNELS WHOSE BODY IS AN ARTICLE BODY (card 77f91576, R4, acrobot 64265 variant A): the video script uses the
 * article's editor, citation check and approval, because the Research Engine's point is the trace from each sentence to its
 * source. Its scenes are the body's headings, the narration their paragraphs.
 */
export const ARTICLE_BODY_CHANNELS = ["ARTICLE", "VIDEO_SCRIPT"] as const;

export function hasArticleBody(channel: string): boolean {
  return (ARTICLE_BODY_CHANNELS as readonly string[]).includes(channel);
}

/**
 * A VIDEO SCRIPT SHOWS NOWHERE: it is filmed, not published, so it has no place to appear (`channels` stays empty) and its
 * path ends at the approval. Only the article may carry a webshop blog or ReefClub channel.
 */
export function publishableChannels(
  channel: string,
): readonly ArticleChannel[] {
  return channel === "ARTICLE" ? ARTICLE_CHANNELS : [];
}

export const ARTICLE_LIMITS = {
  slug: 120,
  excerpt: 300,
  bodyHtml: 100_000,
  imageUrl: 1000,
  imageAlt: 300,
  byline: 100,
  seoTitle: 70,
  metaDescription: 160,
  products: 20,
  taxa: 30,
} as const;

/** Lower-case letters and digits in hyphen-separated groups: the URL part. */
export const ARTICLE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A taxon key of the knowledge base vocabulary (`KnowledgeVocabularyEntry.key`). */
export const ARTICLE_TAXON_KEY = /^[A-Z0-9_]{1,64}$/;

export interface ArticleBodyInput {
  slug: string;
  excerpt: string;
  bodyHtml: string;
  coverImageUrl: string | null;
  coverImageAlt: string | null;
  channels: ArticleChannel[];
  byline: string | null;
  seoTitle: string | null;
  metaDescription: string | null;
  ogImageUrl: string | null;
  noindex: boolean;
  /** The linked products, in order (the first shows first). */
  productIds: string[];
  taxonKeys: string[];
}

/** One approved, unchangeable snapshot, as the editor lists it. */
export interface ArticleRevisionSummary {
  id: string;
  approvedAt: string;
  approvedById: string;
  contentHash: string;
}

/** One side of a comparison: an approved revision, or the body being edited. */
export type ArticleDiffSide =
  | { kind: "revision"; id: string; approvedAt: string }
  | { kind: "current"; updatedAt: string };

/** A run of words inside a changed paragraph. */
export interface ArticleDiffSegment {
  kind: "same" | "added" | "removed";
  text: string;
}

/**
 * One paragraph (block of the plain text) in the comparison. A removed block
 * followed by an added one is shown as one CHANGED block, with the words that
 * differ marked.
 */
export type ArticleDiffBlock =
  | { kind: "same" | "added" | "removed"; text: string }
  | { kind: "changed"; segments: ArticleDiffSegment[] };

/** The public fields beside the body that a comparison names when they differ. */
export const ARTICLE_DIFF_FIELDS = [
  "title",
  "excerpt",
  "byline",
  "seoTitle",
  "metaDescription",
  "coverImageUrl",
  "coverImageAlt",
  "ogImageUrl",
  "channels",
  "noindex",
] as const;
export type ArticleDiffField = (typeof ARTICLE_DIFF_FIELDS)[number];

/**
 * TWO VERSIONS OF AN ARTICLE SIDE BY SIDE (research plan v4, 9.2 S5: "két
 * egymás utáni változat különbsége megjeleníthető"): the fields that differ,
 * and the body paragraph by paragraph.
 */
export interface ArticleRevisionDiff {
  from: ArticleDiffSide;
  to: ArticleDiffSide;
  fields: { field: ArticleDiffField; before: string; after: string }[];
  body: ArticleDiffBlock[];
  /** Whether the two sides hold the same text and fields. */
  identical: boolean;
}

export interface ArticleDetail extends Omit<ArticleBodyInput, "productIds"> {
  contentId: string;
  products: { productId: string; name: string; sortOrder: number }[];
  /** The revision the last approval fixed; `null` while not approved. */
  approvedRevision: ArticleRevisionSummary | null;
  /** The revision the public sees; `null` while not published. */
  publishedRevision: ArticleRevisionSummary | null;
  publishedAt: string | null;
  revisions: ArticleRevisionSummary[];
  updatedAt: string;
  /** Az ellenőrizetlen kutatási vázlat, amiből a cikk indult (R3), vagy `null`. Csak a létrehozás írja; a régebbi szerver nem küldi. */
  unverifiedResearchDraftId?: string | null;
}

/** A taxon the article can be linked to, from the knowledge base vocabulary. */
export interface ArticleTaxonOption {
  key: string;
  /** GROUP | GENUS | SPECIES, or `null` where the vocabulary does not say. */
  rank: string | null;
  /** The first recognised form, or the key where there is none. */
  label: string;
}

/**
 * WHAT THE ARTICLE EDITOR LOADS (GET /content/:id/article). The image hosts
 * are the list the save cleans with (`RICH_TEXT_IMAGE_HOSTS`), so the editor
 * offers and the preview shows only images the save keeps. The taxon options
 * come with it, because the vocabulary's own endpoint needs `knowledge.view`,
 * which a content editor need not hold.
 */
export interface ArticleEditorData {
  article: ArticleDetail | null;
  /**
   * Whether the body may change now: the item is an article in the author's or
   * the reviewer's state. The server's own rule, so the editor keeps no list.
   */
  editable: boolean;
  imageHosts: string[];
  /**
   * Where a shop path in the body leads (`https://host`), for the preview: the
   * new shop's address (`WEBSHOP_PUBLIC_URL`), else the test storefront's.
   * `null` or absent means such a link opens nothing there.
   */
  shopOrigin?: string | null;
  taxonOptions: ArticleTaxonOption[];
}

export type ArticleBodyParse =
  { ok: true; value: ArticleBodyInput } | { ok: false; message: string };

const FIELDS = [
  "slug",
  "excerpt",
  "bodyHtml",
  "coverImageUrl",
  "coverImageAlt",
  "channels",
  "byline",
  "seoTitle",
  "metaDescription",
  "ogImageUrl",
  "noindex",
  "productIds",
  "taxonKeys",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An https address, or `null` for none; `false` when it is anything else. */
function optionalHttps(value: unknown): string | null | false {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || value.length > ARTICLE_LIMITS.imageUrl)
    return false;
  try {
    return new URL(value.trim()).protocol === "https:" ? value.trim() : false;
  } catch {
    return false;
  }
}

function optionalText(value: unknown, max: number): string | null | false {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || value.length > max) return false;
  return value.trim() ? value : null;
}

function uniqueStrings(
  value: unknown,
  max: number,
  shape: RegExp,
): string[] | false {
  if (!Array.isArray(value) || value.length > max) return false;
  if (value.some((v) => typeof v !== "string" || !shape.test(v))) return false;
  return new Set(value).size === value.length ? (value as string[]) : false;
}

/**
 * `contentChannel` is the item's channel: an article shows on at least one of `ARTICLE_CHANNELS`, a video script on none
 * (`publishableChannels`). Without it the body is read as an article's.
 */
export function parseArticleBodyInput(
  body: unknown,
  contentChannel = "ARTICLE",
): ArticleBodyParse {
  if (!isRecord(body))
    return { ok: false, message: "the article is an object" };
  const stray = Object.keys(body).find((key) => !FIELDS.includes(key));
  if (stray) return { ok: false, message: `unknown field ${stray}` };
  const { slug, excerpt, bodyHtml, channels, noindex } = body;
  if (
    typeof slug !== "string" ||
    slug.length > ARTICLE_LIMITS.slug ||
    !ARTICLE_SLUG.test(slug)
  )
    return {
      ok: false,
      message: "slug: lower-case letters and digits, separated by hyphens",
    };
  if (typeof excerpt !== "string" || excerpt.length > ARTICLE_LIMITS.excerpt)
    return {
      ok: false,
      message: `excerpt: a string, at most ${ARTICLE_LIMITS.excerpt} characters`,
    };
  if (typeof bodyHtml !== "string" || bodyHtml.length > ARTICLE_LIMITS.bodyHtml)
    return {
      ok: false,
      message: `bodyHtml: a string, at most ${ARTICLE_LIMITS.bodyHtml} characters`,
    };
  const allowed: readonly string[] = publishableChannels(contentChannel);
  if (
    !Array.isArray(channels) ||
    (allowed.length > 0 && channels.length === 0) ||
    channels.some((c) => typeof c !== "string" || !allowed.includes(c)) ||
    new Set(channels).size !== channels.length
  )
    return {
      ok: false,
      message: allowed.length
        ? `channels: at least one of ${allowed.join(", ")}, each once`
        : "channels: a video script shows nowhere, so it has none",
    };
  if (typeof noindex !== "boolean")
    return { ok: false, message: "noindex: true or false" };
  const coverImageUrl = optionalHttps(body.coverImageUrl);
  const ogImageUrl = optionalHttps(body.ogImageUrl);
  if (coverImageUrl === false || ogImageUrl === false)
    return { ok: false, message: "an image is an https address or empty" };
  const coverImageAlt = optionalText(
    body.coverImageAlt,
    ARTICLE_LIMITS.imageAlt,
  );
  const byline = optionalText(body.byline, ARTICLE_LIMITS.byline);
  const seoTitle = optionalText(body.seoTitle, ARTICLE_LIMITS.seoTitle);
  const metaDescription = optionalText(
    body.metaDescription,
    ARTICLE_LIMITS.metaDescription,
  );
  if (
    coverImageAlt === false ||
    byline === false ||
    seoTitle === false ||
    metaDescription === false
  )
    return {
      ok: false,
      message:
        "coverImageAlt, byline, seoTitle, metaDescription: a string within its limit, or empty",
    };
  const productIds = uniqueStrings(
    body.productIds,
    ARTICLE_LIMITS.products,
    /^[a-z0-9]{1,64}$/,
  );
  if (productIds === false)
    return {
      ok: false,
      message: `productIds: at most ${ARTICLE_LIMITS.products} different product ids`,
    };
  const taxonKeys = uniqueStrings(
    body.taxonKeys,
    ARTICLE_LIMITS.taxa,
    ARTICLE_TAXON_KEY,
  );
  if (taxonKeys === false)
    return {
      ok: false,
      message: `taxonKeys: at most ${ARTICLE_LIMITS.taxa} different taxon keys`,
    };
  return {
    ok: true,
    value: {
      slug,
      excerpt,
      bodyHtml,
      coverImageUrl,
      coverImageAlt,
      channels: channels as ArticleChannel[],
      byline,
      seoTitle,
      metaDescription,
      ogImageUrl,
      noindex,
      productIds,
      taxonKeys,
    },
  };
}

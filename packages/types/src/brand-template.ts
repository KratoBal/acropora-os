/**
 * THE BRAND PAGE TEMPLATE'S FIELDS AND THEIR RULES (card 15b5ad54; Picasso's plan `exchange/markaoldal/MARKA-TERV.md`; acrobot 73935, 74073).
 *
 * The OS owns the brand, so the rules are enforced HERE when the brand is saved; the webshop checks the same limits again (a second lock: a weak colour never reaches its CSS, a foreign
 * image host never reaches its page). Every field is optional: an empty one is simply not drawn on the page. Pure functions, no I/O, one place.
 */

export const BRAND_TAGLINE_MAX = 140;
export const BRAND_FACTS_MAX = 4;
export const BRAND_FACT_VALUE_MAX = 40;
export const BRAND_FACT_LABEL_MAX = 60;
export const BRAND_GALLERY_MAX = 3;
export const BRAND_ALT_MAX = 200;
export const BRAND_CATEGORY_IMAGES_MAX = 50;
/** White text on the accent colour must reach this contrast (WCAG 2.x AA, normal text). */
export const BRAND_ACCENT_MIN_CONTRAST = 4.5;

export interface BrandFact {
  value: string;
  label: string;
}
export interface BrandGalleryImage {
  url: string;
  alt: string;
}

/** The template fields as the editor sends them; `undefined` = unchanged, `null` = cleared. */
export interface BrandTemplateInput {
  accentColor?: string | null;
  heroImageUrl?: string | null;
  heroImageMobileUrl?: string | null;
  tagline?: string | null;
  facts?: BrandFact[] | null;
  gallery?: BrandGalleryImage[] | null;
  categoryImages?: Record<string, string> | null;
  showTileSection?: boolean;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

export const isBrandHexColor = (value: unknown): value is string =>
  typeof value === "string" && HEX.test(value);

const channel = (c: number): number => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

/** The contrast of a `#rrggbb` colour with white (WCAG relative luminance): 1 (white) to 21 (black). */
export function contrastWithWhite(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const luminance =
    0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  return 1.05 / (luminance + 0.05);
}

/**
 * Is this an image address the template may use: a full https address, and, when the webshop's own image prefix is known
 * (`BRAND_IMAGE_URL_PREFIX`, the webshop's `MEDUSA_FILE_BACKEND_URL`), one under it. Compared as NORMALISED addresses
 * (`https://host/static/../x` is `https://host/x`), the same way the webshop compares them.
 */
export function isBrandImageUrl(
  value: unknown,
  prefix?: string | null,
): value is string {
  if (typeof value !== "string" || value.length > 2000) return false;
  // NO WHITESPACE IN THE RAW TEXT (barracuda on #1084): `new URL` encodes a space, but the raw text is what is stored, and in a srcset ("a.jpg 1x, https://other/p.gif 2x") a space and a comma
  // make a second candidate on another host. The address is one token or it is no address.
  if (/\s/.test(value)) return false;
  let image: URL;
  try {
    image = new URL(value);
  } catch {
    return false;
  }
  if (image.protocol !== "https:") return false;
  const own = prefix?.trim();
  if (!own) return true;
  try {
    const base = new URL(own.replace(/\/+$/, "") + "/");
    return (
      image.origin === base.origin && image.pathname.startsWith(base.pathname)
    );
  } catch {
    return false;
  }
}

const text = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.trim().length <= max;

/**
 * The Hungarian sentences of everything wrong in the given template fields (the editor shows them as they are); empty: all good. Only the keys that are present
 * are judged: an absent key is "unchanged", a `null` is "cleared", both fine.
 */
export function brandTemplateErrors(
  input: BrandTemplateInput,
  options: { imagePrefix?: string | null } = {},
): string[] {
  const errors: string[] = [];
  const image = (v: unknown) => isBrandImageUrl(v, options.imagePrefix);
  const imageMessage = options.imagePrefix?.trim()
    ? "csak a webshopra feltöltött kép lehet (https, a bolt képcíme alatt)"
    : "csak https címen elérhető kép lehet";

  if (input.accentColor != null) {
    if (!isBrandHexColor(input.accentColor))
      errors.push("A márka színe #rrggbb alakú legyen.");
    else if (contrastWithWhite(input.accentColor) < BRAND_ACCENT_MIN_CONTRAST)
      errors.push(
        `A márka színe túl világos: a fehér szöveg legalább ${BRAND_ACCENT_MIN_CONTRAST}:1 kontrasztot kapjon rajta (most ${contrastWithWhite(input.accentColor).toFixed(2)}:1).`,
      );
  }
  for (const [key, label] of [
    ["heroImageUrl", "A hero képe"],
    ["heroImageMobileUrl", "A hero telefonos képe"],
  ] as const) {
    const value = input[key];
    if (value != null && !image(value))
      errors.push(`${label} ${imageMessage}.`);
  }
  if (input.tagline != null && !text(input.tagline, BRAND_TAGLINE_MAX))
    errors.push(
      `A rövid mondat legfeljebb ${BRAND_TAGLINE_MAX} karakter legyen.`,
    );
  if (input.facts != null) {
    if (!Array.isArray(input.facts) || input.facts.length > BRAND_FACTS_MAX)
      errors.push(`A tények legfeljebb ${BRAND_FACTS_MAX} elemű lista legyen.`);
    else
      for (const fact of input.facts) {
        if (
          !fact ||
          typeof fact !== "object" ||
          !text((fact as BrandFact).value, BRAND_FACT_VALUE_MAX) ||
          !text((fact as BrandFact).label, BRAND_FACT_LABEL_MAX)
        ) {
          errors.push(
            `Minden tény értéke (legfeljebb ${BRAND_FACT_VALUE_MAX}) és címkéje (legfeljebb ${BRAND_FACT_LABEL_MAX}) kötelező.`,
          );
          break;
        }
      }
  }
  if (input.gallery != null) {
    if (
      !Array.isArray(input.gallery) ||
      input.gallery.length > BRAND_GALLERY_MAX
    )
      errors.push(
        `A galéria legfeljebb ${BRAND_GALLERY_MAX} képet tartalmazhat.`,
      );
    else
      for (const picture of input.gallery) {
        if (
          !picture ||
          typeof picture !== "object" ||
          !image((picture as BrandGalleryImage).url)
        ) {
          errors.push(`A galéria minden képe ${imageMessage}.`);
          break;
        }
        if (!text((picture as BrandGalleryImage).alt, BRAND_ALT_MAX)) {
          errors.push(
            "A galéria minden képéhez alt szöveg kell (legfeljebb 200 karakter).",
          );
          break;
        }
      }
  }
  if (input.categoryImages != null) {
    const map = input.categoryImages;
    if (typeof map !== "object" || Array.isArray(map))
      errors.push(
        "A kategóriaképek kategória-azonosító és kép párok legyenek.",
      );
    else {
      const entries = Object.entries(map);
      if (entries.length > BRAND_CATEGORY_IMAGES_MAX)
        errors.push(
          `A kategóriaképek legfeljebb ${BRAND_CATEGORY_IMAGES_MAX} kategóriára szólhatnak.`,
        );
      else if (
        entries.some(
          ([key, url]) => key.length === 0 || key.length > 120 || !image(url),
        )
      )
        errors.push(`A kategóriaképek mindegyike ${imageMessage}.`);
    }
  }
  return errors;
}

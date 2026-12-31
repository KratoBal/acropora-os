/**
 * THE SAVED COPIES OF THE OLD PLATFORM'S DESCRIPTION IMAGES (K4, card c49fa456, 2026-12-18).
 *
 * Some UNAS descriptions embed pictures hosted on the old platform's machine (`shop.unas.hu/shop_ordered/47679/pic/...`). They all
 * load today and all break when the old shop goes away. On 2026-09-07 the 22 files were saved (`store/megorzott/unas-leiras-kepek-2026-09-07`,
 * a manifest with the sha256 of each). The projection writes the description from the UNAS text, and a change made to the OS copy would
 * come back with the next UNAS change, so the rewrite is done at projection time, like the old-shop links (`medusa-description-links.ts`):
 * the source is never touched, and it is always worked from the table below.
 *
 * THE TABLE HOLDS ONLY THE COPIES A PROJECTED DESCRIPTION NEEDS TODAY: five of `maxspect-rsx-150-w-led-lampa` (test shop, 2026-12-18) and
 * the layer table of Aquaforest Bio Sand (AFO-10108062, live shop, 2026-12-26). The other sixteen saved files stay in the store folder; if a
 * description that carries one comes back, its entry goes here and its file into the storefront.
 *
 * WHERE THE COPIES LIVE: the storefront's `public/images/leiras/` folder, so the address is the shop's own path (`/images/leiras/<file>`),
 * which needs no host setting and passes the shop's content policy. PAIR: acropora-commerce `apps/storefront/public/images/leiras/` and
 * its spec `apps/storefront/src/lib/util/leiras-kepek.spec.ts`: two repos with no common package, so if a name here differs from a file
 * there, the picture breaks quietly on that page; the commerce spec lists the same names.
 *
 * WHAT IT REWRITES: only the `src` attribute of an `<img>`, only an EXACT URL of the table (http, https or protocol-relative), nothing else.
 * Idempotent: the rewritten address is no longer a table key.
 */
export const SAVED_IMAGE_COPIES: Readonly<Record<string, string>> = {
  "shop.unas.hu/shop_ordered/47679/pic/aquaforest-bio-sand-75kg.jpg.png":
    "/images/leiras/unas-aquaforest-bio-sand-75kg.png",
  "shop.unas.hu/shop_ordered/47679/pic/catalog-07.jpeg":
    "/images/leiras/unas-catalog-07.jpeg",
  "shop.unas.hu/shop_ordered/47679/pic/catalog-08.jpeg":
    "/images/leiras/unas-catalog-08.jpeg",
  "shop.unas.hu/shop_ordered/47679/pic/maxspect-rsx_2.jpeg":
    "/images/leiras/unas-maxspect-rsx_2.jpeg",
  "shop.unas.hu/shop_ordered/47679/pic/maxspect.png":
    "/images/leiras/unas-maxspect.png",
  "shop.unas.hu/shop_ordered/47679/pic/r5-highlight-1.jpeg":
    "/images/leiras/unas-r5-highlight-1.jpeg",
};

const IMG_SRC = /(<img\b[^>]*?(?<![-\w])src\s*=\s*)(["'])([^"']*)\2/gi;

export interface SavedImageResult {
  text: string | null;
  /** How many `src` values were replaced. */
  rewritten: number;
}

/** The URL without its scheme, which is how the table keys it (`https://`, `http://` and `//` all match). */
function keyOf(url: string): string {
  return url.trim().replace(/^(?:https?:)?\/\//i, "");
}

export function rewriteSavedImageSources(
  html: string | null,
  table: Readonly<Record<string, string>> = SAVED_IMAGE_COPIES,
): SavedImageResult {
  if (html === null) return { text: null, rewritten: 0 };
  let rewritten = 0;
  const text = html.replace(
    IMG_SRC,
    (whole, head: string, quote: string, value: string) => {
      const copy = Object.prototype.hasOwnProperty.call(table, keyOf(value))
        ? table[keyOf(value)]
        : undefined;
      if (!copy) return whole;
      rewritten += 1;
      return `${head}${quote}${copy}${quote}`;
    },
  );
  return { text, rewritten };
}

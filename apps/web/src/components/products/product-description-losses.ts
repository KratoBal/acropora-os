import { sanitizeRichHtml } from "@acropora/rich-text";

/**
 * WHAT A SAVE TAKES OUT OF A STORED DESCRIPTION, IN THE SHOP PERSON'S WORDS.
 *
 * The cleaner's own report names tags (`meta`, `td style`), and most of those
 * never showed: of the 245 live long texts (measured 2026-12-26) 98 lose some
 * markup, but only a part of them loses anything a customer sees. A warning
 * that is mostly about nothing teaches people to skip it, so only what the
 * shop's page shows today is named: its cleaner keeps pictures from any host,
 * embedded videos, text colour and size, alignment, sub- and superscript and
 * every heading level, and the editor does not.
 *
 * The TEXT never gets lost: on all 393 live texts (245 long, 148 short) the
 * words were the same before and after.
 */

const count = (html: string, pattern: RegExp) =>
  (html.match(pattern) ?? []).length;

/** Black and white are not a loss: the shop's page drops them too. */
const VISIBLE_COLOR =
  /<[^>]+\sstyle="(?:[^"]*;)?\s*color:(?!\s*(?:#0{3}(?:0{3})?\b|#f{3}(?:f{3})?\b|black\b|white\b))/i;
const FONT_SIZE = /<[^>]+\sstyle="(?:[^"]*;)?\s*font-size:/i;
const ALIGNED =
  /<[^>]+\s(?:align="|style="(?:[^"]*;)?\s*text-align:\s*)(?:center|right|justify)/i;

export function lostOnSave(
  html: string,
  imageHosts: readonly string[],
): string[] {
  if (!html) return [];
  const saved = sanitizeRichHtml(html, {
    profile: "full",
    allowedImageHosts: imageHosts,
  });
  const lost: string[] = [];
  const images = count(html, /<img\b/gi) - count(saved, /<img\b/gi);
  if (images > 0)
    lost.push(`${images} kép (kép csak a saját képtárhelyünkről maradhat meg)`);
  const videos = count(html, /<(?:iframe|video)\b/gi);
  if (videos > 0) lost.push(`${videos} beágyazott videó`);
  const links =
    count(html, /<a\b[^>]*\shref=/gi) - count(saved, /<a\b[^>]*\shref=/gi);
  if (links > 0) lost.push(`${links} hivatkozás (a szövege megmarad)`);
  if (/<h[1456]\b/i.test(html)) lost.push("alcímek kiemelése");
  if (VISIBLE_COLOR.test(html) || FONT_SIZE.test(html))
    lost.push("betűszín vagy betűméret");
  if (ALIGNED.test(html)) lost.push("igazítás");
  if (/<su[bp]\b/i.test(html)) lost.push("alsó és felső index");
  return lost;
}

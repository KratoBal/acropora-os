/**
 * THE "FRISS A BOLTBÓL" ROW'S RULES (os-friss-a-boltbol, card cac48419; Balázs allowed the Facebook row on the test storefront 2026-12-13 16:40 UTC).
 * PURE FUNCTIONS, shared by the mirror (which copies a post's image into the OS's own store) and the homepage projection (which sends the row
 * to the shop), so "which post belongs to the row" is one rule in one place.
 *
 * THE IMAGE IS COPIED, NOT LINKED: the Facebook `full_picture` address is signed and expires within days, so the shop would show a broken
 * image. The mirror copies it into the article image store (`ArticleImage`, public at `/public/article-images/<id>`, the same address the
 * Tudástár covers already reach the storefront from).
 *
 * WHICH ADDRESS COUNTS AS "ANOTHER IMAGE": the host and the path, without the query. Facebook re-signs the same picture (a new `oe=` and
 * `_nc_` query), and a re-sign is not a new image; a new path is. A failed copy leaves the stored key as it was, so the next apply tries again.
 */

/** The row's tag, in the post's text. */
export const FRESH_TAG = "#acroporafriss";
/** The row's length and age (acrobot 71605). */
export const FRESH_MAX = 6;
export const FRESH_MAX_AGE_DAYS = 60;
/** The excerpt's length on the shop (agreed with murena). */
export const FRESH_EXCERPT_MAX = 280;

const DAY_MS = 86_400_000;

/** The links the shop lets out (murena 71611): Facebook's own hosts only, https. */
const FRESH_LINK_HOSTS = new Set([
  "facebook.com",
  "www.facebook.com",
  "m.facebook.com",
]);

export function freshLinkAllowed(url: string | null): url is string {
  if (!url || url.length > 2000) return false;
  try {
    const target = new URL(url);
    return (
      target.protocol === "https:" &&
      !target.username &&
      !target.password &&
      target.port === "" &&
      FRESH_LINK_HOSTS.has(target.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/*
  THE TAG AS A WHOLE WORD: `#acroporafrissitett` is another tag. JavaScript's `\b` is ASCII only and would treat an accented letter after
  the tag as a word end, so the end is "not followed by a letter, a digit or an underscore" in Unicode terms.
*/
const TAG = /#acroporafriss(?![\p{L}\p{N}_])/iu;

/** Does the post belong to the row by its own data: sent, tagged, and not older than the row's age. */
export function isFreshCandidate(
  post: { state: string; body: string | null; at: Date | null },
  now: Date,
): boolean {
  if (post.state !== "SENT" || !post.at || !post.body) return false;
  if (post.at.getTime() < now.getTime() - FRESH_MAX_AGE_DAYS * DAY_MS)
    return false;
  return TAG.test(post.body);
}

/** Only Facebook's own image servers are fetched (`scontent-*.xx.fbcdn.net`); anything else is never asked. */
export function imageHostAllowed(url: string): boolean {
  try {
    const target = new URL(url);
    const host = target.hostname.toLowerCase();
    return (
      target.protocol === "https:" &&
      !target.username &&
      !target.password &&
      (target.port === "" || target.port === "443") &&
      host.endsWith(".fbcdn.net")
    );
  } catch {
    return false;
  }
}

/** The image's key: host and path, no query (see above). `null` for anything that is not an https address. */
export function imageSourceKey(url: string): string | null {
  try {
    const target = new URL(url);
    if (target.protocol !== "https:") return null;
    return `${target.hostname.toLowerCase()}${target.pathname}`;
  } catch {
    return null;
  }
}

export type ImagePlan =
  | { kind: "keep" }
  | { kind: "clear" }
  | { kind: "copy"; url: string; source: string };

/**
 * WHAT TO DO WITH ONE POST'S IMAGE. `imageUrl` undefined: the sender did not send the key (its switch is off), nothing changes. `null`: the post
 * has no usable image, a stored one is cleared. An address: copied when the post belongs to the row and the stored key differs (or nothing is
 * stored); a post outside the row is never fetched, so the first run does not download the page's whole history.
 */
export function planImage(
  stored: { mirrorImageId: string | null; mirrorImageSource: string | null },
  imageUrl: string | null | undefined,
  candidate: boolean,
): ImagePlan {
  if (imageUrl === undefined) return { kind: "keep" };
  if (imageUrl === null)
    return stored.mirrorImageId || stored.mirrorImageSource
      ? { kind: "clear" }
      : { kind: "keep" };
  if (!candidate) return { kind: "keep" };
  const source = imageSourceKey(imageUrl);
  if (!source) return { kind: "keep" };
  if (stored.mirrorImageId && stored.mirrorImageSource === source)
    return { kind: "keep" };
  return { kind: "copy", url: imageUrl, source };
}

/** The row's text: the post's text without the tag, on one line, no control characters, at most 280 characters, cut at a word. */
export function freshExcerpt(body: string | null): string {
  const text = (body ?? "")
    .replace(new RegExp(TAG.source, "giu"), " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (text.length <= FRESH_EXCERPT_MAX) return text;
  const cut = text.slice(0, FRESH_EXCERPT_MAX - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > FRESH_EXCERPT_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** One mirrored post as the projection reads it. */
export interface FreshSourceRow {
  state: string;
  body: string | null;
  sentAt: Date | null;
  externalUrl: string | null;
  mirrorImageId: string | null;
}

/** One post of the row, as the shop's record carries it (snake case, like the slides). */
export interface FreshPostRecord {
  image_url: string;
  text: string;
  url: string;
  published_at: string;
}

/**
 * THE ROW: the newest six posts that belong to it, have an image in our store and a link on Facebook's own host (the shop refuses the whole
 * record for any other, murena 71611). `imageBase` is the public base of the
 * article images; without it there is no address the shop could show, and the row is empty.
 */
export function freshPostRecords(
  rows: readonly FreshSourceRow[],
  imageBase: string | null,
  now: Date,
): FreshPostRecord[] {
  if (!imageBase) return [];
  return rows
    .filter(
      (row) =>
        row.mirrorImageId !== null &&
        freshLinkAllowed(row.externalUrl) &&
        isFreshCandidate(
          { state: row.state, body: row.body, at: row.sentAt },
          now,
        ),
    )
    .sort((a, b) => b.sentAt!.getTime() - a.sentAt!.getTime())
    .slice(0, FRESH_MAX)
    .map((row) => ({
      image_url: `${imageBase}/public/article-images/${row.mirrorImageId}`,
      text: freshExcerpt(row.body),
      url: row.externalUrl!,
      published_at: row.sentAt!.toISOString(),
    }));
}

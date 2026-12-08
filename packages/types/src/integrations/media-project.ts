/**
 * THE VIDEO PROJECTS (task mediatar-projektek-s1; the folder template: exchange/tartalom/mediatar-projekt-egy-oldal-2026-12-08.md, Balázs
 * 2026-12-08: "the 11 folders and the names are good").
 *
 * One project is one video: one folder on the NAS, always the same eleven subfolders. The OS gives the project its CODE (`YYYY-MM-short-name`,
 * lower case, no accents, hyphens), and the code is the folder's name: the same on a Mac, on an iPad, on the NAS and in a link. The OS does
 * NOT write to the NAS (slice 1): it shows the path and the folder names, and the folder is made by hand.
 *
 * The code is made here, in one place, so the screen's preview and the server's answer cannot differ.
 */

/** The eleven subfolders of a project folder, in this order (the template's table). */
export const MEDIA_PROJECT_FOLDERS = [
  "00_projekt",
  "01_nyersanyag",
  "02_proxy",
  "03_kepek",
  "04_hang",
  "05_zene",
  "06_grafika",
  "07_davinci",
  "08_render",
  "09_kozzetetel",
  "10_licenc",
] as const;
export type MediaProjectFolder = (typeof MEDIA_PROJECT_FOLDERS)[number];

/** Planning, shooting, editing, done, published: set by hand, any to any. */
export const MEDIA_PROJECT_STATUSES = [
  "PLANNING",
  "SHOOTING",
  "EDITING",
  "DONE",
  "PUBLISHED",
] as const;
export type MediaProjectStatus = (typeof MEDIA_PROJECT_STATUSES)[number];

export const MEDIA_PROJECT_TITLE_MAX = 120;
/** The short name's length at most (the part of the code after the month). */
export const MEDIA_PROJECT_SLUG_MAX = 40;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** A month as `YYYY-MM`, the year 2000 to 2099. */
export function isMediaProjectMonth(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = MONTH.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  return year >= 2000 && year <= 2099;
}

/**
 * The short name from a title: lower case, the accents taken off (ő and ű too), every run of other characters one hyphen, no hyphen at
 * either end, at most `MEDIA_PROJECT_SLUG_MAX` characters, cut at a hyphen when there is one. Empty when the title has no letter or digit.
 */
export function mediaProjectSlug(title: string): string {
  const plain = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (plain.length <= MEDIA_PROJECT_SLUG_MAX) return plain;
  const cut = plain.slice(0, MEDIA_PROJECT_SLUG_MAX + 1);
  const lastHyphen = cut.lastIndexOf("-");
  return (lastHyphen > 0 ? cut.slice(0, lastHyphen) : cut.slice(0, -1)).replace(
    /-+$/,
    "",
  );
}

/** The title as it is kept: composed (an accent typed apart is the same letter), trimmed, runs of spaces made one. */
export function mediaProjectTitle(title: string): string {
  return title.normalize("NFC").trim().replace(/\s+/g, " ");
}

/** Why a title cannot be a project's, or null when it can: 1 to `MEDIA_PROJECT_TITLE_MAX` characters once cleaned, and a letter or digit to name the folder from. */
export function mediaProjectTitleProblem(title: unknown): string | null {
  const clean = typeof title === "string" ? mediaProjectTitle(title) : "";
  if (clean.length < 1 || clean.length > MEDIA_PROJECT_TITLE_MAX)
    return `the title is 1 to ${MEDIA_PROJECT_TITLE_MAX} characters`;
  if (!mediaProjectSlug(clean))
    return "the title has no letter or digit to make the folder's name from";
  return null;
}

/** The code of a project (`2026-12-kalcium-alapok`), or null when the month is not one or the title gives no short name. */
export function mediaProjectCode(title: string, month: string): string | null {
  if (!isMediaProjectMonth(month)) return null;
  const slug = mediaProjectSlug(title);
  return slug ? `${month}-${slug}` : null;
}

/** The folder's path under the projects root: the year, then the code (`2026/2026-12-kalcium-alapok`). */
export function mediaProjectRelativePath(code: string): string {
  return `${code.slice(0, 4)}/${code}`;
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "www.youtu.be",
]);

/**
 * The YouTube video id from what a person pastes: the id itself, or a `youtube.com/watch?v=`, `youtu.be/`, `/shorts/`, `/live/` or
 * `/embed/` link. Null when it is none of these (an address of another site is not read for an id).
 */
export function youtubeVideoId(input: string): string | null {
  const text = input.trim();
  if (YOUTUBE_ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const candidate = url.hostname.toLowerCase().endsWith("youtu.be")
    ? parts[0]
    : parts[0] === "watch"
      ? url.searchParams.get("v")
      : ["shorts", "live", "embed"].includes(parts[0] ?? "")
        ? parts[1]
        : null;
  return candidate && YOUTUBE_ID.test(candidate) ? candidate : null;
}

export interface MediaProjectView {
  id: string;
  code: string;
  title: string;
  status: MediaProjectStatus;
  /** `YYYY-MM`, the code's first part. */
  month: string;
  /** Under the projects root: `2026/2026-12-kalcium-alapok`. */
  relativePath: string;
  /** The folder as a Mac opens it (`smb://nas.belso/projektek/2026/...`); null while `MEDIATAR_PROJECTS_ROOT` is not set. */
  nasUrl: string | null;
  /** The folder in the Finder once the share is connected (`/Volumes/projektek/2026/...`); null while the root is not set. */
  finderPath: string | null;
  /** The eleven subfolders, `MEDIA_PROJECT_FOLDERS`. */
  folders: readonly MediaProjectFolder[];
  /** Luca's cut is done (set by hand): when and by whom; null while it is not. */
  cutDone: { at: string; byName: string | null } | null;
  youtubeVideoId: string | null;
  youtubeUrl: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaProjectList {
  /** False while `MEDIATAR_PROJECTS_ROOT` is not set: every project's `nasUrl` and `finderPath` is null. */
  rootConfigured: boolean;
  /** The newest first. */
  projects: MediaProjectView[];
}

export interface MediaProjectCreateInput {
  title: string;
  /** `YYYY-MM`. */
  month: string;
}

/** `created: false`: a project with this code was there already, and this is it (nothing was made). */
export interface MediaProjectCreateResult {
  created: boolean;
  project: MediaProjectView;
}

/**
 * Any of these; the code never changes (the folder may already be made by hand). `cutDone: true` keeps the first time it was set;
 * `youtube` takes the id or a link, null clears it.
 */
export interface MediaProjectUpdateInput {
  title?: string;
  status?: MediaProjectStatus;
  cutDone?: boolean;
  youtube?: string | null;
}

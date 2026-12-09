import type { MediaLibrarySearchResult } from "./media-library.js";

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

/**
 * The folders the library (Immich) sees, read only, through its external library on the NAS (the template: only the renders, the
 * pictures and the cover go into Immich; the raw footage, the sound and the work files stay on the NAS alone).
 */
export const MEDIA_PROJECT_LIBRARY_FOLDERS = [
  "03_kepek",
  "08_render",
  "09_kozzetetel",
] as const satisfies readonly MediaProjectFolder[];
export type MediaProjectLibraryFolder =
  (typeof MEDIA_PROJECT_LIBRARY_FOLDERS)[number];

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

const CODE = /^(\d{4})-(0[1-9]|1[0-2])-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Whether a text is a project's code, its folder's name (`YYYY-MM-short-name`): a month `isMediaProjectMonth` takes, a short name of
 * lower-case letters and digits in hyphen-joined runs, at most `MEDIA_PROJECT_SLUG_MAX` characters. The one rule for every place that
 * needs it (the path reader below, the web's folder zip; barracuda on #3355): a code has no `/`, no `..` and no capital.
 */
export function isMediaProjectCode(value: string): boolean {
  return (
    CODE.test(value) &&
    value.length - 8 <= MEDIA_PROJECT_SLUG_MAX &&
    isMediaProjectMonth(value.slice(0, 7))
  );
}

/**
 * Which project folder a file lies in, from its full path as the library reports it (Immich's `originalPath`, the path INSIDE the
 * library's container, whatever the NAS share is mounted as): the first `YYYY/YYYY-MM-short-name/<one of the eleven>/` run of
 * segments, matched exactly (lower case, the year the code's own). Null when there is none. Files in subfolders of a project folder
 * belong to it too.
 */
export function mediaProjectOfPath(
  path: string,
): { code: string; folder: MediaProjectFolder } | null {
  const segments = path.split("/");
  // the file's own name is not a folder
  for (let i = 0; i + 3 < segments.length; i++) {
    const year = segments[i]!;
    const code = segments[i + 1]!;
    const folder = segments[i + 2]!;
    if (
      isMediaProjectCode(code) &&
      code.slice(0, 4) === year &&
      (MEDIA_PROJECT_FOLDERS as readonly string[]).includes(folder)
    )
      return { code, folder: folder as MediaProjectFolder };
  }
  return null;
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
  /** The render marked as the published one (an Immich asset id in the project's `08_render`), not told by the file name; null while none is. */
  publishedRenderAssetId: string | null;
  /**
   * When the project was archived; null while it is active. An archived project is not deleted (the code is the NAS folder's name, so a
   * project made again with the same title and month is the archived one, `created: false`), and its `status` is whatever it was.
   */
  archivedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaProjectList {
  /** False while `MEDIATAR_PROJECTS_ROOT` is not set: every project's `nasUrl` and `finderPath` is null. */
  rootConfigured: boolean;
  /** The newest first; the active ones, or only the archived ones when the list was asked for them (`?archived=true`). */
  projects: MediaProjectView[];
}

export interface MediaProjectCreateInput {
  title: string;
  /** `YYYY-MM`. */
  month: string;
}

/**
 * THE PROJECT FOLDER ON THE NAS, MADE BY THE OS (card ac6f3a34, Balázs 2026-12-09): with the switch on, the API makes the folder
 * (`YYYY/code`) and its eleven subfolders over SFTP when a project is made, and fills in a missing one when asked again. It only MAKES:
 * it never deletes, renames or writes into a file, and a folder already there is left as it is.
 *
 * `state`: `complete` all eleven are there; `partial` the project folder is there and some subfolders are not; `missing` the project
 * folder is not there; `failed` the NAS could not be read or written (`reason` says why); `off` the OS does not write to the NAS here
 * (the folder is made by hand, or from the zip).
 */
export const MEDIA_PROJECT_NAS_STATES = [
  "complete",
  "partial",
  "missing",
  "failed",
  "off",
] as const;
export type MediaProjectNasState = (typeof MEDIA_PROJECT_NAS_STATES)[number];

/**
 * Why the NAS folder could not be read or made: `unreachable` (no answer, or the connection broke), `login` (the NAS refused the user),
 * `host_key` (the NAS answered with another key than the one set: nothing was sent), `root_missing` (the projects share is not there),
 * `not_a_folder` (a file or a link stands where a folder should: nothing is written over it), `write_failed` (the NAS refused to read or
 * make a folder).
 */
export const MEDIA_PROJECT_NAS_FAILURES = [
  "unreachable",
  "login",
  "host_key",
  "root_missing",
  "not_a_folder",
  "write_failed",
] as const;
export type MediaProjectNasFailure =
  (typeof MEDIA_PROJECT_NAS_FAILURES)[number];

export interface MediaProjectNasFolder {
  state: MediaProjectNasState;
  /** What is missing (after a make: what is still missing), relative to the projects root: `2026/2026-12-x`, `2026/2026-12-x/02_proxy`. */
  missing: string[];
  /** What this call made, the same way (empty on a look). */
  made: string[];
  reason: MediaProjectNasFailure | null;
}

/**
 * `created: false`: a project with this code was there already, and this is it (nothing was made). `nasFolder`: what happened to the
 * folder on the NAS (made, filled in, or why not); `off` while the OS does not write to the NAS.
 */
export interface MediaProjectCreateResult {
  created: boolean;
  project: MediaProjectView;
  nasFolder: MediaProjectNasFolder;
}

/**
 * Any of these; the code never changes (the folder may already be made by hand). `cutDone: true` keeps the first time it was set;
 * `youtube` takes the id or a link, null clears it. `archived: true` archives (the first time stays), `false` puts the project back.
 */
export interface MediaProjectUpdateInput {
  title?: string;
  status?: MediaProjectStatus;
  cutDone?: boolean;
  youtube?: string | null;
  /** An asset id in the project's `08_render` (checked in the library), or null to clear the mark. */
  publishedRender?: string | null;
  archived?: boolean;
}

/**
 * One page of a project folder's pictures and videos from the library (`GET /mediatar/projects/:id/assets?folder=`). The library is
 * asked by the path, and every item is then checked to lie in exactly this project's folder: `skipped` is how many of the library's page
 * did not (a near name, an upload outside the external library); the count is the library's, so it is exact only on the last page.
 */
export interface MediaProjectAssetPage extends MediaLibrarySearchResult {
  folder: MediaProjectLibraryFolder;
  skipped: number;
}

/** Which project a library picture or video belongs to, by the folder it lies in; `project` is null when that folder has no project in the OS. */
export interface MediaAssetProjectView {
  code: string;
  folder: MediaProjectFolder;
  project: {
    id: string;
    code: string;
    title: string;
    status: MediaProjectStatus;
  } | null;
}

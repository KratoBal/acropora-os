/**
 * THE PROJECTS ROOT (`MEDIATAR_PROJECTS_ROOT`, for example `smb://nas.belso/projektek`; task mediatar-projektek-s1): where the video project
 * folders live on the NAS, as a Mac opens it (Finder, Go, Connect to Server). A project's folder is this plus `YYYY/code`, made at answer
 * time, so moving to a new NAS is this one setting. The OS does not connect to it and writes nothing there: it only shows the path.
 *
 * It must be `smb://host/share[/more]`, plain (no user, password, query or fragment); a trailing slash is dropped. Unset or not such an
 * address is null: the projects are kept as before, and their path is answered without the NAS part (`rootConfigured: false`).
 */
export interface MediaProjectsRoot {
  /** `smb://nas.belso/projektek`, no trailing slash. */
  url: string;
  /** Where the Finder mounts it: `/Volumes/<share>` plus the rest of the path (`/Volumes/projektek`). */
  finderBase: string;
}

export function mediaProjectsRoot(
  raw: string | undefined,
): MediaProjectsRoot | null {
  const text = raw?.trim() ?? "";
  if (!text) return null;
  // a dot segment, plain or escaped, is resolved by the parser and the root would quietly be another folder than the one written
  if (/(^|\/)(\.|%2e){1,2}(\/|$)/i.test(text.replace(/^smb:\/\//i, "")))
    return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "smb:" || !url.hostname) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  const segments = url.pathname.split("/").filter(Boolean);
  // the share is the first segment: without one there is nothing to mount
  if (segments.length === 0) return null;
  let decoded: string[];
  try {
    decoded = segments.map((s) => decodeURIComponent(s));
  } catch {
    return null;
  }
  if (decoded.some((s) => s === "." || s === ".." || s.includes("/")))
    return null;
  return {
    url: `smb://${url.host}/${segments.join("/")}`,
    finderBase: `/Volumes/${decoded.join("/")}`,
  };
}

/** The injection token of the root (null while unset). */
export const MEDIA_PROJECTS_ROOT = Symbol("MEDIA_PROJECTS_ROOT");

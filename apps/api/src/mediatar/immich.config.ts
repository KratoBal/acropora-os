import { ImmichApiError } from "./immich-api.error.js";

/**
 * THE SETTINGS OF THE MEDIA LIBRARY CONNECTION, from the environment.
 *
 *   IMMICH_API_MODE   `stub` (the default, and what any other value means) or `live`. Only `live` reaches a real Immich.
 *   IMMICH_BASE_URL   the address of Immich, for example `http://immich.internal:2283` (with or without the `/api` path). The key travels in a header,
 *                     so the address is a private network (the tailnet) or `https`, never plain http across the open internet.
 *   IMMICH_API_KEY    the API key of the account the OS reads with (kept in the Vault as IMMICH_OS_API_KEY, IMMICH_STAGE_OS_API_KEY on the stage). Rights it needs (the seven of the owner's list), from
 *                     Immich's own permission list: asset.read, asset.view, asset.download, album.read, sharedLink.read, sharedLink.create, sharedLink.delete.
 *   IMMICH_TIMEOUT_MS how long one call may take, 1000 to 60000, default 10000.
 *   IMMICH_SMART_SEARCH `on` when the Immich server has its machine-learning service (the natural-language search); anything else is off.
 *                     The stage test instance runs without it, so off is the default: a text is then searched in the file name.
 *
 * A set `live` mode with a missing or malformed address or key fails with not_configured at the first call; it never falls back to the
 * stub (the same rule as the carriers' `*_API_MODE`): a screen that quietly showed demo pictures under the real name would be worse
 * than one that says the connection is not set up.
 */
export type ImmichMode = "stub" | "live";

export function immichMode(setting: string | undefined): ImmichMode {
  return setting?.trim() === "live" ? "live" : "stub";
}

export interface ImmichHttpConfig {
  /** Always ends in `/api`, with no trailing slash. */
  apiUrl: string;
  apiKey: string;
  timeoutMs: number;
  /** Is Immich's smart (natural-language) search available on that server. */
  smartSearch: boolean;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 60_000;

/** `http://host:2283` or `http://host:2283/api` to `http://host:2283/api`; anything that is not a plain http(s) address is refused. */
export function immichApiUrl(raw: string | undefined): string {
  const text = raw?.trim() ?? "";
  if (!text)
    throw new ImmichApiError("not_configured", "IMMICH_BASE_URL is not set");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ImmichApiError(
      "not_configured",
      "IMMICH_BASE_URL is not an address",
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ImmichApiError(
      "not_configured",
      "IMMICH_BASE_URL must be http or https",
    );
  if (url.username || url.password || url.search || url.hash)
    throw new ImmichApiError(
      "not_configured",
      "IMMICH_BASE_URL must be a plain address (no credentials, query or fragment)",
    );
  const path = url.pathname.replace(/\/+$/, "");
  const apiPath = path.endsWith("/api") ? path : `${path}/api`;
  return `${url.origin}${apiPath}`;
}

/** The key goes into a header: only visible ASCII passes (no space, control character, line break or accented letter: `fetch` would throw a TypeError at the header, which would read as an unreachable library, not a bad setting). The key is never put in an error message. */
export function immichApiKey(raw: string | undefined): string {
  const key = raw?.trim() ?? "";
  if (!key)
    throw new ImmichApiError("not_configured", "IMMICH_API_KEY is not set");
  if (/[^\x21-\x7e]/.test(key))
    throw new ImmichApiError(
      "not_configured",
      "IMMICH_API_KEY holds a character that cannot be in a header",
    );
  return key;
}

export function immichTimeoutMs(raw: string | undefined): number {
  const n = Number(raw);
  if (!raw?.trim() || !Number.isInteger(n)) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, n));
}

export function immichHttpConfig(env: NodeJS.ProcessEnv): ImmichHttpConfig {
  // literal reads, so the env-template coverage spec sees the names
  return {
    apiUrl: immichApiUrl(env.IMMICH_BASE_URL),
    apiKey: immichApiKey(env.IMMICH_API_KEY),
    timeoutMs: immichTimeoutMs(env.IMMICH_TIMEOUT_MS),
    smartSearch: env.IMMICH_SMART_SEARCH?.trim() === "on",
  };
}

/**
 * THE ADDRESS RECEIVERS OPEN (`IMMICH_SHARE_BASE_URL`, for example `https://fotok.acropora.hu`): the PUBLIC address of the library's share pages. It is not
 * the address the OS calls (`IMMICH_BASE_URL` is a private network address, unreachable for the people a link goes to), so a share link
 * is only made when this is set. It must be `https` (a link goes to outsiders), plain (no credentials, query or fragment); a trailing slash
 * is dropped. Unset or not such an address is null: the share routes then answer 503 not_configured, and nothing is made in the library.
 */
export function immichShareBaseUrl(raw: string | undefined): string | null {
  const text = raw?.trim() ?? "";
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

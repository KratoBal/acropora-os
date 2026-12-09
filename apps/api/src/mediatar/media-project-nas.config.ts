/**
 * THE PROJECT FOLDER WRITER'S SETTINGS (card ac6f3a34, task os-videoprojekt-nas-mappa-sftp): the NAS the API makes the video project
 * folders on, over SFTP, as a user that sees only the projects share.
 *
 *   MEDIATAR_NAS_FOLDERS_ENABLED   the switch: exactly `true` turns it on; anything else (unset too) is off, and the OS writes nothing
 *   MEDIATAR_NAS_SFTP_HOST         the NAS's address (a host name or an IP, no scheme, no path)
 *   MEDIATAR_NAS_SFTP_PORT         22 when unset
 *   MEDIATAR_NAS_SFTP_USER         the NAS user (a projects-share-only user)
 *   MEDIATAR_NAS_SFTP_PASSWORD     its password (a secret: never logged, never answered)
 *   MEDIATAR_NAS_SFTP_ROOT         the projects share as the SFTP server shows it (`/projektek`): absolute, no dot segment, no trailing slash
 *   MEDIATAR_NAS_SFTP_HOST_KEY     the NAS's host key as `ssh-keygen -lf` prints it (`SHA256:<43 characters>`)
 *
 * THE HOST KEY IS REQUIRED: without it the API would send the password to whoever answers at the address. A missing or malformed one
 * keeps the writer OFF (with the reason in the start log), never "trust on first use".
 *
 * Switched on with a setting missing or malformed: OFF, and the start log names the setting (not its value).
 */
export interface MediaProjectNasSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  root: string;
  /** The SHA256 fingerprint's base64 part, no padding (what follows `SHA256:`). */
  hostKeySha256: string;
}

export type MediaProjectNasConfig =
  | { enabled: true; settings: MediaProjectNasSettings }
  | { enabled: false; reason: string | null };

export const MEDIA_PROJECT_NAS_SWITCH_ENV = "MEDIATAR_NAS_FOLDERS_ENABLED";

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const FINGERPRINT = /^SHA256:([A-Za-z0-9+/]{43})=?$/;

export function mediaProjectNasConfig(
  environment: NodeJS.ProcessEnv,
): MediaProjectNasConfig {
  if (environment[MEDIA_PROJECT_NAS_SWITCH_ENV]?.trim() !== "true")
    return { enabled: false, reason: null };
  const off = (reason: string): MediaProjectNasConfig => ({
    enabled: false,
    reason,
  });
  const host = environment.MEDIATAR_NAS_SFTP_HOST?.trim() ?? "";
  if (!HOST.test(host))
    return off("MEDIATAR_NAS_SFTP_HOST is not a host name or an address");
  const rawPort = environment.MEDIATAR_NAS_SFTP_PORT?.trim() || "22";
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : NaN;
  if (!(port >= 1 && port <= 65535))
    return off("MEDIATAR_NAS_SFTP_PORT is not a port (1 to 65535)");
  const user = environment.MEDIATAR_NAS_SFTP_USER?.trim() ?? "";
  if (!user || /[\s/:@]/.test(user))
    return off("MEDIATAR_NAS_SFTP_USER is missing or not a user name");
  // the password is taken as it is (a space may be part of it); only its presence is checked
  const password = environment.MEDIATAR_NAS_SFTP_PASSWORD ?? "";
  if (!password) return off("MEDIATAR_NAS_SFTP_PASSWORD is missing");
  const root = sftpRoot(environment.MEDIATAR_NAS_SFTP_ROOT);
  if (!root)
    return off(
      "MEDIATAR_NAS_SFTP_ROOT is not an absolute path without dot segments",
    );
  const fingerprint = FINGERPRINT.exec(
    environment.MEDIATAR_NAS_SFTP_HOST_KEY?.trim() ?? "",
  );
  if (!fingerprint)
    return off(
      "MEDIATAR_NAS_SFTP_HOST_KEY is not a SHA256 fingerprint (SHA256:...): without it the password is not sent",
    );
  return {
    enabled: true,
    settings: {
      host,
      port,
      user,
      password,
      root,
      hostKeySha256: fingerprint[1]!,
    },
  };
}

/** `/projektek` from `/projektek/`; null for a relative path, a dot segment, a backslash or a control character. */
export function sftpRoot(raw: string | undefined): string | null {
  const text = raw?.trim() ?? "";
  if (!text.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(text))
    return null;
  const segments = text.split("/").filter(Boolean);
  if (segments.some((s) => s === "." || s === "..")) return null;
  return `/${segments.join("/")}`;
}

/** The injection token of the writer (null while the switch is off or a setting is wrong). */
export const MEDIA_PROJECT_NAS = Symbol("MEDIA_PROJECT_NAS");

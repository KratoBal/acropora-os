import { createHash } from "node:crypto";

import {
  MEDIA_PROJECT_FOLDERS,
  isMediaProjectCode,
  mediaProjectRelativePath,
  type MediaProjectNasFailure,
  type MediaProjectNasFolder,
} from "@acropora/types";
// ssh2 is CommonJS: Node's ESM loader does not see its named exports, so the default import (a named one fails at the start)
import ssh2, { type SFTPWrapper, type Stats } from "ssh2";

import type { MediaProjectNasSettings } from "./media-project-nas.config.js";

/**
 * THE PROJECT FOLDER ON THE NAS (card ac6f3a34, task os-videoprojekt-nas-mappa-sftp): `YYYY/code` and its eleven subfolders under the
 * projects share, made over SFTP. Two layers: `projectFolder` decides what is there and what to make on any `RemoteFolders` (the tests run
 * it on memory and on a real SFTP server), and `SftpProjectFolderWriter` is that over ssh2.
 *
 * WHAT IT NEVER DOES: delete, rename, or write into anything. It only makes a missing folder; a folder there is left as it is.
 * WHERE IT MAY WRITE: only `root/YYYY/code[/one of the eleven]`, the path built from a code `isMediaProjectCode` takes (no `/`, no `..`)
 * and the fixed folder names. A link or a file where a folder should be is refused (`not_a_folder`): a link could lead out of the share,
 * and nothing is made through it or over it.
 */
export class MediaProjectNasError extends Error {
  constructor(
    readonly reason: MediaProjectNasFailure,
    /** The folder it stopped at, relative to the root (`2026/2026-12-x`), when there is one. */
    readonly at: string | null = null,
  ) {
    super(`the project folder on the NAS: ${reason}${at ? ` (${at})` : ""}`);
  }
}

/** What stands at a path: a folder, something else (a file, a link, a device), or nothing. */
export type RemoteKind = "folder" | "other" | "none";

export interface RemoteFolders {
  /** The path itself, a link NOT followed. */
  kind(path: string): Promise<RemoteKind>;
  /** The root only: links followed (the share may be a link on the NAS side; it is ours, set by hand). */
  rootIsFolder(path: string): Promise<boolean>;
  /** Makes one folder; throws when the server refuses. */
  makeFolder(path: string): Promise<void>;
}

/** The folders of a project under the root, in the order they are made: the year, the project, the eleven. Relative paths. */
export function projectFolderPaths(code: string): string[] {
  if (!isMediaProjectCode(code))
    throw new Error("not a project code: no path is made from it");
  const project = mediaProjectRelativePath(code);
  return [
    code.slice(0, 4),
    project,
    ...MEDIA_PROJECT_FOLDERS.map((folder) => `${project}/${folder}`),
  ];
}

function absolute(root: string, relative: string): string {
  return root === "/" ? `/${relative}` : `${root}/${relative}`;
}

/**
 * Looks (`write: false`) or makes what is missing (`write: true`). The answer's `missing` is what is still not there, `made` what this
 * call made, both relative to the root. Throws `MediaProjectNasError` for `root_missing`, `not_a_folder` and `write_failed`.
 */
export async function projectFolder(
  remote: RemoteFolders,
  root: string,
  code: string,
  write: boolean,
): Promise<MediaProjectNasFolder> {
  const paths = projectFolderPaths(code);
  if (!(await remote.rootIsFolder(root)))
    throw new MediaProjectNasError("root_missing");
  const missing: string[] = [];
  const made: string[] = [];
  for (const relative of paths) {
    // a folder above is missing and nothing was made: everything below it is missing too, without asking
    if (missing.some((above) => relative.startsWith(`${above}/`))) {
      missing.push(relative);
      continue;
    }
    const path = absolute(root, relative);
    const kind = await remote.kind(path);
    if (kind === "folder") continue;
    if (kind === "other")
      throw new MediaProjectNasError("not_a_folder", relative);
    if (!write) {
      missing.push(relative);
      continue;
    }
    try {
      await remote.makeFolder(path);
    } catch {
      // made by someone else in between (two saves at once): that is fine; anything else is the server's refusal
      if ((await remote.kind(path)) !== "folder")
        throw new MediaProjectNasError("write_failed", relative);
      continue;
    }
    made.push(relative);
  }
  const project = paths[1]!;
  return {
    state:
      missing.length === 0
        ? "complete"
        : missing.includes(project)
          ? "missing"
          : "partial",
    // the year folder is not the project's: a missing year is told by the project folder under it
    missing: missing.filter((relative) => relative !== paths[0]),
    made,
    reason: null,
  };
}

/** The writer the service uses; null in the module while the switch is off. */
export abstract class MediaProjectFolderWriter {
  /** What is there, nothing written. */
  abstract look(code: string): Promise<MediaProjectNasFolder>;
  /** Makes what is missing; a folder there is left as it is. */
  abstract make(code: string): Promise<MediaProjectNasFolder>;
}

/** The SHA256 fingerprint of a host key blob, as `ssh-keygen -lf` prints it after `SHA256:` (base64, no padding). */
export function hostKeyFingerprint(key: Buffer): string {
  return createHash("sha256").update(key).digest("base64").replace(/=+$/, "");
}

/** SFTP's "no such file" status: the path is not there (anything else is an error). */
const NO_SUCH_FILE = 2;
const CONNECT_TIMEOUT_MS = 10_000;
/** The whole call, the connection included: past it the connection is closed and the answer is `unreachable`. */
const CALL_TIMEOUT_MS = 30_000;

export class SftpProjectFolderWriter extends MediaProjectFolderWriter {
  /** The calls in a row: one SSH connection to the NAS at a time (barracuda 69542: a burst of logins can look like an attack to it). */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly settings: MediaProjectNasSettings) {
    super();
  }

  look(code: string): Promise<MediaProjectNasFolder> {
    return this.session((remote) =>
      projectFolder(remote, this.settings.root, code, false),
    );
  }

  make(code: string): Promise<MediaProjectNasFolder> {
    return this.session((remote) =>
      projectFolder(remote, this.settings.root, code, true),
    );
  }

  /** Waits for the call before it (whatever its outcome), then opens its own connection. */
  private session<T>(work: (remote: RemoteFolders) => Promise<T>): Promise<T> {
    const turn = this.queue.then(
      () => this.connect(work),
      () => this.connect(work),
    );
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /** One connection for one call: opened, used, closed. The password goes to ssh2 alone, and only after the host key matched. */
  private connect<T>(work: (remote: RemoteFolders) => Promise<T>): Promise<T> {
    const settings = this.settings;
    return new Promise<T>((resolve, reject) => {
      const client = new ssh2.Client();
      let settled = false;
      let wrongKey = false;
      const finish = (error: unknown, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.end();
        if (error) reject(error);
        else resolve(value as T);
      };
      const timer = setTimeout(
        () => finish(new MediaProjectNasError("unreachable")),
        CALL_TIMEOUT_MS,
      );
      client.on("error", (error: Error & { level?: string }) => {
        finish(
          new MediaProjectNasError(
            wrongKey
              ? "host_key"
              : error.level === "client-authentication"
                ? "login"
                : "unreachable",
          ),
        );
      });
      client.on("close", () => finish(new MediaProjectNasError("unreachable")));
      client.on("ready", () => {
        client.sftp((error, sftp) => {
          if (error) return finish(new MediaProjectNasError("unreachable"));
          work(sftpFolders(sftp)).then(
            (value) => finish(null, value),
            (failure: unknown) =>
              finish(
                failure instanceof MediaProjectNasError
                  ? failure
                  : new MediaProjectNasError("unreachable"),
              ),
          );
        });
      });
      client.connect({
        host: settings.host,
        port: settings.port,
        username: settings.user,
        password: settings.password,
        readyTimeout: CONNECT_TIMEOUT_MS,
        tryKeyboard: false,
        hostVerifier: (key: Buffer) => {
          wrongKey = hostKeyFingerprint(key) !== settings.hostKeySha256;
          return !wrongKey;
        },
      });
    });
  }
}

function sftpFolders(sftp: SFTPWrapper): RemoteFolders {
  const stats = (
    call: (
      path: string,
      cb: (error: Error | undefined, stats: Stats) => void,
    ) => void,
    path: string,
  ) =>
    new Promise<Stats | null>((resolve, reject) =>
      call.call(sftp, path, (error, found) => {
        if (!error) return resolve(found);
        if ((error as Error & { code?: number }).code === NO_SUCH_FILE)
          return resolve(null);
        // the server answered, and refused to tell (a permission, say): that is a refusal, not an unreachable NAS
        reject(new MediaProjectNasError("write_failed"));
      }),
    );
  return {
    async kind(path) {
      const found = await stats(sftp.lstat, path);
      if (!found) return "none";
      return found.isDirectory() && !found.isSymbolicLink()
        ? "folder"
        : "other";
    },
    async rootIsFolder(path) {
      const found = await stats(sftp.stat, path);
      return found !== null && found.isDirectory();
    },
    makeFolder(path) {
      return new Promise<void>((resolve, reject) =>
        sftp.mkdir(path, (error) => (error ? reject(error) : resolve())),
      );
    },
  };
}

import { randomBytes } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import {
  mkdir,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  unlink,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * CAN THIS PROCESS WRITE THERE (checked once, at the start, when the upload is configured on): the folder is made if it is not there, one small file is written
 * and removed. Returns null when it can, or the sentence that names the folder, the process's user and the usual cause. The reason it exists: a NAMED volume
 * that is new is owned by root unless the image has the folder with the application's owner, and the API runs as uid 1001, so the first chunk would die
 * on `EACCES` in the middle of a person's upload (the same thing the document store's volume did on 2026-09-04, see `.env.production.example`).
 */
export function videoTempDirProblem(dir: string): string | null {
  const probe = join(dir, `.write-probe-${randomBytes(4).toString("hex")}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, "x");
    unlinkSync(probe);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    const user = process.getuid?.() ?? "?";
    return `the temp folder ${dir} is not writable for this process (${code}, uid ${user}): a volume that is new is owned by root unless the image has the folder with the application's owner (chown nestjs:nodejs), or the volume is not mounted there`;
  }
}

/** The file systems a folder on them does NOT survive a redeploy: memory, the container's own overlay, and the virtual ones. */
const NOT_PERSISTENT_FS = new Set([
  "tmpfs",
  "ramfs",
  "overlay",
  "aufs",
  "proc",
  "sysfs",
  "devtmpfs",
  "devpts",
  "cgroup",
  "cgroup2",
  "mqueue",
]);

/** A mount point as `/proc/self/mountinfo` writes it: a space, a tab, a newline and a backslash are octal escapes (`\040`). */
function unescapeMountPoint(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(parseInt(octal, 8)),
  );
}

/** What `/proc/self/mountinfo` says about a folder: on a mounted volume, only on the container's own layer, or nothing can be said. */
export type VideoTempDirMount = "mounted" | "layer" | "unknown";

/** The text of `/proc/self/mountinfo`, or null where it does not exist (not Linux) or cannot be read. */
export function readMountinfo(): string | null {
  try {
    return readFileSync("/proc/self/mountinfo", "utf8");
  } catch {
    return null;
  }
}

/**
 * IS THE TEMP FOLDER ON A MOUNTED VOLUME (`mountinfo` is the text of `/proc/self/mountinfo`, or null when it cannot be read). `mounted`: the folder is at or
 * under a mount point of a disk file system; `layer`: it is not (the root mount, memory and the container's overlay do not count); `unknown`: no mountinfo,
 * or a text with no mount line in it: no claim either way. The mount with the LONGEST mount point that covers the folder decides. WHY: the folder is made in the image (`mkdir -p /data/mediatar-video-tmp`), so the write check
 * above passes with NO volume behind it, and then every redeploy takes the kept chunks of an interrupted upload with the container: the row stays UPLOADING
 * while the folder is empty (measured on the stage 2026-12-10: 19 of 50 chunks, a deploy, 0 chunks). Only the loss of a half upload, never a finished
 * video; the person sends the file again. The root mount never matches: `//` is no prefix of an absolute path.
 */
export function videoTempDirMount(
  dir: string,
  mountinfo: string | null,
): VideoTempDirMount {
  if (mountinfo === null) return "unknown";
  const target = resolve(dir);
  let sawMountInfo = false;
  // the mount that COVERS the folder is the one with the longest mount point (the later line on a tie: a mount over a mount): a tmpfs over the folder
  // inside a volume on its parent makes it memory, whatever the parent is
  let covering: { point: string; fileSystem: string } | null = null;
  for (const line of mountinfo.split("\n")) {
    const parts = line.split(" - ");
    if (parts.length < 2) continue;
    const before = parts[0]!.split(" ");
    const mountPoint = before[4];
    const fileSystem = parts[1]!.split(" ")[0];
    if (mountPoint === undefined || fileSystem === undefined) continue;
    sawMountInfo = true;
    const point = unescapeMountPoint(mountPoint);
    // the root mount never matches: `//` is no prefix of an absolute path
    if (target !== point && !target.startsWith(`${point}/`)) continue;
    if (covering === null || point.length >= covering.point.length)
      covering = { point, fileSystem };
  }
  if (!sawMountInfo) return "unknown";
  return covering !== null && !NOT_PERSISTENT_FS.has(covering.fileSystem)
    ? "mounted"
    : "layer";
}

/** The sentence for the start log when the folder is on the layer, else null (a mounted folder and an unknown one are both quiet). */
export function videoTempDirUnmountedWarning(
  dir: string,
  mountinfo: string | null,
): string | null {
  if (videoTempDirMount(dir, mountinfo) !== "layer") return null;
  const target = resolve(dir);
  return `the temp folder ${target} is NOT on a mounted volume: it lives on the container's own layer, so every redeploy deletes the kept chunks of interrupted uploads (the row stays UPLOADING with no chunks; the person must send the file again). Mount a named volume at ${target} (see docs/COOLIFY.md, Persistent volumes)`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A chunk went over the length the upload expects for its number. */
export class ChunkTooLargeError extends Error {
  constructor() {
    super("the chunk is longer than expected");
    this.name = "ChunkTooLargeError";
  }
}

/** A chunk ended before the length the upload expects for its number. */
export class ChunkTooShortError extends Error {
  constructor(readonly received: number) {
    super("the chunk is shorter than expected");
    this.name = "ChunkTooShortError";
  }
}

/**
 * THE VIDEO UPLOAD'S FILES (plan v2/3, v2/4): one folder per upload, named by the server's UUID, with one file per chunk named by its number. The path
 * is made only from the UUID and an integer, never from anything the client wrote. A chunk is written to a temporary file and RENAMED into place, so
 * two writes of the same chunk never leave a half-written one and the put-together step never sees a truncated chunk. The bytes are counted as they
 * stream: `Content-Length` is not believed, and a chunk over its length is cut off at once.
 */
export class VideoUploadStorage {
  constructor(readonly root: string) {}

  private dir(id: string): string {
    if (!UUID.test(id)) throw new Error("not an upload id");
    return join(this.root, id);
  }

  private chunkPath(id: string, n: number): string {
    if (!Number.isInteger(n) || n < 0) throw new Error("not a chunk number");
    return join(this.dir(id), String(n));
  }

  /** The put-together file of an upload, and the cleaned one. */
  assembledPath(id: string): string {
    return join(this.dir(id), "assembled");
  }

  workDir(id: string): string {
    return join(this.dir(id), "work");
  }

  async ensure(id: string): Promise<void> {
    await mkdir(this.dir(id), { recursive: true });
  }

  /** Writes one chunk: counted, to a temporary file, then renamed. Throws `ChunkTooLargeError` or `ChunkTooShortError`; nothing is left behind. */
  async writeChunk(
    id: string,
    n: number,
    source: Readable,
    expected: number,
    /** Asked once the whole chunk is on the disk and BEFORE it is renamed into place: it throws to refuse (the upload moved on while the chunk was coming). */
    beforeCommit?: () => Promise<void>,
  ): Promise<void> {
    await this.ensure(id);
    const target = this.chunkPath(id, n);
    const temp = `${target}.part-${randomBytes(6).toString("hex")}`;
    let seen = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        seen += chunk.length;
        if (seen > expected) done(new ChunkTooLargeError());
        else done(null, chunk);
      },
    });
    try {
      await pipeline(source, counter, createWriteStream(temp, { flags: "wx" }));
      if (seen !== expected) throw new ChunkTooShortError(seen);
      if (beforeCommit) await beforeCommit();
      await rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }

  /** The chunk numbers an upload holds (finished files only: the temporary ones have another name). */
  async listChunks(id: string): Promise<number[]> {
    let names: string[];
    try {
      names = await readdir(this.dir(id));
    } catch {
      return [];
    }
    return names
      .filter((name) => /^\d+$/.test(name))
      .map(Number)
      .sort((a, b) => a - b);
  }

  /**
   * Puts the chunks 0..count-1 together, in order, into one file; returns its path and its size. ONE pipeline for the whole file: an error of either side
   * (a chunk that cannot be read, a disk that fills up) rejects here at whatever moment it comes, with the streams closed. A stream left without an error
   * listener between two chunks would take the whole API process down instead.
   */
  async assemble(
    id: string,
    count: number,
  ): Promise<{ path: string; bytes: number }> {
    const path = this.assembledPath(id);
    await unlink(path).catch(() => undefined);
    const chunk = (n: number) => this.chunkPath(id, n);
    try {
      await pipeline(
        async function* () {
          for (let n = 0; n < count; n += 1) yield* createReadStream(chunk(n));
        },
        createWriteStream(path, { flags: "wx" }),
      );
    } catch (error) {
      await unlink(path).catch(() => undefined);
      throw error;
    }
    return { path, bytes: (await stat(path)).size };
  }

  async remove(id: string): Promise<void> {
    await rm(this.dir(id), { recursive: true, force: true });
  }

  /** What the cleaning step's folder holds is removed, the chunks stay (a failed upload is restarted from them). */
  async removeWork(id: string): Promise<void> {
    await rm(this.workDir(id), { recursive: true, force: true });
    await unlink(this.assembledPath(id)).catch(() => undefined);
  }

  /** The upload folders on the disk (only UUID-named ones), with their age. */
  async listFolders(): Promise<{ id: string; mtimeMs: number }[]> {
    let entries: Dirent[];
    try {
      entries = await readdir(this.root, { withFileTypes: true });
    } catch {
      return [];
    }
    const out: { id: string; mtimeMs: number }[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || !UUID.test(entry.name)) continue;
      const info = await stat(join(this.root, entry.name)).catch(() => null);
      if (info) out.push({ id: entry.name, mtimeMs: info.mtimeMs });
    }
    return out;
  }

  /** The free bytes of the volume under the root (what a new upload may still reserve). The root is created if it is not there. */
  async freeBytes(): Promise<number> {
    await mkdir(this.root, { recursive: true });
    const info = await statfs(this.root);
    return Number(info.bavail) * Number(info.bsize);
  }
}

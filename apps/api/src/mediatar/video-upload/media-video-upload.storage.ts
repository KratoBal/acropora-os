import { randomBytes } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  mkdirSync,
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
import { join } from "node:path";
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

  /** Puts the chunks 0..count-1 together, in order, into one file; returns its path and its size. */
  async assemble(
    id: string,
    count: number,
  ): Promise<{ path: string; bytes: number }> {
    const path = this.assembledPath(id);
    await unlink(path).catch(() => undefined);
    const out = createWriteStream(path, { flags: "wx" });
    try {
      for (let n = 0; n < count; n += 1) {
        await new Promise<void>((resolve, reject) => {
          const input = createReadStream(this.chunkPath(id, n));
          input.on("error", reject);
          input.on("end", resolve);
          input.pipe(out, { end: false });
        });
      }
      await new Promise<void>((resolve, reject) => {
        out.on("error", reject);
        out.end(resolve);
      });
    } catch (error) {
      out.destroy();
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

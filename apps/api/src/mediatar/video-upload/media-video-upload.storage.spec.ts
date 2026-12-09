import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  ChunkTooLargeError,
  ChunkTooShortError,
  VideoUploadStorage,
} from "./media-video-upload.storage.js";

/*
  THE CHUNK FILES (plan v2/3, v2/4). What turns this red: a path made from anything but a UUID and an integer; a chunk written in place (a half-written
  file visible); a chunk over or under its length leaving a file; bytes not counted from the stream; the put-together file not in chunk order or not
  the whole; a folder listing that shows temporary files or foreign names.
*/
describe("VideoUploadStorage", () => {
  let root: string;
  let storage: VideoUploadStorage;
  const id = randomUUID();

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "video-storage-spec-"));
    storage = new VideoUploadStorage(root);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("writes a chunk through a temporary file and renames it: the final file is whole and nothing else is left", async () => {
    await storage.writeChunk(
      id,
      0,
      Readable.from([Buffer.from("abc"), Buffer.from("def")]),
      6,
    );
    assert.deepEqual(await readdir(join(root, id)), ["0"]);
    assert.equal((await readFile(join(root, id, "0"))).toString(), "abcdef");
  });

  it("counts the bytes as they stream: over the length is ChunkTooLargeError, under it ChunkTooShortError, and no file stays", async () => {
    await assert.rejects(
      storage.writeChunk(id, 0, Readable.from([Buffer.alloc(11)]), 10),
      ChunkTooLargeError,
    );
    await assert.rejects(
      storage.writeChunk(id, 0, Readable.from([Buffer.alloc(9)]), 10),
      (e: unknown) => e instanceof ChunkTooShortError && e.received === 9,
    );
    assert.deepEqual(await readdir(join(root, id)), []);
  });

  it("a stream that breaks off leaves no file and an earlier whole chunk is not damaged", async () => {
    await storage.writeChunk(id, 0, Readable.from([Buffer.from("good")]), 4);
    const broken = new Readable({
      read() {
        this.destroy(new Error("connection reset"));
      },
    });
    await assert.rejects(storage.writeChunk(id, 0, broken, 4));
    assert.deepEqual(await readdir(join(root, id)), ["0"]);
    assert.equal((await readFile(join(root, id, "0"))).toString(), "good");
  });

  it("two writes of the same chunk at once end with one whole chunk (never a half-written one)", async () => {
    await Promise.all([
      storage.writeChunk(
        id,
        2,
        Readable.from([Buffer.alloc(100000, 1)]),
        100000,
      ),
      storage.writeChunk(
        id,
        2,
        Readable.from([Buffer.alloc(100000, 2)]),
        100000,
      ),
    ]);
    const bytes = await readFile(join(root, id, "2"));
    assert.equal(bytes.length, 100000);
    assert.ok(
      bytes.every((b) => b === bytes[0]),
      "all the bytes of one write",
    );
    assert.deepEqual(await readdir(join(root, id)), ["2"]);
  });

  it("lists only finished chunks, in order, and puts them together in order with the whole length", async () => {
    await storage.writeChunk(id, 1, Readable.from([Buffer.from("BB")]), 2);
    await storage.writeChunk(id, 0, Readable.from([Buffer.from("AAAA")]), 4);
    await writeFile(join(root, id, "9.part-abcdef"), "half");
    assert.deepEqual(await storage.listChunks(id), [0, 1]);
    const joined = await storage.assemble(id, 2);
    assert.equal(joined.bytes, 6);
    assert.equal((await readFile(joined.path)).toString(), "AAAABB");
    // a missing chunk fails the put-together step and leaves no half file
    await assert.rejects(storage.assemble(id, 3));
    assert.ok(!(await readdir(join(root, id))).includes("assembled"));
  });

  it("builds a path only from a UUID and an integer: anything else throws", async () => {
    await assert.rejects(
      storage.writeChunk("../escape", 0, Readable.from([Buffer.from("x")]), 1),
    );
    await assert.rejects(
      storage.writeChunk(id, -1, Readable.from([Buffer.from("x")]), 1),
    );
    await assert.rejects(
      storage.writeChunk(id, 1.5, Readable.from([Buffer.from("x")]), 1),
    );
    assert.throws(() => storage.assembledPath("not-a-uuid"));
  });

  it("lists the upload folders by UUID name only, with their age, and removes one with everything in it", async () => {
    await storage.ensure(id);
    await writeFile(join(root, id, "0"), "x");
    await mkdir(join(root, "scratch"));
    await writeFile(join(root, "note.txt"), "x");
    assert.deepEqual(
      (await storage.listFolders()).map((f) => f.id),
      [id],
    );
    await storage.remove(id);
    assert.deepEqual(await storage.listFolders(), []);
    await storage.remove(id);
  });

  it("measures the free bytes of the volume under the root and creates the root", async () => {
    const fresh = new VideoUploadStorage(join(root, "deep", "tmp"));
    assert.ok((await fresh.freeBytes()) > 0);
  });
});

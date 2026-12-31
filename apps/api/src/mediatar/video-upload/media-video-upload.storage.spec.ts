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
  videoTempDirMount,
  videoTempDirUnmountedWarning,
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

  it("a failure of the writing side rejects the put-together step, instead of an error nobody listens to", async () => {
    await storage.writeChunk(id, 0, Readable.from([Buffer.from("AAAA")]), 4);
    // the target cannot be opened for writing: it is a folder
    await mkdir(join(root, id, "assembled"));
    await assert.rejects(storage.assemble(id, 1), (e: unknown) =>
      ["EISDIR", "EEXIST"].includes((e as NodeJS.ErrnoException).code ?? ""),
    );
  });

  it("a chunk missing after a large one rejects and leaves no half file, with the large write still under way", async () => {
    const size = 8 * 1024 * 1024;
    await storage.writeChunk(
      id,
      0,
      Readable.from([Buffer.alloc(size, 7)]),
      size,
    );
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(
        storage.assemble(id, 2),
        (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT",
      );
      assert.deepEqual(await readdir(join(root, id)), ["0"]);
    }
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

/*
  IS THE TEMP FOLDER ON A MOUNTED VOLUME (the start's warning, 2026-12-10). The stage had NO volume for the folder and a deploy took 19 kept chunks to 0 while the
  write check passed (the image has the folder). What turns this red: a mounted volume reported as missing (a false alarm every start); a missing one reported
  as fine (the loss stays silent); a mount that only SHARES the folder's name prefix counted as a mount of it; memory (tmpfs) counted as a volume; the root
  mount counted; a mountinfo that cannot be read turned into a claim.
*/
describe("videoTempDirUnmountedWarning", () => {
  const dir = "/data/mediatar-video-tmp";
  const layer =
    "1000 900 0:50 / / rw,relatime - overlay overlay rw,lowerdir=/x";
  const proc = "1001 1000 0:52 / /proc rw,nosuid - proc proc rw";
  const hostsFile =
    "1003 1000 8:1 /var/lib/docker/containers/c/hosts /etc/hosts rw,relatime - ext4 /dev/sda1 rw";
  const volumeAt = (mountPoint: string, fs = "ext4") =>
    `1004 1000 8:1 /var/lib/docker/volumes/v/_data ${mountPoint} rw,relatime - ${fs} /dev/sda1 rw`;
  const info = (...lines: string[]) => lines.join("\n") + "\n";

  it("a volume mounted AT the folder: no warning (the positive control: the volume case is quiet)", () => {
    assert.equal(
      videoTempDirUnmountedWarning(dir, info(layer, proc, volumeAt(dir))),
      null,
    );
  });

  it("a volume mounted on a PARENT of the folder covers it", () => {
    assert.equal(
      videoTempDirUnmountedWarning(dir, info(layer, proc, volumeAt("/data"))),
      null,
    );
  });

  it("only the document store is mounted: the warning names the folder and the cause", () => {
    const warning = videoTempDirUnmountedWarning(
      dir,
      info(layer, proc, hostsFile, volumeAt("/data/document-store")),
    );
    assert.ok(warning);
    assert.match(
      warning,
      /\/data\/mediatar-video-tmp is NOT on a mounted volume/,
    );
    assert.match(warning, /redeploy/);
  });

  it("a mount that shares only the name's prefix is not a mount of the folder", () => {
    assert.ok(
      videoTempDirUnmountedWarning(
        dir,
        info(layer, volumeAt("/data/mediatar-video-tmp-old")),
      ),
    );
    assert.ok(
      videoTempDirUnmountedWarning(
        dir,
        info(layer, volumeAt("/data/mediatar")),
      ),
    );
  });

  it("memory and the container's own layer are not a volume", () => {
    assert.ok(
      videoTempDirUnmountedWarning(dir, info(layer, volumeAt(dir, "tmpfs"))),
    );
    assert.ok(
      videoTempDirUnmountedWarning(dir, info(layer, volumeAt(dir, "overlay"))),
    );
    assert.ok(videoTempDirUnmountedWarning(dir, info(layer, proc)));
  });

  it("the ROOT mount of a disk file system is not a volume either (a container whose layer sits on a plain disk, or a host)", () => {
    assert.ok(
      videoTempDirUnmountedWarning(
        dir,
        info("1 0 8:1 / / rw,relatime - ext4 /dev/sda1 rw", proc),
      ),
    );
  });

  it("a mount point written with an octal escape is read back (a space is \\040)", () => {
    assert.equal(
      videoTempDirUnmountedWarning(
        "/data/my videos/tmp",
        info(layer, volumeAt("/data/my\\040videos")),
      ),
      null,
    );
  });

  it("the mount with the LONGEST mount point decides: memory over the folder inside a volume is not a volume, and a volume inside memory is", () => {
    assert.equal(
      videoTempDirMount(
        dir,
        info(layer, volumeAt("/data"), volumeAt(dir, "tmpfs")),
      ),
      "layer",
    );
    // the order of the lines does not matter, only the length of the mount point
    assert.equal(
      videoTempDirMount(
        dir,
        info(layer, volumeAt(dir, "tmpfs"), volumeAt("/data")),
      ),
      "layer",
    );
    assert.equal(
      videoTempDirMount(
        dir,
        info(layer, volumeAt("/data", "tmpfs"), volumeAt(dir)),
      ),
      "mounted",
    );
    // the same mount point twice: the later line is the one on top
    assert.equal(
      videoTempDirMount(
        dir,
        info(layer, volumeAt(dir), volumeAt(dir, "tmpfs")),
      ),
      "layer",
    );
  });

  it("the three answers: mounted, layer, unknown", () => {
    assert.equal(videoTempDirMount(dir, info(layer, volumeAt(dir))), "mounted");
    assert.equal(videoTempDirMount(dir, info(layer, proc)), "layer");
    assert.equal(videoTempDirMount(dir, null), "unknown");
    assert.equal(videoTempDirMount(dir, "not a mountinfo\n"), "unknown");
  });

  it("nothing to read says nothing: no mountinfo, an empty one, a text that is not mountinfo", () => {
    assert.equal(videoTempDirUnmountedWarning(dir, null), null);
    assert.equal(videoTempDirUnmountedWarning(dir, ""), null);
    assert.equal(videoTempDirUnmountedWarning(dir, "not a mountinfo\n"), null);
  });
});

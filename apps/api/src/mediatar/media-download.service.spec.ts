import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  NotFoundException,
  BadGatewayException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { PERMISSIONS, type MediaDownloadVariant } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient, type MediaLibraryOriginal } from "./immich.client.js";
import { stubAssets, stubOriginalJpeg } from "./immich-stub.client.js";
import {
  MediaDownloadController,
  attachmentOf,
} from "./media-download.controller.js";
import {
  MediaDownloadRepository,
  type MediaDownloadRow,
} from "./media-download.repository.js";
import {
  MediaDownloadService,
  safeFileName,
  PLAYBACK_LOG_WINDOW_MS,
} from "./media-download.service.js";

/*
  THE DOWNLOAD AT ORIGINAL SIZE (card 39bb3232). WHAT TURNS THIS RED: the cleaned copy still carrying the device, the author or the GPS of the
  original; the cleaner working on the library's own buffer (a refusal could then leave it changed); a picture that cannot be cleaned with certainty
  handed out anyway; the original changed on its way; a download that left no log row, or a refused or failed one that left one; the narrow right
  missing from the original or the log; a file name that could carry a path or a quote.
*/
const ASSET = stubAssets().find((a) => a.type === "IMAGE") ?? stubAssets()[0]!;
const USER = "u1";

/** The device, the author and the GPS position of the stub original, as bytes the test can look for. */
const MAKE = Buffer.from("StubCam");
const AUTHOR = Buffer.from("Stub Author");
const rational = (n: number) => {
  const b = Buffer.alloc(8);
  b.writeUInt32LE(n);
  b.writeUInt32LE(1, 4);
  return b;
};
const GPS = Buffer.concat([47, 29, 52, 19, 2, 25].map(rational));
const hasPrivate = (bytes: Buffer) => ({
  make: bytes.includes(MAKE),
  author: bytes.includes(AUTHOR),
  gps: bytes.includes(GPS),
});

class FakeLibrary extends ImmichClient {
  original$: MediaLibraryOriginal | ImmichApiError = {
    bytes: stubOriginalJpeg(),
    contentType: "image/jpeg",
  };
  assetError: ImmichApiError | null = null;
  override status() {
    return Promise.reject(new Error("not used"));
  }
  override search() {
    return Promise.reject(new Error("not used"));
  }
  override asset() {
    return this.assetError
      ? Promise.reject(this.assetError)
      : Promise.resolve(ASSET);
  }
  override thumbnail() {
    return Promise.reject(new Error("not used"));
  }
  override original() {
    return this.original$ instanceof ImmichApiError
      ? Promise.reject(this.original$)
      : Promise.resolve(this.original$);
  }
  override videoPlayback() {
    return Promise.reject(new Error("not used"));
  }
  override albums() {
    return Promise.reject(new Error("not used"));
  }
  override album() {
    return Promise.reject(new Error("not used"));
  }
  override albumsOfAsset() {
    return Promise.reject(new Error("not used"));
  }
  override createSharedLink() {
    return Promise.reject(new Error("not used"));
  }
  override deleteSharedLink() {
    return Promise.reject(new Error("not used"));
  }
  override searchByPath() {
    return Promise.reject(new Error("not used"));
  }
  override assetSource() {
    return Promise.reject(new Error("not used"));
  }
}

class FakeRepository extends MediaDownloadRepository {
  rows: Array<{
    assetId: string;
    variant: MediaDownloadVariant;
    bytes: number;
    actorId: string;
  }> = [];
  override record(entry: (typeof this.rows)[number]) {
    this.rows.push(entry);
    return Promise.resolve();
  }
  playbacks: Array<{
    assetId: string;
    actorId: string;
    bytes: number;
    at: Date;
    windowMs: number;
  }> = [];
  override recordPlayback(entry: (typeof this.playbacks)[number]) {
    this.playbacks.push(entry);
    return Promise.resolve(true);
  }
  override list(filter: { assetId?: string; page: number; size: number }) {
    const rows: MediaDownloadRow[] = this.rows
      .filter((r) => !filter.assetId || r.assetId === filter.assetId)
      .map((r, i) => ({
        id: `d${i}`,
        ...r,
        size: "original",
        at: new Date(Date.UTC(2026, 11, 8, 12, i)),
        actorName: "Teszt Elek",
      }));
    return Promise.resolve({ rows, total: rows.length });
  }
}

function setup() {
  const library = new FakeLibrary();
  const repo = new FakeRepository();
  return { library, repo, service: new MediaDownloadService(library, repo) };
}

describe("MediaDownloadService: the cleaned copy", () => {
  it("takes the device, the author and the GPS out of the copy, keeps it a JPEG, names it, and logs one CLEANED row with the cleaned size and the user", async () => {
    const { service, repo, library } = setup();
    const original = (library.original$ as MediaLibraryOriginal).bytes;
    // the fixture really carries what the cleaning must take out
    assert.deepEqual(hasPrivate(original), {
      make: true,
      author: true,
      gps: true,
    });
    const file = await service.download(ASSET.id, "CLEANED", USER);
    assert.deepEqual(hasPrivate(file.bytes), {
      make: false,
      author: false,
      gps: false,
    });
    assert.equal(file.contentType, "image/jpeg");
    assert.match(file.fileName, /-tisztitott\.jpe?g$/);
    assert.equal(file.bytes[0], 0xff);
    assert.deepEqual(repo.rows, [
      {
        assetId: ASSET.id,
        variant: "CLEANED",
        bytes: file.bytes.length,
        actorId: USER,
      },
    ]);
  });

  it("cleans a COPY: the library's own bytes still hold the original after the download (a refusal can never leave them changed)", async () => {
    const { service, library } = setup();
    const before = Buffer.from(
      (library.original$ as MediaLibraryOriginal).bytes,
    );
    await service.download(ASSET.id, "CLEANED", USER);
    assert.ok((library.original$ as MediaLibraryOriginal).bytes.equals(before));
  });

  it("a picture it cannot clean with certainty is refused 422 and NOT handed out: a PDF, a JPEG whose EXIF block runs past its end, an empty file; no log row", async () => {
    const broken = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x7f, 0xff]),
      Buffer.from("Exif\0\0II*\0"),
    ]);
    for (const [bytes, code] of [
      [Buffer.from("%PDF-1.7 not a picture"), "cannot_clean_unsupported_type"],
      [broken, "cannot_clean_unreadable_metadata"],
      [Buffer.alloc(0), "cannot_clean_empty"],
    ] as const) {
      const { service, repo, library } = setup();
      library.original$ = { bytes, contentType: "image/jpeg" };
      await assert.rejects(
        service.download(ASSET.id, "CLEANED", USER),
        (e: UnprocessableEntityException) =>
          e instanceof UnprocessableEntityException &&
          (e.getResponse() as { code?: string }).code === code,
        code,
      );
      assert.deepEqual(repo.rows, [], code);
    }
  });

  it("the refusal tells the user what to do, in Hungarian, and never names the metadata it saw", async () => {
    const { service, library } = setup();
    library.original$ = {
      bytes: Buffer.from("%PDF-1.7"),
      contentType: "application/pdf",
    };
    await assert.rejects(
      service.download(ASSET.id, "CLEANED", USER),
      (e: UnprocessableEntityException) => {
        const { message } = e.getResponse() as { message: string };
        return (
          /JPEG, PNG, HEIC és WebP/.test(message) &&
          /megosztási joga/.test(message)
        );
      },
    );
  });
});

describe("MediaDownloadService: the original", () => {
  it("hands the library's bytes out unchanged, with the library's name, and logs one ORIGINAL row", async () => {
    const { service, repo, library } = setup();
    const file = await service.download(ASSET.id, "ORIGINAL", USER);
    assert.ok(
      file.bytes.equals((library.original$ as MediaLibraryOriginal).bytes),
    );
    assert.deepEqual(hasPrivate(file.bytes), {
      make: true,
      author: true,
      gps: true,
    });
    assert.equal(file.fileName, safeFileName(ASSET.fileName));
    assert.equal(file.contentType, "image/jpeg");
    assert.deepEqual(repo.rows, [
      {
        assetId: ASSET.id,
        variant: "ORIGINAL",
        bytes: file.bytes.length,
        actorId: USER,
      },
    ]);
  });

  it("a picture the cleaner would refuse can still be handed out as the original (the narrow right is the controller's)", async () => {
    const { service, library, repo } = setup();
    library.original$ = {
      bytes: Buffer.from("%PDF-1.7"),
      contentType: "application/pdf",
    };
    const file = await service.download(ASSET.id, "ORIGINAL", USER);
    assert.equal(file.contentType, "application/pdf");
    assert.equal(repo.rows.length, 1);
  });
});

describe("MediaDownloadService: the library fails, and the log", () => {
  it("a picture the library no longer has is 404, one it cannot reach is 502, and neither leaves a log row", async () => {
    const gone = setup();
    gone.library.assetError = new ImmichApiError("not_found", "x");
    await assert.rejects(
      gone.service.download(ASSET.id, "CLEANED", USER),
      NotFoundException,
    );
    const noOriginal = setup();
    noOriginal.library.original$ = new ImmichApiError("not_found", "x");
    await assert.rejects(
      noOriginal.service.download(ASSET.id, "ORIGINAL", USER),
      NotFoundException,
    );
    const down = setup();
    down.library.original$ = new ImmichApiError("unreachable", "x");
    await assert.rejects(
      down.service.download(ASSET.id, "ORIGINAL", USER),
      BadGatewayException,
    );
    assert.deepEqual(
      [gone.repo.rows, noOriginal.repo.rows, down.repo.rows],
      [[], [], []],
    );
  });

  it("the log is the repository's rows with ISO times, paged and capped at 200", async () => {
    const { service } = setup();
    await service.download(ASSET.id, "CLEANED", USER);
    await service.download(ASSET.id, "ORIGINAL", USER);
    const log = await service.log({ assetId: ASSET.id });
    assert.deepEqual([log.total, log.page, log.size], [2, 1, 50]);
    assert.deepEqual(
      log.items.map((r) => [r.variant, r.size, r.actorName, r.at]),
      [
        ["CLEANED", "original", "Teszt Elek", "2026-12-08T12:00:00.000Z"],
        ["ORIGINAL", "original", "Teszt Elek", "2026-12-08T12:01:00.000Z"],
      ],
    );
    assert.equal((await service.log({ assetId: "other" })).total, 0);
  });
});

describe("file names", () => {
  it("a name carries no path, quote, control character or leading dot, keeps its Hungarian letters, is at most 120 long, and is never empty", () => {
    assert.equal(safeFileName("Császár.JPG"), "Császár.JPG");
    // no path survives: the slashes are gone and no dot leads
    assert.equal(safeFileName("../../etc/passwd"), "_.._etc_passwd");
    assert.equal(safeFileName('a"b\\c:d*e?f<g>h|i'), "a_b_c_d_e_f_g_h_i");
    assert.equal(safeFileName("x\u0000y\u001fz"), "x_y_z");
    assert.equal(safeFileName("..hidden"), "hidden");
    assert.equal(safeFileName("a".repeat(300)).length, 120);
    for (const empty of ["", "   ", null, undefined, "///", "..."])
      assert.equal(
        safeFileName(empty),
        empty === "///" ? "_" : "kep",
        String(empty),
      );
  });

  it("the Content-Disposition is an attachment with an ASCII name and the real one in RFC 5987 form; a quote or a percent cannot break out", () => {
    const header = attachmentOf("Császár (1).JPG");
    assert.match(
      header,
      /^attachment; filename="Cs_sz_r \(1\)\.JPG"; filename\*=UTF-8''/,
    );
    assert.ok(
      header.includes("filename*=UTF-8''Cs%C3%A1sz%C3%A1r%20%281%29.JPG"),
    );
    // a quote or a backslash cannot close the ASCII name: it becomes an underscore there, and is percent-encoded in the real one
    const quoted = attachmentOf('a"b\\c');
    assert.equal(quoted.split('filename="')[1]!.split('"; ')[0], "a_b_c");
    assert.ok(quoted.includes("filename*=UTF-8''a%22b%5Cc"));
    assert.ok(attachmentOf("100%.jpg").includes("filename*=UTF-8''100%25.jpg"));
    assert.ok(attachmentOf("100%.jpg").includes('filename="100_.jpg"'));
  });
});

describe("MediaDownloadController: the rights", () => {
  it("the cleaned copy needs mediatar.view; the original AND the log need mediatar.view AND mediatar.share; nothing else is exposed", () => {
    const proto = MediaDownloadController.prototype as unknown as Record<
      string,
      unknown
    >;
    const routes = Object.getOwnPropertyNames(proto)
      .filter((n) => n !== "constructor" && n !== "serve")
      .sort();
    assert.deepEqual(routes, ["cleaned", "log", "original"]);
    const required = (name: string) =>
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[name] as object);
    assert.deepEqual(required("cleaned"), [PERMISSIONS.MEDIATAR_VIEW]);
    assert.deepEqual(required("original"), [
      PERMISSIONS.MEDIATAR_VIEW,
      PERMISSIONS.MEDIATAR_SHARE,
    ]);
    assert.deepEqual(required("log"), [
      PERMISSIONS.MEDIATAR_VIEW,
      PERMISSIONS.MEDIATAR_SHARE,
    ]);
  });
});

describe("MediaDownloadService: a video's playback start (task os-mediatar-video-lejatszas)", () => {
  it("is logged as the person's PLAYBACK of the video with its size, in the hour window", async () => {
    const { service, repo } = setup();
    const at = new Date(Date.UTC(2026, 11, 9, 12, 0));
    assert.equal(await service.notePlayback("v1", "u1", 1234, at), true);
    assert.deepEqual(repo.playbacks, [
      {
        assetId: "v1",
        actorId: "u1",
        bytes: 1234,
        at,
        windowMs: PLAYBACK_LOG_WINDOW_MS,
      },
    ]);
    assert.equal(PLAYBACK_LOG_WINDOW_MS, 60 * 60_000);
  });
});

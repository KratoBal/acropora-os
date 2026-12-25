import "reflect-metadata";

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Module,
} from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../../auth/decorators/require-permissions.decorator.js";
import { PermissionGuard } from "../../auth/guards/permission.guard.js";
import { MEDIA_TAGGING_ALBUM } from "../tags/media-tagging.config.js";
import {
  ImmichUploader,
  type ImmichUploadFile,
} from "./immich-upload.client.js";
import { MediaUploadGate } from "./media-upload.gate.js";
import { MediaUploadRepository } from "./media-upload.repository.js";
import { MEDIA_UPLOADER, MediaUploadService } from "./media-upload.service.js";

/**
 * THE ROUTE, THROUGH A REAL NEST APPLICATION AND A REAL MULTIPART PARSER (card 56d7a410, barracuda 68789): one file a request, at most
 * 50 MB, and a request refused at the gate (a partner, the upload off) writes nothing to the disk. The person comes from a test guard
 * standing where the auth guard stands; the library is a fake that counts what reached it.
 */
/*
 * THIS RUN HAS ITS OWN TEMP DISK (card c8cc3bac). The controller fixes its folder under `tmpdir()` when it is loaded, and on a
 * machine with several users the first one to run owns that folder: everybody else's upload failed with a 500. So TMPDIR is
 * set first and the controller is imported afterwards (a static import would be evaluated before this line).
 */
const ownTmp = await mkdtemp(join(tmpdir(), "media-upload-spec-"));
Object.assign(process.env, { TMPDIR: ownTmp });
const { MEDIA_UPLOAD_TEMP_DIR, MediaUploadController } = await import(
  "./media-upload.controller.js"
);
after(async () => rm(ownTmp, { recursive: true, force: true }));

const ASSET = "be76a17b-2fad-4f4f-be7e-838b04b7f560";
const ALBUM = "1a2b3c4d-0000-4000-8000-00000000000a";

class CountingUploader extends ImmichUploader {
  readonly albumId = ALBUM;
  sent: ImmichUploadFile[] = [];
  async upload(file: ImmichUploadFile) {
    this.sent.push(file);
    return { id: ASSET, duplicate: false };
  }
  async addToAlbum() {
    return "added" as const;
  }
}

const people: Record<string, Partial<AuthenticatedUser>> = {
  staff: { id: "u-staff", role: "MANAGER", customerId: null, supplierId: null },
  // looks at the library, may not upload (mediatar.upload taken from them)
  viewer: {
    id: "u-viewer",
    role: "MANAGER",
    customerId: null,
    supplierId: null,
    permissions: [PERMISSIONS.MEDIATAR_VIEW],
  },
  partner: {
    id: "u-partner",
    role: "PARTNER_SERVICE",
    customerId: "c1",
    supplierId: null,
  },
};

class TestUser implements CanActivate {
  canActivate(context: ExecutionContext) {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string>; user?: unknown }>();
    request.user = {
      permissions: [PERMISSIONS.MEDIATAR_VIEW, PERMISSIONS.MEDIATAR_UPLOAD],
      ...people[request.headers["x-test-user"] ?? "staff"],
    };
    return true;
  }
}

async function start(uploader: ImmichUploader | null) {
  @Module({
    controllers: [MediaUploadController],
    providers: [
      { provide: APP_GUARD, useClass: TestUser },
      // the real permission guard, after the person is known, as in the application
      { provide: APP_GUARD, useClass: PermissionGuard },
      { provide: MEDIA_UPLOADER, useValue: uploader },
      { provide: MEDIA_TAGGING_ALBUM, useValue: null },
      {
        provide: MediaUploadRepository,
        useValue: { record: async () => undefined },
      },
      MediaUploadService,
      MediaUploadGate,
    ],
  })
  class TestModule {}
  const app = await NestFactory.create(TestModule, { logger: false });
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: `http://127.0.0.1:${port}/mediatar/upload` };
}

async function jpeg(): Promise<Blob> {
  const { default: sharp } = await import("sharp");
  const bytes = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#000" },
  })
    .jpeg()
    .toBuffer();
  return new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
}

const leftovers = async () =>
  readdir(MEDIA_UPLOAD_TEMP_DIR).catch(() => [] as string[]);

describe("POST /mediatar/upload, a real application", () => {
  let app: INestApplication;
  let url: string;
  const uploader = new CountingUploader();
  before(async () => ({ app, url } = await start(uploader)));
  after(async () => app.close());

  it("uses this run's own temp folder, not the one every user of the machine shares", () => {
    assert.equal(
      MEDIA_UPLOAD_TEMP_DIR,
      join(ownTmp, "acropora-mediatar-upload"),
    );
  });

  it("one picture: 201, and its temporary file is gone", async () => {
    const before = await leftovers();
    const form = new FormData();
    form.set("file", await jpeg(), "IMG_0001.JPG");
    const response = await fetch(url, { method: "POST", body: form });
    assert.equal(response.status, 201);
    const body = (await response.json()) as {
      assetId: string;
      fileName: string;
    };
    assert.equal(body.assetId, ASSET);
    assert.notEqual(body.fileName, "IMG_0001.JPG");
    assert.deepEqual(await leftovers(), before);
  });

  it("two files in one request are refused, and neither reaches the library", async () => {
    const sentBefore = uploader.sent.length;
    const form = new FormData();
    form.append("file", await jpeg(), "a.jpg");
    form.append("file", await jpeg(), "b.jpg");
    const response = await fetch(url, { method: "POST", body: form });
    assert.equal(response.status, 400);
    assert.equal(uploader.sent.length, sentBefore);
  });

  it("a file over 50 MB is refused by the parser (413), and nothing is left on the disk", async () => {
    const before = await leftovers();
    const form = new FormData();
    form.set(
      "file",
      new Blob([new Uint8Array(50 * 1024 * 1024 + 1)], { type: "image/jpeg" }),
      "big.jpg",
    );
    const response = await fetch(url, { method: "POST", body: form });
    assert.equal(response.status, 413);
    assert.deepEqual(await leftovers(), before);
  });

  it("a partner account is refused at the gate, before the file is written", async () => {
    const before = await leftovers();
    const sentBefore = uploader.sent.length;
    const form = new FormData();
    form.set("file", await jpeg(), "a.jpg");
    const response = await fetch(url, {
      method: "POST",
      body: form,
      headers: { "x-test-user": "partner" },
    });
    assert.equal(response.status, 403);
    assert.equal(uploader.sent.length, sentBefore);
    assert.deepEqual(await leftovers(), before);
  });

  it("a person with mediatar.view but without mediatar.upload is refused (403) before the file is written, and may read the status", async () => {
    const before = await leftovers();
    const sentBefore = uploader.sent.length;
    const form = new FormData();
    form.set("file", await jpeg(), "a.jpg");
    const response = await fetch(url, {
      method: "POST",
      body: form,
      headers: { "x-test-user": "viewer" },
    });
    assert.equal(response.status, 403);
    assert.equal(uploader.sent.length, sentBefore);
    assert.deepEqual(await leftovers(), before);
    assert.equal(
      (await fetch(url, { headers: { "x-test-user": "viewer" } })).status,
      200,
    );
  });

  it("the status says on", async () => {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.equal(
      ((await response.json()) as { enabled: boolean }).enabled,
      true,
    );
  });
});

describe("POST /mediatar/upload, the upload off", () => {
  it("503 before a byte is written, and the status says off", async () => {
    const { app, url } = await start(null);
    try {
      const before = await leftovers();
      const form = new FormData();
      form.set("file", await jpeg(), "a.jpg");
      const response = await fetch(url, { method: "POST", body: form });
      assert.equal(response.status, 503);
      assert.deepEqual(await leftovers(), before);
      assert.equal(
        ((await (await fetch(url)).json()) as { enabled: boolean }).enabled,
        false,
      );
    } finally {
      await app.close();
    }
  });
});

describe("MediaUploadController rights", () => {
  it("the status needs mediatar.view; the upload needs mediatar.view AND mediatar.upload", () => {
    const rights = (name: "status" | "upload") =>
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        MediaUploadController.prototype[name],
      );
    assert.deepEqual(rights("status"), [PERMISSIONS.MEDIATAR_VIEW]);
    assert.deepEqual(rights("upload"), [
      PERMISSIONS.MEDIATAR_VIEW,
      PERMISSIONS.MEDIATAR_UPLOAD,
    ]);
  });
});

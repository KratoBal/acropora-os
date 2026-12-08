import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { ImmichApiError } from "../immich-api.error.js";
import { ImmichHttpUploader } from "./immich-upload.client.js";

/**
 * THE UPLOAD USER'S TWO CALLS (card 56d7a410), against the answers the stage Immich 3.4.2 gave (2026-12-08). The album call answers 200
 * even when the picture was refused: the item's own `success` decides, never the status.
 */
const ALBUM = "1a2b3c4d-0000-4000-8000-00000000000a";
const ASSET = "be76a17b-2fad-4f4f-be7e-838b04b7f560";
const settings = {
  apiUrl: "http://immich.internal:2283/api",
  apiKey: "upload-key",
  albumId: ALBUM,
  timeoutMs: 5000,
};

function fakeFetch(answer: { status: number; body: unknown }) {
  const calls: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: init.headers as Record<string, string>,
      body: init.body,
    });
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "upload-client-"));
  const path = join(dir, "f");
  await writeFile(path, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  return path;
}

describe("ImmichHttpUploader.upload", () => {
  it("sends the file from the disk under the generated name, with the upload key; 201 created", async () => {
    const { impl, calls } = fakeFetch({
      status: 201,
      body: { id: ASSET, status: "created" },
    });
    const answer = await new ImmichHttpUploader(settings, impl).upload({
      path: await tempFile(),
      fileName: "acropora-20261208-101530-3f9a1c.jpg",
      contentType: "image/jpeg",
      takenAt: new Date("2026-12-01T10:00:00Z"),
    });
    assert.deepEqual(answer, { id: ASSET, duplicate: false });
    assert.equal(calls[0]!.url, "http://immich.internal:2283/api/assets");
    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.headers["x-api-key"], "upload-key");
    const form = calls[0]!.body as FormData;
    assert.equal(
      (form.get("assetData") as File).name,
      "acropora-20261208-101530-3f9a1c.jpg",
    );
    assert.equal((form.get("assetData") as File).size, 4);
    assert.equal(form.get("filename"), "acropora-20261208-101530-3f9a1c.jpg");
    assert.equal(form.get("fileCreatedAt"), "2026-12-01T10:00:00.000Z");
  });

  it("the same bytes again: 200 duplicate, with the id of the picture the library has", async () => {
    const { impl } = fakeFetch({
      status: 200,
      body: { status: "duplicate", id: ASSET },
    });
    const answer = await new ImmichHttpUploader(settings, impl).upload({
      path: await tempFile(),
      fileName: "x.jpg",
      contentType: "image/jpeg",
      takenAt: new Date(),
    });
    assert.deepEqual(answer, { id: ASSET, duplicate: true });
  });

  it("a key without asset.upload (403) is `forbidden`, a refused key (401) `unauthorized`", async () => {
    for (const [status, code] of [
      [403, "forbidden"],
      [401, "unauthorized"],
      [500, "upstream_error"],
    ] as const) {
      const { impl } = fakeFetch({ status, body: { message: "x" } });
      await assert.rejects(
        new ImmichHttpUploader(settings, impl).upload({
          path: await tempFile(),
          fileName: "x.jpg",
          contentType: "image/jpeg",
          takenAt: new Date(),
        }),
        (error) => error instanceof ImmichApiError && error.code === code,
      );
    }
  });
});

describe("ImmichHttpUploader.addToAlbum", () => {
  it("success: added", async () => {
    const { impl, calls } = fakeFetch({
      status: 200,
      body: [{ id: ASSET, success: true }],
    });
    assert.equal(
      await new ImmichHttpUploader(settings, impl).addToAlbum(ASSET),
      "added",
    );
    assert.equal(
      calls[0]!.url,
      `http://immich.internal:2283/api/albums/${ALBUM}/assets`,
    );
    assert.equal(calls[0]!.method, "PUT");
    assert.deepEqual(JSON.parse(calls[0]!.body as string), { ids: [ASSET] });
  });

  it("already in the album (error duplicate): already, not an error", async () => {
    const { impl } = fakeFetch({
      status: 200,
      body: [{ id: ASSET, success: false, error: "duplicate" }],
    });
    assert.equal(
      await new ImmichHttpUploader(settings, impl).addToAlbum(ASSET),
      "already",
    );
  });

  it("a 200 whose item says no_permission is a FAILURE: the picture is not in the album", async () => {
    const { impl } = fakeFetch({
      status: 200,
      body: [{ id: ASSET, success: false, error: "no_permission" }],
    });
    await assert.rejects(
      new ImmichHttpUploader(settings, impl).addToAlbum(ASSET),
      (error) => error instanceof ImmichApiError && error.code === "forbidden",
    );
  });

  it("an album the user may not edit (400) is `forbidden`; an answer without the picture is `bad_response`", async () => {
    const refused = fakeFetch({
      status: 400,
      body: { message: "Not found or no albumAsset.create access" },
    });
    await assert.rejects(
      new ImmichHttpUploader(settings, refused.impl).addToAlbum(ASSET),
      (error) => error instanceof ImmichApiError && error.code === "forbidden",
    );
    const empty = fakeFetch({ status: 200, body: [] });
    await assert.rejects(
      new ImmichHttpUploader(settings, empty.impl).addToAlbum(ASSET),
      (error) =>
        error instanceof ImmichApiError && error.code === "bad_response",
    );
  });
});

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { ImmichApiError } from "../immich-api.error.js";
import {
  ImmichVideoUploader,
  type ImmichVideoFile,
} from "./immich-video-upload.client.js";

/*
  A VIDEO TO THE LIBRARY AS ONE STREAMED REQUEST (plan v2/10). What turns this red: the request body not being the hand-made multipart (random boundary,
  the generated name, the dates, the file BYTE FOR BYTE, the tail) or its Content-Length not matching what arrives; the library's key not sent; a status
  or a body of the library not mapped to the error code (the answer read without a size limit); a name that could break a header or a multipart line being
  sent; a silent connection or a too long call not destroying the request. The memory of the real thing (a flat RSS on a 512 MiB file) was measured, not
  asserted here: exchange-out/mediatar-video-meres/.
*/
type Seen = {
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  url: string;
  method: string;
};

describe("ImmichVideoUploader", () => {
  let dir: string;
  let file: string;
  const content = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from("ftypisom"),
    Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37 + 250) % 256)),
  ]);
  let server: http.Server;
  let port: number;
  let seen: Seen | null = null;
  let behaviour: (req: http.IncomingMessage, res: http.ServerResponse) => void;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "immich-video-spec-"));
    file = join(dir, "clip.mp4");
    await writeFile(file, content);
    server = http.createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (c: Buffer) => parts.push(c));
      req.on("end", () => {
        seen = {
          headers: req.headers,
          body: Buffer.concat(parts),
          url: req.url ?? "",
          method: req.method ?? "",
        };
        behaviour(req, res);
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    port = (server.address() as AddressInfo).port;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  const settings = () => ({
    apiUrl: `http://127.0.0.1:${port}/api`,
    apiKey: "test-key-123",
    albumId: "a",
    timeoutMs: 1000,
  });
  const fileOf = (over: Partial<ImmichVideoFile> = {}): ImmichVideoFile => ({
    path: file,
    size: content.length,
    fileName: "acropora-20261209-100000-3f9a1c.mp4",
    contentType: "video/mp4",
    takenAt: new Date("2026-11-20T14:30:00Z"),
    ...over,
  });
  const fast = { idleMs: 300, totalMs: () => 2000 };
  const json =
    (status: number, body: unknown) =>
    (_req: http.IncomingMessage, res: http.ServerResponse) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

  it("sends ONE multipart request: the key, the right path and length, a random boundary, the dates, the generated name, and the file byte for byte", async () => {
    behaviour = json(201, { id: "asset-9", status: "created" });
    const answer = await new ImmichVideoUploader(settings(), fast).upload(
      fileOf(),
    );
    assert.deepEqual(answer, { id: "asset-9", duplicate: false });
    const got = seen!;
    assert.equal(got.method, "POST");
    assert.equal(got.url, "/api/assets");
    assert.equal(got.headers["x-api-key"], "test-key-123");
    assert.equal(
      Number(got.headers["content-length"]),
      got.body.length,
      "the declared length is the length that arrived",
    );
    const type = String(got.headers["content-type"]);
    const boundary = /boundary=(----acropora[0-9a-f]{32})$/.exec(type)?.[1];
    assert.ok(boundary, "a random boundary");
    const text = got.body.toString("latin1");
    assert.ok(
      text.includes('name="fileCreatedAt"\r\n\r\n2026-11-20T14:30:00.000Z\r\n'),
    );
    assert.ok(
      text.includes(
        'name="fileModifiedAt"\r\n\r\n2026-11-20T14:30:00.000Z\r\n',
      ),
    );
    assert.ok(
      text.includes(
        'name="filename"\r\n\r\nacropora-20261209-100000-3f9a1c.mp4\r\n',
      ),
    );
    assert.ok(
      text.includes(
        'name="assetData"; filename="acropora-20261209-100000-3f9a1c.mp4"\r\nContent-Type: video/mp4\r\n\r\n',
      ),
    );
    assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`));
    const start =
      got.body.indexOf(
        Buffer.from("\r\n\r\n", "latin1"),
        got.body.indexOf('name="assetData"'),
      ) + 4;
    assert.deepEqual(got.body.subarray(start, start + content.length), content);
    assert.equal(
      got.body.length,
      start + content.length + `\r\n--${boundary}--\r\n`.length,
    );
  });

  it("two requests do not share a boundary", async () => {
    behaviour = json(201, { id: "a", status: "created" });
    const uploader = new ImmichVideoUploader(settings(), fast);
    await uploader.upload(fileOf());
    const first = String(seen!.headers["content-type"]);
    await uploader.upload(fileOf());
    assert.notEqual(String(seen!.headers["content-type"]), first);
  });

  it("reads `duplicate` as the library's own answer for bytes it already has", async () => {
    behaviour = json(200, { id: "asset-1", status: "duplicate" });
    assert.deepEqual(
      await new ImmichVideoUploader(settings(), fast).upload(fileOf()),
      { id: "asset-1", duplicate: true },
    );
  });

  it("maps the library's refusals and failures to the error codes the service tells apart", async () => {
    const codeOf = async (status: number) => {
      behaviour = json(status, { message: "no" });
      try {
        await new ImmichVideoUploader(settings(), fast).upload(fileOf());
      } catch (error) {
        return (error as ImmichApiError).code;
      }
      return "none";
    };
    assert.equal(await codeOf(401), "unauthorized");
    assert.equal(await codeOf(403), "forbidden");
    assert.equal(await codeOf(400), "forbidden");
    assert.equal(await codeOf(500), "upstream_error");
    assert.equal(await codeOf(503), "upstream_error");
  });

  it("an answer that is not the library's (no id, an unknown status, not JSON, too long) is bad_response", async () => {
    const attempt = async (handler: typeof behaviour) => {
      behaviour = handler;
      try {
        await new ImmichVideoUploader(settings(), fast).upload(fileOf());
      } catch (error) {
        return (error as ImmichApiError).code;
      }
      return "none";
    };
    assert.equal(
      await attempt(json(201, { status: "created" })),
      "bad_response",
    );
    assert.equal(
      await attempt(json(201, { id: "x", status: "weird" })),
      "bad_response",
    );
    assert.equal(
      await attempt((_r, res) => {
        res.writeHead(201);
        res.end("not json");
      }),
      "bad_response",
    );
    assert.equal(
      await attempt((_r, res) => {
        res.writeHead(201);
        res.end("x".repeat(70 * 1024));
      }),
      "bad_response",
    );
  });

  it("refuses a name that could break a header or a multipart line, before anything is sent", async () => {
    behaviour = json(201, { id: "a", status: "created" });
    seen = null;
    for (const name of ['evil".mp4', "a\r\nb.mp4", "../x.mp4", "UPPER.mp4", ""])
      await assert.rejects(
        new ImmichVideoUploader(settings(), fast).upload(
          fileOf({ fileName: name }),
        ),
        (e: Error) => e instanceof ImmichApiError && e.code === "bad_response",
        name,
      );
    assert.equal(seen, null);
  });

  it("a connection that goes silent is cut (timeout), and the library that is not there is `unreachable`", async () => {
    behaviour = () => undefined;
    await assert.rejects(
      new ImmichVideoUploader(settings(), fast).upload(fileOf()),
      (e: Error) => e instanceof ImmichApiError && e.code === "timeout",
    );
    const dead = { ...settings(), apiUrl: "http://127.0.0.1:1/api" };
    await assert.rejects(
      new ImmichVideoUploader(dead, fast).upload(fileOf()),
      (e: Error) => e instanceof ImmichApiError && e.code === "unreachable",
    );
  });

  it("a call longer than the total time is cut even if the connection is not silent", async () => {
    behaviour = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const timer = setInterval(() => res.write(" "), 50);
      res.on("close", () => clearInterval(timer));
    };
    await assert.rejects(
      new ImmichVideoUploader(settings(), {
        idleMs: 5000,
        totalMs: () => 400,
      }).upload(fileOf()),
      (e: Error) => e instanceof ImmichApiError && e.code === "timeout",
    );
  });
});

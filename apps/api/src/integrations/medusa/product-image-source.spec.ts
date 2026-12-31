import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";

import { guardedFetch } from "../../knowledge-base/extraction/pdf-full-text.js";
import {
  PRODUCT_IMAGE_MAX_BYTES,
  readProductImage,
} from "./product-image-source.js";

/*
  WHERE A PRODUCT'S IMAGE IS READ FROM. RED when: the old shop's "no picture" drawing is kept as the product's image; an address outside the
  listed hosts is asked; a redirect is followed; a listed name that leads to an address that is not public is connected to; an answer is
  read past the size limit or without a time limit; an answer that is no image counts as one; a failure throws.
*/
const HOST = "https://shop.acropora.hu";
const URL_1 = `${HOST}/img/47679/AI-PUCKPHD/AI-PUCKPHD.jpg`;
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const reasonOf = (answer: Awaited<ReturnType<typeof readProductImage>>) =>
  answer.ok ? "" : answer.reason;

describe("a product image's source", () => {
  it("asks a listed host once: no redirect, with a time limit", async () => {
    const asked: Parameters<Parameters<typeof readProductImage>[1] & {}>[] = [];
    const answer = await readProductImage(URL_1, (...call) => {
      asked.push(call);
      return Promise.resolve(new Response(JPEG));
    });
    assert.deepEqual(answer, {
      ok: true,
      bytes: JPEG,
    });
    assert.equal(asked.length, 1);
    const [url, init] = asked[0]!;
    assert.equal(url, URL_1);
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  });

  it("asks nothing for an address of any other shape", async () => {
    for (const address of [
      "https://masik.example/1.jpg",
      "https://shop.acropora.hu.example/1.jpg",
      "https://a.shop.acropora.hu/1.jpg",
      "https://user:pw@shop.acropora.hu/1.jpg",
      "https://shop.acropora.hu:8443/1.jpg",
      "http://localhost/1.jpg",
      "http://10.0.0.1/1.jpg",
      "file:///etc/hostname",
      "os-upload/1.jpg",
      "",
    ]) {
      const answer = await readProductImage(address, () =>
        assert.fail(`asked: ${address}`),
      );
      assert.match(reasonOf(answer), /engedélyezett/, address);
    }
  });

  it("a redirect, an error status, an empty, a too large and a non-image answer are reasons", async () => {
    const answering = (response: Response) =>
      readProductImage(URL_1, () => Promise.resolve(response)).then(reasonOf);
    assert.equal(
      await answering(
        new Response("x", { status: 302, headers: { location: URL_1 } }),
      ),
      "HTTP 302",
    );
    assert.equal(
      await answering(new Response("x", { status: 404 })),
      "HTTP 404",
    );
    assert.match(await answering(new Response("")), /üres/);
    for (const page of ["<!doctype html><title>Acropora</title>", "{}"])
      assert.match(
        await answering(
          new Response(page, { headers: { "content-type": "image/jpeg" } }),
        ),
        /nem kép/,
      );
    // the old shop's own "no picture" drawing, 170 by 170, for an address that ends in .jpg
    const gif = (version: string) =>
      new Response(
        Buffer.concat([
          Buffer.from(version),
          Buffer.from([170, 0, 170, 0, 0xf7, 0, 0]),
          Buffer.alloc(1200),
        ]),
        { headers: { "content-type": "image/gif" } },
      );
    for (const version of ["GIF87a", "GIF89a"])
      assert.match(await answering(gif(version)), /nincs kép/);
    let given = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        given += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    assert.match(await answering(new Response(endless)), /nagyobb, mint 10 MB/);
    assert.ok(
      given <= PRODUCT_IMAGE_MAX_BYTES / 1024 / 1024 + 3,
      `read on: ${given} MB`,
    );
  });

  it("a listed name that leads to a local address is not connected to", async () => {
    let connections = 0;
    const server = createServer((_request, response) => response.end("local"));
    server.on("connection", () => (connections += 1));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as AddressInfo;
      assert.ok(port > 0);
      const answer = await readProductImage(
        `${HOST.replace("https", "http")}/1.jpg`,
        guardedFetch({
          resolve: () => Promise.resolve([{ address: "127.0.0.1", family: 4 }]),
        }),
      );
      assert.match(reasonOf(answer), /not a public address/);
      assert.equal(connections, 0);
    } finally {
      server.close();
    }
  });
});

// @vitest-environment node
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { API_PREFIX } from "./lib/api/api-prefix";
import { PROXY_BODY_LIMIT_BYTES } from "./lib/proxy-body-limit";
import { BODY_TOO_LARGE, config, proxy } from "./proxy";

/**
 * THE /api PROXY'S BODY CHECK (task web-proxy-413). WHAT TURNS THIS RED: a body declared over the cap passed on (Next would cut it and
 * the client get a bare 500 after the proxy timeout); a body within the cap refused, or one at exactly the cap; a chunked body that
 * filled the cap passed on, or a smaller one refused; the 413 not the API's own word for word; the check running outside the API prefix.
 */
const url = `http://web.test${API_PREFIX}/mediatar/upload`;
const passes = (r: Response) => r.headers.get("x-middleware-next") === "1";

const declared = (length: number) =>
  new NextRequest(url, {
    method: "POST",
    headers: { "content-length": String(length) },
  });

/** A body without a declared length, as a chunked request arrives. */
const chunked = (bytes: number) =>
  new NextRequest(url, {
    method: "POST",
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(bytes));
        controller.close();
      },
    }),
    duplex: "half",
  });

describe("the /api proxy's body check", () => {
  it("a declared length over the cap is the API's own 413, at once", async () => {
    const answer = await proxy(declared(PROXY_BODY_LIMIT_BYTES + 1));
    expect(answer.status).toBe(413);
    expect(answer.headers.get("content-type")).toMatch(/^application\/json/);
    expect(await answer.json()).toEqual({
      message: "File too large",
      error: "Payload Too Large",
      statusCode: 413,
    });
    expect(BODY_TOO_LARGE.statusCode).toBe(413);
  });

  it("a declared length at the cap or under it goes on, untouched", async () => {
    expect(passes(await proxy(declared(PROXY_BODY_LIMIT_BYTES)))).toBe(true);
    expect(passes(await proxy(declared(11_667_497)))).toBe(true);
    expect(passes(await proxy(new NextRequest(url)))).toBe(true);
  });

  it("a body without a declared length that fills the cap is refused; a smaller one goes on", async () => {
    expect((await proxy(chunked(PROXY_BODY_LIMIT_BYTES))).status).toBe(413);
    expect(passes(await proxy(chunked(1024)))).toBe(true);
  });

  it("runs only under the API prefix", () => {
    expect(config.matcher).toBe(`${API_PREFIX}/:path*`);
  });
});

/**
 * THE VISITOR'S ADDRESS ON ITS WAY TO THE API (card 80d19ef1; the rules: `visitor-address.ts` of @acropora/types). RED when: a call goes on without
 * it, a body without a declared length included, or the secret is read when the image is built and not when the call comes.
 */
describe("the /api proxy vouches for its visitor", () => {
  const handed = (answer: Response, name: string) =>
    answer.headers.get(`x-middleware-request-${name}`);
  const headers = {
    "x-forwarded-for": "198.51.100.1, 203.0.113.7",
    "x-os-visitor-address": "198.51.100.66",
  };

  it("on every way on, with the secret of the moment", async () => {
    const secret = "s".repeat(32);
    vi.stubEnv("OS_WEB_PROXY_SECRET", secret);
    try {
      for (const request of [
        new NextRequest(url, { headers }),
        new NextRequest(url, {
          method: "POST",
          headers: { ...headers, "content-length": "12" },
        }),
        new NextRequest(url, { method: "POST", headers, body: "{}" }),
      ]) {
        const answer = await proxy(request);
        expect(passes(answer)).toBe(true);
        expect(handed(answer, "x-os-visitor-address")).toBe("203.0.113.7");
        expect(handed(answer, "x-os-web-proxy-secret")).toBe(secret);
      }
    } finally {
      vi.unstubAllEnvs();
    }
    const without = await proxy(new NextRequest(url, { headers }));
    expect(handed(without, "x-os-visitor-address")).toBe("203.0.113.7");
    expect(handed(without, "x-os-web-proxy-secret")).toBeNull();
  });

  it("a refused body's answer carries neither", async () => {
    vi.stubEnv("OS_WEB_PROXY_SECRET", "s".repeat(32));
    const answer = await proxy(declared(PROXY_BODY_LIMIT_BYTES + 1));
    vi.unstubAllEnvs();
    expect([...answer.headers.keys()].join()).not.toMatch(/x-os-|middleware/);
  });
});

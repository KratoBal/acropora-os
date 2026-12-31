import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { NextRequest } from "next/server.js";

import { config, proxy } from "./proxy.js";

/*
  RED when: a sign-in goes to the API without its visitor's address, or with the one the visitor wrote; the secret is read when the image is
  built and not when the call comes; the other calls pass here too.
*/
const handed = (answer: Response, name: string) =>
  answer.headers.get(`x-middleware-request-${name}`);
const signIn = () =>
  proxy(
    new NextRequest("http://partner.test/api/auth/login/password", {
      method: "POST",
      headers: {
        "x-forwarded-for": "198.51.100.1, 203.0.113.7",
        "x-os-visitor-address": "198.51.100.66",
        "x-os-web-proxy-secret": "guess",
      },
    }),
  );

describe("the portal vouches for its visitor", () => {
  const before = process.env.OS_WEB_PROXY_SECRET;
  afterEach(() => {
    if (before === undefined) delete process.env.OS_WEB_PROXY_SECRET;
    else process.env.OS_WEB_PROXY_SECRET = before;
  });

  it("at a sign-in, with the secret of the moment", () => {
    delete process.env.OS_WEB_PROXY_SECRET;
    const without = signIn();
    assert.equal(handed(without, "x-os-visitor-address"), "203.0.113.7");
    assert.equal(handed(without, "x-os-web-proxy-secret"), null);

    process.env.OS_WEB_PROXY_SECRET = "s".repeat(32);
    const answer = signIn();
    assert.equal(answer.headers.get("x-middleware-next"), "1");
    assert.equal(handed(answer, "x-os-visitor-address"), "203.0.113.7");
    assert.equal(handed(answer, "x-os-web-proxy-secret"), "s".repeat(32));
  });

  it("the sign-in and the settings page's calls pass here, nothing else", () => {
    assert.deepEqual(config.matcher, [
      "/api/auth/:path*",
      "/api/account/:path*",
    ]);
  });
});

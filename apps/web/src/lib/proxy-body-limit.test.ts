import { MEDIA_UPLOAD_LIMITS } from "@acropora/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PROXY_BODY_LIMIT_BYTES } from "./proxy-body-limit";

/**
 * THE REWRITE PROXY'S BODY CAP (2026-12-08). WHAT TURNS THIS RED: the cap is not set in `next.config.ts` (Next's 10 MiB default
 * cuts an upload short, and the API waits until the proxy timeout gives a bare 500), or it falls under the largest body an API
 * route accepts. The config is EVALUATED, the value Next gets at build time.
 */
afterEach(() => vi.unstubAllEnvs());

const load = async () => {
  vi.stubEnv("API_URL", "http://api.test");
  vi.resetModules();
  return (await import("../../next.config")).default;
};

const NEXT_DEFAULT_BYTES = 10 * 1024 * 1024;

describe("the rewrite proxy's body cap", () => {
  it("is set in next.config, not left at Next's 10 MiB", async () => {
    const config = await load();
    expect(config.experimental?.proxyClientMaxBodySize).toBe(
      PROXY_BODY_LIMIT_BYTES,
    );
    expect(PROXY_BODY_LIMIT_BYTES).toBeGreaterThan(NEXT_DEFAULT_BYTES);
  });

  it("lets the largest picture upload through with its multipart envelope", () => {
    // one picture a request; the envelope (boundary, part headers) is well under a mebibyte
    expect(MEDIA_UPLOAD_LIMITS.filesPerRequest).toBe(1);
    expect(PROXY_BODY_LIMIT_BYTES).toBeGreaterThanOrEqual(
      MEDIA_UPLOAD_LIMITS.maxBytes + 1024 * 1024,
    );
  });
});

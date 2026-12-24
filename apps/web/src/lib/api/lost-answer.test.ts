import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiRequest } from "./client";
import { refusedByServer } from "./lost-answer";

/*
  WHAT TURNS IT RED: a broken connection taken for the server's refusal. The caller then drops the idempotency key, and the next press
  records the same thing a second time (goods and money back twice, a second maintenance sheet).
*/
const causeOf = (answer: () => Promise<Response>) => {
  vi.stubGlobal("fetch", vi.fn(answer));
  return apiRequest("/x", "t", { method: "POST", body: "{}" }).then(
    () => expect.unreachable(),
    (cause: unknown) => cause,
  );
};
afterEach(() => vi.unstubAllGlobals());

describe("refusedByServer, on what the real client throws", () => {
  it("a broken connection and an answer that breaks off are lost", async () => {
    const broken = await causeOf(() =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    expect(broken).toMatchObject({ status: 0 });
    expect(refusedByServer(broken)).toBe(false);
    expect(
      refusedByServer(
        await causeOf(async () => new Response('{"id":"r', { status: 201 })),
      ),
    ).toBe(false);
  });

  it.each([401, 403, 404, 408, 429, 500, 502, 503, 504])(
    "%i says nothing about an earlier attempt",
    async (status) => {
      const cause = await causeOf(
        async () => new Response("404 page not found", { status }),
      );
      expect(cause).toBeInstanceOf(ApiError);
      expect(refusedByServer(cause)).toBe(false);
    },
  );

  it.each([400, 409, 422])("%i is the server's refusal", async (status) => {
    expect(
      refusedByServer(
        await causeOf(async () => new Response('{"message":"x"}', { status })),
      ),
    ).toBe(true);
  });
});

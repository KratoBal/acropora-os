import { afterEach, describe, expect, it, vi } from "vitest";

import {
  canOverrideRetention,
  deleteReasonProblem,
  retentionOverrideOf,
} from "@/components/documents/document-delete-reason-dialog";

import { assetsApi } from "./assets";
import { ApiError } from "./client";
import { partnerOrdersApi } from "./partner-orders";
import { serviceJobsApi } from "./service-jobs";

/**
 * A DOKUMENTUM-TÖRLÉS INDOKA A KÉRÉSBEN (task t-20261205-dokumodell-torlo; az API: #3219).
 *
 * Az indok a DELETE kérés törzsében megy, JSON-ként; indok nélkül törzs sincs, tehát a mai törlés bájtra ugyanaz marad. MI PIROSÍT:
 * ha egy kliens az indokot eldobja, ha indok nélkül is törzset küld, ha a törzs nem JSON (a `Content-Type` nélkül az API JSON-
 * feldolgozója nem olvassa el, és az indok csendben elveszne), és ha a 409 gépi kódja nem jut el a hibáig.
 */
describe("a három dokumentum-törlő kliens", () => {
  afterEach(() => vi.unstubAllGlobals());

  function captureFetch() {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return () => {
      const [url, init] = fetchMock.mock.calls.at(-1)! as [string, RequestInit];
      const headers = init.headers as Record<string, string>;
      return { url, init, headers };
    };
  }

  const clients = [
    {
      name: "eszköz",
      call: (reason?: string) =>
        assetsApi.deleteDocument("token-1", "a1", "d1", reason),
      path: "/api/service/assets/a1/documents/d1",
    },
    {
      name: "hibajegy",
      call: (reason?: string) =>
        serviceJobsApi.deleteDocument("token-1", "j1", "d1", reason),
      path: "/documents/d1",
    },
    {
      name: "partnermegrendelés",
      call: (reason?: string) =>
        partnerOrdersApi.deleteDocument("token-1", "o1", "d1", reason),
      path: "/api/partner-orders/o1/documents/d1",
    },
  ];

  for (const client of clients) {
    it(`${client.name}: indok nélkül törzs nélküli DELETE`, async () => {
      const last = captureFetch();
      await client.call();
      const { url, init, headers } = last();
      expect(url).toContain(client.path);
      expect(init.method).toBe("DELETE");
      expect(init.body).toBeUndefined();
      expect(headers["Content-Type"]).toBeUndefined();
    });

    it(`${client.name}: az indok JSON-törzsben megy`, async () => {
      const last = captureFetch();
      await client.call("Téves feltöltés, rossz eszköz");
      const { init, headers } = last();
      expect(init.method).toBe("DELETE");
      expect(JSON.parse(init.body as string)).toEqual({
        reason: "Téves feltöltés, rossz eszköz",
      });
      expect(headers["Content-Type"]).toBe("application/json");
    });
  }

  it("a 409 gépi kódja eljut a hibáig, és az indokkal feloldhatót felismeri", async () => {
    const answer = (code: string) =>
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(
            new Response(
              JSON.stringify({ statusCode: 409, message: "Megőrzés.", code }),
              { status: 409, headers: { "Content-Type": "application/json" } },
            ),
          ),
      );
    answer("DOCUMENT_RETAINED_OVERRIDABLE");
    const overridable = await assetsApi
      .deleteDocument("token-1", "a1", "d1")
      .catch((cause: unknown) => cause);
    expect(overridable).toBeInstanceOf(ApiError);
    expect(retentionOverrideOf(overridable)).toBe("Megőrzés.");

    answer("DOCUMENT_RETAINED_HELD");
    const held = await assetsApi
      .deleteDocument("token-1", "a1", "d1")
      .catch((cause: unknown) => cause);
    expect(retentionOverrideOf(held)).toBeNull();
    // the same code on another status, and a plain error, are not an override
    expect(
      retentionOverrideOf(
        new ApiError("x", 400, "DOCUMENT_RETAINED_OVERRIDABLE"),
      ),
    ).toBeNull();
    expect(retentionOverrideOf(new Error("x"))).toBeNull();
  });
});

describe("ki adhat indokot, és milyet", () => {
  it("belső OWNER és ADMIN igen; más szerep, partner- vagy szállítói kötés nem", () => {
    expect(canOverrideRetention({ role: "OWNER" })).toBe(true);
    expect(
      canOverrideRetention({
        role: "ADMIN",
        customerId: null,
        supplierId: null,
      }),
    ).toBe(true);
    expect(canOverrideRetention({ role: "MANAGER" })).toBe(false);
    expect(canOverrideRetention({ role: "ADMIN", customerId: "c1" })).toBe(
      false,
    );
    expect(canOverrideRetention({ role: "OWNER", supplierId: "s1" })).toBe(
      false,
    );
    expect(canOverrideRetention(null)).toBe(false);
  });

  it("az indok a szóközök nélkül 5 és 300 karakter között (a szerver DTO-ja)", () => {
    expect(deleteReasonProblem("    ")).toMatch(/legalább 5/);
    expect(deleteReasonProblem("  abcd  ")).toMatch(/legalább 5/);
    expect(deleteReasonProblem("abcde")).toBeNull();
    expect(deleteReasonProblem("x".repeat(300))).toBeNull();
    expect(deleteReasonProblem("x".repeat(301))).toMatch(/legfeljebb 300/);
  });
});

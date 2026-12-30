import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError, apiRequest } from "./client";

const originalFetch = globalThis.fetch;

function clearCookies() {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name)
      document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }
}

beforeEach(() => clearCookies());

afterEach(() => {
  globalThis.fetch = originalFetch;
  clearCookies();
  vi.restoreAllMocks();
});

describe("apiRequest", () => {
  it("attaches a Bearer header when a real token is given (development login)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/auth/me", "dev_abc123");

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/auth/me",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer dev_abc123",
        }),
      }),
    );
  });

  it("omits the Authorization header entirely when there is no token (cookie-based production session)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/auth/me", "");

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("Authorization");
  });

  it("does not attach a CSRF header for a GET request even if the CSRF cookie is present", async () => {
    document.cookie = "acropora_csrf=csrf-token-value";
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/products", "");

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("X-CSRF-Token");
  });

  it("mirrors the CSRF cookie into the X-CSRF-Token header for a mutating request", async () => {
    document.cookie = "acropora_csrf=csrf-token-value";
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/products", "", { method: "POST", body: "{}" });

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).toHaveProperty("X-CSRF-Token", "csrf-token-value");
  });

  it("labels a JSON string body as JSON, so the API does not receive an empty body", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/suppliers/abc/units", "dev_abc123", {
      method: "POST",
      body: JSON.stringify({ code: "BIO", name: "Biodóm" }),
    });

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).toHaveProperty("Content-Type", "application/json");
  });

  it("leaves a FormData body unlabelled, so the browser can write its own boundary", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    const body = new FormData();
    body.append("type", "INVOICE");

    await apiRequest("/service/assets/abc/documents", "dev_abc123", {
      method: "POST",
      body,
    });

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("Content-Type");
  });

  it("keeps an explicit Content-Type from the caller", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/imports/csv", "dev_abc123", {
      method: "POST",
      body: "a;b;c",
      headers: { "Content-Type": "text/csv" },
    });

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).toHaveProperty("Content-Type", "text/csv");
  });

  it("puts each validation message on its own line instead of running them together", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        message: [
          "Az alegység kódja legfeljebb öt betű vagy szám lehet (pl. BIO vagy LSS01).",
          "Az alegység nevét meg kell adni.",
        ],
      }),
    });

    await expect(
      apiRequest("/suppliers/abc/units", "dev_abc123", {
        method: "POST",
        body: "{}",
      }),
    ).rejects.toThrow(
      "Az alegység kódja legfeljebb öt betű vagy szám lehet (pl. BIO vagy LSS01).\nAz alegység nevét meg kell adni.",
    );
  });

  it("sends no CSRF header on a mutating request when there is no CSRF cookie (development mode)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ ok: true }),
    });

    await apiRequest("/products", "dev_abc123", { method: "POST" });

    const [, init] = (globalThis.fetch as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    expect(init.headers).not.toHaveProperty("X-CSRF-Token");
  });

  /**
   * EGY VOID VÉGPONT VÁLASZA VALÓBAN ÜRES, NEM `{}`. Mérve 2026-09-25: a
   * NestJS Express-adapter `void`-ot visszaadó handlernél argumentum
   * nélküli `response.send()`-et hív -- 200-as státusszal, TELJESEN üres
   * törzzsel. Ez a teszt VALÓDI `Response` példányt ad (nem kézzel írt
   * mockot), hogy a `.text()`/`.json()` viselkedés a böngésző/Node fetch
   * tényleges szabályait kövesse, ne a saját feltevésemet arról.
   */
  it("resolves cleanly when a void endpoint answers with a truly empty 200 body", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response("", { status: 200 }));

    await expect(
      apiRequest("/aquariums/a1/measurements/o1", "dev_abc123", {
        method: "DELETE",
      }),
    ).resolves.toBeUndefined();
  });

  /**
   * UGYANAZ 204-GYEL -- acrobot kérése (2026-09-25), aki külön kérte, hogy
   * a 204-et is a `text().length` alapján kezeljük, ne a státuszkód szerint
   * ágazva: egy státusz-alapú ág könnyen kimaradna arra a MÁSIK gyakori
   * esetre, amikor egy `void` végpont 200-at ad, üres törzzsel (lásd fent).
   */
  it("resolves cleanly when a void endpoint answers with 204 No Content", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));

    await expect(
      apiRequest("/units-of-measure/u1", "dev_abc123", { method: "DELETE" }),
    ).resolves.toBeUndefined();
  });

  /**
   * A NEM JSON HIBAVALASZ KIIRJA A STATUSZT (2026-10-21): a proxy vagy a
   * Traefik hibaoldala szoveg, nem JSON, es eddig mindegyikbol ugyanaz a mondat
   * lett, a statusz nelkul.
   */
  /*
    A changing request cut by the proxy may still finish behind it (card 52fe30b1): the sentence says so. A read has nothing to finish.
  */
  it("names the HTTP status when the error answer is not JSON (proxy / gateway), and says a change may have happened", async () => {
    for (const status of [500, 502, 504]) {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status,
        json: async () => {
          throw new SyntaxError("Unexpected token B in JSON");
        },
      });

      await expect(
        apiRequest("/billing/incoming-documents/x/review/approve", "", {
          method: "POST",
          body: "{}",
        }),
      ).rejects.toThrow(
        `Nem jött rendes válasz a szervertől (HTTP ${status}). A művelet ettől még lefuthatott: töltsd újra az oldalt, és nézd meg, mielőtt újra próbálod.`,
      );
      await expect(apiRequest("/x", "")).rejects.toThrow(
        `A kérés feldolgozása nem sikerült (HTTP ${status}).`,
      );
    }
  });

  it("carries the status on the error, not only in the text", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    });

    await expect(apiRequest("/x", "")).rejects.toMatchObject({ status: 502 });
  });

  it("keeps the server's own message untouched when the answer is JSON (no status appended)", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ message: "Internal server error" }),
    });

    await expect(apiRequest("/x", "")).rejects.toThrow(
      /^Internal server error$/,
    );
  });

  it("keeps the dedicated sentences for 400, 404, 409 and 422 (they already name the cause)", async () => {
    const expected: Record<number, string> = {
      400: "A megadott adatok nem érvényesek.",
      404: "A keresett elem nem található.",
      409: "Az adat időközben megváltozott. Frissítsd a listát.",
      422: "A művelet üzleti feltételei nem teljesülnek.",
    };
    for (const [status, text] of Object.entries(expected)) {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: Number(status),
        json: async () => {
          throw new SyntaxError("not json");
        },
      });
      await expect(apiRequest("/x", "")).rejects.toThrow(text);
    }
  });
});

/*
  A SZERVER GÉPI KÓDJA (kártya c6e8632f): a `{ code, message }` törzs kódja az ApiError-ra kerül, hogy a felület kód alapján kérjen
  megerősítést (PDF_NUMBER_MISMATCH), ne üzenet-szövegre illesztve. MI PIROSIT: ha a kód elvész; ha egy kód nélküli törzs kódot kap;
  ha a nem szöveg kód bekerül.
*/
describe("the server's machine-readable code", () => {
  const failing = (body: unknown) => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => body,
    });
  };

  it("lands on the ApiError next to the message and the status", async () => {
    failing({
      code: "PDF_NUMBER_MISMATCH",
      message: "A PDF más számot visel.",
    });
    const error = await apiRequest("/x", "").catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      message: "A PDF más számot visel.",
      status: 409,
      code: "PDF_NUMBER_MISMATCH",
    });
  });

  it("is absent when the body carries none, or carries something that is not text", async () => {
    for (const body of [
      { message: "Már van PDF-je." },
      { code: 7, message: "x" },
    ]) {
      failing(body);
      const error = await apiRequest("/x", "").catch((cause: unknown) => cause);
      expect((error as ApiError).code).toBeUndefined();
    }
  });
});

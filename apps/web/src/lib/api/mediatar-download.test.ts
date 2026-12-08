import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "./client";
import { downloadFileNameOf, mediatarApi } from "./mediatar";

/** A letöltött fájl neve a Content-Disposition fejlécből (39bb3232): a pontos (RFC 5987) név, az ASCII tartalék, és sosem egy útvonal. */
describe("downloadFileNameOf", () => {
  it("a filename* (UTF-8) a pontos név, az ékezetek megmaradnak", () => {
    expect(
      downloadFileNameOf(
        `attachment; filename="Cs_sz_r.JPG"; filename*=UTF-8''Cs%C3%A1sz%C3%A1r-tisztitott.jpg`,
      ),
    ).toBe("Császár-tisztitott.jpg");
  });

  it("ha nincs filename*, vagy hibás a kódolása, az ASCII név a tartalék; ha az sincs, `kep`", () => {
    expect(downloadFileNameOf('attachment; filename="a_b.jpg"')).toBe(
      "a_b.jpg",
    );
    expect(
      downloadFileNameOf(
        `attachment; filename="tartalek.jpg"; filename*=UTF-8''%E0%A4%A`,
      ),
    ).toBe("tartalek.jpg");
    expect(downloadFileNameOf("attachment")).toBe("kep");
    expect(downloadFileNameOf(null)).toBe("kep");
    expect(downloadFileNameOf('attachment; filename=""')).toBe("kep");
  });

  it("a név nem tartalmaz útvonalat, idézőjelet, vezérlőkaraktert, és nem kezdődik ponttal (akkor sem, ha a szerver hibázna)", () => {
    expect(
      downloadFileNameOf(`attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd`),
    ).toBe("_.._etc_passwd");
    expect(
      downloadFileNameOf(`attachment; filename*=UTF-8''a%22b%5Cc%00d`),
    ).toBe("a_b_c_d");
    expect(
      downloadFileNameOf(`attachment; filename*=UTF-8''..rejtett.jpg`),
    ).toBe("rejtett.jpg");
    expect(downloadFileNameOf(`attachment; filename*=UTF-8''%2F%2F`)).toBe("_");
  });
});

describe("mediatarApi.download: a két másolat két útvonal (39bb3232)", () => {
  const ASSET = "00000000-0000-4000-8000-000000000001";
  afterEach(() => vi.unstubAllGlobals());

  const answer = (
    status: number,
    body: BodyInit | null,
    headers: Record<string, string> = {},
  ) => new Response(body, { status, headers });

  it("a TISZTÍTOTT másolat a /download útvonalat kéri, az ERETI a /download-original-t, mindkettő a hitelesítéssel; a név a fejlécből jön, a bájtok blobként", async () => {
    const fetchMock = vi.fn(async () =>
      answer(200, "bytes", {
        "content-disposition": `attachment; filename="a.jpg"; filename*=UTF-8''%C3%A1.jpg`,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const cleaned = await mediatarApi.download("tok", ASSET, "CLEANED");
    const original = await mediatarApi.download("tok", ASSET, "ORIGINAL");
    const urls = fetchMock.mock.calls.map((c) => String((c as unknown[])[0]));
    expect(urls[0]).toMatch(new RegExp(`/mediatar/assets/${ASSET}/download$`));
    expect(urls[1]).toMatch(
      new RegExp(`/mediatar/assets/${ASSET}/download-original$`),
    );
    for (const call of fetchMock.mock.calls) {
      const init = (call as unknown[])[1] as {
        headers: Record<string, string>;
        credentials: string;
      };
      expect(init.credentials).toBe("same-origin");
      expect(JSON.stringify(init.headers)).toContain("tok");
    }
    expect([cleaned.fileName, original.fileName]).toEqual(["á.jpg", "á.jpg"]);
    expect(await cleaned.blob.text()).toBe("bytes");
  });

  it("egy elutasítás ApiError a szerver mondatával (422), a 403 a jog mondata; nincs blob", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer(
          422,
          JSON.stringify({
            message: "A kép nem tisztítható.",
            code: "cannot_clean_unsupported_type",
          }),
          { "content-type": "application/json" },
        ),
      ),
    );
    await expect(
      mediatarApi.download("tok", ASSET, "CLEANED"),
    ).rejects.toMatchObject({ status: 422, message: "A kép nem tisztítható." });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(403, "{}")),
    );
    await expect(
      mediatarApi.download("tok", ASSET, "ORIGINAL"),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("a napló kérése a szűk útvonalat és a lapozást viszi", async () => {
    const fetchMock = vi.fn(async () =>
      answer(200, JSON.stringify({ items: [], page: 2, size: 50, total: 0 }), {
        "content-type": "application/json",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await mediatarApi.downloadLog(
      "tok",
      new URLSearchParams({ page: "2", size: "50" }),
    );
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(
      /\/mediatar\/downloads\?page=2&size=50$/,
    );
  });
});

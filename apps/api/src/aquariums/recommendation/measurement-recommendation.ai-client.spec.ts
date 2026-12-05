import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  AI_CHAT_BASE_URL_ENV,
  AI_CHAT_TOKEN_ENV,
} from "../../integrations/ai-chat/ai-chat.config.js";
import {
  AI_RECOMMENDATION_PATH_ENV,
  HttpMeasurementRecommendationAiClient,
  RecommendationAiFailure,
} from "./measurement-recommendation.ai-client.js";
import type { MeasurementRecommendationAiRequest } from "./measurement-recommendation.contract.js";

/**
 * A NEM MEGERŐSÍTETT JELÖLT JELZÉSE A KIMENŐ TÖRZSBEN (t5-5, acropora-ai-agent
 * #35). Az AI szerver ebből a mezőből tudja, melyik jelöltről fogalmazzon
 * óvatosan; ha a kliens valaha mezőnként másolná a jelöltet, a jelzés csendben
 * elveszne, és a modell újra magabiztosan írna. MI PIROSÍTJA: a jelzés hiányzik
 * a kimenő JSON-ból, vagy a megerősített jelölt is kap ilyet.
 */
const kulcsok = [
  AI_CHAT_BASE_URL_ENV,
  AI_CHAT_TOKEN_ENV,
  AI_RECOMMENDATION_PATH_ENV,
] as const;
const eredeti = Object.fromEntries(kulcsok.map((k) => [k, process.env[k]]));
const eredetiFetch = globalThis.fetch;

afterEach(() => {
  for (const k of kulcsok)
    if (eredeti[k] === undefined) delete process.env[k];
    else process.env[k] = eredeti[k];
  globalThis.fetch = eredetiFetch;
});

describe("az AI ajánló kliense", () => {
  it("RECO-WIRE-UNVERIFIED: a nem megerősített jelölt jelzéssel megy ki, a megerősített anélkül", async () => {
    process.env[AI_CHAT_BASE_URL_ENV] = "http://ai.example.invalid";
    process.env[AI_CHAT_TOKEN_ENV] = "kitalalt-token";
    process.env[AI_RECOMMENDATION_PATH_ENV] = "/v1/measurement-recommendations";
    const torzsek: string[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      torzsek.push(String(init?.body));
      return new Response(JSON.stringify({ text: "Vázlat.", model: "m" }), {
        status: 200,
      });
    }) as typeof fetch;

    const keres: MeasurementRecommendationAiRequest = {
      waterType: null,
      volumeLiters: null,
      deviations: [],
      examples: [],
      candidates: [
        {
          productId: "p-sajat",
          name: "Saját adatos",
          category: "Termékek",
          effects: [{ parameterCode: "KH", direction: "EMEL" }],
          basis: "JEV",
          unverified: true,
        },
        {
          productId: "p-gyartoi",
          name: "Gyártói",
          category: "Termékek",
          effects: [{ parameterCode: "KH", direction: "EMEL" }],
          basis: "JEV",
          evidenceRef: "https://gyarto.example.invalid/kh",
        },
      ],
    };
    await new HttpMeasurementRecommendationAiClient().recommend(keres);

    const kiment = JSON.parse(torzsek[0]!) as {
      candidates: Record<string, unknown>[];
    };
    assert.deepEqual(
      kiment.candidates.map((c) => [c.productId, c.unverified]),
      [
        ["p-sajat", true],
        ["p-gyartoi", undefined],
      ],
    );
  });

  /*
    THE FAILURE CATEGORIES (t-20261205-ajanlas-bukott-keres): every way the AI request can fail names its kind, and the user's message stays
    the one it was. WHAT TURNS IT RED: a failure without a category (the trace would say UNKNOWN), a 5xx counted as a 4xx or the other way,
    a 200 with no text counted as an HTTP error, a changed message.
  */
  describe("a bukott kérés kategóriája", () => {
    const keres: MeasurementRecommendationAiRequest = {
      waterType: null,
      volumeLiters: null,
      deviations: [],
      examples: [],
      candidates: [],
    };
    const beallit = () => {
      process.env[AI_CHAT_BASE_URL_ENV] = "http://ai.example.invalid";
      process.env[AI_CHAT_TOKEN_ENV] = "kitalalt-token";
      process.env[AI_RECOMMENDATION_PATH_ENV] =
        "/v1/measurement-recommendations";
    };
    const hibaja = async (valasz: () => Promise<Response> | never) => {
      globalThis.fetch = (async () => valasz()) as typeof fetch;
      try {
        await new HttpMeasurementRecommendationAiClient().recommend(keres);
      } catch (error) {
        return error as RecommendationAiFailure;
      }
      throw new Error("a hívásnak el kellett volna buknia");
    };

    it("NOT_CONFIGURED: nincs beállítva az ajánló útja", async () => {
      delete process.env[AI_CHAT_BASE_URL_ENV];
      delete process.env[AI_CHAT_TOKEN_ENV];
      delete process.env[AI_RECOMMENDATION_PATH_ENV];
      const hiba = await hibaja(async () => new Response("{}"));
      assert.ok(hiba instanceof RecommendationAiFailure);
      assert.equal(hiba.category, "NOT_CONFIGURED");
      assert.equal(hiba.httpStatus, null);
      assert.equal(
        hiba.message,
        "Az AI ajánló végpontja még nincs kész, ezért most nem kérhető ajánlás.",
      );
    });

    it("TIMEOUT és UNREACHABLE: az időtúllépés és az elérhetetlen szerver külön kategória, az üzenet a régi", async () => {
      beallit();
      const idotullepes = await hibaja(async () => {
        throw Object.assign(new Error("lejárt"), { name: "TimeoutError" });
      });
      assert.equal(idotullepes.category, "TIMEOUT");
      assert.equal(
        idotullepes.message,
        "Az AI nem válaszolt időben. Próbáld újra.",
      );
      const nemElerheto = await hibaja(async () => {
        throw new TypeError("fetch failed");
      });
      assert.equal(nemElerheto.category, "UNREACHABLE");
      assert.equal(nemElerheto.message, "Az AI nem érhető el. Próbáld újra.");
    });

    it("HTTP_5XX, HTTP_4XX és INVALID_RESPONSE: a státusz és a válasz alakja dönt", async () => {
      beallit();
      const ot = await hibaja(async () => new Response("{}", { status: 502 }));
      assert.deepEqual([ot.category, ot.httpStatus], ["HTTP_5XX", 502]);
      const negy = await hibaja(
        async () => new Response("{}", { status: 422 }),
      );
      assert.deepEqual([negy.category, negy.httpStatus], ["HTTP_4XX", 422]);
      const uresValasz = await hibaja(
        async () =>
          new Response(JSON.stringify({ text: "  " }), { status: 200 }),
      );
      assert.deepEqual(
        [uresValasz.category, uresValasz.httpStatus],
        ["INVALID_RESPONSE", 200],
      );
      assert.match(
        uresValasz.message,
        /nem adott használható ajánlást \(HTTP 200\)/,
      );
    });
  });
});

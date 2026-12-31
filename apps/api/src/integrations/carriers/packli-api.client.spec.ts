import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  type CarrierClient,
  CarrierError,
  type CreateParcelInput,
} from "./carrier.types.js";
import { carrierClientFor } from "./carrier-client.factory.js";
import { ReadOnlyCarrierClient } from "./read-only-carrier.client.js";
import {
  PACKLI_LIVE_URL,
  PackliApiClient,
  packliApiConfig,
  packliFieldErrorCode,
} from "./packli-api.client.js";
import { isStubParcelNumber } from "./stub-carrier.client.js";

/*
  MPL THROUGH PACKLI, THE CLIENT (card 0588e52b; acrobot 71069). The shapes are the Packli API v3 documentation's (no account yet), so
  this measures that the client asks what the documentation describes and reads what it answers. MI PIROSÍT: ha a mód alapból nem a
  csonk, vagy egy beállított mód hiányzó beállítással csendben a csonkra esik; ha egy szolgáltatás-azonosító beégetett (nem a
  konfigurációból jön), vagy a pont fajtája nem a megfelelő MPL-szolgáltatást választja; ha a `test` mód az éles hostra megy; ha a
  hivatkozás, az utánvét, a méret, a súly vagy az 50 karakteres megjegyzés nem úgy megy, ahogy a leírás kéri; ha a címke nem PDF-ként
  jön vissza, vagy egy nem-PDF válasz címkének számít; ha a szolgáltató szövege a felületre kerülne; ha a live-read módban létrehozás
  történhet.
*/
const ENV = {
  PACKLI_API_MODE: "live",
  PACKLI_API_TOKEN: "teszt-token-nem-valodi",
  PACKLI_MPL_SERVICE_ID_HOME: "11",
  PACKLI_MPL_SERVICE_ID_POSTAPONT: "12",
  PACKLI_MPL_SERVICE_ID_LOCKER: "13",
  PACKLI_HUF_CURRENCY_ID: "3",
} as const;
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n", "latin1");

type Call = { url: string; init: RequestInit };
function fakeFetch(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const answer = answers.shift();
    if (!answer) throw new Error("unexpected fetch call");
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const silent = { warn: () => {} };
async function carrierError(promise: Promise<unknown>): Promise<CarrierError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CarrierError, String(error));
    return error;
  }
  assert.fail("expected a CarrierError");
}
const client = (fetchImpl: typeof fetch, env: Record<string, string> = ENV) =>
  new PackliApiClient(packliApiConfig("live", env), fetchImpl, silent);
const input = (over: Partial<CreateParcelInput> = {}): CreateParcelInput => ({
  reference: "ACR-2026-0042",
  recipient: {
    name: "Kovács Anna",
    phone: "+36301234567",
    email: "anna@example.test",
  },
  destination: { kind: "point", pointId: "4567", pointKind: "postapont" },
  size: "m",
  weightKg: 1.5,
  ...over,
});
const body = (call: Call) =>
  JSON.parse(String(call.init.body)) as Record<string, unknown>;

describe("the MPL (Packli) mode switch", () => {
  it("is the stub by default: no call, a recognisable STUB- number", async () => {
    const parcel = await carrierClientFor("mpl", {}).createParcel(input());
    assert.ok(isStubParcelNumber(parcel.parcelNumber), parcel.parcelNumber);
    assert.match(parcel.parcelNumber, /^STUB-MPL-/);
  });

  it("a set mode with a missing setting stops with NOT_CONFIGURED, never the stub", async () => {
    for (const missing of [
      "PACKLI_API_TOKEN",
      "PACKLI_MPL_SERVICE_ID_HOME",
      "PACKLI_MPL_SERVICE_ID_POSTAPONT",
      "PACKLI_MPL_SERVICE_ID_LOCKER",
      "PACKLI_HUF_CURRENCY_ID",
    ]) {
      const env: Record<string, string> = { ...ENV };
      delete env[missing];
      const error = await carrierError(
        carrierClientFor("mpl", env, fakeFetch().impl).createParcel(input()),
      );
      assert.equal(error.code, "NOT_CONFIGURED", missing);
    }
  });

  it("a service id must be a positive integer from the configuration (nothing built in)", () => {
    assert.equal(
      packliApiConfig("live", { ...ENV, PACKLI_MPL_SERVICE_ID_HOME: "abc" }),
      null,
    );
    assert.equal(
      packliApiConfig("live", { ...ENV, PACKLI_MPL_SERVICE_ID_LOCKER: "0" }),
      null,
    );
    assert.deepEqual(packliApiConfig("live", ENV)?.services, {
      home: 11,
      postapont: 12,
      locker: 13,
    });
  });

  it("test has no documented host: without PACKLI_API_TEST_URL it is NOT_CONFIGURED, never the live host", () => {
    assert.equal(packliApiConfig("test", ENV), null);
    assert.equal(
      packliApiConfig("test", {
        ...ENV,
        PACKLI_API_TEST_URL: "https://packli-teszt.example.test/api/",
      })?.baseUrl,
      "https://packli-teszt.example.test/api",
    );
    assert.equal(packliApiConfig("live", ENV)?.baseUrl, PACKLI_LIVE_URL);
  });

  it("live-read wraps the client read-only: no parcel is created", async () => {
    const mpl: CarrierClient = carrierClientFor(
      "mpl",
      { ...ENV, PACKLI_API_MODE: "live-read" },
      fakeFetch().impl,
    );
    assert.equal(mpl instanceof ReadOnlyCarrierClient, true);
    assert.equal(
      (await carrierError(mpl.createParcel(input()))).code,
      "READ_ONLY",
    );
  });
});

describe("PackliApiClient.createParcel", () => {
  it("sends the documented body: the Postapont service, the place id, reference, COD, size, weight, the 50-character note", async () => {
    const fake = fakeFetch(
      json({ data: { id: 987, foreign_tracking_id: null } }, 201),
    );
    const parcel = await client(fake.impl).createParcel(
      input({ codHuf: 12990.4, courierNote: "x".repeat(60) }),
    );
    assert.equal(fake.calls[0]!.url, `${PACKLI_LIVE_URL}/v3/parcels`);
    assert.equal(fake.calls[0]!.init.method, "POST");
    assert.equal(
      (fake.calls[0]!.init.headers as Record<string, string>).Authorization,
      "Bearer teszt-token-nem-valodi",
    );
    const sent = body(fake.calls[0]!);
    assert.equal(sent.service_id, 12);
    assert.equal(sent.place_id, 4567);
    assert.equal(sent.custom_id, "ACR-2026-0042");
    assert.equal(sent.cod, 12990);
    assert.equal(sent.cod_currency_id, 3);
    assert.equal(sent.insurance_currency_id, 3);
    assert.equal(sent.size, "m");
    assert.equal(sent.weight, 1.5);
    assert.equal((sent.customer_note as string).length, 50);
    assert.equal(sent.contact_family_name, "Kovács Anna");
    assert.equal("contact_zip" in sent, false);
    // the MPL number comes later: until then the Packli id, marked as such; the id kept for the label and the delete
    assert.deepEqual(parcel, {
      parcelNumber: "PACKLI-987",
      carrierParcelId: "987",
    });
  });

  it("a parcel locker picks the locker service, a home address the home service with the address", async () => {
    const locker = fakeFetch(json({ data: { id: 1 } }, 201));
    await client(locker.impl).createParcel(
      input({
        destination: { kind: "point", pointId: "55", pointKind: "locker" },
      }),
    );
    assert.equal(body(locker.calls[0]!).service_id, 13);
    const home = fakeFetch(
      json({ data: { id: 2, foreign_tracking_id: "JJ123456789HU" } }, 201),
    );
    const parcel = await client(home.impl).createParcel(
      input({
        destination: {
          kind: "home",
          zip: "1111",
          city: "Budapest",
          address: "Fő utca 1.",
        },
      }),
    );
    const sent = body(home.calls[0]!);
    assert.equal(sent.service_id, 11);
    assert.deepEqual(
      [sent.contact_zip, sent.contact_city, sent.contact_address],
      ["1111", "Budapest", "Fő utca 1."],
    );
    assert.equal("place_id" in sent, false);
    assert.equal(sent.cod, 0);
    assert.equal(parcel.parcelNumber, "JJ123456789HU");
  });

  it("refuses before calling: no size, a weight out of 0.1-40 kg, a point id that is not a number", async () => {
    for (const bad of [
      input({ size: undefined }),
      input({ weightKg: undefined }),
      input({ weightKg: 41 }),
      input({ weightKg: 0.05 }),
    ])
      assert.equal(
        (await carrierError(client(fakeFetch().impl).createParcel(bad))).code,
        "INVALID_SIZE",
      );
    assert.equal(
      (
        await carrierError(
          client(fakeFetch().impl).createParcel(
            input({ destination: { kind: "point", pointId: "MPL-12" } }),
          ),
        )
      ).code,
      "INVALID_POINT",
    );
  });

  it("maps the provider's answers to our codes, and keeps its text off the page", async () => {
    const cases: [Response | Error, string][] = [
      [json({ message: "Unauthenticated." }, 401), "NOT_CONFIGURED"],
      [
        json({ message: "x", errors: { place_id: ["invalid"] } }, 422),
        "INVALID_POINT",
      ],
      [
        json({ message: "x", errors: { contact_phone: ["invalid"] } }, 422),
        "INVALID_ADDRESS",
      ],
      [
        json({ message: "x", errors: { weight: ["too big"] } }, 422),
        "INVALID_SIZE",
      ],
      [json({ message: "boom" }, 503), "SERVICE_UNAVAILABLE"],
      [Object.assign(new Error("aborted"), { name: "AbortError" }), "TIMEOUT"],
      [json({ data: {} }, 201), "UNEXPECTED_RESPONSE"],
    ];
    for (const [answer, code] of cases) {
      const error = await carrierError(
        client(fakeFetch(answer).impl).createParcel(input()),
      );
      assert.equal(error.code, code);
      assert.ok(
        !error.userMessage.includes("place_id") &&
          !error.userMessage.includes("boom"),
      );
    }
    assert.equal(packliFieldErrorCode("contact_zip"), "INVALID_ADDRESS");
    assert.equal(packliFieldErrorCode("service_id"), "REJECTED");
  });
});

describe("PackliApiClient label, tracking and cancel", () => {
  const ref = { parcelNumber: "PACKLI-987", carrierParcelId: "987" };

  it("the label is the base64 PDF of /v3/labels for that id; a non-PDF or a 404 is LABEL_FAILED", async () => {
    const ok = fakeFetch(
      json({ filename: "label.pdf", data: PDF.toString("base64") }),
    );
    assert.deepEqual(await client(ok.impl).labelPdf(ref), PDF);
    assert.equal(ok.calls[0]!.url, `${PACKLI_LIVE_URL}/v3/labels?ids[]=987`);
    for (const answer of [
      json({ filename: "x", data: Buffer.from("<html>").toString("base64") }),
      json({ message: "No labels found" }, 404),
    ])
      assert.equal(
        (await carrierError(client(fakeFetch(answer).impl).labelPdf(ref))).code,
        "LABEL_FAILED",
      );
  });

  it("tracking reads the parcel's status; no status is no event", async () => {
    const fake = fakeFetch(
      json({
        data: {
          status: {
            status_code: 300,
            status_description: "Úton",
            status_date: "2026-12-12T10:00:00Z",
          },
        },
      }),
    );
    assert.deepEqual(await client(fake.impl).tracking(ref), [
      {
        status: "300",
        statusText: "Úton",
        at: new Date("2026-12-12T10:00:00Z"),
      },
    ]);
    assert.equal(fake.calls[0]!.url, `${PACKLI_LIVE_URL}/v3/parcels/987`);
    assert.deepEqual(
      await client(fakeFetch(json({ data: { status: null } })).impl).tracking(
        ref,
      ),
      [],
    );
  });

  it("cancel deletes the parcel and wants success true; a parcel without its Packli id is NO_PARCEL", async () => {
    const fake = fakeFetch(json({ success: true }));
    await client(fake.impl).cancelParcel(ref);
    assert.equal(fake.calls[0]!.init.method, "DELETE");
    assert.equal(
      (
        await carrierError(
          client(fakeFetch(json({ success: false })).impl).cancelParcel(ref),
        )
      ).code,
      "REJECTED",
    );
    assert.equal(
      (
        await carrierError(
          client(fakeFetch().impl).cancelParcel({ parcelNumber: "PACKLI-1" }),
        )
      ).code,
      "NO_PARCEL",
    );
  });
});

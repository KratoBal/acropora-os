import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { CarrierError, type CreateParcelInput } from "./carrier.types.js";
import {
  carrierClientFor,
  mplCarrierSource,
} from "./carrier-client.factory.js";
import {
  MPL_API_HOSTS,
  MplApiClient,
  mplApiConfig,
  mplErrorCode,
  mplLastClose,
  MplNothingToCloseError,
} from "./mpl-api.client.js";
import { PackliApiClient } from "./packli-api.client.js";
import { ReadOnlyCarrierClient } from "./read-only-carrier.client.js";
import { StubCarrierClient } from "./stub-carrier.client.js";

/*
  MPL STRAIGHT FROM THE MAGYAR POSTA, THE CLIENT (card 0588e52b; acrobot 71135). The fake answers in the MPL API v2 spec's shape (no
  keys yet), so this measures that the client asks what the spec describes and reads what it answers. MI PIROSÍT:
  - a Packli-kód helyett csendben a Posta jön, vagy fordítva; a mód alapból nem a csonk; a `test` mód az éles hostra megy;
  - a token nem Basic kliens-azonosítóval és form-granttal megy, vagy érvényes token mellett újra kérjük; 401-re nincs új token;
  - egy hívásból hiányzik az ügyfélkód vagy az egyedi kérés-azonosító; átirányítást követ, vagy nincs időkorlátja;
  - a súly nem grammban, a méret nem az MPL-méret, a pont nem a saját típusával és címével megy;
  - utánvét csendben elmegy; a szolgáltató hibaszövege vagy a címzett adata a naplóba kerül;
  - a 200-as válaszban álló hibalista elvész: a visszautasított törlés vagy zárás sikernek látszik, vagy egy részleges zárás eldobja a jegyzéket;
  - a zárás csomagja a 26 karakteres számával jön vissza, tehát egyik rendelésünk csomagjával sem párosul;
  - a címke nem PDF-ként jön, vagy egy nem-PDF címkének számít; a napi zárás feladójegyzéke nem PDF-ként jön.
*/
const ENV = {
  MPL_CARRIER_SOURCE: "posta",
  MPL_API_MODE: "test",
  MPL_API_CLIENT_ID: "cid",
  MPL_API_CLIENT_SECRET: "nem-valodi",
  MPL_ACCOUNTING_CODE: "VEVO1234",
  MPL_AGREEMENT_CODE: "12345678",
  MPL_BASIC_SERVICE: "A_175_UZL",
  MPL_SENDER_NAME: "Acropora Kft.",
  MPL_SENDER_POSTCODE: "1117",
  MPL_SENDER_CITY: "Budapest",
  MPL_SENDER_ADDRESS: "Fehérvári út 1.",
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
const token = (value = "tok1", seconds = 1799) =>
  json({ access_token: value, expires_in: String(seconds) });
const headersOf = (call: Call) => call.init.headers as Record<string, string>;
const bodyOf = (call: Call) => JSON.parse(String(call.init.body)) as unknown;
type Logger = { warn(message: string): void };
const silent: Logger = { warn: () => {} };
async function carrierError(promise: Promise<unknown>): Promise<CarrierError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof CarrierError, String(error));
    return error;
  }
  assert.fail("expected a CarrierError");
}
const config = () => mplApiConfig("test", ENV as unknown as NodeJS.ProcessEnv)!;
const client = (impl: typeof fetch, now = () => 0, logger: Logger = silent) =>
  new MplApiClient(config(), impl, logger, now);

const home: CreateParcelInput = {
  reference: "ACR-1042",
  recipient: {
    name: "Nagy Emese",
    phone: "+36 30 555 0137",
    email: "emese@example.hu",
  },
  destination: {
    kind: "home",
    zip: "1062",
    city: "Budapest",
    address: "Teréz krt. 51.",
  },
  size: "m",
  weightKg: 2.56,
};

describe("the MPL connection switch", () => {
  it("Packli unless MPL_CARRIER_SOURCE is posta; the Posta under its own mode, the stub by default", () => {
    assert.equal(mplCarrierSource({}), "packli");
    assert.equal(mplCarrierSource({ MPL_CARRIER_SOURCE: "Posta" }), "packli");
    assert.equal(mplCarrierSource({ MPL_CARRIER_SOURCE: " posta " }), "posta");
    assert.ok(
      carrierClientFor("mpl", {
        PACKLI_API_MODE: "live",
        PACKLI_API_TOKEN: "t",
      }) instanceof PackliApiClient,
    );
    assert.ok(
      carrierClientFor("mpl", { MPL_CARRIER_SOURCE: "posta" }) instanceof
        StubCarrierClient,
    );
    // the Posta's mode is MPL_API_MODE, not Packli's
    assert.ok(
      carrierClientFor("mpl", {
        MPL_CARRIER_SOURCE: "posta",
        PACKLI_API_MODE: "live",
      }) instanceof StubCarrierClient,
    );
    assert.ok(
      carrierClientFor("mpl", ENV as unknown as NodeJS.ProcessEnv) instanceof
        MplApiClient,
    );
    assert.ok(
      carrierClientFor("mpl", {
        ...ENV,
        MPL_API_MODE: "live-read",
      } as unknown as NodeJS.ProcessEnv) instanceof ReadOnlyCarrierClient,
    );
  });

  it("the hosts are fixed by the mode, and nothing is configured without every value", () => {
    assert.equal(config().host, "https://sandbox.api.posta.hu");
    assert.equal(
      mplApiConfig("live", ENV as unknown as NodeJS.ProcessEnv)?.host,
      MPL_API_HOSTS.live,
    );
    assert.equal(MPL_API_HOSTS.live, "https://core.api.posta.hu");
    for (const key of Object.keys(ENV).filter(
      (k) => !["MPL_CARRIER_SOURCE", "MPL_API_MODE"].includes(k),
    ))
      assert.equal(
        mplApiConfig("test", {
          ...ENV,
          [key]: " ",
        } as unknown as NodeJS.ProcessEnv),
        null,
        key,
      );
    assert.equal(
      mplApiConfig("test", {
        ...ENV,
        MPL_AGREEMENT_CODE: "1234567",
      } as unknown as NodeJS.ProcessEnv),
      null,
    );
    assert.equal(
      mplApiConfig("test", {
        ...ENV,
        MPL_BASIC_SERVICE: "UZLETI",
      } as unknown as NodeJS.ProcessEnv),
      null,
    );
    assert.equal(
      mplApiConfig("test", {
        ...ENV,
        MPL_SENDER_POSTCODE: "111",
      } as unknown as NodeJS.ProcessEnv),
      null,
    );
  });

  it("without the setting it stops with NOT_CONFIGURED before any call", async () => {
    const { impl, calls } = fakeFetch();
    const error = await carrierError(
      new MplApiClient(null, impl, silent).createParcel(home),
    );
    assert.equal(error.code, "NOT_CONFIGURED");
    assert.equal(calls.length, 0);
  });
});

describe("MplApiClient", () => {
  it("creates the parcel as the spec asks: token, customer code, a fresh request id, grams, the MPL size, home delivery", async () => {
    const { impl, calls } = fakeFetch(
      token(),
      json([
        {
          trackingNumber: "PB1234567890",
          label: PDF.toString("base64"),
          errors: [],
        },
      ]),
    );
    const ref = await client(impl).createParcel(home);
    assert.deepEqual(ref, {
      parcelNumber: "PB1234567890",
      carrierParcelId: "PB1234567890",
    });
    const [tokenCall, create] = calls as [Call, Call];
    assert.equal(tokenCall.url, "https://sandbox.api.posta.hu/oauth2/token");
    assert.equal(
      headersOf(tokenCall).Authorization,
      `Basic ${Buffer.from("cid:nem-valodi").toString("base64")}`,
    );
    assert.equal(tokenCall.init.body, "grant_type=client_credentials");
    assert.equal(
      create.url,
      "https://sandbox.api.posta.hu/v2/mplapi/shipments",
    );
    assert.equal(headersOf(create).Authorization, "Bearer tok1");
    assert.equal(headersOf(create)["X-Accounting-Code"], "VEVO1234");
    assert.match(
      headersOf(create)["X-Request-Id"]!,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    for (const call of calls) {
      assert.equal(call.init.redirect, "error");
      assert.ok(call.init.signal instanceof AbortSignal);
    }
    assert.deepEqual(bodyOf(create), [
      {
        developer: "Acropora OS",
        sender: {
          agreement: "12345678",
          contact: { name: "Acropora Kft." },
          address: {
            postCode: "1117",
            city: "Budapest",
            address: "Fehérvári út 1.",
          },
        },
        webshopId: "ACR-1042",
        orderId: "ACR-1042",
        labelType: "A5",
        labelFormat: "PDF",
        recipient: {
          contact: {
            name: "Nagy Emese",
            email: "emese@example.hu",
            phone: "+36 30 555 0137",
          },
          address: {
            postCode: "1062",
            city: "Budapest",
            address: "Teréz krt. 51.",
          },
        },
        item: [
          {
            customData1: "ACR-1042",
            weight: { value: 2560, unit: "g" },
            size: "M",
            services: { basic: "A_175_UZL", deliveryMode: "HA" },
          },
        ],
      },
    ]);
  });

  it("a point goes with its own Posta type and address; a locker without a type is CS; a Postapont without one is refused", async () => {
    const point = (destination: CreateParcelInput["destination"]) => ({
      ...home,
      destination,
    });
    const pointAddress = {
      zip: "1062",
      city: "Budapest",
      address: "Teréz krt. 51.",
    };
    const sent = fakeFetch(
      token(),
      json([{ trackingNumber: "PB1", errors: [] }]),
    );
    await client(sent.impl).createParcel(
      point({
        kind: "point",
        pointId: "PP-77",
        pointKind: "postapont",
        postaPointType: "PP",
        pointAddress,
      }),
    );
    const item = (
      bodyOf(sent.calls[1]!) as {
        item: { services: { deliveryMode: string } }[];
        recipient: { address: unknown };
      }[]
    )[0]!;
    assert.equal(item.item[0]!.services.deliveryMode, "PP");
    assert.deepEqual(item.recipient.address, {
      postCode: "1062",
      city: "Budapest",
      address: "Teréz krt. 51.",
      parcelPickupSite: "PP-77",
    });
    const locker = fakeFetch(
      token(),
      json([{ trackingNumber: "PB2", errors: [] }]),
    );
    await client(locker.impl).createParcel(
      point({
        kind: "point",
        pointId: "CS-9",
        pointKind: "locker",
        pointAddress,
      }),
    );
    assert.equal(
      (
        bodyOf(locker.calls[1]!) as {
          item: { services: { deliveryMode: string } }[];
        }[]
      )[0]!.item[0]!.services.deliveryMode,
      "CS",
    );
    const none = fakeFetch();
    assert.equal(
      (
        await carrierError(
          client(none.impl).createParcel(
            point({
              kind: "point",
              pointId: "X",
              pointKind: "postapont",
              pointAddress,
            }),
          ),
        )
      ).code,
      "INVALID_POINT",
    );
    assert.equal(
      (
        await carrierError(
          client(none.impl).createParcel(
            point({ kind: "point", pointId: "X", postaPointType: "PM" }),
          ),
        )
      ).code,
      "INVALID_POINT",
    );
    assert.equal(none.calls.length, 0);
  });

  it("refuses cash on delivery, a missing or out-of-range weight and an XL size before any call", async () => {
    const { impl, calls } = fakeFetch();
    for (const [input, code] of [
      [{ ...home, codHuf: 12990 }, "REJECTED"],
      [{ ...home, weightKg: undefined }, "INVALID_SIZE"],
      [{ ...home, weightKg: 0.05 }, "INVALID_SIZE"],
      [{ ...home, weightKg: 40.5 }, "INVALID_SIZE"],
      [{ ...home, size: "xl" }, "INVALID_SIZE"],
    ] as const)
      assert.equal(
        (
          await carrierError(
            client(impl).createParcel(input as CreateParcelInput),
          )
        ).code,
        code,
      );
    assert.equal(calls.length, 0);
  });

  it("the Posta's refusal is our code, and the log takes only its code and parameter, never its text or the recipient", async () => {
    const logged: string[] = [];
    const { impl } = fakeFetch(
      token(),
      json([
        {
          errors: [
            {
              code: "E123",
              parameter: "recipient.address.postCode",
              text: "Hibás irányítószám: Nagy Emese 1062",
            },
          ],
        },
      ]),
    );
    const error = await carrierError(
      client(impl, () => 0, {
        warn: (m: string) => {
          logged.push(m);
        },
      }).createParcel(home),
    );
    assert.equal(error.code, "INVALID_ADDRESS");
    assert.equal(logged.length, 1);
    assert.ok(logged[0]!.includes("E123:recipient.address.postCode"));
    for (const text of [...logged, error.detail ?? "", error.userMessage]) {
      assert.ok(!text.includes("Nagy Emese"));
      // the Posta's own sentence (our user message says "Hibás vagy hiányos" itself, so its unique part is what is looked for)
      assert.ok(!text.includes("Hibás irányítószám"));
    }
    assert.equal(mplErrorCode("item.weight"), "INVALID_SIZE");
    assert.equal(
      mplErrorCode("recipient.address.parcelPickupSite"),
      "INVALID_POINT",
    );
    assert.equal(mplErrorCode("whatever"), "REJECTED");
  });

  it("keeps the token until shortly before its expires_in, and asks a new one once on a 401", async () => {
    let now = 0;
    const created = () => json([{ trackingNumber: "PB1", errors: [] }]);
    const { impl, calls } = fakeFetch(
      token("tok1", 1799),
      created(),
      created(),
      token("tok2", 1799),
      new Response("", { status: 401 }),
      token("tok3", 1799),
      created(),
    );
    const mpl = client(impl, () => now);
    await mpl.createParcel(home);
    now = (1799 - 61) * 1000;
    await mpl.createParcel(home);
    now = (1799 - 59) * 1000;
    await mpl.createParcel(home);
    const tokens = calls.filter((c) => c.url.endsWith("/oauth2/token"));
    assert.equal(tokens.length, 3);
    // every API call has its own request id
    const ids = calls
      .filter((c) => !c.url.endsWith("/oauth2/token"))
      .map((c) => headersOf(c)["X-Request-Id"]);
    assert.equal(ids.length, 4);
    assert.equal(new Set(ids).size, 4);
    assert.equal(headersOf(calls.at(-1)!).Authorization, "Bearer tok3");
  });

  it("an unexpected answer is UNEXPECTED_RESPONSE; a 5xx is SERVICE_UNAVAILABLE; a timeout is TIMEOUT", async () => {
    assert.equal(
      (
        await carrierError(
          client(fakeFetch(token(), json({ ok: true })).impl).createParcel(
            home,
          ),
        )
      ).code,
      "UNEXPECTED_RESPONSE",
    );
    assert.equal(
      (
        await carrierError(
          client(fakeFetch(token(), json([{ errors: [] }])).impl).createParcel(
            home,
          ),
        )
      ).code,
      "UNEXPECTED_RESPONSE",
    );
    assert.equal(
      (
        await carrierError(
          client(
            fakeFetch(token(), new Response("", { status: 503 })).impl,
          ).createParcel(home),
        )
      ).code,
      "SERVICE_UNAVAILABLE",
    );
    const timeout = Object.assign(new Error("timed out"), {
      name: "TimeoutError",
    });
    assert.equal(
      (
        await carrierError(
          client(fakeFetch(token(), timeout).impl).createParcel(home),
        )
      ).code,
      "TIMEOUT",
    );
  });

  it("the label is a PDF, directly or in base64; anything else is LABEL_FAILED", async () => {
    const direct = fakeFetch(
      token(),
      new Response(PDF, {
        status: 200,
        headers: { "Content-Type": "application/pdf" },
      }),
    );
    assert.deepEqual(
      await client(direct.impl).labelPdf({ parcelNumber: "PB1" }),
      PDF,
    );
    assert.match(
      direct.calls[1]!.url,
      /\/v2\/mplapi\/shipments\/label\?trackingNumbers=PB1&labelType=A5&labelFormat=PDF$/,
    );
    const wrapped = fakeFetch(
      token(),
      json([{ label: PDF.toString("base64") }]),
    );
    assert.deepEqual(
      await client(wrapped.impl).labelPdf({ parcelNumber: "PB1" }),
      PDF,
    );
    const notPdf = fakeFetch(
      token(),
      json([{ label: Buffer.from("hello").toString("base64") }]),
    );
    assert.equal(
      (
        await carrierError(
          client(notPdf.impl).labelPdf({ parcelNumber: "PB1" }),
        )
      ).code,
      "LABEL_FAILED",
    );
  });

  it("tracking reads the events (c9) from the tracking API; no time is claimed", async () => {
    const { impl, calls } = fakeFetch(
      token(),
      json({
        trackAndTrace: [
          { c1: "PB1", c9: "Feldolgozás alatt" },
          { c9: "Kézbesítve" },
        ],
      }),
    );
    assert.deepEqual(await client(impl).tracking({ parcelNumber: "PB1" }), [
      {
        status: "Feldolgozás alatt",
        statusText: "Feldolgozás alatt",
        at: null,
      },
      { status: "Kézbesítve", statusText: "Kézbesítve", at: null },
    ]);
    assert.equal(
      calls[1]!.url,
      "https://sandbox.api.posta.hu/v2/nyomkovetes/registered",
    );
    assert.deepEqual(bodyOf(calls[1]!), {
      ids: "PB1",
      state: "all",
      language: "hu",
    });
  });

  it("cancel deletes the shipment; a 404 is NO_PARCEL", async () => {
    const ok = fakeFetch(token(), new Response("", { status: 200 }));
    await client(ok.impl).cancelParcel({ parcelNumber: "PB 1" });
    assert.equal(
      ok.calls[1]!.url,
      "https://sandbox.api.posta.hu/v2/mplapi/shipments/PB%201",
    );
    assert.equal(ok.calls[1]!.init.method, "DELETE");
    const gone = fakeFetch(token(), new Response("", { status: 404 }));
    assert.equal(
      (
        await carrierError(
          client(gone.impl).cancelParcel({ parcelNumber: "PB1" }),
        )
      ).code,
      "NO_PARCEL",
    );
  });

  it("the day's close returns the handover lists as PDF and the parcels with their indicative price", async () => {
    const { impl, calls } = fakeFetch(
      token(),
      json([
        {
          manifest: PDF.toString("base64"),
          trackingNrPrices: [
            { trackingNumber: "PB1", price: 1250 },
            { trackingNumber: "PB2", price: "x" },
            { trackingNumber: "PNRB2500000890011138000000", price: 1890 },
          ],
        },
      ]),
    );
    assert.deepEqual(await client(impl).closeDay(), {
      manifests: [PDF],
      parcels: [
        { trackingNumber: "PB1", price: 1250 },
        { trackingNumber: "PB2", price: null },
        // the number the create gave us, not the package's
        { trackingNumber: "PNRB250000089", price: 1890 },
      ],
      refused: 0,
    });
    assert.equal(
      calls[1]!.url,
      "https://sandbox.api.posta.hu/v2/mplapi/shipments/close",
    );
    assert.deepEqual(bodyOf(calls[1]!), {
      checkList: true,
      checkListWithPrice: true,
      singleFile: true,
    });
    const notPdf = fakeFetch(
      token(),
      json([{ manifest: Buffer.from("x").toString("base64") }]),
    );
    assert.equal(
      (await carrierError(client(notPdf.impl).closeDay())).code,
      "UNEXPECTED_RESPONSE",
    );
  });

  it("an error list inside a 200 is a refusal, for the cancel and for the close; a close in part keeps its handover list", async () => {
    const refusal = {
      errors: [{ code: "E9", parameter: "trackingNumber", text: "Nagy Emese" }],
    };
    for (const [answer, work] of [
      [refusal, (c: MplApiClient) => c.cancelParcel({ parcelNumber: "PB1" })],
      [[refusal], (c: MplApiClient) => c.closeDay()],
    ] as const) {
      const warned: string[] = [];
      const error = await carrierError(
        work(
          client(fakeFetch(token(), json(answer)).impl, () => 0, {
            warn: (message) => void warned.push(message),
          }),
        ),
      );
      assert.equal(error.code, "REJECTED");
      assert.match(error.detail ?? "", /E9:trackingNumber/);
      // the Posta's text may name the recipient
      assert.doesNotMatch(`${error.detail}${warned.join()}`, /Emese/);
    }
    // the nearest miss: an empty list is the plain success
    await client(fakeFetch(token(), json({ errors: [] })).impl).cancelParcel({
      parcelNumber: "PB1",
    });
    assert.deepEqual(
      await client(
        fakeFetch(
          token(),
          json([
            {
              manifest: PDF.toString("base64"),
              trackingNrPrices: [{ trackingNumber: "PB1", price: 1250 }],
            },
            refusal,
          ]),
        ).impl,
      ).closeDay(),
      {
        manifests: [PDF],
        parcels: [{ trackingNumber: "PB1", price: 1250 }],
        refused: 1,
      },
    );
  });

  it("no open parcel is told apart from any other refusal, with the Posta's last close (the sandbox's answer, 2026-12-28)", async () => {
    const refusal = (code: string) =>
      json([
        {
          errors: [
            {
              code,
              parameter: "2026. 12. 28. 18:31:50;4;a13d94ba-00c0",
              text: "Lezárandó küldemény nem található.",
            },
          ],
        },
      ]);
    const nothing = await carrierError(
      client(fakeFetch(token(), refusal("205")).impl).closeDay(),
    );
    assert.ok(nothing instanceof MplNothingToCloseError);
    assert.equal(nothing.code, "REJECTED");
    assert.deepEqual(nothing.lastClose, {
      day: "2026. 12. 28.",
      time: "18:31",
      parcels: 4,
    });
    const other = await carrierError(
      client(fakeFetch(token(), refusal("206")).impl).closeDay(),
    );
    assert.equal(other instanceof MplNothingToCloseError, false);
    // another shape is no guess
    for (const parameter of [undefined, "", "18:31:50;4", "trackingNumber"])
      assert.equal(mplLastClose(parameter), null);
  });

  it("the read-only connection never creates, cancels or closes", async () => {
    const readOnly = carrierClientFor("mpl", {
      ...ENV,
      MPL_API_MODE: "live-read",
    } as unknown as NodeJS.ProcessEnv);
    assert.equal(
      (await carrierError(readOnly.createParcel(home))).code,
      "READ_ONLY",
    );
    assert.equal("closeDay" in readOnly, false);
  });
});

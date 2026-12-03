import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";

import { applePassAuthToken } from "./apple-pass-auth.js";
import type { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import { AppleWebServiceController } from "./apple-web-service.controller.js";
import {
  APPLE_DEVICES_PER_PASS,
  AppleWebService,
} from "./apple-web-service.js";
import type { LoyaltyWalletConfig } from "./loyalty-wallet.config.js";
import type { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

/**
 * THE APPLE WEB SERVICE, REGISTRATION HALF. MI PIROSÍT: ha egy hamis vagy másik sorszámú token regisztrál vagy töröl, ha a token-ellenőrzés
 * az adatbázis olvasása UTÁN jön (kiderülne, mely sorszám létezik), ha a kapcsoló nélkül, másik Pass Type ID-ra vagy archivált vevőre
 * mégis tárolódik, ha egy ismételt regisztráció másodiknak számol vagy a régi push tokent hagyja, ha a törlés más eszközét is viszi,
 * ha a válaszkód nem a hivatkozás szerinti (201 új, 200 meglévő), vagy ha az eszköz naplója korlátlanul bekerül a naplónkba.
 */
const SECRET = "k".repeat(40);
const PASS_TYPE = "pass.hu.acropora.test";
const DEVICE = "a".repeat(32);
const TOKEN = "f".repeat(64);

function config(over: Partial<LoyaltyWalletConfig> = {}): LoyaltyWalletConfig {
  return {
    enabled: true,
    webUrl: "https://os.example.test",
    linkSecret: SECRET,
    linkTtlDays: 180,
    apple: {
      passTypeId: PASS_TYPE,
      teamId: "TEAM123456",
      signerCertPem: "x",
      signerKeyPem: "x",
      keyPassphrase: undefined,
      wwdrPem: "x",
      digest: "sha256",
    },
    google: null,
    problems: [],
    ...over,
  };
}

/** The in-memory twin of the repository: the same contract (created or not, token refreshed, the oldest past `keep` evicted). */
class FakeStore {
  rows = new Map<
    string,
    { customerId: string; device: string; push: string }
  >();
  reads = 0;
  customers = new Map<string, string>([
    ["VEVO-0001", "cus-1"],
    ["VEVO-0002", "cus-2"],
  ]);
  async customerBySerial(serial: string) {
    this.reads += 1;
    const id = this.customers.get(serial);
    return id ? { id, customerNumber: serial, displayName: serial } : null;
  }
  keeps: number[] = [];
  async register(
    customerId: string,
    device: string,
    push: string,
    keep: number,
  ) {
    this.keeps.push(keep);
    const key = `${device}|${customerId}`;
    const had = this.rows.has(key);
    this.rows.set(key, { customerId, device, push });
    if (had) return { created: false, evicted: 0 };
    // a Map keeps insertion order: the first rows of this customer are the oldest
    const mine = [...this.rows].filter(
      ([, row]) => row.customerId === customerId,
    );
    const surplus = mine.slice(0, Math.max(0, mine.length - keep));
    for (const [k] of surplus) this.rows.delete(k);
    return { created: true, evicted: surplus.length };
  }
  async unregister(customerId: string, device: string) {
    return this.rows.delete(`${device}|${customerId}`);
  }
}

let store: FakeStore;
const web = (c: LoyaltyWalletConfig = config()) =>
  new AppleWebService(
    store as unknown as AppleRegistrationsRepository,
    {} as unknown as LoyaltyWalletLinks,
    c,
  );
const auth = (serial: string) =>
  `ApplePass ${applePassAuthToken(SECRET, serial)}`;
const call = (over: Record<string, unknown> = {}) => ({
  deviceLibraryIdentifier: DEVICE,
  passTypeId: PASS_TYPE,
  serial: "VEVO-0001",
  authorization: auth("VEVO-0001"),
  pushToken: TOKEN,
  ...over,
});

beforeEach(() => {
  store = new FakeStore();
});

describe("AppleWebService.register", () => {
  it("stores a new device (created), and answers `exists` for the same device again with the new push token", async () => {
    assert.equal(await web().register(call()), "created");
    assert.equal(
      await web().register(call({ pushToken: "e".repeat(64) })),
      "exists",
    );
    assert.equal(store.rows.size, 1, "the same device is one registration");
    assert.equal([...store.rows.values()][0]!.push, "e".repeat(64));
  });

  it("asks the store to keep ten devices per pass: the eleventh registration is created and the OLDEST goes (barracuda, 2026-12-03, point 7)", async () => {
    assert.equal(APPLE_DEVICES_PER_PASS, 10);
    const device = (i: number) =>
      `dev${String(i).padStart(2, "0")}${"x".repeat(26)}`;
    for (let i = 0; i < 11; i += 1)
      assert.equal(
        await web().register(call({ deviceLibraryIdentifier: device(i) })),
        "created",
      );
    assert.deepEqual(new Set(store.keeps), new Set([APPLE_DEVICES_PER_PASS]));
    const left = [...store.rows.values()].map((row) => row.device);
    assert.equal(left.length, 10);
    assert.ok(!left.includes(device(0)), "the oldest went");
    assert.ok(left.includes(device(10)), "the newest stays");
  });

  it("keeps two devices of one pass apart", async () => {
    await web().register(call());
    await web().register(call({ deviceLibraryIdentifier: "b".repeat(32) }));
    assert.equal(store.rows.size, 2);
  });

  it("refuses a wrong, missing or ANOTHER SERIAL's token with unauthorized, and stores nothing", async () => {
    for (const authorization of [
      "ApplePass nope",
      undefined,
      auth("VEVO-0002"),
    ])
      assert.equal(
        await web().register(call({ authorization })),
        "unauthorized",
      );
    assert.equal(store.rows.size, 0);
  });

  it("checks the token BEFORE it reads the database (an unauthorised caller learns nothing about serials)", async () => {
    await web().register(call({ authorization: "ApplePass nope" }));
    await web().register(
      call({ serial: "NINCS", authorization: "ApplePass nope" }),
    );
    assert.equal(store.reads, 0);
  });

  it("is not-found with the switch off, with no Apple setup, with another Pass Type ID, or for an unknown customer", async () => {
    assert.equal(
      await web(config({ enabled: false })).register(call()),
      "not-found",
    );
    assert.equal(
      await web(config({ apple: null })).register(call()),
      "not-found",
    );
    assert.equal(
      await web(config({ linkSecret: "short" })).register(call()),
      "not-found",
    );
    assert.equal(
      await web().register(call({ passTypeId: "pass.other" })),
      "not-found",
    );
    assert.equal(
      await web().register(
        call({ serial: "NINCS", authorization: auth("NINCS") }),
      ),
      "not-found",
    );
    assert.equal(store.rows.size, 0);
  });

  it("refuses a malformed device identifier or push token with bad-request, and stores nothing", async () => {
    for (const over of [
      { pushToken: undefined },
      { pushToken: 12345 },
      { pushToken: "short" },
      { pushToken: "../../x".repeat(4) },
      { pushToken: `${TOKEN}\n` },
      { deviceLibraryIdentifier: "x" },
      { deviceLibraryIdentifier: "a/b".repeat(10) },
    ])
      assert.equal(
        await web().register(call(over)),
        "bad-request",
        JSON.stringify(over),
      );
    assert.equal(store.rows.size, 0);
  });
});

describe("AppleWebService.unregister", () => {
  it("removes only that device, and a device that is not registered is `not-registered`", async () => {
    await web().register(call());
    await web().register(call({ deviceLibraryIdentifier: "b".repeat(32) }));
    assert.equal(await web().unregister(call()), "removed");
    assert.equal(store.rows.size, 1);
    assert.equal([...store.rows.values()][0]!.device, "b".repeat(32));
    assert.equal(await web().unregister(call()), "not-registered");
  });

  it("with a wrong token removes nothing", async () => {
    await web().register(call());
    assert.equal(
      await web().unregister(call({ authorization: auth("VEVO-0002") })),
      "unauthorized",
    );
    assert.equal(store.rows.size, 1, "the registration is still there");
  });
});

describe("AppleWebService.log", () => {
  it("writes at most 20 entries, each bounded and without control characters, and ignores a body of another shape", () => {
    const service = web();
    const lines: string[] = [];
    (service as unknown as { logger: { warn: (m: string) => void } }).logger = {
      warn: (message: string) => lines.push(message),
    };
    const long = "x".repeat(2000);
    assert.equal(
      service.log({
        logs: Array.from({ length: 50 }, () => `a\nb\u0007${long}`),
      }),
      20,
    );
    assert.equal(lines.length, 20);
    for (const line of lines) {
      assert.ok(line.length < 600, "bounded");
      assert.ok(!/[\u0000-\u001f]/.test(line), "no control characters");
    }
    assert.equal(service.log(null), 0);
    assert.equal(service.log({ logs: "text" }), 0);
    assert.equal(service.log({ logs: [1, null, {}] }), 0);
  });
});

describe("AppleWebServiceController", () => {
  const request = { headers: {}, ip: "10.0.0.1" } as never;
  const controller = () => new AppleWebServiceController(web());
  const response = () => {
    const seen: number[] = [];
    return { seen, status: (code: number) => void seen.push(code) };
  };

  it("answers 201 for a new device and 200 for a known one (the reference's two success codes)", async () => {
    const first = response();
    await controller().register(
      DEVICE,
      PASS_TYPE,
      "VEVO-0001",
      auth("VEVO-0001"),
      { pushToken: TOKEN },
      request,
      first,
    );
    assert.deepEqual(first.seen, [201]);
    const second = response();
    await controller().register(
      DEVICE,
      PASS_TYPE,
      "VEVO-0001",
      auth("VEVO-0001"),
      { pushToken: TOKEN },
      request,
      second,
    );
    assert.deepEqual(second.seen, [200]);
  });

  it("maps the refusals to 401, 404 and 400", async () => {
    const run = (over: {
      authorization?: string;
      passTypeId?: string;
      body?: unknown;
    }) =>
      controller().register(
        DEVICE,
        over.passTypeId ?? PASS_TYPE,
        "VEVO-0001",
        over.authorization ?? auth("VEVO-0001"),
        (over.body ?? { pushToken: TOKEN }) as { pushToken?: unknown },
        request,
        response(),
      );
    await assert.rejects(
      run({ authorization: "ApplePass x" }),
      UnauthorizedException,
    );
    await assert.rejects(run({ passTypeId: "pass.other" }), NotFoundException);
    await assert.rejects(run({ body: {} }), BadRequestException);
    assert.equal(store.rows.size, 0);
  });

  it("answers an unregister of a device that was never registered without an error (the reference names 200 and 401 only)", async () => {
    await controller().unregister(
      DEVICE,
      PASS_TYPE,
      "VEVO-0001",
      auth("VEVO-0001"),
      request,
    );
    await assert.rejects(
      controller().unregister(
        DEVICE,
        PASS_TYPE,
        "VEVO-0001",
        "ApplePass x",
        request,
      ),
      UnauthorizedException,
    );
  });
});

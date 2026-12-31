import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import PizZip from "pizzip";

import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";

import {
  LoyaltyCardImagesService,
  type LoyaltyCardImageStore,
} from "../loyalty-card-texts/loyalty-card-images.service.js";
import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";
import {
  createTestPki,
  opensslAvailable,
  type TestPki,
} from "../testing/wallet-test-pki.js";
import { applePassAuthToken } from "./apple-pass-auth.js";
import type { AppleRegistrationsRepository } from "./apple-registrations.repository.js";
import { AppleWebServiceController } from "./apple-web-service.controller.js";
import { AppleWebService } from "./apple-web-service.js";
import type { LoyaltyWalletConfig } from "./loyalty-wallet.config.js";
import type {
  LoyaltyWalletRepository,
  WalletLinkCustomerRow,
} from "./loyalty-wallet.repository.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";

/**
 * THE APPLE WEB SERVICE, THE UPDATE HALF (card ec749b25). MI PIROSÍT: ha a lista nem változik egy átírt szövegre, egy VISSZAVONT szövegre
 * (a sor eltűnik, az időbélyeg nem mozdul: ezért tartalom-lenyomat a címke), egy felkerült vagy levett képre vagy egy átnevezett vevőre; ha
 * a lista változatlan tartalomra mást ad, vagy a régi címkére nem 204-et; ha a frissített pass NEM ugyanaz, mint az első letöltés (a
 * pass.json eltér), nincs benne a webServiceURL és a változatlan token; ha token nélkül kiadódik a pass; ha a lista más eszköz vagy
 * archivált vevő pass-át is hozza; vagy ha az eszköznapló korlátja nem szűkebb a többinél.
 */
const SECRET = "k".repeat(40);
const PASS_TYPE = "pass.hu.example.torzskartya";
const DEVICE = "a".repeat(32);
const NOW = new Date("2026-12-03T12:00:00Z");

const people = new Map<string, WalletLinkCustomerRow>([
  [
    "VEVO-0001",
    {
      id: "cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Első Vevő",
      walletLinkVersion: 0,
    },
  ],
  [
    "VEVO-0002",
    {
      id: "cus-2",
      customerNumber: "VEVO-0002",
      displayName: "Második Vevő",
      walletLinkVersion: 0,
    },
  ],
]);
const repository = {
  customer: async (id: string) =>
    [...people.values()].find((row) => row.id === id) ?? null,
} as unknown as LoyaltyWalletRepository;

function config(pki: TestPki | null): LoyaltyWalletConfig {
  return {
    enabled: true,
    webUrl: "https://os.example.test",
    linkSecret: SECRET,
    linkTtlDays: 180,
    apple: {
      passTypeId: PASS_TYPE,
      teamId: "ABCDE12345",
      signerCertPem: pki?.signerCertPem ?? "x",
      signerKeyPem: pki?.signerKeyPem ?? "x",
      keyPassphrase: undefined,
      wwdrPem: pki?.caPem ?? "x",
      digest: "sha256",
    },
    google: null,
    problems: [],
  };
}

/** The wording the staff overrode: a mutable table the texts service reads, so a test can write and REMOVE a text. */
const overrides = new Map<string, string>();
const texts = new LoyaltyCardTextsService({
  all: async () => [...overrides].map(([key, hu]) => ({ key, hu })),
  set: async () => undefined,
  remove: async () => undefined,
});
/** The Apple strip's stored picture, or none. */
let stripSha: string | null = null;
/** What the list endpoint read of the pictures: the digests (`all`) and the bytes (`get`), per call. */
const imageReads = { all: 0, get: 0 };
const imageStore: LoyaltyCardImageStore = {
  all: async () => {
    imageReads.all += 1;
    return stripSha
      ? [{ slot: "apple-strip", sha256: stripSha, updatedAt: NOW }]
      : [];
  },
  get: async (slot) => {
    imageReads.get += 1;
    return slot === "apple-strip" && stripSha
      ? {
          slot,
          sha256: stripSha,
          updatedAt: NOW,
          contentType: "image/png",
          width: 1,
          height: 1,
          content: new Uint8Array([1]),
        }
      : null;
  },
  put: async () => undefined,
  remove: async () => undefined,
};
// the real service reads sizes from the bytes; for the tag only the digest matters, and the serve test below uses a real picture
const images = new LoyaltyCardImagesService(imageStore);

const links = (pki: TestPki | null = null) =>
  new LoyaltyWalletLinks(repository, config(pki), texts, images);

/** A device's registrations, in memory: the same contract as the repository's. */
const held = new Map<string, string[]>();
const store = {
  customerBySerial: async (serial: string) => people.get(serial) ?? null,
  customersOfDevice: async (device: string) =>
    (held.get(device) ?? []).map((serial) => people.get(serial)!),
  register: async () => true,
  unregister: async () => true,
} as unknown as AppleRegistrationsRepository;
const web = (pki: TestPki | null = null) =>
  new AppleWebService(store, links(pki), config(pki));

const list = (
  service: AppleWebService,
  since?: string,
  over: { passTypeId?: string; device?: string } = {},
) =>
  service.updatedPasses({
    deviceLibraryIdentifier: over.device ?? DEVICE,
    passTypeId: over.passTypeId ?? PASS_TYPE,
    since,
  });

function reset() {
  overrides.clear();
  stripSha = null;
  held.clear();
  held.set(DEVICE, ["VEVO-0001", "VEVO-0002"]);
  people.get("VEVO-0001")!.displayName = "Első Vevő";
}

describe("AppleWebService.updatedPasses", () => {
  it("an unknown device reads nothing of the pictures, and a known one reads the strip's digest, never its bytes (barracuda, 2026-12-03, point 3)", async () => {
    reset();
    stripSha = "ab".repeat(32);
    imageReads.all = 0;
    imageReads.get = 0;
    // the call carries no token and the device id is the caller's own: a made-up one is 204 before any read
    assert.equal(
      await list(web(), undefined, { device: "c".repeat(32) }),
      "none",
    );
    assert.deepEqual(imageReads, { all: 0, get: 0 });
    const known = await list(web());
    assert.ok(typeof known === "object");
    assert.deepEqual(imageReads, { all: 1, get: 0 });
  });

  it("lists the device's passes with a tag, and answers `none` (204) to its own tag", async () => {
    reset();
    const first = await list(web());
    assert.ok(typeof first === "object");
    assert.deepEqual(first.serialNumbers, ["VEVO-0001", "VEVO-0002"]);
    assert.equal(await list(web(), first.lastUpdated), "none");
    assert.notEqual(await list(web(), "regi-cimke"), "none");
  });

  it("is `none` for a device with no passes, and lists only ITS passes", async () => {
    reset();
    const other = "b".repeat(32);
    assert.equal(await list(web(), undefined, { device: other }), "none");
    held.set(other, ["VEVO-0002"]);
    const result = await list(web(), undefined, { device: other });
    assert.ok(typeof result === "object");
    assert.deepEqual(result.serialNumbers, ["VEVO-0002"]);
  });

  it("the tag moves with a text change AND with its REMOVAL (a timestamp cannot see the removal)", async () => {
    reset();
    const plain = await list(web());
    overrides.set("loyaltyCard.pass.backText", "Új hátoldali szöveg");
    const changed = await list(
      web(),
      (plain as { lastUpdated: string }).lastUpdated,
    );
    assert.ok(typeof changed === "object", "a changed text must be listed");
    overrides.delete("loyaltyCard.pass.backText");
    // the override is gone again: the row has disappeared, and the tag must differ from the overridden state's
    const removed = await list(web(), changed.lastUpdated);
    assert.ok(typeof removed === "object", "the REMOVAL must be listed too");
    assert.equal(
      removed.lastUpdated,
      (plain as { lastUpdated: string }).lastUpdated,
      "back to the default text, the tag is the default's again",
    );
  });

  it("the tag moves when the strip image is added, replaced or removed, and when a customer is renamed", async () => {
    reset();
    const tags: string[] = [];
    const take = async () => {
      const result = await list(web());
      assert.ok(typeof result === "object");
      tags.push(result.lastUpdated);
    };
    await take();
    stripSha = "11".repeat(32);
    await take();
    stripSha = "22".repeat(32);
    await take();
    stripSha = null;
    await take();
    people.get("VEVO-0001")!.displayName = "Átnevezett Vevő";
    await take();
    assert.equal(
      new Set(tags.slice(0, 3)).size,
      3,
      "no strip, strip, other strip",
    );
    assert.equal(tags[3], tags[0], "the strip removed: the first tag again");
    assert.notEqual(tags[4], tags[0], "a renamed customer");
  });

  it("the same content gives the same tag on every call (no timestamp inside)", async () => {
    reset();
    const a = await list(web());
    const b = await list(web());
    assert.deepEqual(a, b);
  });

  it("is not-found for another Pass Type ID or the switch off, and bad-request for a malformed device", async () => {
    reset();
    assert.equal(
      await list(web(), undefined, { passTypeId: "pass.x" }),
      "not-found",
    );
    const off = new AppleWebService(store, links(), {
      ...config(null),
      enabled: false,
    });
    assert.equal(await list(off), "not-found");
    assert.equal(
      await list(web(), undefined, { device: "../x" }),
      "bad-request",
    );
  });
});

describe("the controller's list and pass endpoints", () => {
  const request = { headers: {}, ip: "10.0.0.7" } as never;
  const response = () => {
    const seen: number[] = [];
    return { seen, status: (code: number) => void seen.push(code) };
  };
  const controller = () => new AppleWebServiceController(web());

  it("answers 200 with the serials and the tag, then 204 for that tag", async () => {
    reset();
    const first = response();
    const body = await controller().updated(
      DEVICE,
      PASS_TYPE,
      undefined,
      request,
      first,
    );
    assert.deepEqual(first.seen, []);
    assert.ok(body && body.serialNumbers.length === 2 && body.lastUpdated);
    const second = response();
    const none = await controller().updated(
      DEVICE,
      PASS_TYPE,
      body.lastUpdated,
      request,
      second,
    );
    assert.deepEqual(second.seen, [204]);
    assert.equal(none, undefined);
  });

  it("maps not-found and bad-request, and refuses a pass without its token", async () => {
    reset();
    await assert.rejects(
      controller().updated(DEVICE, "pass.x", undefined, request, response()),
      NotFoundException,
    );
    await assert.rejects(
      controller().updated("../x", PASS_TYPE, undefined, request, response()),
      BadRequestException,
    );
    await assert.rejects(
      controller().pass(PASS_TYPE, "VEVO-0001", "ApplePass x", request),
      UnauthorizedException,
    );
    await assert.rejects(
      controller().pass(PASS_TYPE, "VEVO-0001", undefined, request),
      UnauthorizedException,
    );
  });

  it("the device log has its own, narrower limit", (t) => {
    // the limiter counts in wall-clock minutes (IpRateLimiter, fixed window): the clock stands still, so the count
    // cannot start again between two calls
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    assert.ok(
      AppleWebServiceController.logs !== AppleWebServiceController.calls,
    );
    const limiter = AppleWebServiceController.logs;
    assert.equal(limiter.hit("203.0.113.9"), true);
    for (let i = 0; i < 4; i += 1) limiter.hit("203.0.113.9");
    assert.equal(
      limiter.hit("203.0.113.9"),
      false,
      "the sixth call in a minute",
    );
  });

  it("a registration has its own, narrower limit, checked before the service is asked (barracuda, 2026-12-03, point 7)", async (t) => {
    // the limiter counts in wall-clock minutes (IpRateLimiter, fixed window): the clock stands still, so the count
    // cannot start again between two calls
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const limiter = AppleWebServiceController.registrations;
    assert.ok(limiter !== AppleWebServiceController.calls);
    const caller = "203.0.113.77";
    for (let i = 0; i < 10; i += 1) assert.equal(limiter.hit(caller), true);
    assert.equal(
      limiter.hit(caller),
      false,
      "the eleventh registration in a minute",
    );
    let asked = 0;
    const refusing = new AppleWebServiceController({
      register: async () => {
        asked += 1;
        return "created";
      },
    } as unknown as AppleWebService);
    await assert.rejects(
      refusing.register(
        DEVICE,
        PASS_TYPE,
        "VEVO-0001",
        undefined,
        { pushToken: "f".repeat(64) },
        { headers: { "x-forwarded-for": caller } } as never,
        { status: () => undefined },
      ),
      (error: unknown) =>
        (error as { getStatus?: () => number }).getStatus?.() === 429,
    );
    assert.equal(asked, 0);
  });
});

describe(
  "AppleWebService.updatedPass",
  {
    skip:
      opensslAvailable() || process.env.CI
        ? false
        : "az openssl nincs telepítve",
  },
  () => {
    let pki: TestPki;
    before(() => {
      pki = createTestPki();
    });
    after(() => pki.cleanup());

    const passJsonOf = (bytes: Buffer) =>
      JSON.parse(new PizZip(bytes).file("pass.json")!.asText()) as Record<
        string,
        unknown
      >;
    const auth = (serial: string) =>
      `ApplePass ${applePassAuthToken(SECRET, serial)}`;

    it("serves, for the right token, the SAME pass.json as the first download, with the update address and the unchanged token", async () => {
      reset();
      overrides.set("loyaltyCard.pass.backText", "Új hátoldali szöveg");
      const wallet = links(pki);
      const service = new AppleWebService(store, wallet, config(pki));
      const updated = await service.updatedPass({
        passTypeId: PASS_TYPE,
        serial: "VEVO-0001",
        authorization: auth("VEVO-0001"),
      });
      assert.ok(Buffer.isBuffer(updated));
      const download = await wallet.applePass(
        tokenOfLink(await wallet.forCustomer("cus-1", NOW)),
        NOW,
      );
      assert.deepEqual(passJsonOf(updated), passJsonOf(download!.bytes));
      const pass = passJsonOf(updated);
      assert.equal(
        pass.webServiceURL,
        "https://os.example.test/api/public/loyalty-wallet/apple-ws",
      );
      assert.equal(
        pass.authenticationToken,
        applePassAuthToken(SECRET, "VEVO-0001"),
      );
      assert.ok(String(pass.authenticationToken).length >= 16);
      assert.match(JSON.stringify(pass), /Új hátoldali szöveg/);
    });

    it("refuses another serial's token, and a serial that does not exist", async () => {
      reset();
      const service = web(pki);
      assert.equal(
        await service.updatedPass({
          passTypeId: PASS_TYPE,
          serial: "VEVO-0001",
          authorization: auth("VEVO-0002"),
        }),
        "unauthorized",
      );
      assert.equal(
        await service.updatedPass({
          passTypeId: PASS_TYPE,
          serial: "NINCS",
          authorization: auth("NINCS"),
        }),
        "not-found",
      );
      assert.equal(
        await service.updatedPass({
          passTypeId: "pass.x",
          serial: "VEVO-0001",
          authorization: auth("VEVO-0001"),
        }),
        "not-found",
      );
    });
  },
);

function tokenOfLink(value: { apple: string | null } | null): string {
  return value!.apple!.split("/").pop()!;
}

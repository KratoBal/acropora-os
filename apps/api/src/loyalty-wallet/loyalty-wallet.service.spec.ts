import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { after, before, describe, it } from "node:test";
import PizZip from "pizzip";
import sharp from "sharp";

import { NotFoundException } from "@nestjs/common";
import { LOYALTY_CARD_TEXT_DEFAULTS } from "@acropora/types";

import {
  LoyaltyCardImagesService,
  prepareLoyaltyCardImage,
  type LoyaltyCardImageStore,
} from "../loyalty-card-texts/loyalty-card-images.service.js";
import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";

import { LoyaltyWalletController } from "./loyalty-wallet.controller.js";
import type { LoyaltyWalletConfig } from "./loyalty-wallet.config.js";
import type {
  LoyaltyWalletRepository,
  WalletLinkCustomerRow,
} from "./loyalty-wallet.repository.js";
import { LoyaltyWalletLinks } from "./loyalty-wallet.service.js";
import { signWalletLink } from "./wallet-link.js";
import {
  createTestPki,
  opensslAvailable,
  type TestPki,
} from "../testing/wallet-test-pki.js";

/**
 * A WALLET SZOLGÁLTATÁSA ÉS VÉGPONTJA. MI PIROSÍT: ha kapcsoló nélkül is készül link (alapból KI kell lennie), ha egy archivált vagy
 * ismeretlen vevő kap linket, ha az Apple link a Google végponton is megnyílik (platform-kötés), ha a lejárt vagy hamis link adatot ad, ha
 * a hiba válaszából kiderül az ok (minden eset ugyanaz a 404), vagy ha a hiányos platform linkje mégis kiadódik.
 */
const NOW = new Date("2026-12-02T20:00:00Z");
const SECRET = "k".repeat(40);
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const customers = new Map<string, WalletLinkCustomerRow>([
  [
    "cus-1",
    {
      id: "cus-1",
      customerNumber: "VEVO-0001",
      displayName: "Teszt Vevő",
      walletLinkVersion: 0,
    },
  ],
  [
    "cus-latin",
    {
      id: "cus-latin",
      customerNumber: "VEVŐ-2",
      displayName: "Nem latin",
      walletLinkVersion: 0,
    },
  ],
]);
const repository = {
  customer: async (id: string) => customers.get(id) ?? null,
  /** a hamis tár: ugyanaz a lépés, mint az igazi (egy vevő, a verzió egyet nő), a napló nélkül */
  bumpLinkVersion: async (id: string) => {
    const customer = customers.get(id);
    if (!customer) return null;
    customer.walletLinkVersion += 1;
    return customer.walletLinkVersion;
  },
} as unknown as LoyaltyWalletRepository;

function configWith(
  over: Partial<LoyaltyWalletConfig> = {},
  apple: LoyaltyWalletConfig["apple"] = null,
): LoyaltyWalletConfig {
  return {
    enabled: true,
    webUrl: "https://os.example.test",
    linkSecret: SECRET,
    linkTtlDays: 180,
    apple,
    google: {
      issuerId: "3388000000012345678",
      serviceAccountEmail: "sa@p.iam.gserviceaccount.com",
      privateKeyPem: privateKey,
      classSuffix: "acropora_torzskartya",
    },
    problems: [],
    ...over,
  };
}
const service = (config: LoyaltyWalletConfig) =>
  new LoyaltyWalletLinks(repository, config);
const tokenOf = (link: string) => link.split("/").pop()!;

describe("LoyaltyWalletLinks.forCustomer", () => {
  it("is OFF by default: no links without the switch, even with a full setup", async () => {
    assert.equal(
      await service(configWith({ enabled: false })).forCustomer("cus-1", NOW),
      null,
    );
  });

  it("gives two https links under the public address (Google only when Apple is not set up), and none for an unknown customer", async () => {
    const google = await service(configWith()).forCustomer("cus-1", NOW);
    assert.equal(google?.apple, null);
    assert.match(
      google!.google!,
      /^https:\/\/os\.example\.test\/api\/public\/loyalty-wallet\/google\/[\w.-]+$/,
    );
    assert.equal(await service(configWith()).forCustomer("nincs", NOW), null);
  });

  it("without the web address or a long enough secret nothing is issued", async () => {
    assert.equal(
      await service(configWith({ webUrl: "" })).forCustomer("cus-1", NOW),
      null,
    );
    assert.equal(
      await service(configWith({ linkSecret: "short" })).forCustomer(
        "cus-1",
        NOW,
      ),
      null,
    );
  });

  it("no platform set up: null", async () => {
    assert.equal(
      await service(configWith({ google: null })).forCustomer("cus-1", NOW),
      null,
    );
  });
});

describe("LoyaltyWalletLinks.appleReady (the card mail's re-send asks it)", () => {
  const apple: LoyaltyWalletConfig["apple"] = {
    passTypeId: "pass.hu.example.torzskartya",
    teamId: "ABCDE12345",
    signerCertPem: "x",
    signerKeyPem: "x",
    keyPassphrase: undefined,
    wwdrPem: "x",
    digest: "sha256",
  };
  it("is true only with the switch on, the base set and Apple fully configured", () => {
    assert.equal(service(configWith({}, apple)).appleReady(), true);
    assert.equal(
      service(configWith({ enabled: false }, apple)).appleReady(),
      false,
    );
    assert.equal(
      service(configWith({ webUrl: "" }, apple)).appleReady(),
      false,
    );
    assert.equal(
      service(configWith({ linkSecret: "short" }, apple)).appleReady(),
      false,
    );
    // Google alone is not Apple: no Apple button, so no re-send that points to one
    assert.equal(service(configWith()).appleReady(), false);
  });
});

describe("the Google endpoint", () => {
  const wallet = service(configWith());
  const controller = new LoyaltyWalletController(wallet);
  const request = {
    headers: {},
    socket: { remoteAddress: "10.9.9.9" },
  } as unknown as Parameters<LoyaltyWalletController["google"]>[1];

  it("redirects a valid link to the Google save URL", async () => {
    const links = await wallet.forCustomer("cus-1", new Date());
    const redirect = await controller.google(tokenOf(links!.google!), request);
    assert.equal(redirect.statusCode, 302);
    assert.ok(redirect.url.startsWith("https://pay.google.com/gp/v/save/"));
  });

  it("answers the SAME 404 for a forged, an expired, an Apple-platform and an unknown-customer link", async () => {
    const valid = tokenOf(
      (await wallet.forCustomer("cus-1", new Date()))!.google!,
    );
    const old = tokenOf(
      (await wallet.forCustomer(
        "cus-1",
        new Date(Date.now() - 400 * 86_400_000),
      ))!.google!,
    );
    // the signature's FIRST character: the last one holds two bits that are not read, so a new ending can be the same signature
    const forged = valid.replace(
      /\.(.)/,
      (_, first) => `.${first === "A" ? "B" : "A"}`,
    );
    for (const token of [forged, old, "x.y", ""]) {
      await assert.rejects(
        () => controller.google(token, request),
        NotFoundException,
        token,
      );
    }
    // an Apple-platform token never opens the Google route
    const appleOnly = new LoyaltyWalletLinks(
      repository,
      configWith(
        { google: null },
        {
          passTypeId: "pass.x",
          teamId: "T",
          signerCertPem: "",
          signerKeyPem: "",
          keyPassphrase: undefined,
          wwdrPem: "",
          digest: "sha256",
        },
      ),
    );
    const appleToken = tokenOf(
      (await appleOnly.forCustomer("cus-1", new Date()))!.apple!,
    );
    await assert.rejects(
      () => controller.google(appleToken, request),
      NotFoundException,
    );
    const gone = tokenOf(
      (await wallet.forCustomer("cus-1", new Date()))!.google!,
    );
    customers.delete("cus-1");
    try {
      await assert.rejects(
        () => controller.google(gone, request),
        NotFoundException,
      );
    } finally {
      customers.set("cus-1", {
        id: "cus-1",
        customerNumber: "VEVO-0001",
        displayName: "Teszt Vevő",
        walletLinkVersion: 0,
      });
    }
  });

  it("the logo is served only when the switch is on and Google is set up", async () => {
    assert.ok((await wallet.logo())!.length > 100);
    assert.equal(await service(configWith({ enabled: false })).logo(), null);
    assert.equal(await service(configWith({ google: null })).logo(), null);
  });
});

describe(
  "the Apple endpoint",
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

    const appleConfig = () =>
      configWith(
        { google: null },
        {
          passTypeId: "pass.hu.example.torzskartya",
          teamId: "ABCDE12345",
          signerCertPem: pki.signerCertPem,
          signerKeyPem: pki.signerKeyPem,
          keyPassphrase: undefined,
          wwdrPem: pki.caPem,
          digest: "sha256",
        },
      );
    const request = {
      headers: {},
      socket: { remoteAddress: "10.9.9.8" },
    } as unknown as Parameters<LoyaltyWalletController["apple"]>[1];

    it("a valid link downloads a pass for that customer, with the pkpass type; a non-latin-1 customer number gets no Apple link", async () => {
      const wallet = service(appleConfig());
      const controller = new LoyaltyWalletController(wallet);
      const links = await wallet.forCustomer("cus-1", new Date());
      const file = await controller.apple(tokenOf(links!.apple!), request);
      assert.equal(file.getHeaders().type, "application/vnd.apple.pkpass");
      assert.match(
        String(file.getHeaders().disposition),
        /attachment; filename="acropora-torzskartya\.pkpass"/,
      );
      const zip = new PizZip(file.getStream().read() as Buffer);
      assert.equal(
        JSON.parse(zip.file("pass.json")!.asText()).serialNumber,
        "VEVO-0001",
      );
      assert.equal(await wallet.forCustomer("cus-latin", new Date()), null);
    });

    it("the strip the staff uploaded is IN the pass (strip, @2x, @3x) and listed in the manifest; without an upload the pass has none (found 2026-12-03: appleStrip had no caller)", async () => {
      const png = await sharp({
        create: {
          width: 1200,
          height: 400,
          channels: 3,
          background: "#cc2222",
        },
      })
        .png()
        .toBuffer();
      const prepared = await prepareLoyaltyCardImage("apple-strip", png);
      const withStrip = new LoyaltyCardImagesService({
        all: async () => [
          {
            slot: "apple-strip",
            sha256: prepared.sha256,
            updatedAt: new Date(),
          },
        ],
        get: async (slot: string) =>
          slot === "apple-strip"
            ? {
                slot,
                contentType: prepared.contentType,
                width: prepared.width,
                height: prepared.height,
                sha256: prepared.sha256,
                content: prepared.content,
                updatedAt: new Date(),
              }
            : null,
        put: async () => undefined,
        remove: async () => undefined,
      } as unknown as LoyaltyCardImageStore);
      const none = new LoyaltyCardImagesService({
        all: async () => [],
        get: async () => null,
        put: async () => undefined,
        remove: async () => undefined,
      } as unknown as LoyaltyCardImageStore);
      const files = async (images: LoyaltyCardImagesService) => {
        const wallet = new LoyaltyWalletLinks(
          repository,
          appleConfig(),
          undefined,
          images,
        );
        const link = (await wallet.forCustomer("cus-1", NOW))!.apple!;
        const pass = await wallet.applePass(tokenOf(link), NOW);
        const zip = new PizZip(pass!.bytes);
        return {
          names: Object.keys(zip.files).filter((n) => n.startsWith("strip")),
          manifest: Object.keys(
            JSON.parse(zip.file("manifest.json")!.asText()),
          ),
        };
      };
      const present = await files(withStrip);
      assert.deepEqual(present.names.sort(), [
        "strip.png",
        "strip@2x.png",
        "strip@3x.png",
      ]);
      assert.ok(present.manifest.includes("strip@3x.png"));
      assert.deepEqual((await files(none)).names, []);
    });

    it("a Google-platform token and a forged one are the same 404 on the Apple route", async () => {
      const both = service(configWith({}, appleConfig().apple));
      const controller = new LoyaltyWalletController(both);
      const links = await both.forCustomer("cus-1", new Date());
      await assert.rejects(
        () => controller.apple(tokenOf(links!.google!), request),
        NotFoundException,
      );
      await assert.rejects(
        () => controller.apple("x.y", request),
        NotFoundException,
      );
    });
  },
);

describe("LoyaltyWalletLinks: a kártya szövegei a pass-ban", () => {
  const jwtPayload = (url: string) =>
    JSON.parse(
      Buffer.from(url.split("/").pop()!.split(".")[1]!, "base64url").toString(
        "utf8",
      ),
    ).payload;

  it("a Google mentés-link a tárolt szöveget viszi (a nevet és a szervezetet), a többi az alapérték", async () => {
    const texts = new LoyaltyCardTextsService({
      all: async () => [
        { key: "loyaltyCard.pass.name", hu: "NEV-X" },
        { key: "loyaltyCard.pass.organization", hu: "ORG-X" },
      ],
      set: async () => undefined,
      remove: async () => undefined,
    });
    const links = new LoyaltyWalletLinks(repository, configWith(), texts);
    const link = (await links.forCustomer("cus-1", NOW))!.google!;
    const url = (await links.googleUrl(tokenOf(link), NOW))!;
    const klass = jwtPayload(url).loyaltyClasses[0];
    assert.equal(klass.programName, "NEV-X");
    assert.equal(klass.issuerName, "ORG-X");
  });

  it("szövegtár nélkül (vagy üres táblával) a mai szöveg megy", async () => {
    const empty = new LoyaltyCardTextsService({
      all: async () => [],
      set: async () => undefined,
      remove: async () => undefined,
    });
    for (const links of [
      new LoyaltyWalletLinks(repository, configWith()),
      new LoyaltyWalletLinks(repository, configWith(), empty),
    ]) {
      const link = (await links.forCustomer("cus-1", NOW))!.google!;
      const url = (await links.googleUrl(tokenOf(link), NOW))!;
      const klass = jwtPayload(url).loyaltyClasses[0];
      assert.equal(
        klass.programName,
        LOYALTY_CARD_TEXT_DEFAULTS["loyaltyCard.pass.name"],
      );
    }
  });
});

describe("LoyaltyWalletLinks: the card's Wallet images (55864e4c)", () => {
  const imageStore = (rows: Array<[string, Uint8Array, string]>) => {
    const map = new Map(
      rows.map(([slot, content, sha256]) => [slot, { content, sha256 }]),
    );
    const store: LoyaltyCardImageStore = {
      all: async () =>
        [...map].map(([slot, r]) => ({
          slot,
          sha256: r.sha256,
          updatedAt: NOW,
        })),
      get: async (slot) => {
        const r = map.get(slot);
        return r
          ? {
              slot,
              sha256: r.sha256,
              updatedAt: NOW,
              contentType: "image/png",
              width: 1,
              height: 1,
              content: r.content,
            }
          : null;
      },
      put: async () => undefined,
      remove: async () => undefined,
    };
    return new LoyaltyCardImagesService(store);
  };
  const SHA = "ab".repeat(32);
  const claims = (url: string) =>
    JSON.parse(
      Buffer.from(url.split("/").pop()!.split(".")[1]!, "base64url").toString(
        "utf8",
      ),
    ).payload;

  it("with a hero image the Google class carries its public address (the hash in the query), without one it has none", async () => {
    const withImage = new LoyaltyWalletLinks(
      repository,
      configWith(),
      undefined,
      imageStore([["google-hero", new Uint8Array([1, 2, 3]), SHA]]),
    );
    const link = (await withImage.forCustomer("cus-1", NOW))!.google!;
    const klass = claims((await withImage.googleUrl(tokenOf(link), NOW))!)
      .loyaltyClasses[0];
    assert.equal(
      klass.heroImage.sourceUri.uri,
      `https://os.example.test/api/public/loyalty-wallet/hero.png?v=${SHA.slice(0, 16)}`,
    );
    const without = new LoyaltyWalletLinks(
      repository,
      configWith(),
      undefined,
      imageStore([]),
    );
    const url = (await without.googleUrl(
      tokenOf((await without.forCustomer("cus-1", NOW))!.google!),
      NOW,
    ))!;
    assert.equal("heroImage" in claims(url).loyaltyClasses[0], false);
    const noStore = new LoyaltyWalletLinks(repository, configWith());
    const plain = (await noStore.googleUrl(
      tokenOf((await noStore.forCustomer("cus-1", NOW))!.google!),
      NOW,
    ))!;
    assert.equal("heroImage" in claims(plain).loyaltyClasses[0], false);
  });

  it("the hero endpoint's bytes come only with the switch on, Google set up and a stored picture", async () => {
    const png = new Uint8Array([9, 9, 9]);
    const images = imageStore([["google-hero", png, SHA]]);
    assert.deepEqual(
      await new LoyaltyWalletLinks(
        repository,
        configWith(),
        undefined,
        images,
      ).heroImage(),
      png,
    );
    assert.equal(
      await new LoyaltyWalletLinks(
        repository,
        configWith({ enabled: false }),
        undefined,
        images,
      ).heroImage(),
      null,
    );
    assert.equal(
      await new LoyaltyWalletLinks(
        repository,
        configWith({ google: null }),
        undefined,
        images,
      ).heroImage(),
      null,
    );
    assert.equal(
      await new LoyaltyWalletLinks(
        repository,
        configWith(),
        undefined,
        imageStore([]),
      ).heroImage(),
      null,
    );
    assert.equal(
      await new LoyaltyWalletLinks(repository, configWith()).heroImage(),
      null,
    );
  });
});

/**
 * A WALLET-LINKEK VEVŐNKÉNTI VISSZAVONÁSA (B56, task b56-wallet-visszavonas). MI PIROSÍT: ha a visszavonás után a RÉGI link még
 * megnyílik; ha a visszavonás előtt kiadott, a mai alakú (0. verziós, három elemes) link már a visszavonás nélkül sem nyílik; ha a
 * visszavonás után KIADOTT új link sem él; ha egy vevő visszavonása a másik vevő linkjét is lezárja; ha egy kiadott linkben a verzió
 * hamisítva nagyobb (vagy a vevő verziója alatti) értékre változik és mégis átmegy; ha az ismeretlen vevő visszavonása hibátlannak látszik.
 */
describe("LoyaltyWalletLinks: the per customer revocation", () => {
  const wallet = service(configWith());
  const controller = new LoyaltyWalletController(wallet);
  const request = {
    headers: {},
    socket: { remoteAddress: "10.9.9.10" },
  } as unknown as Parameters<LoyaltyWalletController["google"]>[1];
  const opens = async (token: string): Promise<boolean> => {
    try {
      await controller.google(token, request);
      return true;
    } catch (error) {
      if (error instanceof NotFoundException) return false;
      throw error;
    }
  };

  before(() => {
    customers.set("cus-rev", {
      id: "cus-rev",
      customerNumber: "VEVO-0777",
      displayName: "Visszavonandó Vevő",
      walletLinkVersion: 0,
    });
    customers.set("cus-other", {
      id: "cus-other",
      customerNumber: "VEVO-0778",
      displayName: "Másik Vevő",
      walletLinkVersion: 0,
    });
  });

  it("a link issued before the revocation, and a legacy three-element link, open while the version is 0", async () => {
    const issued = tokenOf(
      (await wallet.forCustomer("cus-rev", new Date()))!.google!,
    );
    // a mai alakú, a verzió-mező előtti kiadás: a régi kód is pontosan ezt a tartalmat írta (három elem)
    const legacy = signWalletLink(SECRET, {
      customerId: "cus-rev",
      platform: "google",
      expires: Math.floor(Date.now() / 1000) + 3600,
    });
    assert.equal(
      JSON.parse(Buffer.from(legacy.split(".")[0]!, "base64url").toString())
        .length,
      3,
    );
    assert.equal(await opens(issued), true);
    assert.equal(await opens(legacy), true);
  });

  it("after the revocation the old link and the legacy link are the 404, a link issued afterwards opens, another customer is untouched", async () => {
    const before0 = tokenOf(
      (await wallet.forCustomer("cus-rev", new Date()))!.google!,
    );
    const legacy = signWalletLink(SECRET, {
      customerId: "cus-rev",
      platform: "google",
      expires: Math.floor(Date.now() / 1000) + 3600,
    });
    const otherLink = tokenOf(
      (await wallet.forCustomer("cus-other", new Date()))!.google!,
    );

    assert.equal(await wallet.revokeLinks("cus-rev", "user-1"), 1);

    assert.equal(
      await opens(before0),
      false,
      "the link issued before is still open",
    );
    assert.equal(
      await opens(legacy),
      false,
      "the legacy (version 0) link is still open",
    );
    const after = tokenOf(
      (await wallet.forCustomer("cus-rev", new Date()))!.google!,
    );
    assert.equal(
      await opens(after),
      true,
      "a link issued after the revocation does not open",
    );
    assert.equal(
      await opens(otherLink),
      true,
      "another customer's link was closed",
    );

    // a második visszavonás újra lezárja az előzőt, és a számláló egyesével lép
    assert.equal(await wallet.revokeLinks("cus-rev", "user-1"), 2);
    assert.equal(await opens(after), false);
  });

  it("a link whose version was edited to match is refused (the version is under the signature), and a future version is refused", async () => {
    const token = tokenOf(
      (await wallet.forCustomer("cus-rev", new Date()))!.google!,
    );
    const [body, mac] = token.split(".") as [string, string];
    const parts = JSON.parse(
      Buffer.from(body, "base64url").toString(),
    ) as unknown[];
    // a vevő verziója mostani (2): a link verzióját átírni az aláírás miatt nem lehet
    parts[3] = 99;
    const edited = `${Buffer.from(JSON.stringify(parts)).toString("base64url")}.${mac}`;
    assert.equal(await opens(edited), false);
    // egy jövőbeli verzióval ALÁÍRT link (a vevő verziója alatt van) sem él
    const future = signWalletLink(SECRET, {
      customerId: "cus-rev",
      platform: "google",
      expires: Math.floor(Date.now() / 1000) + 3600,
      version: 50,
    });
    assert.equal(await opens(future), false);
  });

  it("revoking an unknown customer answers null, not a version", async () => {
    assert.equal(await wallet.revokeLinks("nincs-ilyen", "user-1"), null);
  });
});

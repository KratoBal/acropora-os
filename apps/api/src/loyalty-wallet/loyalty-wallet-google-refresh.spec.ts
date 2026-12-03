import "reflect-metadata";

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { BadRequestException } from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";

import { LoyaltyCardChanges } from "../loyalty-card-texts/loyalty-card-changes.js";
import {
  LoyaltyCardImagesService,
  type LoyaltyCardImageStore,
} from "../loyalty-card-texts/loyalty-card-images.service.js";
import { LoyaltyCardTextsService } from "../loyalty-card-texts/loyalty-card-texts.service.js";

import type { WalletFetch } from "./google-class-update.js";
import { LoyaltyWalletAdminController } from "./loyalty-wallet-admin.controller.js";
import type { LoyaltyWalletConfig } from "./loyalty-wallet.config.js";
import type { LoyaltyWalletRepository } from "./loyalty-wallet.repository.js";
import {
  GOOGLE_REFRESH_DELAY_MS,
  LoyaltyWalletLinks,
} from "./loyalty-wallet.service.js";

/*
  THE ISSUED GOOGLE CARDS FOLLOW A TEXT OR IMAGE CHANGE (e295215d; acrobot 65804; murena's branch, the tests that were missing). WHAT TURNS
  RED: the refresh calling the network without the switch, without Google or without the base address; the class it PUTs not carrying the
  stored organization and program name, the hero's public address with its hash, or carrying a heroImage when there is no picture; a run of
  changes making more than one refresh, or one firing before the quiet time; a text or image save not telling (or telling before the store
  wrote, or telling on a refused save); a start not scheduling one refresh (or scheduling one without Google), or doing it at once; the
  hand-started refresh behind a right weaker than settings.manage, or not answering Google's outcome.
*/

const NOW = new Date("2026-12-03T14:00:00Z");
const { privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const repository = {
  customer: async () => null,
} as unknown as LoyaltyWalletRepository;

function configWith(
  over: Partial<LoyaltyWalletConfig> = {},
): LoyaltyWalletConfig {
  return {
    enabled: true,
    webUrl: "https://os.example.test",
    linkSecret: "k".repeat(40),
    linkTtlDays: 180,
    apple: null,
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

interface Call {
  url: string;
  method: string;
  body: string;
}
/** The network: a token, then the PUT's answer (`putStatus`). */
function fakeNetwork(putStatus = 200) {
  const calls: Call[] = [];
  const fetchImpl: WalletFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    if (url.startsWith("https://oauth2.googleapis.com/token"))
      return {
        status: 200,
        text: async () =>
          JSON.stringify({ access_token: "tok-1", expires_in: 3600 }),
      };
    return { status: putStatus, text: async () => "{}" };
  };
  return { calls, fetchImpl };
}

const textStore = (rows: Array<{ key: string; hu: string }> = []) => {
  const log: string[] = [];
  return {
    log,
    store: {
      all: async () => rows,
      set: async (key: string) => void log.push(`set ${key}`),
      remove: async (key: string) => void log.push(`remove ${key}`),
    },
  };
};
const SHA = "cd".repeat(32);
const heroStore = (present: boolean): LoyaltyCardImageStore => ({
  all: async () =>
    present ? [{ slot: "google-hero", sha256: SHA, updatedAt: NOW }] : [],
  get: async (slot) =>
    present && slot === "google-hero"
      ? {
          slot,
          sha256: SHA,
          updatedAt: NOW,
          contentType: "image/png",
          width: 1,
          height: 1,
          content: new Uint8Array([1]),
        }
      : null,
  put: async () => undefined,
  remove: async () => undefined,
});

describe("LoyaltyWalletLinks.refreshGoogleClass", () => {
  it("calls nothing without the switch, without Google or without the base address: skipped", async () => {
    for (const config of [
      configWith({ enabled: false }),
      configWith({ google: null }),
      configWith({ webUrl: "" }),
      configWith({ linkSecret: "short" }),
    ]) {
      const net = fakeNetwork();
      const links = new LoyaltyWalletLinks(
        repository,
        config,
        undefined,
        undefined,
        undefined,
        net.fetchImpl,
      );
      const outcome = await links.refreshGoogleClass(NOW);
      assert.equal(outcome.status, "skipped");
      assert.deepEqual(net.calls, []);
    }
  });

  it("PUTs the class with the stored organization and program name, the logo, and the hero's public address with its hash", async () => {
    const net = fakeNetwork();
    const texts = new LoyaltyCardTextsService(
      textStore([
        { key: "loyaltyCard.pass.organization", hu: "ORG-X" },
        { key: "loyaltyCard.pass.name", hu: "NEV-X" },
      ]).store,
    );
    const images = new LoyaltyCardImagesService(heroStore(true));
    const links = new LoyaltyWalletLinks(
      repository,
      configWith(),
      texts,
      images,
      undefined,
      net.fetchImpl,
    );
    assert.deepEqual(await links.refreshGoogleClass(NOW), {
      status: "updated",
    });
    assert.equal(net.calls.length, 2);
    assert.equal(net.calls[0]!.url, "https://oauth2.googleapis.com/token");
    const put = net.calls[1]!;
    assert.equal(put.method, "PUT");
    assert.equal(
      put.url,
      "https://walletobjects.googleapis.com/walletobjects/v1/loyaltyClass/3388000000012345678.acropora_torzskartya",
    );
    const klass = JSON.parse(put.body);
    assert.equal(klass.id, "3388000000012345678.acropora_torzskartya");
    assert.equal(klass.issuerName, "ORG-X");
    assert.equal(klass.programName, "NEV-X");
    assert.equal(
      klass.programLogo.sourceUri.uri,
      "https://os.example.test/api/public/loyalty-wallet/logo.png",
    );
    assert.equal(
      klass.heroImage.sourceUri.uri,
      `https://os.example.test/api/public/loyalty-wallet/hero.png?v=${SHA.slice(0, 16)}`,
    );
  });

  it("without a picture the class has no heroImage key at all (the full replacement removes it from the issued cards)", async () => {
    const net = fakeNetwork();
    const links = new LoyaltyWalletLinks(
      repository,
      configWith(),
      undefined,
      new LoyaltyCardImagesService(heroStore(false)),
      undefined,
      net.fetchImpl,
    );
    await links.refreshGoogleClass(NOW);
    assert.equal("heroImage" in JSON.parse(net.calls[1]!.body), false);
  });

  it("passes the Google answer on by name: no class yet, refused with the status", async () => {
    for (const [status, expected] of [
      [404, { status: "not_found" }],
      [403, { status: "rejected", http: 403 }],
    ] as const) {
      const net = fakeNetwork(status);
      const links = new LoyaltyWalletLinks(
        repository,
        configWith(),
        undefined,
        undefined,
        undefined,
        net.fetchImpl,
      );
      assert.deepEqual(await links.refreshGoogleClass(NOW), expected);
    }
  });
});

describe("a change makes one refresh, after the quiet time", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("a run of changes is one refresh, GOOGLE_REFRESH_DELAY_MS after the last one, and nothing before it", async () => {
    const net = fakeNetwork();
    const changes = new LoyaltyCardChanges();
    new LoyaltyWalletLinks(
      repository,
      configWith(),
      undefined,
      undefined,
      changes,
      net.fetchImpl,
    );
    changes.emit("texts");
    mock.timers.tick(GOOGLE_REFRESH_DELAY_MS - 1000);
    changes.emit("images");
    mock.timers.tick(GOOGLE_REFRESH_DELAY_MS - 1);
    await settle();
    // a length, not deepEqual on the array: the assertion would narrow `calls` to never[] for the rest of the test
    assert.equal(
      net.calls.length,
      0,
      "not before the quiet time after the LAST change",
    );
    mock.timers.tick(1);
    for (let i = 0; i < 5; i += 1) await settle();
    assert.deepEqual(
      net.calls.map((call) => call.method),
      ["POST", "PUT"],
      "one token and one PUT for the whole run",
    );
  });

  it("without Google a change schedules nothing", async () => {
    const net = fakeNetwork();
    const changes = new LoyaltyCardChanges();
    new LoyaltyWalletLinks(
      repository,
      configWith({ google: null }),
      undefined,
      undefined,
      changes,
      net.fetchImpl,
    );
    changes.emit("texts");
    mock.timers.tick(GOOGLE_REFRESH_DELAY_MS * 2);
    for (let i = 0; i < 3; i += 1) await settle();
    assert.deepEqual(net.calls, []);
  });
});

describe("the text and image saves tell the change, after the store wrote it, and a refused save does not", () => {
  it("a text: set, a value equal to the default (a remove) and null each tell once, after the store", async () => {
    const changes = new LoyaltyCardChanges();
    const { log, store } = textStore();
    changes.onChange((change) => void log.push(`changed ${change}`));
    const texts = new LoyaltyCardTextsService(store, changes);
    await texts.save("loyaltyCard.pass.name", "hu", "Új név", "u1");
    await texts.save("loyaltyCard.pass.name", "hu", null, "u1");
    assert.deepEqual(log, [
      "set loyaltyCard.pass.name",
      "changed texts",
      "remove loyaltyCard.pass.name",
      "changed texts",
    ]);
    log.length = 0;
    await assert.rejects(
      texts.save("loyaltyCard.pass.name", "en", "x", "u1"),
      BadRequestException,
    );
    await assert.rejects(
      texts.save("loyaltyCard.pass.name", "hu", "", "u1"),
      BadRequestException,
    );
    assert.deepEqual(log, [], "a refused save neither writes nor tells");
  });

  it("an image: upload and remove each tell once, after the store; a refused upload tells nothing", async () => {
    const changes = new LoyaltyCardChanges();
    const log: string[] = [];
    changes.onChange((change) => void log.push(`changed ${change}`));
    const store: LoyaltyCardImageStore = {
      all: async () => [],
      get: async () => null,
      put: async (row) => void log.push(`put ${row.slot}`),
      remove: async (slot) => void log.push(`remove ${slot}`),
    };
    const images = new LoyaltyCardImagesService(store, changes);
    const { default: sharp } = await import("sharp");
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: "#3366cc" },
    })
      .png()
      .toBuffer();
    await images.upload("google-hero", new Uint8Array(png), "u1");
    await images.remove("google-hero", "u1");
    assert.deepEqual(log, [
      "put google-hero",
      "changed images",
      "remove google-hero",
      "changed images",
    ]);
    log.length = 0;
    await assert.rejects(
      images.upload("google-hero", new Uint8Array([1, 2, 3]), "u1"),
    );
    assert.deepEqual(log, []);
  });
});

describe("after a restart, and by hand (barracuda, #3188; acrobot 65827)", () => {
  beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
  afterEach(() => mock.timers.reset());
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  it("a start with Google set up schedules ONE refresh after the quiet time; without Google, the switch or the base it schedules nothing", async () => {
    const net = fakeNetwork();
    new LoyaltyWalletLinks(
      repository,
      configWith(),
      undefined,
      undefined,
      undefined,
      net.fetchImpl,
    ).onApplicationBootstrap();
    mock.timers.tick(GOOGLE_REFRESH_DELAY_MS - 1);
    await settle();
    assert.equal(net.calls.length, 0, "not in the boot's way");
    mock.timers.tick(1);
    for (let i = 0; i < 5; i += 1) await settle();
    assert.deepEqual(
      net.calls.map((call) => call.method),
      ["POST", "PUT"],
    );
    for (const config of [
      configWith({ google: null }),
      configWith({ enabled: false }),
      configWith({ webUrl: "" }),
    ]) {
      const quiet = fakeNetwork();
      new LoyaltyWalletLinks(
        repository,
        config,
        undefined,
        undefined,
        undefined,
        quiet.fetchImpl,
      ).onApplicationBootstrap();
      mock.timers.tick(GOOGLE_REFRESH_DELAY_MS * 2);
      for (let i = 0; i < 3; i += 1) await settle();
      assert.equal(quiet.calls.length, 0);
    }
  });

  it("the hand-started refresh answers Google's outcome by name, and needs settings.manage", async () => {
    const net = fakeNetwork(403);
    const links = new LoyaltyWalletLinks(
      repository,
      configWith(),
      undefined,
      undefined,
      undefined,
      net.fetchImpl,
    );
    const controller = new LoyaltyWalletAdminController(links);
    assert.deepEqual(await controller.refreshGoogleClass(), {
      status: "rejected",
      http: 403,
    });
    assert.deepEqual(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        LoyaltyWalletAdminController.prototype.refreshGoogleClass,
      ),
      [PERMISSIONS.SETTINGS_MANAGE],
    );
    const off = new LoyaltyWalletAdminController(
      new LoyaltyWalletLinks(
        repository,
        configWith({ google: null }),
        undefined,
        undefined,
        undefined,
        fakeNetwork().fetchImpl,
      ),
    );
    assert.equal((await off.refreshGoogleClass()).status, "skipped");
  });
});

describe("LoyaltyWalletLinks keeps each refresh's outcome for the health view (task t-20261203-wallet-egeszseg)", () => {
  const keep = () => {
    const rows: Array<Record<string, unknown>> = [];
    return {
      rows,
      repo: {
        record: async (row: Record<string, unknown>) => void rows.push(row),
      } as never,
    };
  };
  const links = (
    net: ReturnType<typeof fakeNetwork>,
    runs: unknown,
    config = configWith(),
  ) =>
    new LoyaltyWalletLinks(
      repository,
      config,
      undefined,
      undefined,
      undefined,
      net.fetchImpl,
      runs as never,
    );

  it("`updated` and `not_found` are kept by name, with no code", async () => {
    const ok = keep();
    assert.equal(
      (await links(fakeNetwork(200), ok.repo).refreshGoogleClass(NOW)).status,
      "updated",
    );
    const missing = keep();
    assert.equal(
      (await links(fakeNetwork(404), missing.repo).refreshGoogleClass(NOW))
        .status,
      "not_found",
    );
    assert.deepEqual(ok.rows, [
      { kind: "GOOGLE_CLASS", outcome: "updated", code: null },
    ]);
    assert.deepEqual(missing.rows, [
      { kind: "GOOGLE_CLASS", outcome: "not_found", code: null },
    ]);
  });

  it("a rejection is kept with its HTTP status as the code, never Google's text", async () => {
    const kept = keep();
    assert.equal(
      (await links(fakeNetwork(403), kept.repo).refreshGoogleClass(NOW)).status,
      "rejected",
    );
    assert.deepEqual(kept.rows, [
      { kind: "GOOGLE_CLASS", outcome: "rejected", code: "HTTP_403" },
    ]);
  });

  it("a failure is kept by name with its fixed reason as the code, and the thrown text is not kept (the token request works, the PUT throws)", async () => {
    const kept = keep();
    const net = fakeNetwork();
    const throwsOnPut: WalletFetch = async (url, init) => {
      if (url.startsWith("https://oauth2.googleapis.com/token"))
        return net.fetchImpl(url, init);
      throw new Error("network down secret-detail");
    };
    const outcome = await links(
      { ...net, fetchImpl: throwsOnPut },
      kept.repo,
    ).refreshGoogleClass(NOW);
    assert.equal(outcome.status, "failed");
    assert.equal(kept.rows[0]!.outcome, "failed");
    assert.equal(typeof kept.rows[0]!.code, "string");
    assert.ok(
      !String(kept.rows[0]!.code).includes("secret-detail"),
      "the thrown text is not kept",
    );
  });

  it("a refresh that is skipped (no switch, no Google) is not a run and is not kept", async () => {
    const kept = keep();
    assert.equal(
      (
        await links(
          fakeNetwork(),
          kept.repo,
          configWith({ google: null }),
        ).refreshGoogleClass(NOW)
      ).status,
      "skipped",
    );
    assert.deepEqual(kept.rows, []);
  });

  it("a recorder that fails does not change the refresh's answer", async () => {
    const broken = {
      record: async () => {
        throw new Error("db down");
      },
    };
    assert.equal(
      (await links(fakeNetwork(200), broken).refreshGoogleClass(NOW)).status,
      "updated",
    );
  });

  it("googleReady and walletEnabled follow the switch, the base and Google", () => {
    assert.equal(links(fakeNetwork(), null).googleReady(), true);
    assert.equal(
      links(fakeNetwork(), null, configWith({ google: null })).googleReady(),
      false,
    );
    assert.equal(
      links(
        fakeNetwork(),
        null,
        configWith({ enabled: false }),
      ).walletEnabled(),
      false,
    );
    assert.equal(links(fakeNetwork(), null).walletEnabled(), true);
  });
});

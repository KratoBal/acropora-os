import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";

import {
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import type { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { AquariumDocumentsController } from "./aquarium-documents.controller.js";
import type { IcpReportService } from "./icp/icp-report.service.js";
import type { AquariumsService } from "./aquariums.service.js";

/**
 * THE AQUARIUM'S DOORS COME BEFORE THE STORE. Every route asks the aquarium module first (read: `detail`, write: `writable`), and
 * when the aquarium is not the caller's, the store is never asked: the 404 is the aquarium's, so a document id from another
 * aquarium cannot even be tried.
 */
const user = { id: "u1" } as AuthenticatedUser;
const file = { originalname: "icp.pdf" } as Express.Multer.File;

interface Behaviour {
  /** what the store's `upload` returns */
  uploaded?: Record<string, unknown>;
  /** what the store's `list` returns */
  listed?: Record<string, unknown>[];
  /** the ICP reader: a summary, or an error */
  icp?: "ok" | "throws";
  /** runs inside each ICP read (a test advances a fake clock there) */
  onRead?: () => void;
}

function setup(visible: boolean, behaviour: Behaviour = {}) {
  const calls: string[] = [];
  const unlinkCleanups: unknown[] = [];
  const timeouts: (number | undefined)[] = [];
  const days: (string | undefined)[] = [];
  const gate = (name: string) => async () => {
    calls.push(name);
    if (!visible) throw new NotFoundException("Az akvárium nem található.");
    return {};
  };
  const aquariums = {
    detail: gate("detail"),
    writable: gate("writable"),
  } as unknown as AquariumsService;
  const store = new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        async (...args: unknown[]) => {
          calls.push(`store.${method}:${JSON.stringify(args[0])}`);
          if (method === "unlink") unlinkCleanups.push(args[2]);
          return method === "bytes"
            ? {
                bytes: Buffer.from("x"),
                contentType: "application/pdf",
                fileName: "a.pdf",
              }
            : method === "list"
              ? (behaviour.listed ?? [])
              : method === "upload"
                ? (behaviour.uploaded ?? {})
                : {};
        },
    },
  ) as unknown as OwnedDocumentsService;
  const icp = {
    readDocument: async (...args: unknown[]) => {
      calls.push(`icp.read:${String(args[0])}:${String(args[1])}`);
      timeouts.push((args[3] as { timeoutMs?: number } | undefined)?.timeoutMs);
      days.push((args[3] as { sampledAt?: string } | undefined)?.sampledAt);
      behaviour.onRead?.();
      if (behaviour.icp === "throws") throw new Error("boom");
      return { status: "READ", reasonCode: null, report: null };
    },
    summaries: async (_aquariumId: string, ids: string[]) => {
      calls.push(`icp.summaries:${ids.join(",")}`);
      return new Map(ids.map((id) => [id, { status: "READ" }]));
    },
    forget: async (tx: unknown, aquariumId: string, documentId: string) => {
      calls.push(
        `icp.forget:${JSON.stringify(tx)}:${aquariumId}:${documentId}`,
      );
    },
  } as unknown as IcpReportService;
  return {
    controller: new AquariumDocumentsController(aquariums, store, icp),
    calls,
    unlinkCleanups,
    timeouts,
    days,
  };
}

const OWNER = JSON.stringify({ ownerType: "AQUARIUM", ownerId: "a1" });

describe("a medence dokumentumainak kapui", () => {
  it("olvasasnal a detail, irasnal a writable kapu jon elobb, es a tar a medence gazdajaval kerdezodik", async () => {
    const { controller, calls } = setup(true);
    await controller.list("a1", user);
    await controller.upload("a1", { role: "ICP_RESULT" }, [file], user);
    await controller.download("a1", "d1", user);
    await controller.setCaption("a1", "d1", { caption: "x" }, user);
    await controller.remove("a1", "d1", user);
    assert.deepEqual(calls, [
      "detail",
      `store.list:${OWNER}`,
      "writable",
      `store.upload:${OWNER}`,
      "detail",
      `store.bytes:${OWNER}`,
      "writable",
      `store.setCaption:${OWNER}`,
      "writable",
      `store.unlink:${OWNER}`,
    ]);
  });

  it("eltavolitani csak belsos hivo tud, a tar meg sem kerdezodik", async () => {
    const { controller, calls } = setup(true);
    for (const link of [{ customerId: "v-1" }, { supplierId: "sz-1" }])
      await assert.rejects(
        controller.remove("a1", "d1", { ...user, ...link }),
        ForbiddenException,
      );
    assert.deepEqual(calls, ["writable", "writable"]);
  });

  it("a nem lathato medencenel egyik utvonal sem kerdezi a tarat", async () => {
    const { controller, calls } = setup(false);
    const routes = [
      () => controller.list("a1", user),
      () => controller.upload("a1", { role: "LOG" }, [file], user),
      () => controller.download("a1", "d1", user),
      () => controller.setCaption("a1", "d1", { caption: null }, user),
      () => controller.remove("a1", "d1", user),
    ];
    for (const route of routes)
      await assert.rejects(route(), NotFoundException);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [],
    );
  });
});

/*
  THE ICP READING IS THE UPLOAD'S SIDE EFFECT, NEVER ITS CONDITION (task os-icp-faunamarin, slice 2). MI PIROSÍT: ha egy ICP_RESULT PDF
  feltöltése nem indít kiolvasást; ha egy másik szerep vagy egy kép indít; ha a kiolvasás hibája a feltöltést dobja (a fájl már
  tárolva van); ha a törlés nem viszi az ICP-értékeket ugyanabban a tranzakcióban; ha az újraolvasás kapuja nem a writable; ha a
  lista minden dokumentumhoz ICP-állapotot ad.
*/
describe("az ICP-kiolvasas bekotese", () => {
  const pdf = { id: "d9", role: "ICP_RESULT", contentType: "application/pdf" };

  it("az ujraolvasasnal megadott mintaveteli nap eljut az olvasoig; a kihagyott nap nem lesz ures szoveg", async () => {
    const { controller, days } = setup(true, {
      listed: [
        { id: "d9", role: "ICP_RESULT", contentType: "application/pdf" },
      ],
    });
    await controller.readAgain("a1", "d9", user, { sampledAt: "2026-11-02" });
    await controller.readAgain("a1", "d9", user, { sampledAt: null });
    await controller.readAgain("a1", "d9", user);
    assert.deepEqual(days, ["2026-11-02", undefined, undefined]);
  });

  it("egy ICP_RESULT PDF feltoltese utan kiolvasast indit, es az allapotot a valaszban adja", async () => {
    const { controller, calls } = setup(true, { uploaded: pdf });
    const created = await controller.upload(
      "a1",
      { role: "ICP_RESULT" },
      [{ ...file, buffer: Buffer.from("x") }],
      user,
    );
    assert.deepEqual(
      calls.filter((c) => c.startsWith("icp.")),
      ["icp.read:a1:d9"],
    );
    assert.deepEqual(created[0]!.icpRead, {
      status: "READ",
      reasonCode: null,
      report: null,
    });
  });

  it("a kerelem kozos hatarideje: a fajlok idokorlatja fogy, es a kimerult hataridovel a kiolvaso el sem indul (<= 0)", async () => {
    mock.timers.enable({ apis: ["Date"], now: 0 });
    try {
      const { controller, timeouts } = setup(true, {
        uploaded: pdf,
        // every read "takes" 15 seconds of the fake clock
        onRead: () => mock.timers.tick(15_000),
      });
      const three = [1, 2, 3].map((n) => ({
        ...file,
        buffer: Buffer.from(String(n)),
      }));
      await controller.upload("a1", { role: "ICP_RESULT" }, three, user);
      assert.deepEqual(timeouts, [10_000, 5_000, -10_000]);
    } finally {
      mock.timers.reset();
    }
  });

  it("masik szerepnel es nem PDF-nel nem olvas", async () => {
    const photo = setup(true, { uploaded: { ...pdf, role: "PHOTO" } });
    await photo.controller.upload("a1", { role: "PHOTO" }, [file], user);
    const image = setup(true, {
      uploaded: { ...pdf, contentType: "image/png" },
    });
    await image.controller.upload("a1", { role: "ICP_RESULT" }, [file], user);
    for (const { calls } of [photo, image])
      assert.deepEqual(
        calls.filter((c) => c.startsWith("icp.")),
        [],
      );
  });

  it("a kiolvasas hibaja nem bukja a feltoltest: a dokumentum a valaszban marad", async () => {
    const { controller } = setup(true, { uploaded: pdf, icp: "throws" });
    const created = await controller.upload(
      "a1",
      { role: "ICP_RESULT" },
      [{ ...file, buffer: Buffer.from("x") }],
      user,
    );
    assert.equal(created[0]!.id, "d9");
    assert.equal(created[0]!.icpRead, null);
  });

  it("a torles az ICP-ertekeket ugyanabban a tranzakcioban viszi: a tar kapott takarito ugyanazt a tranzakciot, medencet es dokumentumot adja tovabb", async () => {
    const { controller, unlinkCleanups, calls } = setup(true);
    await controller.remove("a1", "d1", user);
    assert.equal(unlinkCleanups.length, 1);
    const cleanup = unlinkCleanups[0] as (tx: unknown) => Promise<void>;
    assert.equal(typeof cleanup, "function");
    await cleanup({ tx: "t1" });
    assert.deepEqual(
      calls.filter((c) => c.startsWith("icp.forget")),
      [`icp.forget:{"tx":"t1"}:a1:d1`],
    );
  });

  it("az ujraolvasas a writable kapun at megy, csak ICP_RESULT PDF-re, a tarolt bajtokon", async () => {
    const { controller, calls } = setup(true, { listed: [pdf] });
    await controller.readAgain("a1", "d9", user);
    assert.deepEqual(calls, [
      "writable",
      `store.list:${OWNER}`,
      "store.bytes:" + OWNER,
      "icp.read:a1:d9",
    ]);
    const photo = setup(true, { listed: [{ ...pdf, role: "PHOTO" }] });
    await assert.rejects(
      photo.controller.readAgain("a1", "d9", user),
      NotFoundException,
    );
    const missing = setup(true, { listed: [] });
    await assert.rejects(
      missing.controller.readAgain("a1", "d9", user),
      NotFoundException,
    );
    const image = setup(true, {
      listed: [{ ...pdf, contentType: "image/png" }],
    });
    await assert.rejects(
      image.controller.readAgain("a1", "d9", user),
      BadRequestException,
    );
    // an aquarium the caller cannot write: the store and the reader are never asked
    const hidden = setup(false, { listed: [pdf] });
    await assert.rejects(
      hidden.controller.readAgain("a1", "d9", user),
      NotFoundException,
    );
    assert.deepEqual(
      hidden.calls.filter(
        (c) => c.startsWith("store.") || c.startsWith("icp."),
      ),
      [],
    );
  });

  it("a lista csak az ICP_RESULT dokumentumokhoz ad kiolvasasi allapotot", async () => {
    const { controller, calls } = setup(true, {
      listed: [pdf, { id: "d2", role: "PHOTO", contentType: "image/png" }],
    });
    const { items } = await controller.list("a1", user);
    assert.deepEqual(
      calls.filter((c) => c.startsWith("icp.")),
      ["icp.summaries:d9"],
    );
    assert.deepEqual(
      items.map((i) => ["icpRead" in i]),
      [[true], [false]],
    );
  });
});

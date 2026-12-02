import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { QuotesRepository } from "./quotes.repository.js";
import { QuotesService } from "./quotes.service.js";

/**
 * A VISSZAVONT AJÁNLAT A LISTÁN ÉS A LAPJÁN (Luca 2026-12-02, acrobot 64908): alapból nem látszik a listán, csak a "Visszavonva"
 * állapot-szűrővel (és a lemondás-ok szűrővel, ami rájuk is vonatkozik); a lapja megmondja a helyettesítőit: az ajánlatok, amik a
 * verzióinak másolataként jöttek létre (`createdFromVersionId`), a legújabb elöl; az ajánlaton BELÜLI új verzió nem helyettesítő.
 * Az adatbázison méri, mert a szűrő és a keresés a lekérdezésben él.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "AJ-QCL-IT-";

async function removeLeftovers() {
  await prisma.quoteEvent.deleteMany({
    where: { quote: { quoteNumber: { startsWith: PREFIX } } },
  });
  await prisma.quoteVersion.updateMany({
    where: { quote: { quoteNumber: { startsWith: PREFIX } } },
    data: { createdFromVersionId: null },
  });
  await prisma.quoteVersion.deleteMany({
    where: { quote: { quoteNumber: { startsWith: PREFIX } } },
  });
  await prisma.quote.deleteMany({
    where: { quoteNumber: { startsWith: PREFIX } },
  });
}

const admin = {
  id: "user-qcl-it",
  role: "ADMIN",
  permissions: undefined,
} as unknown as AuthenticatedUser;

describe("a visszavont ajánlat", { skip: gate.mode === "skip" }, () => {
  const repository = new QuotesRepository();
  const service = new QuotesService(repository);
  const ids: Record<string, { quote: string; version: string }> = {};

  const make = async (
    key: string,
    status: "DRAFT" | "SENT" | "CANCELLED" | "REJECTED",
    over: {
      closeReason?: "OTHER" | "PRICE";
      createdFromVersionId?: string;
      createdAt?: Date;
      published?: boolean;
    } = {},
  ) => {
    const quote = await prisma.quote.create({
      data: {
        quoteNumber: `${PREFIX}${key}`,
        title: `QCL teszt ${key}`,
        status,
        ...(over.closeReason ? { closeReason: over.closeReason } : {}),
        ...(over.createdAt ? { createdAt: over.createdAt } : {}),
        versions: {
          create: {
            versionNumber: 1,
            validUntil: new Date("2027-12-31T00:00:00Z"),
            priceDisplay: "NET",
            // a published version: the database allows one DRAFT version per quote, and the cancelled one gets a second version below
            ...(over.published
              ? {
                  status: "PUBLISHED" as const,
                  publishedAt: new Date("2026-11-30T10:00:00Z"),
                  publishRequestedAt: new Date("2026-11-30T10:00:00Z"),
                  pdfStorageKey: `qcl-it-${key}`,
                  pdfSha256: "a".repeat(64),
                  pageCount: 1,
                }
              : {}),
            ...(over.createdFromVersionId
              ? { createdFromVersionId: over.createdFromVersionId }
              : {}),
          },
        },
      },
      select: { id: true, versions: { select: { id: true } } },
    });
    ids[key] = { quote: quote.id, version: quote.versions[0]!.id };
  };

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    await make("OPEN", "SENT");
    await make("CANC", "CANCELLED", { closeReason: "OTHER", published: true });
    await make("REJ", "REJECTED", { closeReason: "PRICE" });
    // two copies of the cancelled quote (the older first), and an unrelated quote
    await make("COPY1", "DRAFT", {
      createdFromVersionId: ids.CANC!.version,
      createdAt: new Date("2026-12-02T16:00:00Z"),
    });
    await make("COPY2", "SENT", {
      createdFromVersionId: ids.CANC!.version,
      createdAt: new Date("2026-12-03T10:00:00Z"),
    });
    // the copy event, as `copyAsNew` writes it: the source's NUMBER is in the payload (COPY2's source is already deleted)
    for (const [key, source] of [
      ["COPY1", `${PREFIX}CANC`],
      ["COPY2", `${PREFIX}GONE`],
    ] as const)
      await prisma.quoteEvent.create({
        data: {
          quoteId: ids[key]!.quote,
          versionId: ids[key]!.version,
          kind: "CREATED",
          payload: {
            quoteNumber: `${PREFIX}${key}`,
            versionNumber: 1,
            outcome: "COPY",
            copiedFromQuoteNumber: source,
          },
        },
      });
    // a second version INSIDE the cancelled quote made from its first (a new version, not a replacement)
    await prisma.quoteVersion.create({
      data: {
        quoteId: ids.CANC!.quote,
        versionNumber: 2,
        validUntil: new Date("2027-12-31T00:00:00Z"),
        priceDisplay: "NET",
        createdFromVersionId: ids.CANC!.version,
      },
    });
  });

  after(async () => {
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "a visszavont-ajánlat teszt ajánlatai bent maradtak",
        darab: await prisma.quote.count({
          where: { quoteNumber: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a visszavont-ajánlat teszt verziói bent maradtak",
        darab: await prisma.quoteVersion.count({
          where: { quote: { quoteNumber: { startsWith: PREFIX } } },
        }),
      },
    ]);
  });

  const numbers = async (filter: Parameters<QuotesRepository["list"]>[2]) =>
    (await repository.list(1, 100, { q: PREFIX, ...filter })).items
      .map((row) => row.quoteNumber)
      .sort();

  it("alapból nincs a listán; az állapot-szűrő Visszavonva értékével igen; a kereső sem hozza vissza", async () => {
    assert.deepEqual(await numbers({}), [
      `${PREFIX}COPY1`,
      `${PREFIX}COPY2`,
      `${PREFIX}OPEN`,
      `${PREFIX}REJ`,
    ]);
    assert.deepEqual(await numbers({ status: "CANCELLED" }), [`${PREFIX}CANC`]);
    assert.deepEqual(await numbers({ status: "SENT" }), [
      `${PREFIX}COPY2`,
      `${PREFIX}OPEN`,
    ]);
  });

  it("a lemondás-ok szűrő a visszavontakra is vonatkozik, ezért ott a visszavont is látszik", async () => {
    assert.deepEqual(await numbers({ closeReason: "OTHER" }), [
      `${PREFIX}CANC`,
    ]);
    assert.deepEqual(await numbers({ closeReason: "PRICE" }), [`${PREFIX}REJ`]);
  });

  it("a visszavont ajánlat lapja a másolatait adja, a legújabb elöl; az ajánlaton belüli új verzió nem helyettesítő", async () => {
    const copies = await repository.replacementsOf(ids.CANC!.quote, [
      ids.CANC!.version,
    ]);
    assert.deepEqual(
      copies.map((c) => [c.quoteNumber, c.status]),
      [
        [`${PREFIX}COPY2`, "SENT"],
        [`${PREFIX}COPY1`, "DRAFT"],
      ],
    );
    assert.deepEqual(
      await repository.replacementsOf(ids.OPEN!.quote, [ids.OPEN!.version]),
      [],
    );
    assert.deepEqual(await repository.replacementsOf(ids.CANC!.quote, []), []);
  });

  it("a szolgáltatás a visszavont ajánlat válaszába teszi a helyettesítőket, mást nem bővít", async () => {
    const cancelled = (await service.get(ids.CANC!.quote, admin)) as {
      replacedBy?: Array<{
        quoteNumber: string;
        id: string;
        status: string;
        createdAt: string;
      }>;
    };
    assert.deepEqual(
      cancelled.replacedBy?.map((c) => c.quoteNumber),
      [`${PREFIX}COPY2`, `${PREFIX}COPY1`],
    );
    assert.equal(cancelled.replacedBy?.[0]?.id, ids.COPY2!.quote);
    assert.match(cancelled.replacedBy![0]!.createdAt, /^2026-12-03T10:00:00/);
    const open = (await service.get(ids.OPEN!.quote, admin)) as {
      replacedBy?: unknown;
    };
    assert.equal(
      "replacedBy" in open,
      false,
      "csak a visszavont ajánlatnál töltődik",
    );
  });

  // Luca 2026-12-02 (672b8462): where a copy came from. The number comes from the creation event, so it survives the source's deletion.
  it("a másolat forrása a létrehozás eseményéből jön: a szám megmarad a törölt forrásnál is, az azonosító csak a létezőnél", async () => {
    const sources = await repository.copySources([
      ids.COPY1!.quote,
      ids.COPY2!.quote,
      ids.OPEN!.quote,
    ]);
    assert.deepEqual(sources.get(ids.COPY1!.quote), {
      quoteNumber: `${PREFIX}CANC`,
      quoteId: ids.CANC!.quote,
    });
    assert.deepEqual(sources.get(ids.COPY2!.quote), {
      quoteNumber: `${PREFIX}GONE`,
      quoteId: null,
    });
    assert.equal(sources.has(ids.OPEN!.quote), false, "nem másolat: nincs sor");
    assert.equal((await repository.copySources([])).size, 0);
  });

  it("a lista és a lap is hordozza a forrást, és a lap az esemény szereplőjének nevét is (üresen, ha nincs)", async () => {
    const list = await service.list(admin, 1, 100, { q: PREFIX });
    const by = new Map(list.items.map((row) => [row.quoteNumber, row]));
    assert.deepEqual(by.get(`${PREFIX}COPY1`)!.copiedFrom, {
      quoteNumber: `${PREFIX}CANC`,
      quoteId: ids.CANC!.quote,
    });
    assert.equal(by.get(`${PREFIX}OPEN`)!.copiedFrom, null);
    const copy = (await service.get(ids.COPY1!.quote, admin)) as {
      copiedFrom: unknown;
      events: Array<{
        kind: string;
        actorName?: string | null;
        payload: Record<string, unknown> | null;
      }>;
    };
    assert.deepEqual(copy.copiedFrom, {
      quoteNumber: `${PREFIX}CANC`,
      quoteId: ids.CANC!.quote,
    });
    assert.equal(copy.events[0]!.kind, "CREATED");
    assert.equal(copy.events[0]!.actorName, null);
    assert.equal(
      copy.events[0]!.payload?.copiedFromQuoteNumber,
      `${PREFIX}CANC`,
      "a szám az eseménylistában is látszik",
    );
    const open = (await service.get(ids.OPEN!.quote, admin)) as {
      copiedFrom: unknown;
    };
    assert.equal(open.copiedFrom, null);
  });
});

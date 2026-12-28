import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { VOLUME_TABLES } from "../../documents/document-tables.js";
import { InMemoryDocumentStore } from "../../service-assets/document-store/in-memory-document-store.js";
import { MplDayClosesRepository } from "./mpl-day-closes.repository.js";
import { MplDayClosesService } from "./mpl-day-closes.service.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";

/**
 * THE SAVED MPL DAY CLOSES ON A REAL DATABASE (card 0588e52b). RED WHEN: the newest close is not first; the price, the person or the number
 * of missing lists is not what was saved; the store's reconciliation does not know the saved list (it would call the live file an orphan).
 */
const gate = integrationDatabaseGate(process.env);
const EMAIL = "mpl-day-close-it@mpl-day-close-integration.invalid";
const PDF = Buffer.from("%PDF-1.4 jegyzek");

describe("the saved MPL day closes", { skip: gate.mode === "skip" }, () => {
  const store = new InMemoryDocumentStore();
  const service = new MplDayClosesService(new MplDayClosesRepository(), store);
  let userId = "";

  const mine = { closedBy: { email: EMAIL } };
  async function removeLeftovers() {
    await prisma.mplDayCloseManifest.deleteMany({ where: { dayClose: mine } });
    await prisma.mplDayClose.deleteMany({ where: mine });
    await prisma.user.deleteMany({ where: { email: EMAIL } });
  }

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    userId = (
      await prisma.user.create({
        data: {
          email: EMAIL,
          displayName: "MPL Záró Teszt",
          role: "OWNER",
          isActive: true,
        },
      })
    ).id;
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "MplDayClose of the test user",
        darab: await prisma.mplDayClose.count({ where: mine }),
      },
      {
        nev: "User by test domain",
        darab: await prisma.user.count({ where: { email: EMAIL } }),
      },
    ]);
  });

  it("lists them newest first, with the person, the prices and what is missing", async () => {
    // far in the future: nothing else in the database can stand before them
    const earlier = new Date("2126-01-01T10:00:00Z");
    const later = new Date("2126-01-02T10:00:00Z");
    const close = (parcel: string, manifests: Buffer[], refused = 0) => ({
      manifests,
      parcels: [
        { trackingNumber: `${parcel}2`, price: null },
        { trackingNumber: `${parcel}1`, price: 1250.5 },
      ],
      refused,
    });
    assert.equal(
      await service.save(close("A", [PDF, PDF]), userId, earlier),
      null,
    );
    const put = store.put.bind(store);
    store.put = async () => {
      throw new Error("disk");
    };
    assert.notEqual(
      await service.save(close("B", [PDF], 3), userId, later),
      null,
    );
    store.put = put;

    // the order page asks by the parcel's number: closed or still open
    const orders = new WebshopOrdersRepository();
    assert.deepEqual(await orders.mplDayClosedAt("A1"), earlier);
    assert.equal(await orders.mplDayClosedAt("A9"), null);

    const first = await service.list(1, 1);
    assert.ok(first.total >= 2);
    assert.deepEqual(
      first.items.map(({ id: _id, ...rest }) => rest),
      [
        {
          closedAt: later.toISOString(),
          closedBy: "MPL Záró Teszt",
          parcels: [
            { trackingNumber: "B1", price: 1250.5 },
            { trackingNumber: "B2", price: null },
          ],
          refused: 3,
          manifests: [],
          manifestsMissing: 1,
        },
      ],
    );
    const second = (await service.list(2, 1)).items[0]!;
    assert.equal(second.closedAt, earlier.toISOString());
    assert.equal(second.manifestsMissing, 0);
    assert.deepEqual(
      second.manifests.map((m) => m.position),
      [1, 2],
    );
    assert.deepEqual(
      (await service.manifest(second.id, second.manifests[1]!.id)).bytes,
      PDF,
    );
    // only through its own close
    await assert.rejects(
      service.manifest(first.items[0]!.id, second.manifests[1]!.id),
      { status: 404 },
    );
    const known = (await VOLUME_TABLES["mpl-day-close"].rows()).filter(
      (row) => row.key.ownerId === second.id,
    );
    assert.deepEqual(
      known.map((row) => row.key.documentId).sort(),
      second.manifests.map((m) => m.id).sort(),
    );
  });
});

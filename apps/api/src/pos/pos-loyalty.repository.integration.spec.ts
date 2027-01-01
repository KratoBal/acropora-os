import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { PosLoyaltyRepository } from "./pos-loyalty.repository.js";

/**
 * A BOLTI HŰSÉGPONT TÁRA AZ ADATBÁZISON (e295215d, 3. szelet): egy sor eladásonként (az ismétlés a meglévőt adja, nem ír felül), a
 * PENDING-lekérdezés a régen próbált sorokat adja a legrégebbi elöl, a vevő keresése vevőszám szerint kis- és nagybetű nélkül megy,
 * az összevonásnál megszűnt (archivált) vevő nem találat, és a webshop-kötés a CustomerExternalAccount táblából jön.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "POS-LOY-IT-";

async function removeLeftovers() {
  await prisma.posLoyaltyAccrual.deleteMany({
    where: { salesOrder: { orderNumber: { startsWith: PREFIX } } },
  });
  await prisma.salesOrder.deleteMany({
    where: { orderNumber: { startsWith: PREFIX } },
  });
  await prisma.customerExternalAccount.deleteMany({
    where: { externalId: { startsWith: "cus_loy_it_" } },
  });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe("a bolti hűségpont tárolása", { skip: gate.mode === "skip" }, () => {
  const repository = new PosLoyaltyRepository();
  let customerId = "";
  let archivedId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    customerId = (
      await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}VEVO-1`,
          type: "PERSON",
          displayName: "Teszt Hűség Vevő",
          email: "hu-it@example.com",
        },
      })
    ).id;
    archivedId = (
      await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}VEVO-ARCHIV`,
          type: "PERSON",
          displayName: "Archivált Hűség Vevő",
          archivedAt: new Date(),
        },
      })
    ).id;
  });

  after(async () => {
    await removeLeftovers();
    nincsMaradek([
      {
        nev: "a hűségpont teszt-jóváírása bent maradt",
        darab: await prisma.posLoyaltyAccrual.count({
          where: { salesOrder: { orderNumber: { startsWith: PREFIX } } },
        }),
      },
      {
        nev: "a hűségpont teszt-eladása bent maradt",
        darab: await prisma.salesOrder.count({
          where: { orderNumber: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a hűségpont teszt-vevője bent maradt",
        darab: await prisma.customer.count({
          where: { customerNumber: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "a hűségpont teszt-kötése bent maradt",
        darab: await prisma.customerExternalAccount.count({
          where: { externalId: { startsWith: "cus_loy_it_" } },
        }),
      },
    ]);
  });

  const makeSale = (suffix: string) =>
    prisma.salesOrder.create({
      data: { orderNumber: `${PREFIX}${suffix}`, channel: "POS", customerId },
    });

  it("egy sor eladásonként: az ismétlés a meglévőt adja, és nem írja felül a már megoldottat", async () => {
    const sale = await makeSale("A");
    const first = await repository.ensureRow({
      salesOrderId: sale.id,
      customerId,
      basisGross: "10000.50",
      leftOutLineIds: ["sor-2"],
    });
    assert.equal(first.state, "PENDING");
    assert.equal(first.basisGross.toString(), "10000.5");
    assert.deepEqual(first.leftOutLineIds, ["sor-2"]);
    await repository.update(first.id, {
      state: "DONE",
      points: 300,
      entryId: "e1",
    });
    const again = await repository.ensureRow({
      salesOrderId: sale.id,
      customerId,
      basisGross: "99999",
      leftOutLineIds: [],
    });
    assert.equal(again.id, first.id);
    assert.equal(again.state, "DONE", "a megoldott sor nem lesz újra PENDING");
    assert.equal(
      again.basisGross.toString(),
      "10000.5",
      "az alap sem íródik felül",
    );
    assert.equal(
      await prisma.posLoyaltyAccrual.count({
        where: { salesOrderId: sale.id },
      }),
      1,
    );
  });

  it("az újrapróbálandók: csak a PENDING, csak a régen próbáltak, a legrégebbi elöl, korláttal", async () => {
    const older = await repository.ensureRow({
      salesOrderId: (await makeSale("B")).id,
      customerId,
      basisGross: 5000,
      leftOutLineIds: [],
    });
    const newer = await repository.ensureRow({
      salesOrderId: (await makeSale("C")).id,
      customerId,
      basisGross: 5000,
      leftOutLineIds: [],
    });
    const done = await repository.ensureRow({
      salesOrderId: (await makeSale("D")).id,
      customerId,
      basisGross: 5000,
      leftOutLineIds: [],
    });
    const now = Date.now();
    // a kiírt `updatedAt` marad (a Prisma csak akkor állítja be, ha nincs megadva)
    await prisma.posLoyaltyAccrual.update({
      where: { id: older.id },
      data: { updatedAt: new Date(now - 60 * 60_000) },
    });
    await prisma.posLoyaltyAccrual.update({
      where: { id: newer.id },
      data: { updatedAt: new Date(now - 30 * 60_000) },
    });
    await prisma.posLoyaltyAccrual.update({
      where: { id: done.id },
      data: { state: "DONE", updatedAt: new Date(now - 90 * 60_000) },
    });

    const due = await repository.pending(new Date(now - 10 * 60_000), 100);
    const mine = due.filter((row) =>
      [older.id, newer.id, done.id].includes(row.id),
    );
    assert.deepEqual(
      mine.map((row) => row.id),
      [older.id, newer.id],
      "a DONE sor nincs köztük, a régebbi elöl",
    );
    assert.deepEqual(
      (await repository.pending(new Date(now - 45 * 60_000), 100))
        .filter((row) => [older.id, newer.id].includes(row.id))
        .map((row) => row.id),
      [older.id],
      "a 30 perce próbált sor még nem esedékes",
    );
    assert.equal(
      (await repository.pending(new Date(now), 1)).length,
      1,
      "a korlát számít",
    );
  });

  it("a vevő vevőszám szerint, kis- és nagybetű nélkül; az archivált nem találat; ismeretlen: null", async () => {
    const found = await repository.customerByNumber(
      `${PREFIX.toLowerCase()}vevo-1`,
    );
    assert.deepEqual(found, {
      id: customerId,
      customerNumber: `${PREFIX}VEVO-1`,
      displayName: "Teszt Hűség Vevő",
      email: "hu-it@example.com",
    });
    assert.equal(
      await repository.customerByNumber(`${PREFIX}VEVO-ARCHIV`),
      null,
    );
    assert.equal(archivedId.length > 0, true);
    assert.equal(await repository.customerByNumber(`${PREFIX}NINCS`), null);
  });

  it("a webshop-kötés a CustomerExternalAccount táblából jön (csak a MEDUSA rendszeré)", async () => {
    assert.equal(await repository.medusaLink(customerId), null);
    await prisma.customerExternalAccount.create({
      data: { customerId, system: "UNAS", externalId: "cus_loy_it_unas" },
    });
    assert.equal(
      await repository.medusaLink(customerId),
      null,
      "egy UNAS-kötés nem webshop-kötés",
    );
    await prisma.customerExternalAccount.create({
      data: { customerId, system: "MEDUSA", externalId: "cus_loy_it_1" },
    });
    assert.equal(await repository.medusaLink(customerId), "cus_loy_it_1");
  });
});

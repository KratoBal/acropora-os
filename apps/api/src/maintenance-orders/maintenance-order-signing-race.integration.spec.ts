import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { MaintenanceOrdersRepository } from "./maintenance-orders.repository.js";

/**
 * TWO WRITERS OF ONE ORDER, ON A REAL DATABASE (card b1d688b2). The service reads ISSUED and writes later, so another upload or a
 * revocation can land in between. WHAT TURNS THIS RED:
 *   - two uploads at once both storing their file;
 *   - an upload writing SIGNED over a revocation, or a revocation writing REVOKED over a signed order;
 *   - the writer who came second leaving its document behind.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "MOR-INT-";

describe(
  "Megrendelőlap: két egyidejű írás",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    const repository = new MaintenanceOrdersRepository();
    let contractId = "";
    let counter = 0;

    const file = (name: string) =>
      ({
        originalname: `${name}.pdf`,
        mimetype: "application/pdf",
        size: 9,
        buffer: Buffer.from("%PDF-1.4\n"),
      }) as Express.Multer.File;

    async function issued(): Promise<string> {
      const order = await prisma.maintenanceOrder.create({
        data: {
          number: `${PREFIX}${suffix}-${++counter}`,
          contractId,
          occasionYear: 2026,
          status: "ISSUED",
          issuedByName: "Teszt Kolléga",
        },
        select: { id: true },
      });
      return order.id;
    }

    const state = async (id: string) => {
      const order = await prisma.maintenanceOrder.findUniqueOrThrow({
        where: { id },
        select: {
          status: true,
          documents: { select: { type: true, fileName: true } },
        },
      });
      return {
        status: order.status,
        signed: order.documents.filter((d) => d.type === "SIGNED_FORM").length,
      };
    };

    async function removeLeftovers() {
      // the documents go with their order (Cascade)
      await prisma.maintenanceOrder.deleteMany({
        where: { number: { startsWith: PREFIX } },
      });
      await prisma.contract.deleteMany({
        where: { number: { startsWith: PREFIX } },
      });
      await prisma.customer.deleteMany({
        where: { customerNumber: { startsWith: PREFIX } },
      });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      if (gate.mode !== "run") return;
      await removeLeftovers();
      const customer = await prisma.customer.create({
        data: {
          customerNumber: `${PREFIX}${suffix}`,
          type: "COMPANY",
          displayName: "Verseny teszt",
        },
      });
      const contract = await prisma.contract.create({
        data: {
          customerId: customer.id,
          number: `${PREFIX}${suffix}`,
          title: "Verseny teszt",
          validFrom: new Date("2026-01-01"),
          status: "ACTIVE",
        },
      });
      contractId = contract.id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "a suite megrendelőlapjai bent maradtak a takarítás után",
          darab: await prisma.maintenanceOrder.count({
            where: { number: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "a suite vevője bent maradt a takarítás után",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("of two uploads at once one writes, and one file is kept", async () => {
      for (let round = 0; round < 3; round++) {
        const id = await issued();
        const won = await Promise.all([
          repository.saveSignedDocumentAndMarkSigned(id, file("első")),
          repository.saveSignedDocumentAndMarkSigned(id, file("második")),
        ]);
        assert.deepEqual([...won].sort(), [false, true]);
        assert.deepEqual(await state(id), { status: "SIGNED", signed: 1 });
      }
    });

    it("an upload never signs a revoked order, and a revocation never takes back a signed one", async () => {
      const revoked = await issued();
      assert.ok(await repository.markRevoked(revoked, "Teszt Kolléga", null));
      assert.equal(
        await repository.saveSignedDocumentAndMarkSigned(revoked, file("késő")),
        false,
      );
      assert.deepEqual(await state(revoked), { status: "REVOKED", signed: 0 });

      const signed = await issued();
      assert.equal(
        await repository.saveSignedDocumentAndMarkSigned(signed, file("kész")),
        true,
      );
      assert.equal(
        await repository.markRevoked(signed, "Teszt Kolléga", null),
        null,
      );
      assert.deepEqual(await state(signed), { status: "SIGNED", signed: 1 });
    });

    it("of an upload and a revocation at once exactly one takes hold", async () => {
      for (let round = 0; round < 3; round++) {
        const id = await issued();
        const [signed, revoked] = await Promise.all([
          repository.saveSignedDocumentAndMarkSigned(id, file("egyszerre")),
          repository.markRevoked(id, "Teszt Kolléga", null),
        ]);
        assert.notEqual(signed, revoked !== null);
        assert.deepEqual(
          await state(id),
          signed
            ? { status: "SIGNED", signed: 1 }
            : { status: "REVOKED", signed: 0 },
        );
      }
    });
  },
);

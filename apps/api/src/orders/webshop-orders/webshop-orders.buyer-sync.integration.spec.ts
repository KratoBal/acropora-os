import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { CustomersRepository } from "../../customers/customers.repository.js";
import { WebshopOrdersRepository } from "./webshop-orders.repository.js";

/**
 * "PARTNER FRISSÍTÉSE A RENDELÉS ADATAIVAL", valódi Postgresen (barracuda 75994). MI PIROSÍT: ha egy magánszemély rendelése a partner
 * adószámát nullázza vagy átírja; ha a céges frissítés nem írja a cégnevet és az adószámot; ha a kulcs áthelyezése a régi partneren
 * hagyja a kulcsot, vagy nem hozza létre, ha még nem volt; ha az áthelyezésről nem marad auditsor.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "BUYERSYNC-";
const EMAIL = "buyer-sync-it@buyer-sync-integration.invalid";
const REFERENCE = { system: "MEDUSA", entityType: "Customer" } as const;
const ADDRESS = {
  country: "HU",
  postalCode: "1033",
  city: "Budapest",
  line1: "Teszt utca 1.",
};

describe(
  "WebshopOrdersRepository: the buyer sync and the key move",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopOrdersRepository();
    const n = Date.now() % 1_000_000;
    let userId = "";

    async function removeLeftovers() {
      const customers = await prisma.customer.findMany({
        where: {
          OR: [
            { customerNumber: { startsWith: PREFIX } },
            { displayName: { startsWith: PREFIX } },
          ],
        },
        select: { id: true },
      });
      const ids = customers.map((c) => c.id);
      await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
      await prisma.externalReference.deleteMany({
        where: { externalId: { startsWith: PREFIX } },
      });
      await prisma.customerAddress.deleteMany({
        where: { customerId: { in: ids } },
      });
      await prisma.customer.deleteMany({ where: { id: { in: ids } } });
      await prisma.user.deleteMany({ where: { email: EMAIL } });
    }

    const customer = async (
      key: string,
      data: { companyName?: string; taxNumber?: string },
    ) =>
      (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}${key}-${n}`,
            type: data.taxNumber ? "COMPANY" : "PERSON",
            displayName: `${PREFIX}${key}`,
            ...data,
          },
          select: { id: true },
        })
      ).id;

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      userId = (
        await prisma.user.create({
          data: {
            email: EMAIL,
            displayName: "Partner frissítés teszt",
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
          nev: "Customer by test prefix",
          darab: await prisma.customer.count({
            where: {
              OR: [
                { customerNumber: { startsWith: PREFIX } },
                { displayName: { startsWith: PREFIX } },
              ],
            },
          }),
        },
        {
          nev: "ExternalReference by test prefix",
          darab: await prisma.externalReference.count({
            where: { externalId: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "User by test domain",
          darab: await prisma.user.count({ where: { email: EMAIL } }),
        },
      ]);
    });

    it("a person's order writes the name and the address, and leaves the partner's tax number", async () => {
      const id = await customer("person-on-company", {
        companyName: "Valódi Cég Kft.",
        taxNumber: "15509246-2-41",
      });
      await repository.syncCustomerBuyer(
        id,
        { type: "PERSON", displayName: "Próba Péter", address: ADDRESS },
        { orderId: "order_buyer_sync_it", userId },
      );
      const after = await prisma.customer.findUniqueOrThrow({
        where: { id },
        select: {
          displayName: true,
          taxNumber: true,
          addresses: { select: { postalCode: true, line1: true } },
        },
      });
      assert.equal(after.displayName, "Próba Péter");
      assert.equal(after.taxNumber, "15509246-2-41");
      assert.deepEqual(after.addresses, [
        { postalCode: "1033", line1: "Teszt utca 1." },
      ]);
    });

    it("a company's order writes the company name and the tax number", async () => {
      const id = await customer("company", {});
      await repository.syncCustomerBuyer(
        id,
        {
          type: "COMPANY",
          displayName: "Új Cég Kft.",
          companyName: "Új Cég Kft.",
          taxNumber: "15509247-2-41",
          address: ADDRESS,
        },
        { orderId: "order_buyer_sync_it", userId },
      );
      const after = await prisma.customer.findUniqueOrThrow({
        where: { id },
        select: { companyName: true, taxNumber: true },
      });
      assert.deepEqual(after, {
        companyName: "Új Cég Kft.",
        taxNumber: "15509247-2-41",
      });
    });

    it("the key moves from the company partner to the person's own, with an audit row; a missing key is created", async () => {
      const from = await customer("from", {
        companyName: "Valódi Cég Kft.",
        taxNumber: "15509246-2-41",
      });
      const to = await customer("to", {});
      const key = `${PREFIX}guest:${n}`;
      await prisma.externalReference.create({
        data: { ...REFERENCE, entityId: from, externalId: key },
      });
      await repository.moveCustomerKey(key, from, to, {
        orderId: "order_buyer_sync_it",
        userId,
      });
      assert.equal(await repository.customerByKey(key), to);
      assert.equal(
        await prisma.externalReference.count({
          where: { ...REFERENCE, entityId: from },
        }),
        0,
      );
      const audit = await prisma.auditLog.findMany({
        where: {
          entityId: to,
          action: "customer.webshop_person_separated",
        },
        select: { metadata: true },
      });
      assert.deepEqual(
        audit.map((row) => row.metadata),
        [{ orderId: "order_buyer_sync_it", fromCustomerId: from }],
      );

      const fresh = await customer("fresh", {});
      const newKey = `${PREFIX}cus:${n}`;
      await repository.moveCustomerKey(newKey, from, fresh, {
        orderId: "order_buyer_sync_it",
        userId,
      });
      assert.equal(await repository.customerByKey(newKey), fresh);
    });

    /*
      THE NEW PARTNER AND ITS KEY IN ONE TRANSACTION (barracuda 76076). WHAT TURNS IT RED: a failed key move leaving the new person
      partner behind without the key (the next button press would make another one); a successful one not tying the key.
    */
    it("the new partner and the key move commit together, and a failed move leaves no partner", async () => {
      const customers = new CustomersRepository();
      const from = await customer("tx-from", {
        companyName: "Valódi Cég Kft.",
        taxNumber: "15509246-2-41",
      });
      const key = `${PREFIX}tx:${n}`;
      const person = {
        type: "PERSON" as const,
        displayName: `${PREFIX}tx-person`,
        addresses: [],
      };
      const created = await customers.create(
        person as never,
        userId,
        (tx, id) =>
          repository.moveCustomerKey(
            key,
            from,
            id,
            { orderId: "order_buyer_sync_it", userId },
            tx,
          ),
      );
      assert.equal(await repository.customerByKey(key), created.id);

      const failing = { ...person, displayName: `${PREFIX}tx-failed` };
      await assert.rejects(
        customers.create(failing as never, userId, async () => {
          throw new Error("a kulcs atkotese elbukott");
        }),
        /a kulcs atkotese elbukott/,
      );
      assert.equal(
        await prisma.customer.count({
          where: { displayName: `${PREFIX}tx-failed` },
        }),
        0,
      );
    });
  },
);

import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { WebshopCustomerDeletedRepository } from "./webshop-customer-deleted.repository.js";

/**
 * THE WEBSHOP ACCOUNT WAS DELETED, on a real Postgres (acrobot 76152; commerce #1153). WHAT TURNS IT RED: the partner deleted (its invoices
 * are kept); the key left on it; a marketing consent left on; no audit row, or one without the webshop customer; an unknown key writing
 * anything; another partner's key or consents touched.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "WCDEL-";
const REFERENCE = { system: "MEDUSA", entityType: "Customer" } as const;

describe(
  "WebshopCustomerDeletedRepository.markDeleted",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WebshopCustomerDeletedRepository();
    const n = Date.now() % 1_000_000;
    const ids: Record<string, string> = {};

    async function removeLeftovers() {
      const customers = await prisma.customer.findMany({
        where: { customerNumber: { startsWith: PREFIX } },
        select: { id: true },
      });
      const list = customers.map((c) => c.id);
      await prisma.auditLog.deleteMany({ where: { entityId: { in: list } } });
      await prisma.externalReference.deleteMany({
        where: { externalId: { startsWith: `cus_${PREFIX.replace("-", "")}` } },
      });
      await prisma.customer.deleteMany({ where: { id: { in: list } } });
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      for (const key of ["deleted", "other", "company"]) {
        ids[key] = (
          await prisma.customer.create({
            data: {
              customerNumber: `${PREFIX}${key}-${n}`,
              type: key === "company" ? "COMPANY" : "PERSON",
              displayName: `${PREFIX}${key}`,
              marketingEmailConsent: true,
              marketingSmsConsent: true,
            },
            select: { id: true },
          })
        ).id;
        await prisma.externalReference.create({
          data: {
            ...REFERENCE,
            entityId: ids[key]!,
            externalId: `cus_WCDEL${key}${n}`,
          },
        });
      }
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "Customer by test prefix",
          darab: await prisma.customer.count({
            where: { customerNumber: { startsWith: PREFIX } },
          }),
        },
      ]);
    });

    it("takes the key off, switches marketing off, keeps the partner, and writes the audit row", async () => {
      const key = `cus_WCDELdeleted${n}`;
      assert.equal(await repository.markDeleted(key), ids["deleted"]);
      const partner = await prisma.customer.findUniqueOrThrow({
        where: { id: ids["deleted"]! },
        select: { marketingEmailConsent: true, marketingSmsConsent: true },
      });
      assert.deepEqual(partner, {
        marketingEmailConsent: false,
        marketingSmsConsent: false,
      });
      assert.equal(
        await prisma.externalReference.count({
          where: { ...REFERENCE, externalId: key },
        }),
        0,
      );
      const audit = await prisma.auditLog.findMany({
        where: {
          entityId: ids["deleted"]!,
          action: "customer.webshop_account_deleted",
        },
        select: { metadata: true, userId: true },
      });
      assert.deepEqual(audit, [
        {
          metadata: { medusaCustomerId: key, marketingOff: true },
          userId: null,
        },
      ]);

      // the other partner is untouched
      const other = await prisma.customer.findUniqueOrThrow({
        where: { id: ids["other"]! },
        select: { marketingEmailConsent: true },
      });
      assert.equal(other.marketingEmailConsent, true);
      assert.equal(
        await prisma.externalReference.count({
          where: { ...REFERENCE, entityId: ids["other"]! },
        }),
        1,
      );
    });

    it("a key on a COMPANY partner comes off, but the company's consents stay", async () => {
      const key = `cus_WCDELcompany${n}`;
      assert.equal(await repository.markDeleted(key), ids["company"]);
      const company = await prisma.customer.findUniqueOrThrow({
        where: { id: ids["company"]! },
        select: { marketingEmailConsent: true, marketingSmsConsent: true },
      });
      assert.deepEqual(company, {
        marketingEmailConsent: true,
        marketingSmsConsent: true,
      });
      assert.equal(
        await prisma.externalReference.count({
          where: { ...REFERENCE, externalId: key },
        }),
        0,
      );
    });

    it("a key the OS does not hold (or told twice) changes nothing", async () => {
      assert.equal(await repository.markDeleted(`cus_WCDELdeleted${n}`), null);
      assert.equal(await repository.markDeleted("cus_WCDELnobody0000"), null);
      assert.equal(
        await prisma.auditLog.count({
          where: {
            entityId: ids["deleted"]!,
            action: "customer.webshop_account_deleted",
          },
        }),
        1,
      );
    });
  },
);

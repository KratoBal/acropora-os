/**
 * A SUPPLIER-SCOPED ACCOUNT ON THE SHEET LISTS (real database: the failure was a
 * filter on a column the table does not have, which only the client rejects).
 */
// the query DTO's decorators need it before the import below
import "reflect-metadata";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { prisma } from "@acropora/database";

import type { PartnerScope } from "../auth/partner-scope.util.js";
import { integrationDatabaseGate } from "../common/integration-database.js";
import { WorksheetListQueryDto } from "./dto/worksheet.dto.js";
import { WorksheetsRepository } from "./worksheets.repository.js";

const gate = integrationDatabaseGate(process.env);
const PREFIX = "SUPSHEET";

async function removeLeftovers() {
  await prisma.worksheet.deleteMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
  });
  await prisma.worksheetDepartment.deleteMany({
    where: { customer: { customerNumber: { startsWith: PREFIX } } },
  });
  await prisma.supplier.deleteMany({ where: { code: { startsWith: PREFIX } } });
  await prisma.customer.deleteMany({
    where: { customerNumber: { startsWith: PREFIX } },
  });
}

describe(
  "sheet lists for a supplier-scoped account",
  { skip: gate.mode === "skip" },
  () => {
    const repository = new WorksheetsRepository();
    const internal = { kind: "internal" } as PartnerScope;
    let supplier: PartnerScope;
    let customerId = "";
    let sheetId = "";

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      customerId = (
        await prisma.customer.create({
          data: {
            customerNumber: `${PREFIX}-A`,
            type: "COMPANY",
            displayName: `${PREFIX} A`,
          },
          select: { id: true },
        })
      ).id;
      const supplierId = (
        await prisma.supplier.create({
          data: { code: PREFIX, name: PREFIX, customerId },
          select: { id: true },
        })
      ).id;
      supplier = { kind: "supplier", supplierId } as PartnerScope;
      const departmentId = (
        await prisma.worksheetDepartment.create({
          data: { customerId, code: "SSH", name: PREFIX },
          select: { id: true },
        })
      ).id;
      sheetId = (
        await prisma.worksheet.create({
          data: {
            customerId,
            departmentId,
            versions: { create: { version: 1, subject: PREFIX } },
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
    });

    const listed = async (scope: PartnerScope) => {
      const query = Object.assign(new WorksheetListQueryDto(), {
        customerId,
      });
      const result = await repository.list(query, scope, []);
      return result.items.map((item) => item.id);
    };

    it("answers an empty list, picker and single sheet, not an error", async () => {
      // the sheet is there for our own people: an empty answer below is the scope
      assert.deepEqual(await listed(internal), [sheetId]);
      assert.deepEqual(await listed(supplier), []);
      const offered = async (scope: PartnerScope) =>
        (await repository.attachableWorksheets(customerId, scope)).items.map(
          (item) => item.id,
        );
      assert.deepEqual(await offered(internal), [sheetId]);
      assert.deepEqual(await offered(supplier), []);
      assert.equal(await repository.detail(sheetId, supplier), null);
    });

    it("counts no drafts for the menu", async () => {
      assert.equal(
        await repository.countAssignedDrafts(supplier, [], "no-such-user"),
        0,
      );
    });
  },
);

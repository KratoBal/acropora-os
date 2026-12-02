import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { storedTextWhere } from "./stored-text-reread.cli.js";

/*
  A JAVASOLT SZÁMLÁK BRUTTÓ NÉLKÜLI SORAI A VALÓDI ADATBÁZISON (t-20261202-osszeg-nem-olvashato, acrobot 64747). Kitalált
  dokumentumok. MI PIROSÍT: ha a JSON-út szűrés a hiányzó `gross` kulcsot nem találja meg (csak a `null` értéket); ha
  az olvasat nélküli sor kimarad; ha a bruttós sor, vagy a listán nem álló (NOT_INVOICE, párosított) sor is bekerül.
*/
const gate = integrationDatabaseGate(process.env);
const PREFIX = `reread-it-${Date.now()}`;

describe(
  "--pending-without-amount a valódi adatbázison",
  { skip: gate.mode === "skip" },
  () => {
    const ids: Record<string, string> = {};
    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      const doc = async (
        key: string,
        reviewState: string | null,
        textReading: object | undefined,
      ) => {
        ids[key] = (
          await prisma.incomingSupplierDocument.create({
            data: {
              gmailMessageId: `${PREFIX}:${key}`,
              fileName: `${key}.pdf`,
              sizeBytes: 14,
              sha256: `${PREFIX}-${key}`,
              content: new Uint8Array(Buffer.from("%PDF-1.4 teszt")),
              status: "READ",
              reviewState,
              ...(textReading ? { textReading } : {}),
            },
          })
        ).id;
      };
      await doc("missing-key", "UNASSIGNED", { invoiceNumber: "IT-1" });
      await doc("null-gross", "SUGGESTED", {
        invoiceNumber: "IT-2",
        gross: null,
      });
      await doc("no-reading", "UNASSIGNED", undefined);
      await doc("has-gross", "UNASSIGNED", {
        invoiceNumber: "IT-3",
        gross: "4720",
        currency: "HUF",
      });
      await doc("not-invoice", "NOT_INVOICE", { invoiceNumber: "IT-4" });
      await doc("decided", null, { invoiceNumber: "IT-5" });
    });

    after(async () => {
      await prisma.incomingSupplierDocument.deleteMany({
        where: { gmailMessageId: { startsWith: `${PREFIX}:` } },
      });
    });

    it("selects the list's rows without a gross, and only those", async () => {
      const rows = await prisma.incomingSupplierDocument.findMany({
        where: {
          AND: [
            storedTextWhere({
              ids: [],
              number: null,
              pendingWithoutAmount: true,
            }),
            { gmailMessageId: { startsWith: `${PREFIX}:` } },
          ],
        },
        select: { fileName: true },
        orderBy: { fileName: "asc" },
      });
      assert.deepEqual(
        rows.map((row) => row.fileName),
        ["missing-key.pdf", "no-reading.pdf", "null-gross.pdf"],
      );
    });
  },
);

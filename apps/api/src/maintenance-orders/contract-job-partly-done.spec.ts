import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { BadRequestException, HttpException } from "@nestjs/common";
import { Prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import type { ServiceJobsService } from "../service-jobs/service-jobs.service.js";
import type { WorksheetsService } from "../worksheets/worksheets.service.js";
import type { MaintenanceOrdersRepository } from "./maintenance-orders.repository.js";
import { MaintenanceOrdersService } from "./maintenance-orders.service.js";

/*
  A REFUSAL WHILE A SHEET OF THE SAME KEY STANDS (card 7a4abe3a, barracuda 80083). The web drops the key after a 400,
  409 or 422 (`refusedByServer`), because the server wrote nothing. So every such answer must be true: if a sheet of
  this key is alive, the answer is 503, the next press sends the same key and continues.

  THE WORLD IS STATEFUL, so the second press really runs, and the test counts sheets, not only status codes.
  WHAT TURNS IT RED: a 4xx while a sheet of the key is alive; a busy lock that cancels the sheet (the kept key would
  then meet "le van mondva" for good); a retry that opens a second sheet; a 503 where nothing stands (the web would
  lock the selection for nothing).
*/
const ACTOR = { id: "user-1" } as AuthenticatedUser;

const item = (id: string, description: string) => ({
  id,
  departmentId: "dep-1" as string | null,
  description,
  quantity: new Prisma.Decimal(1),
  occasionsPerYear: 4,
  unitNet: new Prisma.Decimal(10000),
  vatRatePercent: new Prisma.Decimal(27),
});

interface Job {
  id: string;
  jobNumber: string;
  key: string;
  status: string;
  contractId: string;
  itemCount: number;
}

type Reservation = "ok" | "busy" | "exhausted";

function world(reservations: Reservation[] = []) {
  const contract = {
    id: "contract-1",
    status: "ACTIVE",
    kind: "MAINTENANCE",
    title: "Éves karbantartás",
    customer: { id: "customer-1" },
    items: [item("item-1", "RO-karbantartás"), item("item-2", "UV-csere")],
  };
  const jobs: Job[] = [];
  /** one per worksheet; null: it is made */
  const worksheetErrors: Array<Error | null> = [];
  const repository = {
    contractForIssuance: async (_id: string, itemIds: string[]) => ({
      ...contract,
      items: contract.items.filter((row) => itemIds.includes(row.id)),
    }),
    departmentTree: async () => [],
    inactiveDepartments: async () => new Set(),
    departmentPaths: async () => new Map(),
    itemAssetsBySite: async () => new Map(),
    serviceJobContractItemState: async (
      where: { id: string } | { clientOperationId: string },
    ) => {
      const job = jobs.find((row) =>
        "id" in where
          ? row.id === where.id
          : row.key === where.clientOperationId,
      );
      return job
        ? { ...job, createdAt: new Date("2026-06-15T10:00:00Z") }
        : null;
    },
    reserveOccasions: async (
      input: { items: Array<{ description: string }> },
      write: (tx: unknown) => Promise<unknown>,
    ) => {
      const next = reservations.shift() ?? "ok";
      if (next === "busy") return { ok: false, busy: true };
      if (next === "exhausted")
        return {
          ok: false,
          exhausted: input.items.map((row) => row.description),
          short: [],
        };
      return { ok: true, value: await write({}) };
    },
    insertServiceJobContractItems: async (
      _tx: unknown,
      jobId: string,
      rows: unknown[],
    ) => {
      jobs.find((row) => row.id === jobId)!.itemCount += rows.length;
    },
  } as unknown as MaintenanceOrdersRepository;
  const serviceJobs = {
    create: async (input: {
      clientOperationId: string;
      contractId: string;
    }) => {
      const found = jobs.find((row) => row.key === input.clientOperationId);
      if (found) return found;
      const job: Job = {
        id: `job-${jobs.length + 1}`,
        jobNumber: `KT-2026-00${jobs.length + 1}`,
        key: input.clientOperationId,
        status: "NEW",
        contractId: input.contractId,
        itemCount: 0,
      };
      jobs.push(job);
      return job;
    },
    cancelFailedCreation: async (id: string) => {
      jobs.find((row) => row.id === id)!.status = "CANCELLED";
    },
  } as unknown as ServiceJobsService;
  const worksheets = {
    create: async () => {
      const error = worksheetErrors.shift();
      if (error) throw error;
      return { id: "worksheet" };
    },
  } as unknown as WorksheetsService;
  const service = new MaintenanceOrdersService(
    repository,
    serviceJobs,
    worksheets,
  );
  const press = async (dto: Record<string, unknown> = {}) => {
    try {
      const { serviceJobIds } = await service.createJobFromContract(
        {
          contractId: "contract-1",
          itemIds: ["item-1", "item-2"],
          separate: true,
          clientOperationId: "k1",
          ...dto,
        } as never,
        ACTOR,
      );
      return { status: 201, message: "", code: undefined, serviceJobIds };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      return {
        status: error.getStatus(),
        message: error.message,
        code: (error.getResponse() as { code?: string }).code,
        serviceJobIds: [] as string[],
      };
    }
  };
  return { contract, jobs, reservations, worksheetErrors, press };
}

const one = { itemIds: ["item-1"], separate: false };

describe("a contract's maintenance sheet: no refusal while a sheet of the key is alive", () => {
  it("the lock is busy before anything is written: 503, and the next press opens one sheet", async () => {
    const w = world(["busy"]);
    const first = await w.press(one);
    assert.equal(first.status, 503);
    assert.match(first.message, /most egy másik művelet foglalja/);
    assert.equal(first.code, undefined);
    assert.equal(w.jobs.length, 0);
    assert.equal((await w.press(one)).status, 201);
    assert.equal(w.jobs.length, 1);
  });

  it("the lock is busy after the sheet was opened: 503, the sheet is not cancelled, and the next press finishes it", async () => {
    const w = world(["ok", "busy"]);
    assert.equal((await w.press(one)).status, 503);
    assert.deepEqual(
      w.jobs.map((job) => [job.status, job.itemCount]),
      [["NEW", 0]],
    );
    assert.deepEqual((await w.press(one)).serviceJobIds, ["job-1"]);
    assert.deepEqual(
      w.jobs.map((job) => [job.status, job.itemCount]),
      [["NEW", 1]],
    );
  });

  it("separate sheets, the lock is busy at the second: the next press returns the first and finishes the second", async () => {
    // precheck of all, then precheck + booking per item
    const w = world(["ok", "ok", "ok", "ok", "busy"]);
    assert.equal((await w.press()).status, 503);
    assert.deepEqual((await w.press()).serviceJobIds, ["job-1", "job-2"]);
    assert.deepEqual(
      w.jobs.map((job) => [job.status, job.itemCount]),
      [
        ["NEW", 1],
        ["NEW", 1],
      ],
    );
  });

  it("separate sheets, the second item's frame ran out meanwhile: 503 that names the ready sheet, the missing item and the reason; a retry opens nothing", async () => {
    const w = world(["ok", "ok", "ok", "exhausted"]);
    const first = await w.press();
    assert.equal(first.status, 503);
    assert.equal(first.code, "CONTRACT_JOB_PARTLY_DONE");
    assert.equal(
      first.message.replace(/tételeknél \d{4}-b[ae]n/, "tételeknél ÉV"),
      "Létrejött: KT-2026-001. Nincs lapja: „UV-csere”. A következő tételeknél ÉV elfogyott az évi alkalomkeret: UV-csere. " +
        "Próbáld újra: ugyanez a kérés a hiányzó lapokat nyitja meg, a készekből nem nyit másikat. Ha megint ezt kapod, előbb az okot kell megszüntetni. " +
        "Ha inkább új kérést indítasz, frissítsd az oldalt, és csak ezt jelöld ki: „UV-csere”.",
    );
    w.reservations.push("exhausted");
    assert.equal((await w.press()).status, 503);
    assert.equal(w.jobs.length, 1);
  });

  it("separate sheets, the second sheet was cancelled by the lost race: the ready one still keeps the key", async () => {
    const w = world(["ok", "ok", "ok", "ok", "exhausted"]);
    assert.equal((await w.press()).status, 503);
    const again = await w.press();
    assert.equal(again.status, 503);
    // no "try again" and no "start a new sheet": the one thing that helps, once
    assert.equal(
      again.message,
      "Létrejött: KT-2026-001. Nincs lapja: „UV-csere”. Ez a kérés nem folytatható, mert egy lapja le van mondva: KT-2026-002. " +
        "Új kéréshez frissítsd az oldalt, és csak ezt jelöld ki: „UV-csere”.",
    );
    assert.deepEqual(
      w.jobs.map((job) => job.status),
      ["NEW", "CANCELLED"],
    );
  });

  it("separate sheets, an item lost its site before the retry: 503, because the first sheet is ready", async () => {
    const w = world(["ok", "ok", "ok", "ok", "busy"]);
    await w.press();
    w.contract.items[1]!.departmentId = null;
    const again = await w.press();
    assert.equal(again.status, 503);
    assert.match(again.message, /megszűnt a helyszín-hozzárendelés/);
    assert.match(again.message, /KT-2026-002 \(„UV-csere”\)/);
  });

  it("the worksheet is refused after the sheet was opened: 503, and the next press finishes the same sheet", async () => {
    const w = world();
    w.worksheetErrors.push(new BadRequestException("Ismeretlen eszköz."));
    const first = await w.press(one);
    assert.equal(first.status, 503);
    assert.equal(first.code, "CONTRACT_JOB_PARTLY_DONE");
    assert.equal(
      first.message,
      "Félbemaradt, tétel nélkül áll: KT-2026-001 („RO-karbantartás”). Ismeretlen eszköz. " +
        "Próbáld újra: ugyanez a kérés a félbemaradt lapot befejezi. Ha megint ezt kapod, előbb az okot kell megszüntetni. " +
        "Ha inkább új kérést indítasz, frissítsd az oldalt, távolítsd el a félbemaradt lapot, és csak ezt jelöld ki: „RO-karbantartás”.",
    );
    assert.deepEqual((await w.press(one)).serviceJobIds, ["job-1"]);
    assert.equal(w.jobs.length, 1);
  });

  it("three separate sheets, the middle one stays unfinished: its item is named, and a new request must ask for it too", async () => {
    const w = world();
    w.contract.items.push(item("item-3", "Szűrőcsere"));
    // an inactive unit refuses the second worksheet at every press
    const inactive = new BadRequestException(
      "A megadott alegység már nem aktív.",
    );
    const all = { itemIds: ["item-1", "item-2", "item-3"] };
    w.worksheetErrors.push(null, inactive);
    const first = await w.press(all);
    assert.equal(first.status, 503);
    assert.match(first.message, /^Létrejött: KT-2026-001\. /);
    assert.match(
      first.message,
      /Félbemaradt, tétel nélkül áll: KT-2026-002 \(„UV-csere”\)\. Nincs lapja: „Szűrőcsere”\. A megadott alegység/,
    );
    assert.match(
      first.message,
      /távolítsd el a félbemaradt lapot, és csak ezt jelöld ki: „UV-csere”, „Szűrőcsere”\.$/,
    );
    // the unit is active again: the same request finishes all three
    assert.equal((await w.press(all)).serviceJobIds.length, 3);
    assert.deepEqual(
      w.jobs.map((job) => job.itemCount),
      [1, 1, 1],
    );
  });

  it("one sheet for two items stays unfinished: both items are named", async () => {
    const w = world();
    w.worksheetErrors.push(new BadRequestException("Ismeretlen eszköz."));
    const answer = await w.press({ separate: false });
    assert.match(
      answer.message,
      /KT-2026-001 \(„RO-karbantartás”, „UV-csere”\)/,
    );
  });

  it("every item has its sheet, and the retry is refused: there is nothing left to ask for", async () => {
    const w = world();
    await w.press();
    w.contract.status = "CLOSED";
    const again = await w.press();
    assert.equal(again.status, 503);
    assert.match(
      again.message,
      /Minden tételnek van lapja: frissítsd az oldalt\.$/,
    );
    assert.doesNotMatch(again.message, /Próbáld újra/);
  });

  it("an unfinished sheet whose frame ran out before the retry is cancelled, and only then is it a 409", async () => {
    const w = world(["ok", "busy", "exhausted"]);
    await w.press(one);
    const again = await w.press(one);
    assert.equal(again.status, 409);
    assert.match(again.message, /elfogyott az évi alkalomkeret/);
    assert.deepEqual(
      w.jobs.map((job) => job.status),
      ["CANCELLED"],
    );
  });

  it("a refusal with nothing alive under the key stays a refusal", async () => {
    // the frame is used up, before anything is written
    const used = world(["exhausted"]);
    assert.equal((await used.press()).status, 409);
    assert.equal(used.jobs.length, 0);
    // the lost race of a single sheet: the sheet is cancelled
    const lost = world(["ok", "exhausted"]);
    assert.equal((await lost.press(one)).status, 409);
    // the key belongs to another contract's sheet
    const foreign = world();
    await foreign.press(one);
    foreign.jobs[0]!.contractId = "contract-2";
    const answer = await foreign.press(one);
    assert.equal(answer.status, 409);
    assert.match(answer.message, /másik szerződés/);
    // a wrong request
    const wrong = world();
    wrong.contract.status = "DRAFT";
    assert.equal((await wrong.press()).status, 400);
  });
});

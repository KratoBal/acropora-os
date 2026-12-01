import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConflictException, NotFoundException } from "@nestjs/common";

import {
  serviceJobDetailRow as row,
  type ServiceJobDetailRow,
} from "../testing/service-job-detail-row.fixture.js";
import type { ServiceJobsRepository } from "./service-jobs.repository.js";
import { ServiceJobsService } from "./service-jobs.service.js";

/**
 * A KARBANTARTÁSI LAP FAJTÁJÁNAK ÁTÁLLÍTÁSA (kártya c8f4ec0c, acrobot 63898): a szerződésből nyitott lap alapból megelőző, és az aláírás előtt általánosra állítható.
 * MI PIROSÍT: ha a fajta átáll egy hibajegyen; ha egy lezárt lapon; ha az aláírás UTÁN is átáll (az már a régi fajtára léptette az eszközöket); ha az azonos érték is naplósort ír;
 * ha a partner-oldali kérő átállíthat.
 */
const BELSOS = { id: "user-1", customerId: null, supplierId: null } as never;
const PARTNER = {
  id: "user-9",
  customerId: "cust-1",
  supplierId: null,
} as never;

function serviceWith(
  detailRow: ServiceJobDetailRow,
  options: { signed?: boolean } = {},
) {
  const written: unknown[] = [];
  let current = detailRow;
  const repository: Pick<
    ServiceJobsRepository,
    | "detail"
    | "documentRemovals"
    | "assignedUnitIds"
    | "openerDisplayName"
    | "commonWorksheetFacts"
    | "hasAcceptedSignature"
    | "setMaintenanceKind"
    | "serviceWorksheetsOf"
  > = {
    serviceWorksheetsOf: async () => [],
    commonWorksheetFacts: async () => new Map(),
    detail: async () => current,
    openerDisplayName: async () => "Cápasuli",
    assignedUnitIds: async () => [],
    documentRemovals: async () => [],
    hasAcceptedSignature: async () => options.signed ?? false,
    // a döntés a tárolóé, a lap sorának zárja alatt (barracuda, #3086): a hamis tároló a kimenetet adja, az írás csak az "OK" ágon történik
    setMaintenanceKind: async (input) => {
      if (options.signed) return "SIGNED";
      written.push(input);
      current = {
        ...current,
        maintenanceKind: input.maintenanceKind,
      } as ServiceJobDetailRow;
      return "OK";
    },
  };
  return {
    service: new ServiceJobsService(repository as ServiceJobsRepository),
    written,
  };
}

const maintenanceRow = (over: Partial<ServiceJobDetailRow> = {}) =>
  row({
    kind: "MAINTENANCE",
    maintenanceKind: "PREVENTIVE",
    ...over,
  } as never);

describe("a karbantartási lap fajtájának átállítása", () => {
  it("az aláírás előtt megelőzőről általánosra áll, és a naplósor megnevezi mindkettőt", async () => {
    const { service, written } = serviceWith(maintenanceRow());
    const result = await service.setMaintenanceKind(
      "job-1",
      { maintenanceKind: "GENERAL" },
      BELSOS,
    );
    assert.equal(result.maintenanceKind, "GENERAL");
    assert.equal(written.length, 1);
    assert.match((written[0] as { note: string }).note, /megelőző → általános/);
  });

  it("az azonos érték nem ír semmit", async () => {
    const { service, written } = serviceWith(maintenanceRow());
    await service.setMaintenanceKind(
      "job-1",
      { maintenanceKind: "PREVENTIVE" },
      BELSOS,
    );
    assert.deepEqual(written, []);
  });

  it("elfogadott aláírás után nem állítható át, és az ok megnevezett", async () => {
    const { service, written } = serviceWith(maintenanceRow(), {
      signed: true,
    });
    await assert.rejects(
      () =>
        service.setMaintenanceKind(
          "job-1",
          { maintenanceKind: "GENERAL" },
          BELSOS,
        ),
      /már aláírták/,
    );
    assert.deepEqual(written, []);
  });

  it("hibajegyen és lezárt lapon nem állítható át", async () => {
    const ticket = serviceWith(row({ kind: "REPAIR" } as never));
    await assert.rejects(
      () =>
        ticket.service.setMaintenanceKind(
          "job-1",
          { maintenanceKind: "GENERAL" },
          BELSOS,
        ),
      /csak karbantartási lapon/,
    );
    const closed = serviceWith(maintenanceRow({ status: "COMPLETED" }));
    await assert.rejects(
      () =>
        closed.service.setMaintenanceKind(
          "job-1",
          { maintenanceKind: "GENERAL" },
          BELSOS,
        ),
      /lezárt/,
    );
    assert.deepEqual(ticket.written, []);
    assert.deepEqual(closed.written, []);
  });

  it("partner-oldali kérő nem állíthatja át", async () => {
    const { service, written } = serviceWith(maintenanceRow());
    await assert.rejects(() =>
      service.setMaintenanceKind(
        "job-1",
        { maintenanceKind: "GENERAL" },
        PARTNER,
      ),
    );
    assert.deepEqual(written, []);
  });
});

/**
 * AZ ÁLTALÁNOS KARBANTARTÁS LÉPÉSEI (kártya e8d15fd8, nautilus 63909). MI PIROSÍT: ha a lépés nem általános lapon is rögzül; ha a lezárt lapon rögzül; ha egy későbbi lépés nem tölti ki a korábbiakat;
 * ha az újraküldés új naplósort ír; ha a rögzített lépés mellett a fajta elvehető (a CHECK 500-at adna); ha a partner-oldali kérő rögzíthet.
 */
function stepsServiceWith(
  detailRow: ServiceJobDetailRow,
  steps: Record<string, Date | null> = {},
  outcome: "OK" | "NOT_FOUND" | "NOT_GENERAL" = "OK",
) {
  const written: Array<{ data: Record<string, Date>; note: string }> = [];
  const state = {
    createdAt: new Date("2026-11-30T08:00:00.000Z"),
    steps: {
      REMOVED: null,
      AT_SERVICE: null,
      REINSTALLED: null,
      COMMISSIONED: null,
      ...steps,
    },
  };
  const repository: Pick<
    ServiceJobsRepository,
    | "detail"
    | "documentRemovals"
    | "assignedUnitIds"
    | "openerDisplayName"
    | "commonWorksheetFacts"
    | "maintenanceStepState"
    | "setMaintenanceSteps"
    | "serviceWorksheetsOf"
    | "hasAcceptedSignature"
  > = {
    commonWorksheetFacts: async () => new Map(),
    detail: async () => detailRow,
    openerDisplayName: async () => "Cápasuli",
    assignedUnitIds: async () => [],
    documentRemovals: async () => [],
    serviceWorksheetsOf: async () => [],
    hasAcceptedSignature: async () => false,
    maintenanceStepState: async () => state as never,
    setMaintenanceSteps: async (input) => {
      written.push({ data: input.data as never, note: input.note });
      return outcome;
    },
  };
  return {
    service: new ServiceJobsService(repository as ServiceJobsRepository),
    written,
  };
}

const generalRow = (over: Partial<ServiceJobDetailRow> = {}) =>
  row({
    kind: "MAINTENANCE",
    maintenanceKind: "GENERAL",
    ...over,
  } as never);

describe("az általános karbantartás lépései", () => {
  it("egy későbbi lépés kitölti a korábbiakat, és egyetlen naplósor nevezi meg mindet", async () => {
    const { service, written } = stepsServiceWith(generalRow());
    await service.recordMaintenanceStep(
      "job-1",
      { step: "REINSTALLED", at: "2026-11-30T09:30:00.000Z" },
      BELSOS,
    );
    assert.equal(written.length, 1);
    assert.deepEqual(Object.keys(written[0]!.data).sort(), [
      "atServiceAt",
      "reinstalledAt",
      "removedAt",
    ]);
    assert.match(written[0]!.note, /kiszerelve, szervizben, visszaszerelve/);
  });

  it("a közben átállított lap 409-et ad, a hiányzó lap 404-et: a kettő nem keveredik", async () => {
    const switched = stepsServiceWith(generalRow(), {}, "NOT_GENERAL");
    await assert.rejects(
      () =>
        switched.service.recordMaintenanceStep(
          "job-1",
          { step: "REMOVED" },
          BELSOS,
        ),
      (error: unknown) =>
        error instanceof ConflictException &&
        /közben átállították/.test(error.message),
    );
    const missing = stepsServiceWith(generalRow(), {}, "NOT_FOUND");
    await assert.rejects(
      () =>
        missing.service.recordMaintenanceStep(
          "job-1",
          { step: "REMOVED" },
          BELSOS,
        ),
      NotFoundException,
    );
  });

  it("az újraküldés nem ír semmit", async () => {
    const { service, written } = stepsServiceWith(generalRow(), {
      REMOVED: new Date("2026-11-30T09:00:00.000Z"),
    });
    await service.recordMaintenanceStep(
      "job-1",
      { step: "REMOVED", at: "2026-11-30T11:00:00.000Z" },
      BELSOS,
    );
    assert.deepEqual(written, []);
  });

  it("megelőző lapon, hibajegyen és lezárt lapon nem rögzíthető", async () => {
    for (const detailRow of [
      maintenanceRow(),
      row({ kind: "REPAIR" } as never),
      generalRow({ status: "COMPLETED" }),
    ]) {
      const { service, written } = stepsServiceWith(detailRow);
      await assert.rejects(
        () =>
          service.recordMaintenanceStep("job-1", { step: "REMOVED" }, BELSOS),
        /általános fajtájú|lezárt/,
      );
      assert.deepEqual(written, []);
    }
  });

  it("partner-oldali kérő nem rögzíthet lépést", async () => {
    const { service, written } = stepsServiceWith(generalRow());
    await assert.rejects(() =>
      service.recordMaintenanceStep("job-1", { step: "REMOVED" }, PARTNER),
    );
    assert.deepEqual(written, []);
  });

  it("rögzített lépés mellett a fajta nem vehető el az általános lapról", async () => {
    const { service } = stepsServiceWith(
      generalRow({
        removedAt: new Date("2026-11-30T09:00:00.000Z"),
      } as never),
    );
    await assert.rejects(
      () =>
        service.setMaintenanceKind(
          "job-1",
          { maintenanceKind: "PREVENTIVE" },
          BELSOS,
        ),
      /lépéseit már rögzítették/,
    );
  });
});

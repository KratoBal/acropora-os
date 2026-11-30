import assert from "node:assert/strict";
import { describe, it } from "node:test";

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
  > = {
    commonWorksheetFacts: async () => new Map(),
    detail: async () => current,
    openerDisplayName: async () => "Cápasuli",
    assignedUnitIds: async () => [],
    documentRemovals: async () => [],
    hasAcceptedSignature: async () => options.signed ?? false,
    setMaintenanceKind: async (input) => {
      written.push(input);
      current = {
        ...current,
        maintenanceKind: input.maintenanceKind,
      } as ServiceJobDetailRow;
      return true;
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

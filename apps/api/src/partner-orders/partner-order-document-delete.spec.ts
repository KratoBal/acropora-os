import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AuthenticatedUser } from "@acropora/types";

import { PartnerOrdersService } from "./partner-orders.service.js";
import type { PartnerOrdersRepository } from "./partner-orders.repository.js";

/**
 * THE ORDER DOCUMENT DELETION HANDS THE RETENTION OVERRIDE TO THE REPOSITORY ONLY FOR AN ADMINISTRATOR WITH A REASON (acrobot 66351, 66364).
 *
 * The repository and the guard are measured on a real database (`partner-order-document-retention.integration.spec.ts`), with the override as a
 * ready value. WHO gets that value is decided here, in the service, and a missing hand-over does not fail: it only answers 409 to everyone. That
 * is why it needs its own assertion. WHAT TURNS IT RED: a service that passes no override, or one to a non-administrator or without a reason.
 */
describe("a megrendelés dokumentumának törlése: a felülírás átadása", () => {
  it("az OWNER/ADMIN indokkal felülírást ad át a tárolónak, a többi hívó és az indok nélküli hívás nem", async () => {
    const received: unknown[] = [];
    const service = new PartnerOrdersService({
      deleteDocument: async (
        _orderId: string,
        _documentId: string,
        _actorUserId: string | null,
        override?: unknown,
      ) => {
        received.push(override);
        return 1;
      },
    } as unknown as PartnerOrdersRepository);
    const admin = { id: "user-1", role: "ADMIN" } as AuthenticatedUser;

    assert.deepEqual(
      await service.deleteDocument(
        "order-1",
        "doc-1",
        admin,
        "hibás feltöltés",
      ),
      { deleted: true },
    );
    await service.deleteDocument("order-1", "doc-1", admin);
    await service.deleteDocument(
      "order-1",
      "doc-1",
      { id: "user-2", role: "MANAGER" } as AuthenticatedUser,
      "hibás feltöltés",
    );

    assert.deepEqual(received, [
      { reason: "hibás feltöltés", actorRole: "ADMIN" },
      undefined,
      undefined,
    ]);
  });

  it("a nem létező dokumentum 404 marad", async () => {
    const service = new PartnerOrdersService({
      deleteDocument: async () => 0,
    } as unknown as PartnerOrdersRepository);
    await assert.rejects(
      () =>
        service.deleteDocument("order-1", "nincs", {
          id: "user-1",
          role: "ADMIN",
        } as AuthenticatedUser),
      /nem található/,
    );
  });
});

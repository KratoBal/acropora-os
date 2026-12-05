import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ConflictException, NotFoundException } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import type { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { CustomerDocumentsController } from "./customer-documents.controller.js";
import type { CustomersService } from "./customers.service.js";

/**
 * THE CUSTOMER'S DOOR COMES BEFORE THE STORE, AND THE DOCUMENTS ARE INTERNAL. Every route asks the door first: an internal caller and an existing
 * customer. A partner-bound account (a customer's or a supplier's own user) gets 404 on every route and the customer module is not even asked, because a
 * contract is ours, and a 403 would confirm that the customer has any. An unknown customer is the customer module's own 404. In none of those cases is
 * the store asked, so a document id from another customer cannot even be tried.
 *
 * A customer row that only MIRRORS a supplier's profile takes no new document (the upload answers 409, the store untouched); the reads, the caption of an
 * existing document and the removal stay open, so anything already there can still be seen, corrected and taken away.
 */
const internal = { id: "u1" } as AuthenticatedUser;
const customerBound = { id: "u2", customerId: "c1" } as AuthenticatedUser;
const supplierBound = { id: "u3", supplierId: "s1" } as AuthenticatedUser;
const file = { originalname: "szerzodes.pdf" } as Express.Multer.File;

function setup(options: {
  exists: boolean;
  mirror?: boolean;
  archived?: boolean;
}) {
  const calls: string[] = [];
  const customers = {
    detail: async () => {
      calls.push("detail");
      if (!options.exists) throw new NotFoundException("A vevő nem található.");
      return {
        partnerMirror: options.mirror === true,
        archivedAt: options.archived ? "2026-12-05T10:00:00.000Z" : undefined,
      };
    },
  } as unknown as CustomersService;
  const store = new Proxy(
    {},
    {
      get:
        (_t, method: string) =>
        async (...args: unknown[]) => {
          calls.push(`store.${method}:${JSON.stringify(args[0])}`);
          return method === "bytes"
            ? {
                bytes: Buffer.from("x"),
                contentType: "application/pdf",
                fileName: "a.pdf",
              }
            : method === "list"
              ? []
              : {};
        },
    },
  ) as unknown as OwnedDocumentsService;
  return {
    controller: new CustomerDocumentsController(customers, store),
    calls,
  };
}

const OWNER = JSON.stringify({ ownerType: "PARTNER", ownerId: "c1" });

describe("a partner (vevő) dokumentumainak kapui", () => {
  it("a belső hívó minden útvonalon a vevő kapuján megy át előbb, és a tár a PARTNER gazdával kérdezödik", async () => {
    const { controller, calls } = setup({ exists: true });
    await controller.list("c1", internal);
    await controller.upload("c1", { role: "CONTRACT" }, [file], internal);
    await controller.download("c1", "d1", internal);
    await controller.setCaption("c1", "d1", { caption: "x" }, internal);
    await controller.remove("c1", "d1", internal);
    assert.deepEqual(calls, [
      "detail",
      `store.list:${OWNER}`,
      "detail",
      `store.upload:${OWNER}`,
      "detail",
      `store.bytes:${OWNER}`,
      "detail",
      `store.setCaption:${OWNER}`,
      "detail",
      `store.unlink:${OWNER}`,
    ]);
  });

  it("a partnerhez kötött fiók (vevő és szállító is) minden útvonalon 404-et kap, és sem a vevő modul, sem a tár nem kérdezödik", async () => {
    for (const user of [customerBound, supplierBound]) {
      const { controller, calls } = setup({ exists: true });
      const routes = [
        () => controller.list("c1", user),
        () => controller.upload("c1", { role: "OTHER" }, [file], user),
        () => controller.download("c1", "d1", user),
        () => controller.setCaption("c1", "d1", { caption: null }, user),
        () => controller.remove("c1", "d1", user),
      ];
      for (const route of routes)
        await assert.rejects(route(), NotFoundException);
      assert.deepEqual(calls, []);
    }
  });

  it("a nem létező vevőnél egyik útvonal sem kérdezi a tárat", async () => {
    const { controller, calls } = setup({ exists: false });
    const routes = [
      () => controller.list("c1", internal),
      () => controller.upload("c1", { role: "OTHER" }, [file], internal),
      () => controller.download("c1", "d1", internal),
      () => controller.setCaption("c1", "d1", { caption: null }, internal),
      () => controller.remove("c1", "d1", internal),
    ];
    for (const route of routes)
      await assert.rejects(route(), NotFoundException);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [],
    );
  });

  it("a szállító tükör vevő-sorára nem lehet új dokumentumot tenni (409, a tár érintetlen), de olvasni és leválasztani lehet", async () => {
    const { controller, calls } = setup({ exists: true, mirror: true });
    await assert.rejects(
      controller.upload("c1", { role: "CONTRACT" }, [file], internal),
      ConflictException,
    );
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [],
    );
    await controller.list("c1", internal);
    await controller.download("c1", "d1", internal);
    await controller.setCaption("c1", "d1", { caption: "x" }, internal);
    await controller.remove("c1", "d1", internal);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [
        `store.list:${OWNER}`,
        `store.bytes:${OWNER}`,
        `store.setCaption:${OWNER}`,
        `store.unlink:${OWNER}`,
      ],
    );
  });

  it("az archivált (összevont) partnerre nem lehet új dokumentumot tenni (409, a tár érintetlen), de olvasni és leválasztani lehet", async () => {
    const { controller, calls } = setup({ exists: true, archived: true });
    await assert.rejects(
      controller.upload("c1", { role: "OTHER" }, [file], internal),
      ConflictException,
    );
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [],
    );
    await controller.list("c1", internal);
    await controller.remove("c1", "d1", internal);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [`store.list:${OWNER}`, `store.unlink:${OWNER}`],
    );
  });
});

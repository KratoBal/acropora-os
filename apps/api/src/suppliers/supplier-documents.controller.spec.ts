import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import type { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { SupplierDocumentsController } from "./supplier-documents.controller.js";
import type { SuppliersService } from "./suppliers.service.js";

/**
 * THE SUPPLIER'S DOOR COMES BEFORE THE STORE, AND THE DOCUMENTS ARE INTERNAL. Every route asks the door first: an internal caller and an
 * existing supplier. A partner-bound account (a customer's or a supplier's own user) gets 404 on every route and the supplier module is not even
 * asked, because a contract and a price list are ours, and a 403 would confirm that the supplier has any. An unknown supplier is the
 * supplier module's own 404. In none of those cases is the store asked, so a document id from another supplier cannot even be tried.
 */
const internal = { id: "u1" } as AuthenticatedUser;
const customerBound = { id: "u2", customerId: "c1" } as AuthenticatedUser;
const supplierBound = { id: "u3", supplierId: "s1" } as AuthenticatedUser;
const file = { originalname: "szerzodes.pdf" } as Express.Multer.File;

function setup(exists: boolean) {
  const calls: string[] = [];
  const suppliers = {
    detail: async (_id: string, scope: { kind: string }) => {
      calls.push(`detail:${scope.kind}`);
      if (!exists) throw new NotFoundException("A beszállító nem található.");
      return {};
    },
  } as unknown as SuppliersService;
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
    controller: new SupplierDocumentsController(suppliers, store),
    calls,
  };
}

const OWNER = JSON.stringify({ ownerType: "SUPPLIER", ownerId: "s1" });

describe("a szállító dokumentumainak kapui", () => {
  it("a belső hívó minden útvonalon a szállító kapuján megy át előbb, és a tár a szállító gazdájával kérdezödik", async () => {
    const { controller, calls } = setup(true);
    await controller.list("s1", internal);
    await controller.upload("s1", { role: "CONTRACT" }, [file], internal);
    await controller.download("s1", "d1", internal);
    await controller.setCaption("s1", "d1", { caption: "x" }, internal);
    await controller.remove("s1", "d1", internal);
    assert.deepEqual(calls, [
      "detail:internal",
      `store.list:${OWNER}`,
      "detail:internal",
      `store.upload:${OWNER}`,
      "detail:internal",
      `store.bytes:${OWNER}`,
      "detail:internal",
      `store.setCaption:${OWNER}`,
      "detail:internal",
      `store.unlink:${OWNER}`,
    ]);
  });

  it("a partnerhez kötött fiók (vevő és szállító is) minden útvonalon 404-et kap, és sem a szállító modul, sem a tár nem kérdezödik", async () => {
    for (const user of [customerBound, supplierBound]) {
      const { controller, calls } = setup(true);
      const routes = [
        () => controller.list("s1", user),
        () => controller.upload("s1", { role: "OTHER" }, [file], user),
        () => controller.download("s1", "d1", user),
        () => controller.setCaption("s1", "d1", { caption: null }, user),
        () => controller.remove("s1", "d1", user),
      ];
      for (const route of routes)
        await assert.rejects(route(), NotFoundException);
      assert.deepEqual(calls, []);
    }
  });

  it("a nem létező szállítónál egyik útvonal sem kérdezi a tárat", async () => {
    const { controller, calls } = setup(false);
    const routes = [
      () => controller.list("s1", internal),
      () => controller.upload("s1", { role: "PRICE_LIST" }, [file], internal),
      () => controller.download("s1", "d1", internal),
      () => controller.setCaption("s1", "d1", { caption: null }, internal),
      () => controller.remove("s1", "d1", internal),
    ];
    for (const route of routes)
      await assert.rejects(route(), NotFoundException);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [],
    );
  });
});

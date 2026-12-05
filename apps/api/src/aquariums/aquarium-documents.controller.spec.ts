import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { NotFoundException } from "@nestjs/common";
import type { AuthenticatedUser } from "@acropora/types";

import type { OwnedDocumentsService } from "../documents/owned-documents.service.js";
import { AquariumDocumentsController } from "./aquarium-documents.controller.js";
import type { AquariumsService } from "./aquariums.service.js";

/**
 * THE AQUARIUM'S DOORS COME BEFORE THE STORE. Every route asks the aquarium module first (read: `detail`, write: `writable`), and
 * when the aquarium is not the caller's, the store is never asked: the 404 is the aquarium's, so a document id from another
 * aquarium cannot even be tried.
 */
const user = { id: "u1" } as AuthenticatedUser;
const file = { originalname: "icp.pdf" } as Express.Multer.File;

function setup(visible: boolean) {
  const calls: string[] = [];
  const gate = (name: string) => async () => {
    calls.push(name);
    if (!visible) throw new NotFoundException("Az akvárium nem található.");
    return {};
  };
  const aquariums = {
    detail: gate("detail"),
    writable: gate("writable"),
  } as unknown as AquariumsService;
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
    controller: new AquariumDocumentsController(aquariums, store),
    calls,
  };
}

const OWNER = JSON.stringify({ ownerType: "AQUARIUM", ownerId: "a1" });

describe("a medence dokumentumainak kapui", () => {
  it("olvasasnal a detail, irasnal a writable kapu jon elobb, es a tar a medence gazdajaval kerdezodik", async () => {
    const { controller, calls } = setup(true);
    await controller.list("a1", user);
    await controller.upload("a1", { role: "ICP_RESULT" }, [file], user);
    await controller.download("a1", "d1", user);
    await controller.setCaption("a1", "d1", { caption: "x" }, user);
    await controller.remove("a1", "d1", user);
    assert.deepEqual(calls, [
      "detail",
      `store.list:${OWNER}`,
      "writable",
      `store.upload:${OWNER}`,
      "detail",
      `store.bytes:${OWNER}`,
      "writable",
      `store.setCaption:${OWNER}`,
      "writable",
      `store.unlink:${OWNER}`,
    ]);
  });

  it("a nem lathato medencenel egyik utvonal sem kerdezi a tarat", async () => {
    const { controller, calls } = setup(false);
    const routes = [
      () => controller.list("a1", user),
      () => controller.upload("a1", { role: "LOG" }, [file], user),
      () => controller.download("a1", "d1", user),
      () => controller.setCaption("a1", "d1", { caption: null }, user),
      () => controller.remove("a1", "d1", user),
    ];
    for (const route of routes)
      await assert.rejects(route(), NotFoundException);
    assert.deepEqual(
      calls.filter((call) => call.startsWith("store.")),
      [],
    );
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from "@nestjs/common";
import { budapestDayKey, type SourcingItemStatus } from "@acropora/types";

import type { SourcingRequestsRepository } from "./sourcing-requests.repository.js";
import { SourcingItemRaceLost } from "./sourcing-requests.repository.js";
import {
  SourcingRequestsService,
  type SourcingStore,
} from "./sourcing-requests.service.js";

/*
  BESZERZÉSTÁMOGATÁS S1 (beszerzes-s1): the service's rules over a fake store. WHAT TURNS THIS RED: a request stored
  without a channel or a customer name; a linked customer's or product's name not taken over; an owner who cannot hold
  the request; a partner account getting through; a status step from a status the screen did not see, or one the shared
  rule refuses (the price, the lost reason); a lost race answered with anything but 409; the told price cleared where the
  status needs it, or an item left saying nothing about what was asked.
*/
const colleague = { id: "luca", customerId: null, supplierId: null } as never;
const partner = { id: "p-1", customerId: "c-9", supplierId: null } as never;

type Created = Parameters<SourcingStore["create"]>[0];

function fakeStore(item?: {
  status: SourcingItemStatus;
  quotedPrice: number | null;
  description?: string | null;
  species?: string | null;
}) {
  const calls = {
    created: [] as Created[],
    updatedItems: [] as unknown[],
    statusChanges: [] as unknown[],
    lists: [] as Parameters<SourcingStore["list"]>[],
    logs: [] as unknown[],
  };
  let raceLost = false;
  let current = item ? { description: "Korall", species: null, ...item } : null;
  const store: SourcingStore = {
    list: async (...args) => {
      calls.lists.push(args);
      return { items: [], nextCursor: null };
    },
    turnCounts: async () => ({
      MINE: 0,
      CUSTOMER: 0,
      IN_TRANSIT: 0,
      CLOSED: 0,
      ALL: 0,
      ATTENTION: 0,
    }),
    detail: async (id) => ({ id }) as never,
    create: async (input) => {
      calls.created.push(input);
      return "sr-1";
    },
    updateHeader: async () => true,
    addItem: async () => "item-2",
    item: async () => current,
    itemIds: async () => (current ? ["item-1"] : null),
    updateItem: async (...args) => {
      calls.updatedItems.push(args);
    },
    changeStatus: async (input) => {
      if (raceLost) {
        current = { ...current!, status: "ORDERED" };
        throw new SourcingItemRaceLost();
      }
      calls.statusChanges.push(input);
    },
    addLog: async (input) => {
      calls.logs.push(input);
    },
    ownerOptions: async () => [
      { id: "luca", name: "Luca" },
      { id: "anna", name: "Anna" },
    ],
    exists: async (_model, id) => !id.startsWith("missing"),
    customerName: async (id) =>
      id.startsWith("missing") ? null : "Kitalált Vevő",
    productName: async () => "Red Sea Coral Pro 7 kg",
  };
  const service = new SourcingRequestsService(
    store as unknown as SourcingRequestsRepository,
  );
  return {
    service,
    calls,
    loseRace: () => {
      raceLost = true;
    },
  };
}

const badRequest = (pattern: RegExp) => (error: unknown) =>
  error instanceof BadRequestException && pattern.test(error.message);

describe("creating a request", () => {
  it("needs the channel and a customer name", async () => {
    const { service } = fakeStore();
    await assert.rejects(
      service.create(
        { contactName: "Kiss Péter", items: [{ description: "x" }] } as never,
        colleague,
      ),
      badRequest(/hol jött/),
    );
    await assert.rejects(
      service.create(
        { channel: "PHONE", contactName: "  ", items: [{ description: "x" }] },
        colleague,
      ),
      badRequest(/vevő nevét/),
    );
  });

  it("takes over a linked customer's and product's name, and owns it by the creator", async () => {
    const { service, calls } = fakeStore();
    await service.create(
      {
        channel: "MESSENGER_COMPANY",
        customerId: "c-1",
        items: [
          { productId: "p-1", quantity: 2 },
          { species: "Acropora tenuis", size: "5 cm" },
        ],
      },
      colleague,
    );
    const created = calls.created[0]!;
    assert.equal(created.header.contactName, "Kitalált Vevő");
    assert.equal(created.header.ownerId, "luca");
    assert.equal(created.items[0]!.description, "Red Sea Coral Pro 7 kg");
    assert.equal(created.items[0]!.quantity, 2);
    assert.equal(created.items[1]!.description, null);
    assert.equal(created.items[1]!.quantity, 1);
    assert.equal(created.actorId, "luca");
  });

  it("refuses an owner who may not hold it, an unknown customer, and an item that says nothing", async () => {
    const { service } = fakeStore();
    await assert.rejects(
      service.create(
        {
          channel: "PHONE",
          contactName: "Kiss Péter",
          ownerId: "viewer-1",
          items: [{ description: "x" }],
        },
        colleague,
      ),
      badRequest(/Felelősnek/),
    );
    await assert.rejects(
      service.create(
        {
          channel: "PHONE",
          customerId: "missing-1",
          items: [{ description: "x" }],
        },
        colleague,
      ),
      badRequest(/Nincs ilyen vevő/),
    );
    await assert.rejects(
      service.create(
        {
          channel: "PHONE",
          contactName: "Kiss Péter",
          items: [{ size: "5 cm" }],
        },
        colleague,
      ),
      badRequest(/mit kér a vevő/),
    );
  });

  it("is not for a partner account", async () => {
    const { service } = fakeStore();
    await assert.rejects(
      service.create(
        {
          channel: "PHONE",
          contactName: "Kiss Péter",
          items: [{ description: "x" }],
        },
        partner,
      ),
      ForbiddenException,
    );
    await assert.rejects(service.list(partner, {}), ForbiddenException);
    await assert.rejects(service.turnCounts(partner, {}), ForbiddenException);
  });

  it("passes the turn and the attention flag on, with one moment for the day and the stale rule", async () => {
    const { service, calls } = fakeStore();
    await service.list(colleague, { turn: "MINE", attention: "0" });
    await service.list(colleague, { attention: "1" });
    await service.list(colleague, {});
    const [first, second, third] = calls.lists;
    assert.equal(first![0].turn, "MINE");
    assert.equal(first![0].attention, false);
    assert.equal(second![0].attention, true);
    assert.equal(third![0].attention, undefined);
    assert.equal(third![0].turn, undefined);
    assert.ok(first![2] instanceof Date);
    assert.equal(first![1], budapestDayKey(first![2]!));
  });
});

describe("a status step", () => {
  it("answers 409 with the current status when the screen saw another", async () => {
    const { service, calls } = fakeStore({
      status: "ORDERED",
      quotedPrice: 9000,
    });
    await assert.rejects(
      service.changeStatus(
        "sr-1",
        "item-1",
        { fromStatus: "PRICE_GIVEN", status: "ACCEPTED" },
        colleague,
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { currentStatus?: string }).currentStatus ===
          "ORDERED",
    );
    assert.equal(calls.statusChanges.length, 0);
  });

  it("refuses PRICE_GIVEN without a price, and takes the price sent with the step", async () => {
    const { service, calls } = fakeStore({
      status: "RESEARCHING",
      quotedPrice: null,
    });
    await assert.rejects(
      service.changeStatus(
        "sr-1",
        "item-1",
        { fromStatus: "RESEARCHING", status: "PRICE_GIVEN" },
        colleague,
      ),
      badRequest(/árat/),
    );
    await service.changeStatus(
      "sr-1",
      "item-1",
      {
        fromStatus: "RESEARCHING",
        status: "PRICE_GIVEN",
        quotedPrice: 12500,
        text: "Messengeren megírtam",
      },
      colleague,
    );
    assert.deepEqual(calls.statusChanges, [
      {
        id: "sr-1",
        itemId: "item-1",
        from: "RESEARCHING",
        to: "PRICE_GIVEN",
        lostReason: null,
        lostNote: null,
        quotedPrice: 12500,
        text: "Messengeren megírtam",
        actorId: "luca",
      },
    ]);
  });

  it("LOST needs the reason", async () => {
    const { service } = fakeStore({ status: "PRICE_GIVEN", quotedPrice: 9000 });
    await assert.rejects(
      service.changeStatus(
        "sr-1",
        "item-1",
        { fromStatus: "PRICE_GIVEN", status: "LOST" },
        colleague,
      ),
      badRequest(/okát/),
    );
  });

  it("a lost race is a 409 naming where the item went", async () => {
    const { service, loseRace } = fakeStore({
      status: "ACCEPTED",
      quotedPrice: 9000,
    });
    loseRace();
    await assert.rejects(
      service.changeStatus(
        "sr-1",
        "item-1",
        { fromStatus: "ACCEPTED", status: "ORDERED" },
        colleague,
      ),
      (error: unknown) =>
        error instanceof ConflictException &&
        (error.getResponse() as { currentStatus?: string }).currentStatus ===
          "ORDERED",
    );
  });
});

describe("editing an item", () => {
  it("does not clear the told price where the status needs it", async () => {
    const { service, calls } = fakeStore({
      status: "ACCEPTED",
      quotedPrice: 9000,
    });
    await assert.rejects(
      service.updateItem("sr-1", "item-1", { quotedPrice: null }, colleague),
      badRequest(/nem törölhető/),
    );
    assert.equal(calls.updatedItems.length, 0);
  });

  it("does not leave the item saying nothing", async () => {
    const { service } = fakeStore({
      status: "NEW",
      quotedPrice: null,
      description: "Korall",
      species: null,
    });
    await assert.rejects(
      service.updateItem("sr-1", "item-1", { description: "  " }, colleague),
      badRequest(/mit kér a vevő/),
    );
  });

  it("a picked product brings its name when no text is sent", async () => {
    const { service, calls } = fakeStore({ status: "NEW", quotedPrice: null });
    await service.updateItem("sr-1", "item-1", { productId: "p-2" }, colleague);
    assert.deepEqual(calls.updatedItems, [
      [
        "sr-1",
        "item-1",
        { productId: "p-2", description: "Red Sea Coral Pro 7 kg" },
        "luca",
      ],
    ]);
  });
});

describe("a note on the log", () => {
  it("is not empty, and keeps its channel", async () => {
    const { service, calls } = fakeStore();
    await assert.rejects(
      service.addNote("sr-1", { text: "   " }, colleague),
      badRequest(/nem lehet üres/),
    );
    await service.addNote(
      "sr-1",
      { text: "Visszahívtam", channel: "PHONE" },
      colleague,
    );
    assert.deepEqual(calls.logs, [
      {
        id: "sr-1",
        kind: "NOTE",
        text: "Visszahívtam",
        channel: "PHONE",
        actorId: "luca",
      },
    ]);
  });
});

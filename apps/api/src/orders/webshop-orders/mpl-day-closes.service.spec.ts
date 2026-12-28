import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { MplDayClose } from "../../integrations/carriers/mpl-api.client.js";
import {
  collectDocumentKeys,
  type DocumentStore,
} from "../../service-assets/document-store/document-store.js";
import { InMemoryDocumentStore } from "../../service-assets/document-store/in-memory-document-store.js";
import type { MplDayClosesRepository } from "./mpl-day-closes.repository.js";
import { MplDayClosesService } from "./mpl-day-closes.service.js";

/*
  THE SAVED MPL DAY CLOSE (card 0588e52b; acrobot 84908). RED WHEN: a failed save throws (the page would lose the handover list of a day
  that IS closed at the Posta); a failed save is not said; the store's failure also loses the row with the closed parcels; a file stays in
  the store without a row; a list the Posta gave but we do not hold is not counted; another close's list can be read through this one.
*/
const AT = new Date("2026-12-28T23:30:00Z");
const PDF = Buffer.from("%PDF-1.4 jegyzek");
const CLOSED: MplDayClose = {
  manifests: [PDF],
  parcels: [
    { trackingNumber: "PNRB250000092", price: 1250.5 },
    { trackingNumber: "PNRB250000093", price: null },
  ],
  refused: 1,
};

function setup(
  over: { create?: Error; addManifest?: Error; put?: Error } = {},
) {
  const store = new InMemoryDocumentStore();
  if (over.put)
    store.put = async () => {
      throw over.put;
    };
  const created: unknown[] = [];
  const manifests: Parameters<MplDayClosesRepository["addManifest"]>[0][] = [];
  const repository = {
    create: async (input: unknown) => {
      if (over.create) throw over.create;
      created.push(input);
      return "mdc_1";
    },
    addManifest: async (
      input: Parameters<MplDayClosesRepository["addManifest"]>[0],
    ) => {
      if (over.addManifest) throw over.addManifest;
      manifests.push(input);
    },
    manifest: async (dayCloseId: string, manifestId: string) => {
      const row = manifests.find(
        (m) => m.id === manifestId && m.dayCloseId === dayCloseId,
      );
      return row ? { ...row, dayClose: { closedAt: AT } } : null;
    },
  } as unknown as MplDayClosesRepository;
  return {
    store: store as DocumentStore,
    created,
    manifests,
    service: new MplDayClosesService(repository, store),
  };
}

describe("MplDayClosesService", () => {
  it("keeps the close and its list, and gives the same PDF back under the Budapest day", async () => {
    const { created, manifests, service } = setup();
    assert.equal(await service.save(CLOSED, "user_1", AT), null);
    assert.deepEqual(created, [
      {
        closedAt: AT,
        closedByUserId: "user_1",
        refused: 1,
        manifestCount: 1,
        parcels: CLOSED.parcels,
      },
    ]);
    assert.equal(manifests.length, 1);
    assert.equal(manifests[0]!.sizeBytes, PDF.length);
    const file = await service.manifest("mdc_1", manifests[0]!.id);
    assert.deepEqual(file.bytes, PDF);
    // 23:30 UTC is already the 29th in Budapest
    assert.equal(file.fileName, "mpl-feladojegyzek-2026-12-29-1.pdf");
    await assert.rejects(service.manifest("mdc_2", manifests[0]!.id), {
      status: 404,
    });
  });

  it("a list whose file is gone from the store is said, not given empty", async () => {
    const { manifests, service, store } = setup();
    await service.save(CLOSED, "user_1", AT);
    await store.delete({
      owner: "mpl-day-close",
      ownerId: "mdc_1",
      documentId: manifests[0]!.id,
    });
    await assert.rejects(service.manifest("mdc_1", manifests[0]!.id), {
      status: 503,
    });
  });

  it("a store that fails is said, and the closed parcels are still kept", async () => {
    const { created, manifests, service } = setup({ put: new Error("disk") });
    assert.match(
      (await service.save(CLOSED, "user_1", AT)) ?? "",
      /bekerült az OS-be, de 1 feladójegyzék mentése nem sikerült/,
    );
    assert.equal(created.length, 1);
    assert.deepEqual(manifests, []);
  });

  it("a database that fails is said, and nothing is left in the store", async () => {
    for (const over of [
      { create: new Error("db") },
      { addManifest: new Error("db") },
    ]) {
      const { store, service } = setup(over);
      assert.match(
        (await service.save(CLOSED, "user_1", AT)) ?? "",
        "create" in over ? /nem került be/ : /mentése nem sikerült/,
      );
      assert.deepEqual(await collectDocumentKeys(store.list()), []);
    }
  });
});

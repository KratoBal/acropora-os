import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpException, Logger } from "@nestjs/common";

import { MedusaAdminHttpError } from "../integrations/medusa/medusa-admin.client.js";
import {
  ACCOUNT_DELETION_TIMEOUT_MS,
  HttpMedusaAccountDeletionClient,
  LIVE_ACCOUNT_LOOKUP_MS,
  type MedusaAccountDeleted,
  type MedusaAccountDeletionClient,
  type MedusaAccountRow,
} from "./webshop-account-deletion.client.js";
import { WebshopAccountDeletionService } from "./webshop-account-deletion.service.js";

/*
  WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (kártya 73bc282f). MI PIROSÍT: a törlés a kérés eredete vagy a cím nélkül a boltig jut; a nyom nem a
  hívás előtt íródik, vagy cím van benne; a bolt hallgatása „nem törlődött” vagy „törlődött” választ ad; a régi bolt 404-e „nincs ilyen
  vevő”-nek látszik; a tiltás nem látszik; egy meg nem írt naplósor hibává tesz egy kész törlést.
*/
Logger.overrideLogger(false);

const ID = "cus_01JABCDEF123";
const EMAIL = "anna@example.test";
const ROW: MedusaAccountRow = {
  id: ID,
  email: EMAIL,
  first_name: "Anna",
  last_name: "Teszt",
  company_name: null,
  has_account: true,
  metadata: { unas_blocked: true },
};
const DONE: MedusaAccountDeleted = {
  deleted: true,
  repeated: false,
  loyalty_forfeited: 340,
  newsletter_left: true,
  mail: "sent",
};
const INPUT = { email: EMAIL, askedByOwner: true };

const world = (
  over: Partial<MedusaAccountDeletionClient> & {
    env?: Record<string, string | undefined>;
    auditFailsAt?: number;
  } = {},
) => {
  const log: unknown[] = [];
  let audits = 0;
  const client: MedusaAccountDeletionClient = {
    searchCustomers: async () => [ROW],
    getCustomer: async () => ROW,
    loyaltyBalance: async () => 340,
    deleteAccount: async (id, body) => {
      log.push(["shop", id, body]);
      return DONE;
    },
    ...over,
  };
  const service = new WebshopAccountDeletionService(
    async () => client,
    {
      auditLog: {
        create: async ({ data }) => {
          audits += 1;
          if (audits === over.auditFailsAt) throw new Error("db");
          log.push([
            "audit",
            data.action,
            data.userId,
            data.entityId,
            data.metadata,
          ]);
        },
      },
    },
    over.env ?? { MEDUSA_ADMIN_URL: "https://shop.example.test" },
  );
  return { service, log };
};
const failing = (status: number, body: unknown) => async () => {
  throw new MedusaAdminHttpError(
    status,
    typeof body === "string" ? body : JSON.stringify(body),
  );
};
const refusal = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    assert.ok(error instanceof HttpException);
    const response = error.getResponse() as { message: string; code?: string };
    return {
      status: error.getStatus(),
      message: response.message,
      code: response.code,
    };
  }
  return assert.fail("no error");
};

describe("the account before the deletion", () => {
  it("shows what goes with it: the points and the block of the old shop", async () => {
    assert.deepEqual(await world().service.get(ID), {
      id: ID,
      email: EMAIL,
      name: "Teszt Anna",
      hasAccount: true,
      blocked: true,
      points: 340,
    });
  });

  it("points that cannot be read are null, the account still shows", async () => {
    const { service } = world({ loyaltyBalance: failing(500, "x") });
    assert.equal((await service.get(ID)).points, null);
  });

  it("an unknown or a foreign id is 404, a silent shop is 503", async () => {
    assert.equal((await refusal(world().service.get("../orders"))).status, 404);
    const gone = world({ getCustomer: failing(404, { type: "not_found" }) });
    assert.equal((await refusal(gone.service.get(ID))).status, 404);
    const down = world({
      getCustomer: async () => {
        throw new TypeError("fetch failed");
      },
    });
    assert.equal((await refusal(down.service.get(ID))).status, 503);
  });

  it("the search needs three letters", async () => {
    assert.equal((await refusal(world().service.search(" an "))).status, 400);
    assert.equal((await world().service.search("anna")).length, 1);
  });
});

describe("the deletion", () => {
  it("is written down before the shop is called, and after; neither row holds the address or the name", async () => {
    const { service, log } = world();
    assert.deepEqual(await service.delete(ID, INPUT, "usr_7"), {
      repeated: false,
      pointsForfeited: 340,
      newsletterLeft: true,
      mail: "sent",
    });
    assert.deepEqual(log, [
      [
        "audit",
        "webshop_account.deletion_started",
        "usr_7",
        ID,
        { askedByOwner: true },
      ],
      ["shop", ID, { email: EMAIL, actor: "usr_7" }],
      [
        "audit",
        "webshop_account.deleted",
        "usr_7",
        ID,
        {
          repeated: false,
          pointsForfeited: 340,
          newsletterLeft: true,
          mail: "sent",
        },
      ],
    ]);
  });

  it("without the owner's request or an address nothing is called or written", async () => {
    for (const body of [{ email: EMAIL }, { askedByOwner: true }, null]) {
      const { service, log } = world();
      assert.equal(
        (await refusal(service.delete(ID, body, "usr_7"))).status,
        400,
      );
      assert.deepEqual(log, []);
    }
  });

  it("when the start cannot be written, the shop is not called", async () => {
    const { service, log } = world({ auditFailsAt: 1 });
    await assert.rejects(service.delete(ID, INPUT, "usr_7"));
    assert.deepEqual(log, []);
  });

  it("when only the end cannot be written, the deletion is still told", async () => {
    const { service } = world({ auditFailsAt: 2 });
    assert.equal((await service.delete(ID, INPUT, "usr_7")).mail, "sent");
  });

  for (const [name, row, mail] of [
    [
      "a live account has the address",
      { ...ROW, id: "cus_01JNEW", email: "Anna@example.test" },
      "live_account",
    ],
    ["only the deleted row itself comes back", ROW, "address_gone"],
    [
      "a guest has the address",
      { ...ROW, id: "cus_01JNEW", has_account: false },
      "address_gone",
    ],
    [
      "a neighbour's address",
      { ...ROW, id: "cus_01JNEW", email: "joanna@example.test" },
      "address_gone",
    ],
  ] as const)
    it(`a repeated deletion, ${name}: ${mail}`, async () => {
      const { service } = world({
        deleteAccount: async () => ({
          ...DONE,
          repeated: true,
          mail: "address_gone",
        }),
        searchCustomers: async () => [row],
      });
      assert.equal((await service.delete(ID, INPUT, "usr_7")).mail, mail);
    });

  it("the look-up after a repeated deletion waits a few seconds only: with the deletion's own wait it stays under the web server's limit", async () => {
    const waits: unknown[] = [];
    const { service } = world({
      deleteAccount: async () => ({ ...DONE, mail: "address_gone" }),
      searchCustomers: async (_q: string, timeoutMs?: number) => {
        waits.push(timeoutMs);
        throw new DOMException("timed out", "TimeoutError");
      },
    });
    assert.equal(
      (await service.delete(ID, INPUT, "usr_7")).mail,
      "address_gone",
    );
    assert.deepEqual(waits, [LIVE_ACCOUNT_LOOKUP_MS]);
    assert.ok(ACCOUNT_DELETION_TIMEOUT_MS + LIVE_ACCOUNT_LOOKUP_MS < 50_000);
  });

  it("a word this version does not know is `other`, and the audit keeps the shop's own", async () => {
    const { service, log } = world({
      deleteAccount: async () => ({ ...DONE, mail: "switch_off" }),
    });
    assert.equal((await service.delete(ID, INPUT, "usr_7")).mail, "other");
    assert.match(JSON.stringify(log.at(-1)), /switch_off/);
  });

  for (const [name, deleteAccount, status, message, code] of [
    [
      "another address",
      failing(409, { code: "email_mismatch" }),
      409,
      /semmi nem törlődött/,
      undefined,
    ],
    [
      "points that moved meanwhile",
      failing(409, { type: "conflict" }),
      409,
      /ezért most nem törlődött\. Próbáld újra/,
      undefined,
    ],
    ["a guest", failing(400, { code: "no_account" }), 400, /vendég/, undefined],
    [
      "an unknown customer",
      failing(404, { type: "not_found" }),
      404,
      /Nincs ilyen vevő/,
      undefined,
    ],
    [
      "a shop without the endpoint",
      failing(404, "<pre>Cannot POST</pre>"),
      404,
      /ezt még nem tudja/,
      undefined,
    ],
    [
      "a refused key",
      failing(403, { type: "not_allowed" }),
      400,
      /visszautasította/,
      undefined,
    ],
    ["a shop error", failing(500, "x"), 503, /nem tudni/, "deletion_uncertain"],
    [
      "no answer",
      async () => {
        throw new DOMException("timed out", "TimeoutError");
      },
      503,
      /Indítsd újra/,
      "deletion_uncertain",
    ],
  ] as const)
    it(`${name}: ${status}, in our words, and the end is written`, async () => {
      const { service, log } = world({ deleteAccount });
      const told = await refusal(service.delete(ID, INPUT, "usr_7"));
      assert.equal(told.status, status);
      assert.match(told.message, message);
      assert.equal(told.code, code);
      assert.deepEqual(log.at(-1), [
        "audit",
        "webshop_account.deletion_failed",
        "usr_7",
        ID,
        { status },
      ]);
    });

  it("without a webshop there is nothing here", async () => {
    const { service } = world({ env: {} });
    assert.equal((await refusal(service.delete(ID, INPUT, "u"))).status, 404);
    assert.equal((await refusal(service.search("anna"))).status, 404);
  });
});

describe("the calls to the shop", () => {
  it("post the address and the staff member's id with the key, and stop waiting in time", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const client = new HttpMedusaAccountDeletionClient(
      { baseUrl: "https://shop.example.test", apiKey: "sk_x" },
      (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(DONE));
      }) as typeof fetch,
    );
    await client.deleteAccount(ID, { email: EMAIL, actor: "usr_7" });
    assert.equal(
      calls[0]!.url,
      `https://shop.example.test/admin/customers/${ID}/delete-account`,
    );
    assert.equal(calls[0]!.init.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
      email: EMAIL,
      actor: "usr_7",
    });
    const silent = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        // AbortSignal.timeout does not keep the process alive by itself, a real request's socket does
        const socket = setTimeout(() => undefined, 5_000);
        init.signal!.addEventListener("abort", () => {
          clearTimeout(socket);
          reject(init.signal!.reason);
        });
      })) as typeof fetch;
    const slow = new HttpMedusaAccountDeletionClient(
      { baseUrl: "https://shop.example.test", apiKey: "sk_x" },
      silent,
      20,
    );
    await assert.rejects(slow.deleteAccount(ID, { email: EMAIL, actor: "u" }), {
      name: "TimeoutError",
    });
    // the look-up brings its own, shorter wait
    const patient = new HttpMedusaAccountDeletionClient(
      { baseUrl: "https://shop.example.test", apiKey: "sk_x" },
      silent,
      60_000,
    );
    await assert.rejects(patient.searchCustomers("anna", 20), {
      name: "TimeoutError",
    });
  });
});

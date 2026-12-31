import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { PERMISSIONS } from "@acropora/types";

import { REQUIRED_PERMISSIONS_KEY } from "../auth/decorators/require-permissions.decorator.js";
import {
  parseUnasCustomerResponse,
  type UnasApiClient,
  type UnasPointsCustomer,
} from "../imports/unas/unas-api.client.js";
import type { UnasAuthService } from "../imports/unas/unas-auth.service.js";
import { UNAS_IMPORT_OFF_MESSAGE } from "../imports/unas/unas-import-switch.js";
import { CustomersController } from "./customers.controller.js";
import {
  customerOrderHref,
  type CustomersRepository,
} from "./customers.repository.js";
import { CustomerUnasPointsService } from "./customer-unas-points.service.js";
import { unasPointsOf } from "./unas-customer-sync/unas-customer-sync.repository.js";

/*
  THE CUSTOMERS' POINTS AND ORDERS ON THE WEBSHOP CUSTOMER PAGES (card 5cb844bf; acrobot 65361). WHAT TURNS RED:
  - the customer sync not reading `PointsAccount/Balance`, a missing balance saved as 0 (it is unknown), or an unreadable one
    stopping the sync (the till's own read refuses it, the sync must not);
  - a sync answer without a balance overwriting the saved one;
  - the refresh of one customer taking another UNAS account than the one the sync linked, guessing between two accounts on an
    address, saving an unknown balance, or writing to the UNAS (it only reads, and saves the mirror);
  - an order link to a page that does not show that channel's order;
  - the order list readable without orders.view, or the refresh without customers.manage.
*/

const customers = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Customers>${inner}</Customers>`;

describe("the customer sync reads the points balance", () => {
  it("takes PointsAccount/Balance; a missing or unreadable balance is unknown, and the sync goes on", () => {
    const parsed = parseUnasCustomerResponse(
      customers(
        "<Customer><Id>1</Id><PointsAccount><Balance>3520</Balance></PointsAccount></Customer>" +
          "<Customer><Id>2</Id></Customer>" +
          "<Customer><Id>3</Id><PointsAccount><Balance>12,5</Balance></PointsAccount></Customer>" +
          "<Customer><Id>4</Id><PointsAccount><Balance>902.7</Balance></PointsAccount></Customer>",
      ),
    );
    // 902.7 is a known balance (the UNAS keeps fractional points, acrobot 65561); 12,5 (a comma) is not a number the UNAS writes
    assert.deepEqual(
      parsed.map((row) => [row.externalId, row.pointsBalance]),
      [
        ["1", 3520],
        ["2", null],
        ["3", null],
        ["4", 902.7],
      ],
    );
  });

  it("saves a known balance with the time it was read, and nothing for an unknown one", () => {
    const at = new Date("2026-12-03T09:00:00.000Z");
    assert.deepEqual(unasPointsOf({ pointsBalance: 0 }, at), {
      unasPointsBalance: 0,
      unasPointsReadAt: at,
    });
    assert.equal(unasPointsOf({ pointsBalance: null }, at), null);
    assert.equal(unasPointsOf({}, at), null);
  });
});

/** The repository's points part, in memory: the customer, its UNAS link, and what was saved. */
function fakeCustomers(
  target: { email: string | null; unasExternalId: string | null } | null,
) {
  const saved: Array<[string, number, string]> = [];
  const repository = {
    unasPointsTarget: async () => target,
    saveUnasPoints: async (id: string, balance: number, readAt: Date) => {
      saved.push([id, balance, readAt.toISOString()]);
    },
  } as unknown as CustomersRepository;
  return { repository, saved };
}

/** The UNAS read; `fail` throws as a timeout does. Only `getCustomersByEmail` exists: a write would throw "not a function". */
function fakeUnas(accounts: UnasPointsCustomer[], fail = false) {
  const asked: string[] = [];
  const api = {
    getCustomersByEmail: async (token: string, email: string) => {
      asked.push(`${token} ${email}`);
      if (fail) throw new Error("timeout");
      return accounts;
    },
  } as unknown as UnasApiClient;
  const auth = { getToken: async () => "tok" } as unknown as UnasAuthService;
  return { api, auth, asked };
}

const account = (
  externalId: string,
  pointsBalance: number | null,
): UnasPointsCustomer => ({
  externalId,
  email: "vevo@example.test",
  pointsBalance,
});
const NOW = new Date("2026-12-03T09:30:00.000Z");

describe("refreshing one customer's balance", () => {
  it("reads the account the sync linked, even with two on the address, and saves the balance and the time", async () => {
    const { repository, saved } = fakeCustomers({
      email: "vevo@example.test",
      unasExternalId: "41704472",
    });
    const unas = fakeUnas([account("7", 999), account("41704472", 3520)]);
    const result = await new CustomerUnasPointsService(
      repository,
      unas.api,
      unas.auth,
    ).refresh("c1", NOW);
    assert.deepEqual(result, {
      balance: 3520,
      readAt: "2026-12-03T09:30:00.000Z",
    });
    assert.deepEqual(saved, [["c1", 3520, "2026-12-03T09:30:00.000Z"]]);
    assert.deepEqual(unas.asked, ["tok vevo@example.test"]);
  });

  it("without a link it takes the only account on the address, and refuses to choose between two", async () => {
    const one = fakeCustomers({
      email: "vevo@example.test",
      unasExternalId: null,
    });
    const single = fakeUnas([account("7", 120)]);
    assert.equal(
      (
        await new CustomerUnasPointsService(
          one.repository,
          single.api,
          single.auth,
        ).refresh("c1", NOW)
      ).balance,
      120,
    );
    const two = fakeCustomers({
      email: "vevo@example.test",
      unasExternalId: null,
    });
    const double = fakeUnas([account("7", 120), account("8", 5)]);
    await assert.rejects(
      new CustomerUnasPointsService(
        two.repository,
        double.api,
        double.auth,
      ).refresh("c1", NOW),
      ConflictException,
    );
    assert.deepEqual(two.saved, []);
  });

  it("saves nothing when the balance is unknown, the account is missing, or the UNAS is down", async () => {
    const cases: Array<[UnasPointsCustomer[], boolean, Function]> = [
      [[account("41704472", null)], false, ConflictException],
      [[account("7", 50)], false, ConflictException],
      [[], true, ServiceUnavailableException],
    ];
    for (const [accounts, fail, expected] of cases) {
      const { repository, saved } = fakeCustomers({
        email: "vevo@example.test",
        unasExternalId: "41704472",
      });
      const unas = fakeUnas(accounts, fail);
      await assert.rejects(
        new CustomerUnasPointsService(repository, unas.api, unas.auth).refresh(
          "c1",
          NOW,
        ),
        expected as never,
      );
      assert.deepEqual(saved, []);
    }
  });

  it("answers 404 for an unknown customer and 400 for one without an address, without asking the UNAS", async () => {
    for (const [target, expected] of [
      [null, NotFoundException],
      [{ email: null, unasExternalId: "1" }, BadRequestException],
    ] as const) {
      const unas = fakeUnas([account("1", 1)]);
      await assert.rejects(
        new CustomerUnasPointsService(
          fakeCustomers(target).repository,
          unas.api,
          unas.auth,
        ).refresh("c1", NOW),
        expected,
      );
      assert.deepEqual(unas.asked, []);
    }
  });

  // T7 (barracuda 77229): the page's Frissítés writes the UNAS balance into the OS; under UNAS_IMPORT=off it says the switch's
  // sentence (409), not a 503 "the UNAS does not answer", and it neither logs in to the UNAS nor saves anything
  it("under UNAS_IMPORT=off: the switch's 409, no UNAS call, nothing saved", async () => {
    const saved = process.env.UNAS_IMPORT;
    process.env.UNAS_IMPORT = "off";
    try {
      const customers = fakeCustomers({
        email: "vevo@example.test",
        unasExternalId: "41704472",
      });
      const unas = fakeUnas([account("41704472", 3520)]);
      await assert.rejects(
        new CustomerUnasPointsService(
          customers.repository,
          unas.api,
          unas.auth,
        ).refresh("c1", NOW),
        (error: unknown) =>
          error instanceof ConflictException &&
          error.message === UNAS_IMPORT_OFF_MESSAGE,
      );
      assert.deepEqual(unas.asked, []);
      assert.deepEqual(customers.saved, []);
    } finally {
      if (saved === undefined) delete process.env.UNAS_IMPORT;
      else process.env.UNAS_IMPORT = saved;
    }
  });
});

describe("the customer's orders", () => {
  it("link a UNAS order to the webshop order page and a till sale to the POS page; other channels have none", () => {
    assert.equal(customerOrderHref("UNAS", "so_1"), "/webshop/so_1");
    assert.equal(customerOrderHref("POS", "so_2"), "/pos/so_2");
    assert.equal(customerOrderHref("MANUAL", "so_3"), null);
  });

  it("are read with customers.view and orders.view; the refresh needs customers.manage; an unknown customer is 404", async () => {
    const permissions = (method: (...args: never[]) => unknown) =>
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, method);
    assert.deepEqual(permissions(CustomersController.prototype.orders), [
      PERMISSIONS.CUSTOMERS_VIEW,
      PERMISSIONS.ORDERS_VIEW,
    ]);
    assert.deepEqual(
      permissions(CustomersController.prototype.refreshUnasPoints),
      [PERMISSIONS.CUSTOMERS_MANAGE],
    );
    const controller = new CustomersController(
      {} as never,
      { orders: async () => null } as unknown as CustomersRepository,
      {} as never,
    );
    await assert.rejects(controller.orders("nincs"), NotFoundException);
  });
});

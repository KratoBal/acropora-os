import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";

import type {
  MedusaAdminClient,
  MedusaCustomerRef,
} from "../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../integrations/medusa/medusa-connection.types.js";
import type { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import type {
  MailSender,
  OutgoingMail,
} from "../notifications/mail/mail.port.js";
import { LoyaltyCardLinkService } from "./loyalty-card-link.service.js";
import type {
  LoyaltyCardCustomer,
  LoyaltyCardRepository,
} from "./loyalty-card.repository.js";

const CUSTOMER: LoyaltyCardCustomer = {
  id: "c1",
  customerNumber: "VEVO-00042",
  displayName: "Kiss Anna Mária",
  email: " anna@example.test ",
};

/** An in-memory repository: links by OS customer and by webshop customer, and the request rows. */
function fakeRepository(
  options: {
    customer?: LoyaltyCardCustomer | null;
    links?: Array<[string, string]>;
    /** The owner `link` reports, as if another click had linked it first. */
    raceOwner?: string;
  } = {},
) {
  const links = new Map<string, string>(options.links ?? []);
  const requests: Array<{
    id: string;
    customerId: string;
    email: string;
    requestedById: string;
    medusaCustomerId: string | null;
    sentAt: Date | null;
  }> = [];
  const repository = {
    customer: async (id: string) => {
      const customer =
        options.customer === undefined ? CUSTOMER : options.customer;
      return customer && customer.id === id ? customer : null;
    },
    linkedMedusaCustomer: async (customerId: string) =>
      [...links].find(([, owner]) => owner === customerId)?.[0] ?? null,
    customerOfMedusa: async (medusaId: string) => links.get(medusaId) ?? null,
    link: async (customerId: string, medusaId: string) => {
      if (options.raceOwner) return options.raceOwner;
      links.set(medusaId, customerId);
      return customerId;
    },
    recordRequest: async (input: {
      customerId: string;
      email: string;
      requestedById: string;
    }) => {
      const id = `r${requests.length + 1}`;
      requests.push({ id, ...input, medusaCustomerId: null, sentAt: null });
      return { id, requestedAt: new Date("2026-12-02T16:00:00.000Z") };
    },
    setRequestMedusaCustomer: async (id: string, medusaId: string) => {
      const row = requests.find((request) => request.id === id);
      assert.ok(row);
      row.medusaCustomerId = medusaId;
    },
    markRequestSent: async (id: string) => {
      const row = requests.find((request) => request.id === id);
      assert.ok(row);
      row.sentAt = new Date("2026-12-02T16:00:05.000Z");
      return row.sentAt;
    },
  } as unknown as LoyaltyCardRepository;
  return { repository, links, requests };
}

function fakeClient(found: MedusaCustomerRef[]) {
  const calls = {
    find: [] as Array<readonly string[]>,
    create: [] as Array<Record<string, unknown>>,
  };
  const client = {
    findCustomersByEmail: async (emails: readonly string[]) => {
      calls.find.push(emails);
      return found;
    },
    createCustomer: async (input: Record<string, unknown>) => {
      calls.create.push(input);
      return {
        id: "cus_new",
        email: String(input.email),
        has_account: false,
      };
    },
  } as unknown as MedusaAdminClient;
  return { client, calls };
}

const credentials = {
  resolve: async () => ({ apiKey: "k", source: "database", revision: "r" }),
} as unknown as MedusaCredentialProvider;

/** The mails the service handed to the sender; `fail` makes the sender throw, as a refused send does. */
function fakeMail(fail = false) {
  const sent: OutgoingMail[] = [];
  const sender: MailSender = {
    send: async (mail) => {
      if (fail) throw new Error("smtp down");
      sent.push(mail);
    },
  };
  return { sender, sent };
}

function service(
  repository: LoyaltyCardRepository,
  client: MedusaAdminClient,
  provider: MedusaCredentialProvider = credentials,
  mail: MailSender = fakeMail().sender,
) {
  return new LoyaltyCardLinkService(repository, provider, mail, () => client);
}

const guest = (id: string, email = "anna@example.test"): MedusaCustomerRef => ({
  id,
  email,
  has_account: false,
});
const registered = (
  id: string,
  email = "anna@example.test",
): MedusaCustomerRef => ({ id, email, has_account: true });

describe("LoyaltyCardLinkService.medusaCustomerFor", () => {
  it("returns the stored link without asking the webshop", async () => {
    const { repository } = fakeRepository({ links: [["cus_old", "c1"]] });
    const { client, calls } = fakeClient([registered("cus_other")]);
    const link = await service(repository, client).medusaCustomerFor("c1");
    assert.deepEqual(link, { medusaCustomerId: "cus_old", source: "linked" });
    assert.deepEqual(calls.find, []);
  });

  it("creates a webshop customer without an account when none has the address, and links it", async () => {
    const { repository, links } = fakeRepository();
    const { client, calls } = fakeClient([]);
    const link = await service(repository, client).medusaCustomerFor("c1");
    assert.deepEqual(link, { medusaCustomerId: "cus_new", source: "created" });
    assert.deepEqual(calls.find, [["anna@example.test"]]);
    assert.deepEqual(calls.create, [
      {
        email: "anna@example.test",
        metadata: { acropora_customer_number: "VEVO-00042" },
      },
    ]);
    assert.equal(links.get("cus_new"), "c1");
  });

  it("links the registered webshop customer with the same address, never a second one", async () => {
    const { repository, links } = fakeRepository();
    const { client, calls } = fakeClient([
      guest("cus_a"),
      registered("cus_reg", "Anna@Example.test"),
    ]);
    const link = await service(repository, client).medusaCustomerFor("c1");
    assert.deepEqual(link, {
      medusaCustomerId: "cus_reg",
      source: "registered",
    });
    assert.deepEqual(calls.create, []);
    assert.equal(links.get("cus_reg"), "c1");
  });

  it("links the guest with the smallest id when nobody registered with the address", async () => {
    const { repository } = fakeRepository();
    const { client, calls } = fakeClient([guest("cus_b"), guest("cus_a")]);
    const link = await service(repository, client).medusaCustomerFor("c1");
    assert.deepEqual(link, { medusaCustomerId: "cus_a", source: "guest" });
    assert.deepEqual(calls.create, []);
  });

  it("searches the original and the lower-case address, and creates with the lower-case one", async () => {
    const { repository } = fakeRepository({
      customer: { ...CUSTOMER, email: "Anna@Example.TEST" },
    });
    const { client, calls } = fakeClient([]);
    await service(repository, client).medusaCustomerFor("c1");
    assert.deepEqual(calls.find, [["Anna@Example.TEST", "anna@example.test"]]);
    assert.equal(calls.create[0]?.email, "anna@example.test");
  });

  it("ignores a webshop customer whose address only contains the searched one", async () => {
    const { repository } = fakeRepository();
    const { client } = fakeClient([guest("cus_x", "xanna@example.test")]);
    const link = await service(repository, client).medusaCustomerFor("c1");
    assert.deepEqual(link, { medusaCustomerId: "cus_new", source: "created" });
  });

  it("refuses to choose between two registered webshop customers", async () => {
    const { repository, links } = fakeRepository();
    const { client, calls } = fakeClient([
      registered("cus_1"),
      registered("cus_2"),
    ]);
    await assert.rejects(
      service(repository, client).medusaCustomerFor("c1"),
      ConflictException,
    );
    assert.deepEqual(calls.create, []);
    assert.equal(links.size, 0);
  });

  it("never takes a webshop customer already linked to another OS customer", async () => {
    const { repository, links } = fakeRepository({
      links: [["cus_reg", "c-other"]],
    });
    const { client, calls } = fakeClient([registered("cus_reg")]);
    await assert.rejects(
      service(repository, client).medusaCustomerFor("c1"),
      ConflictException,
    );
    assert.deepEqual(calls.create, []);
    assert.equal(links.get("cus_reg"), "c-other");
  });

  it("reports a conflict when another OS customer linked the same webshop customer in the meantime", async () => {
    const { repository } = fakeRepository({ raceOwner: "c-other" });
    const { client } = fakeClient([guest("cus_a")]);
    await assert.rejects(
      service(repository, client).medusaCustomerFor("c1"),
      ConflictException,
    );
  });

  it("refuses a customer without an e-mail address before asking the webshop", async () => {
    const { repository } = fakeRepository({
      customer: { ...CUSTOMER, email: "  " },
    });
    const { client, calls } = fakeClient([]);
    await assert.rejects(
      service(repository, client).medusaCustomerFor("c1"),
      BadRequestException,
    );
    assert.deepEqual(calls.find, []);
  });

  it("answers 404 for an unknown customer", async () => {
    const { repository } = fakeRepository();
    const { client } = fakeClient([]);
    await assert.rejects(
      service(repository, client).medusaCustomerFor("nope"),
      NotFoundException,
    );
  });

  it("answers 503 when the webshop connection is not set up", async () => {
    const { repository } = fakeRepository();
    const { client } = fakeClient([]);
    const broken = {
      resolve: async () => {
        throw new MedusaConnectionError("MEDUSA_CONNECTION_NOT_CONFIGURED");
      },
    } as unknown as MedusaCredentialProvider;
    await assert.rejects(
      service(repository, client, broken).medusaCustomerFor("c1"),
      ServiceUnavailableException,
    );
  });
});

describe("LoyaltyCardLinkService.request", () => {
  it("records who asked and when, links, mails the card, then marks the request sent", async () => {
    const { repository, requests } = fakeRepository();
    const { client } = fakeClient([guest("cus_a")]);
    const mail = fakeMail();
    const result = await service(
      repository,
      client,
      credentials,
      mail.sender,
    ).request("c1", "u1");
    assert.deepEqual(result, {
      requestId: "r1",
      requestedAt: "2026-12-02T16:00:00.000Z",
      sentAt: "2026-12-02T16:00:05.000Z",
      email: "anna@example.test",
      customerNumber: "VEVO-00042",
      medusaCustomerId: "cus_a",
      source: "guest",
    });
    assert.deepEqual(requests, [
      {
        id: "r1",
        customerId: "c1",
        email: "anna@example.test",
        requestedById: "u1",
        medusaCustomerId: "cus_a",
        sentAt: new Date("2026-12-02T16:00:05.000Z"),
      },
    ]);
    assert.equal(mail.sent.length, 1);
    assert.deepEqual(mail.sent[0]?.to, ["anna@example.test"]);
    assert.match(mail.sent[0]?.text ?? "", /VEVO-00042/);
    assert.equal(mail.sent[0]?.inlineImages?.length, 1);
  });

  it("sends from the card's own address when it is set", async () => {
    const { repository } = fakeRepository();
    const { client } = fakeClient([guest("cus_a")]);
    const mail = fakeMail();
    await new LoyaltyCardLinkService(
      repository,
      credentials,
      mail.sender,
      () => client,
      { LOYALTY_CARD_MAIL_FROM: "info@acropora.hu" },
    ).request("c1", "u1");
    assert.equal(mail.sent[0]?.from, '"Acropora" <info@acropora.hu>');
  });

  it("answers 502 when the card mail is refused, keeping the request and the link but no sentAt", async () => {
    const { repository, requests, links } = fakeRepository();
    const { client } = fakeClient([guest("cus_a")]);
    await assert.rejects(
      service(repository, client, credentials, fakeMail(true).sender).request(
        "c1",
        "u1",
      ),
      BadGatewayException,
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.medusaCustomerId, "cus_a");
    assert.equal(requests[0]?.sentAt, null);
    assert.equal(links.get("cus_a"), "c1");
  });

  it("sends no mail when the webshop link fails", async () => {
    const { repository } = fakeRepository();
    const { client } = fakeClient([registered("cus_1"), registered("cus_2")]);
    const mail = fakeMail();
    await assert.rejects(
      service(repository, client, credentials, mail.sender).request("c1", "u1"),
      ConflictException,
    );
    assert.equal(mail.sent.length, 0);
  });

  it("keeps the request row when the webshop link fails afterwards", async () => {
    const { repository, requests } = fakeRepository();
    const { client } = fakeClient([registered("cus_1"), registered("cus_2")]);
    await assert.rejects(
      service(repository, client).request("c1", "u1"),
      ConflictException,
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.medusaCustomerId, null);
  });

  it("records nothing for a customer without an e-mail address", async () => {
    const { repository, requests } = fakeRepository({
      customer: { ...CUSTOMER, email: null },
    });
    const { client } = fakeClient([]);
    await assert.rejects(
      service(repository, client).request("c1", "u1"),
      BadRequestException,
    );
    assert.equal(requests.length, 0);
  });
});

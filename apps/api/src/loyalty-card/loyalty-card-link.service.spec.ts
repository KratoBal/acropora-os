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
  MedusaCustomerDetail,
} from "../integrations/medusa/medusa-admin.client.js";
import { MedusaConnectionError } from "../integrations/medusa/medusa-connection.types.js";
import type { MedusaCredentialProvider } from "../integrations/medusa/medusa-credential.provider.js";
import { TicketMailError } from "../notifications/mail/gmail-mail.sender.js";
import type {
  MailSender,
  OutgoingMail,
} from "../notifications/mail/mail.port.js";
import {
  LOYALTY_CARD_TEXT_DEFAULTS,
  type LoyaltyCardTexts,
} from "@acropora/types";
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
    relinkMedusaCustomer: async (
      customerId: string,
      from: string,
      to: string,
    ) => {
      if (links.get(from) !== customerId) return { status: "stale" as const };
      const owner = links.get(to);
      if (owner) return { status: "taken" as const, owner };
      links.delete(from);
      links.set(to, customerId);
      return { status: "moved" as const };
    },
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

function fakeClient(
  found: MedusaCustomerDetail[],
  details: Record<string, MedusaCustomerDetail> = {},
  retrieveError?: Error,
) {
  const calls = {
    find: [] as Array<readonly string[]>,
    create: [] as Array<Record<string, unknown>>,
    retrieve: [] as string[],
  };
  const client = {
    retrieveCustomer: async (id: string) => {
      calls.retrieve.push(id);
      if (retrieveError) throw retrieveError;
      return details[id] ?? null;
    },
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

/** The card's switch on (`LOYALTY_CARD`): the default `process.env` of a test run leaves it off. */
const ON: NodeJS.ProcessEnv = { LOYALTY_CARD: "on" };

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
  return new LoyaltyCardLinkService(
    repository,
    provider,
    mail,
    () => client,
    ON,
  );
}

const guest = (
  id: string,
  email = "anna@example.test",
): MedusaCustomerDetail => ({
  id,
  email,
  has_account: false,
  metadata: null,
});
const registered = (
  id: string,
  email = "anna@example.test",
  // the shop's mark: the current address, lower-case
  metadata: Record<string, unknown> | null = {
    acropora_verified_email: email.toLowerCase(),
  },
): MedusaCustomerDetail => ({ id, email, has_account: true, metadata });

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

  it("an account whose address nobody confirmed is as if it were not there: the guest, or a new one", async () => {
    for (const metadata of [
      null,
      {},
      { storefront_locale: "en" },
      // the mark names an address the account no longer has
      { acropora_verified_email: "regi@example.test" },
      { acropora_verified_email: "" },
      { acropora_verified_email: true },
      { unas_identity: "something" },
    ]) {
      const account = registered("cus_reg", undefined, metadata);
      const { repository, links } = fakeRepository();
      const withGuest = fakeClient([account, guest("cus_a")]);
      assert.deepEqual(
        await service(repository, withGuest.client).medusaCustomerFor("c1"),
        { medusaCustomerId: "cus_a", source: "guest" },
        JSON.stringify(metadata),
      );
      assert.deepEqual([...links], [["cus_a", "c1"]]);
      const alone = fakeClient([account]);
      assert.deepEqual(
        await service(
          fakeRepository().repository,
          alone.client,
        ).medusaCustomerFor("c1"),
        { medusaCustomerId: "cus_new", source: "created" },
      );
    }
  });

  it("a customer brought over from the old shop needs no mark", async () => {
    for (const unas_identity of ["imported", "verified"]) {
      const { client } = fakeClient([
        registered("cus_reg", undefined, { unas_identity }),
      ]);
      assert.deepEqual(
        await service(fakeRepository().repository, client).medusaCustomerFor(
          "c1",
        ),
        { medusaCustomerId: "cus_reg", source: "registered" },
      );
    }
  });

  it("two accounts with the address: only the confirmed one counts", async () => {
    const { client } = fakeClient([
      registered("cus_x", undefined, null),
      registered("cus_reg"),
    ]);
    assert.deepEqual(
      await service(fakeRepository().repository, client).medusaCustomerFor(
        "c1",
      ),
      { medusaCustomerId: "cus_reg", source: "registered" },
    );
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

  it("puts the Wallet links into the card mail, and a Wallet failure does not stop the card", async () => {
    const { repository } = fakeRepository();
    const { client } = fakeClient([guest("cus_a")]);
    const mail = fakeMail();
    const asked: string[] = [];
    await new LoyaltyCardLinkService(
      repository,
      credentials,
      mail.sender,
      () => client,
      ON,
      {
        forCustomer: async (id: string) => {
          asked.push(id);
          return { apple: "https://os.test/w/apple/t", google: null };
        },
      },
    ).request("c1", "u1");
    assert.deepEqual(asked, ["c1"]);
    assert.match(mail.sent[0]?.html ?? "", /https:\/\/os\.test\/w\/apple\/t/);

    const failing = fakeMail();
    const { repository: again } = fakeRepository();
    const result = await new LoyaltyCardLinkService(
      again,
      credentials,
      failing.sender,
      () => client,
      ON,
      {
        forCustomer: async () => {
          throw new Error("signing key missing");
        },
      },
    ).request("c1", "u1");
    assert.equal(failing.sent.length, 1);
    assert.doesNotMatch(failing.sent[0]?.html ?? "", /Wallet/);
    assert.equal(typeof result.sentAt, "string");
  });

  it("the card mail carries the card's wording: the staff's texts, and the texts of today when there is no store", async () => {
    const { client } = fakeClient([guest("cus_a")]);
    const send = async (
      cardTexts: { resolved: () => Promise<LoyaltyCardTexts> } | null,
    ) => {
      const { repository } = fakeRepository();
      const mail = fakeMail();
      await new LoyaltyCardLinkService(
        repository,
        credentials,
        mail.sender,
        () => client,
        ON,
        null,
        cardTexts,
      ).request("c1", "u1");
      return mail.sent[0]!;
    };
    const build = (texts: Record<string, string> | null) =>
      texts
        ? {
            resolved: async () => ({
              ...LOYALTY_CARD_TEXT_DEFAULTS,
              ...texts,
            }),
          }
        : null;
    const own = await send(
      build({
        "loyaltyCard.mail.subject": "TARGY-X",
        "loyaltyCard.mail.greeting": "UDV-X",
      }),
    );
    assert.equal(own.subject, "TARGY-X");
    assert.match(own.html ?? "", /<p>UDV-X<\/p>/);
    const today = await send(null);
    assert.equal(today.subject, "Az Acropora digitális törzskártyád");
    assert.match(today.html ?? "", /<p>Szia!<\/p>/);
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
      { ...ON, LOYALTY_CARD_MAIL_FROM: "info@acropora.hu" },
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

  it("names the failing step and kind in the 502, never the failure's text (acrobot 65189)", async () => {
    const answer = async (
      sender: MailSender,
      customer?: Partial<LoyaltyCardCustomer>,
    ) => {
      const { repository } = fakeRepository(
        customer ? { customer: { ...CUSTOMER, ...customer } } : {},
      );
      const { client } = fakeClient([guest("cus_a")]);
      const error = await service(repository, client, credentials, sender)
        .request("c1", "u1")
        .then(
          () => null,
          (e: unknown) => e,
        );
      assert.ok(error instanceof BadGatewayException);
      return error.getResponse() as {
        message: string;
        failure: { stage: string; kind: string };
      };
    };

    const notConfigured = await answer({
      send: async () => {
        throw new TicketMailError("TICKET_MAIL_NOT_CONFIGURED");
      },
    });
    assert.deepEqual(notConfigured.failure, {
      stage: "mail",
      kind: "TICKET_MAIL_NOT_CONFIGURED",
    });
    assert.match(notConfigured.message, /kártya levele nem ment ki/);

    const leaky = await answer({
      send: async () => {
        throw new TypeError("token=s3cr3t for anna@example.test");
      },
    });
    assert.deepEqual(leaky.failure, { stage: "mail", kind: "TypeError" });
    assert.doesNotMatch(JSON.stringify(leaky), /s3cr3t|anna@example/);

    // a customer number too long for the QR fails before any mail is built
    const qr = await answer(fakeMail().sender, {
      customerNumber: "X".repeat(200),
    });
    assert.deepEqual(qr.failure, { stage: "qr", kind: "Error" });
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

/**
 * A REGISZTRÁCIÓ ÁTVITTE A VENDÉG PONTJAIT, A KÖTÉS KÖVETI (commerce #925, e295215d). MI PIROSÍT: ha a kötés a vendégen marad, miután a
 * webshop `merged_into`-t írt rá (a jóváírás és az egyenleg a vendégre menne); ha a regisztrált egy másik OS-vevőé, de a kötés mégis
 * mozog (idegen vevőre vinne); ha egy érvénytelen jelzés (nincs fiók, más e-mail-cím) átköt; ha az ismétlés újra ír; ha egy kiesett
 * webshop eltörné a feloldást; vagy ha minden feloldás kérdez a webshoptól a gyorsítótár helyett.
 */
describe("LoyaltyCardLinkService: following the guest's merged_into", () => {
  const guestDetail = (
    over: Partial<MedusaCustomerDetail> = {},
  ): MedusaCustomerDetail => ({
    id: "cus_guest",
    email: "Anna@Example.test",
    has_account: false,
    metadata: {
      merged_into: "cus_reg",
      acropora_customer_number: "VEVO-00042",
    },
    ...over,
  });
  const regDetail = (
    over: Partial<MedusaCustomerDetail> = {},
  ): MedusaCustomerDetail => ({
    id: "cus_reg",
    email: "anna@example.test",
    has_account: true,
    metadata: { acropora_verified_email: "anna@example.test" },
    ...over,
  });
  const details = (guest = guestDetail(), reg = regDetail()) => ({
    cus_guest: guest,
    cus_reg: reg,
  });

  it("moves the link from the guest to the registered customer, in the lookup and in the full resolution, and logs nothing else", async () => {
    const { repository, links } = fakeRepository({
      links: [["cus_guest", "c1"]],
    });
    const { client, calls } = fakeClient([], details());
    const svc = service(repository, client);
    assert.equal(await svc.existingLink("c1"), "cus_reg");
    assert.equal(links.get("cus_reg"), "c1");
    assert.equal(
      links.has("cus_guest"),
      false,
      "the guest's row moved, it was not copied",
    );
    assert.deepEqual(calls.retrieve, ["cus_guest", "cus_reg"]);
    // the full resolution reads the moved link, and the registered customer is not merged into anything
    assert.deepEqual(await svc.medusaCustomerFor("c1"), {
      medusaCustomerId: "cus_reg",
      source: "linked",
    });
  });

  it("is idempotent: the second resolution finds the link already on the registered customer and moves nothing", async () => {
    const { repository } = fakeRepository({ links: [["cus_guest", "c1"]] });
    const { client } = fakeClient([], details());
    const svc = service(repository, client);
    await svc.existingLink("c1");
    // a different process: no cache, but the link is already moved, and the registered customer has an account
    const other = service(repository, fakeClient([], details()).client);
    assert.equal(await other.existingLink("c1"), "cus_reg");
    assert.equal(await other.existingLink("c1"), "cus_reg");
  });

  it("does not move when the registered customer belongs to ANOTHER OS customer: 409, the link stays", async () => {
    const { repository, links } = fakeRepository({
      links: [
        ["cus_guest", "c1"],
        ["cus_reg", "c2"],
      ],
    });
    const { client } = fakeClient([], details());
    await assert.rejects(
      () => service(repository, client).existingLink("c1"),
      ConflictException,
    );
    assert.equal(links.get("cus_guest"), "c1");
    assert.equal(links.get("cus_reg"), "c2");
  });

  it("an invalid signal changes nothing: no account on the target, an address nobody confirmed, another address, a missing target, a self reference", async () => {
    for (const bad of [
      details(guestDetail(), regDetail({ has_account: false })),
      details(guestDetail(), regDetail({ metadata: null })),
      details(guestDetail(), regDetail({ email: "masvalaki@example.test" })),
      { cus_guest: guestDetail() },
      details(guestDetail({ metadata: { merged_into: "cus_guest" } })),
    ]) {
      const { repository, links } = fakeRepository({
        links: [["cus_guest", "c1"]],
      });
      const { client } = fakeClient([], bad);
      assert.equal(
        await service(repository, client).existingLink("c1"),
        "cus_guest",
      );
      assert.equal(links.get("cus_guest"), "c1");
    }
  });

  it("a guest without the signal, or a registered link, is left alone", async () => {
    const { repository } = fakeRepository({ links: [["cus_guest", "c1"]] });
    const { client } = fakeClient([], {
      cus_guest: guestDetail({ metadata: null }),
    });
    assert.equal(
      await service(repository, client).existingLink("c1"),
      "cus_guest",
    );
    const registeredLink = fakeRepository({ links: [["cus_reg", "c1"]] });
    const { client: other, calls } = fakeClient([], details());
    assert.equal(
      await service(registeredLink.repository, other).existingLink("c1"),
      "cus_reg",
    );
    assert.deepEqual(
      calls.retrieve,
      ["cus_reg"],
      "only the link itself is read",
    );
  });

  it("an unreachable webshop does not break the resolution: the link stays on the old id", async () => {
    const { repository, links } = fakeRepository({
      links: [["cus_guest", "c1"]],
    });
    const { client } = fakeClient([], {}, new Error("ECONNRESET"));
    assert.equal(
      await service(repository, client).existingLink("c1"),
      "cus_guest",
    );
    assert.equal(links.get("cus_guest"), "c1");
  });

  it("asks the webshop only once within the cache window for a link that is not merged, and again after it", async () => {
    const { repository } = fakeRepository({ links: [["cus_guest", "c1"]] });
    const { client, calls } = fakeClient([], {
      cus_guest: guestDetail({ metadata: null }),
    });
    const svc = service(repository, client);
    const realNow = Date.now;
    let clock = 1_000_000;
    Date.now = () => clock;
    try {
      await svc.existingLink("c1");
      await svc.existingLink("c1");
      assert.equal(
        calls.retrieve.length,
        1,
        "the second call came from the cache",
      );
      clock += LoyaltyCardLinkService.MERGE_CHECK_TTL_MS + 1;
      await svc.existingLink("c1");
      assert.equal(calls.retrieve.length, 2, "after the window it asks again");
    } finally {
      Date.now = realNow;
    }
  });

  it("a stuck conflict (the registered customer is another OS customer's) is remembered for two minutes: the same 409 with no webshop call and no second try, then it asks again", async () => {
    const { repository, links } = fakeRepository({
      links: [
        ["cus_guest", "c1"],
        ["cus_reg", "c2"],
      ],
    });
    const { client, calls } = fakeClient([], details());
    let relinks = 0;
    const counted = repository as unknown as {
      relinkMedusaCustomer: (...args: unknown[]) => Promise<unknown>;
    };
    const original = counted.relinkMedusaCustomer.bind(counted);
    counted.relinkMedusaCustomer = (...args) => {
      relinks += 1;
      return original(...args);
    };
    const svc = service(repository, client);
    const realNow = Date.now;
    let clock = 5_000_000;
    Date.now = () => clock;
    try {
      await assert.rejects(() => svc.existingLink("c1"), ConflictException);
      const asked = calls.retrieve.length;
      await assert.rejects(() => svc.existingLink("c1"), ConflictException);
      await assert.rejects(() => svc.existingLink("c1"), ConflictException);
      assert.equal(calls.retrieve.length, asked, "no further webshop call");
      assert.equal(relinks, 1, "no further database try");
      clock += LoyaltyCardLinkService.MERGE_TAKEN_TTL_MS + 1;
      await assert.rejects(() => svc.existingLink("c1"), ConflictException);
      assert.equal(relinks, 2, "after the window it tries again");
      assert.equal(links.get("cus_guest"), "c1", "the link never moved");
    } finally {
      Date.now = realNow;
    }
  });

  it("a webshop that is down is remembered for half a minute: the link stays, no call in the window, then it tries again", async () => {
    const { repository } = fakeRepository({ links: [["cus_guest", "c1"]] });
    const { client, calls } = fakeClient([], {}, new Error("ECONNRESET"));
    const svc = service(repository, client);
    const realNow = Date.now;
    let clock = 9_000_000;
    Date.now = () => clock;
    try {
      assert.equal(await svc.existingLink("c1"), "cus_guest");
      assert.equal(await svc.existingLink("c1"), "cus_guest");
      assert.equal(
        calls.retrieve.length,
        1,
        "the second call came from the memory",
      );
      clock += LoyaltyCardLinkService.MERGE_DOWN_TTL_MS + 1;
      assert.equal(await svc.existingLink("c1"), "cus_guest");
      assert.equal(calls.retrieve.length, 2, "after the window it asks again");
    } finally {
      Date.now = realNow;
    }
  });

  it("existingLink is null without a link and never creates one", async () => {
    const { repository } = fakeRepository();
    const { client, calls } = fakeClient([], details());
    assert.equal(await service(repository, client).existingLink("c1"), null);
    assert.deepEqual(calls.create, []);
    assert.deepEqual(calls.retrieve, []);
  });
});

describe("UNAS mode: the card without a webshop customer (acrobot 65354)", () => {
  /** `POS_LOYALTY_UNAS=on` under the card: the points live on the UNAS balance by e-mail address. */
  const UNAS_MODE: NodeJS.ProcessEnv = {
    LOYALTY_CARD: "on",
    POS_LOYALTY_UNAS: "on",
  };
  /** A webshop that must not be asked: every call is recorded, and the credentials would throw. */
  const untouchable = () => {
    const { client, calls } = fakeClient([guest("cus_a")]);
    let resolved = 0;
    const provider = {
      resolve: async () => {
        resolved += 1;
        throw new MedusaConnectionError(
          "MEDUSA_CONNECTION_CONFIGURATION_MISSING",
        );
      },
    } as unknown as MedusaCredentialProvider;
    return { client, calls, provider, resolved: () => resolved };
  };

  it("mails the card with the number and the QR, records the request as sent, and never asks or writes the webshop", async () => {
    const { repository, requests } = fakeRepository();
    const webshop = untouchable();
    const mail = fakeMail();
    const result = await new LoyaltyCardLinkService(
      repository,
      webshop.provider,
      mail.sender,
      () => webshop.client,
      UNAS_MODE,
    ).request("c1", "u1");
    assert.deepEqual(result, {
      requestId: "r1",
      requestedAt: "2026-12-02T16:00:00.000Z",
      sentAt: "2026-12-02T16:00:05.000Z",
      email: "anna@example.test",
      customerNumber: "VEVO-00042",
      medusaCustomerId: null,
      source: "unas",
    });
    assert.deepEqual(webshop.calls, { find: [], create: [], retrieve: [] });
    assert.equal(webshop.resolved(), 0);
    assert.equal(requests[0]?.medusaCustomerId, null);
    assert.equal(mail.sent.length, 1);
    assert.match(mail.sent[0]?.text ?? "", /VEVO-00042/);
    assert.equal(mail.sent[0]?.inlineImages?.length, 1);
  });

  it("ignores a stored webshop link too: no merge check, no call", async () => {
    const { repository } = fakeRepository({ links: [["cus_old", "c1"]] });
    const webshop = untouchable();
    const result = await new LoyaltyCardLinkService(
      repository,
      webshop.provider,
      fakeMail().sender,
      () => webshop.client,
      UNAS_MODE,
    ).request("c1", "u1");
    assert.equal(result.source, "unas");
    assert.deepEqual(webshop.calls, { find: [], create: [], retrieve: [] });
  });

  it("the UNAS switch alone, under a card that is off, changes nothing: 404, no mail", async () => {
    const { repository, requests } = fakeRepository();
    const webshop = untouchable();
    const mail = fakeMail();
    await assert.rejects(
      new LoyaltyCardLinkService(
        repository,
        webshop.provider,
        mail.sender,
        () => webshop.client,
        { POS_LOYALTY_UNAS: "on" },
      ).request("c1", "u1"),
      NotFoundException,
    );
    assert.equal(requests.length, 0);
    assert.equal(mail.sent.length, 0);
  });
});

describe("LOYALTY_CARD off (the live default until the release, acrobot 65143)", () => {
  it("records nothing, links nothing and mails nothing, answering 404", async () => {
    const { repository, requests, links } = fakeRepository();
    const { client, calls } = fakeClient([]);
    const mail = fakeMail();
    for (const env of [{}, { LOYALTY_CARD: "off" }, { LOYALTY_CARD: "true" }]) {
      const off = new LoyaltyCardLinkService(
        repository,
        credentials,
        mail.sender,
        () => client,
        env,
      );
      await assert.rejects(off.request("c1", "u1"), NotFoundException);
      await assert.rejects(off.medusaCustomerFor("c1"), NotFoundException);
    }
    assert.equal(requests.length, 0);
    assert.equal(links.size, 0);
    assert.deepEqual(calls.find, []);
    assert.equal(mail.sent.length, 0);
  });
});

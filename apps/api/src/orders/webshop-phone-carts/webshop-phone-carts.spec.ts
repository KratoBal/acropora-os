import "reflect-metadata";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EMPTY_PHONE_CART_ADDRESS,
  phoneCartContactErrors,
  type AuthenticatedUser,
  type WebshopPhoneCartCreateInput,
} from "@acropora/types";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { MedusaAdminHttpError } from "../../integrations/medusa/medusa-admin.client.js";
import {
  HttpMedusaPhoneCartClient,
  PHONE_CART_TIMEOUT_MS,
  type MedusaPhoneCart,
  type MedusaPhoneCartClient,
} from "./webshop-phone-carts.client.js";
import { PhoneCartCreateDto } from "./webshop-phone-carts.dto.js";
import type {
  PhoneCartStep,
  WebshopPhoneCartsRepository,
} from "./webshop-phone-carts.repository.js";
import {
  refusalSentence,
  toMedusaAddress,
  toPhoneCart,
  toPhoneCartCustomer,
  toPhoneCartVariants,
} from "./webshop-phone-carts.rules.js";
import { WebshopPhoneCartsService } from "./webshop-phone-carts.service.js";

const NOW = new Date("2027-01-10T09:00:00.000Z");
const user = {
  id: "cmuser1",
  email: "luca@acropora.local",
  displayName: "Luca",
} as AuthenticatedUser;

const shopCart = (over: Partial<MedusaPhoneCart> = {}): MedusaPhoneCart => ({
  id: "cart_1",
  email: "vevo@pelda.hu",
  completed_at: null,
  items: [
    {
      id: "li_1",
      product_title: "Só",
      variant_title: "20 kg",
      title: "20 kg",
      quantity: 2,
      unit_price: 15000,
      total: 30000,
    },
  ],
  item_total: 30000,
  shipping_address: {
    last_name: "Minta",
    first_name: "Éva",
    address_1: "Fő utca 1.",
    address_2: "2. emelet",
    city: "Vác",
    postal_code: "2600",
    phone: "+36301234567",
    country_code: "hu",
  },
  account_bound: false,
  has_payment_session: false,
  link: null,
  ...over,
});

const address = {
  ...EMPTY_PHONE_CART_ADDRESS,
  lastName: "Minta",
  postalCode: "2600",
};
const input = (
  over: Partial<WebshopPhoneCartCreateInput> = {},
): WebshopPhoneCartCreateInput => ({
  email: " Vevo@Pelda.hu ",
  customerId: null,
  address,
  items: [{ variantId: "variant_1", quantity: 2 }],
  ...over,
});

const refused = (status: number, body: unknown) =>
  new MedusaAdminHttpError(
    status,
    typeof body === "string" ? body : JSON.stringify(body),
  );

function setup(client: Partial<MedusaPhoneCartClient>) {
  const steps: { userId: string; cartId: string; step: PhoneCartStep }[] = [];
  const state = { auditFails: false, asked: 0 };
  const repository = {
    record: async (userId: string, cartId: string, step: PhoneCartStep) => {
      if (state.auditFails) throw new Error("no database");
      steps.push({ userId, cartId, step });
    },
    catalogSkus: async (query: string) =>
      (
        ({ krill: ["KR-2", "KR-1", "KR-3"], draft: ["KR-3"] }) as Record<
          string,
          string[]
        >
      )[query] ?? [],
    names: async (ids: string[]) =>
      new Map(ids.map((id) => [id, `Név ${id}`] as const)),
    lastCreated: async () =>
      ["cart_1", "cart_2"].map((id) => ({
        id,
        createdAt: NOW,
        createdByName: "Luca",
      })),
  } as unknown as WebshopPhoneCartsRepository;
  const service = new WebshopPhoneCartsService(
    async () => {
      state.asked += 1;
      return client as MedusaPhoneCartClient;
    },
    repository,
    () => NOW,
  );
  return { service, steps, state };
}

const messageOf = async (run: Promise<unknown>) => {
  try {
    await run;
  } catch (error) {
    const { message, status } = error as { message: string; status: number };
    return { message, status };
  }
  assert.fail("it should have been refused");
};

describe("the shop's refusals in Hungarian", () => {
  const sentence = (message: string, code = "not_allowed") =>
    refusalSentence(JSON.stringify({ type: code, message }));

  it("a unique piece: held with its name and time, busy, and over the cart's limit", () => {
    const held = sentence(
      `unique_piece_held:${JSON.stringify([{ title: "Kék Acropora", handle: null, until: "2027-01-10T09:25:00.000Z" }])}`,
    )!;
    assert.match(held, /másik vevő kosarában/);
    assert.match(held, /Kék Acropora/);
    assert.match(held, /10:25/, "Budapest time");
    assert.match(
      sentence(
        `unique_piece_busy:${JSON.stringify([{ title: "Kék Acropora" }])}`,
      )!,
      /épp most teszi kosárba más is\. Erről van szó: Kék Acropora\. Próbáld újra/,
    );
    assert.match(sentence('cart_hold_limit:{"max":5}')!, /legfeljebb 5 egyedi/);
    for (const broken of [
      "unique_piece_held:",
      "unique_piece_held:{}",
      "cart_hold_limit:[]",
    ]) {
      const text = sentence(broken)!;
      assert.doesNotMatch(text, /unique_|cart_hold|undefined|Invalid/);
      assert.match(text, /egyedi darab/);
    }
  });

  it("a lock another request holds, in both of its forms", () => {
    for (const message of [
      "The request conflicted with another request. You may retry the request with the provided Idempotency-Key.",
      "Timed-out acquiring lock.",
    ])
      assert.match(sentence(message, "conflict")!, /Próbáld újra egy perc/);
  });

  it("Medusa's own English ones, and nothing English goes through", () => {
    assert.match(
      sentence("Some variant does not have the required inventory")!,
      /nincs ennyi a bolt készletén/,
    );
    assert.match(
      sentence("Variants with IDs variant_1 do not have a price")!,
      /nincs ára/,
    );
    assert.match(
      sentence(
        "Variants variant_1 do not exist or belong to a product that is not published",
      )!,
      /nincs közzétéve/,
    );
    assert.match(
      sentence("Country with code us is not within region Europe")!,
      /nem szállít/,
    );
    assert.equal(sentence("Something unexpected"), null);
    assert.equal(refusalSentence("<html>Bad request</html>"), null);
  });

  it("the shop's own Hungarian sentence goes on as it is", () => {
    const own = "Só: egy rendelésbe legfeljebb 10 darab tehető.";
    assert.equal(sentence(own), own);
  });
});

describe("the cart as the OS shows it", () => {
  const link = {
    sent_at: "2027-01-09T09:00:00.000Z",
    sent_by: "cmuser1",
    expires_at: "2027-01-15T09:00:00.000Z",
    valid: true,
    locked: false,
  };
  const names = new Map([["cmuser1", "Luca"]]);

  it("the lines, the address in one line, and who sent the link", () => {
    const cart = toPhoneCart(shopCart({ link }), names, NOW);
    assert.deepEqual(cart.lines, [
      {
        id: "li_1",
        title: "Só · 20 kg",
        quantity: 2,
        unitPrice: 15000,
        total: 30000,
      },
    ]);
    assert.equal(cart.address.line1, "Fő utca 1. 2. emelet");
    assert.deepEqual(cart.link, {
      state: "live",
      sentAt: link.sent_at,
      sentByName: "Luca",
      expiresAt: link.expires_at,
    });
    assert.equal(cart.ordered, false);
  });

  it("a link that does not open says why; a correction counts before the rest", () => {
    const state = (over: Partial<typeof link>) =>
      toPhoneCart(shopCart({ link: { ...link, ...over } }), names, NOW).link!
        .state;
    assert.equal(state({ valid: false, locked: true }), "stopped");
    assert.equal(state({ locked: true }), "locked");
    assert.equal(state({ expires_at: "2027-01-10T08:59:59.000Z" }), "expired");
  });

  it("a single-variant product is named once", () => {
    const title = (product_title: string, variant_title: string) =>
      toPhoneCart(
        shopCart({
          items: [{ ...shopCart().items[0]!, product_title, variant_title }],
        }),
        names,
        NOW,
      ).lines[0]!.title;
    assert.equal(title("Só", "Default variant"), "Só");
    assert.equal(title("Só", "Só"), "Só");
  });

  it("the address goes out whole, with its country, and without empty fields", () => {
    assert.deepEqual(
      toMedusaAddress({ ...address, countryCode: "SK", city: "  " }),
      { last_name: "Minta", postal_code: "2600", country_code: "sk" },
    );
  });

  it("an account's default delivery address is the starting one; an unpublished product is not offered", () => {
    const row = {
      id: "cus_1",
      email: "a@b.hu",
      first_name: "Éva",
      last_name: "Minta",
      company_name: null,
      has_account: true,
    };
    const customer = toPhoneCartCustomer({
      ...row,
      addresses: [{ city: "Vác" }, { city: "Eger", is_default_shipping: true }],
    });
    assert.equal(customer.name, "Minta Éva");
    assert.equal(customer.address?.city, "Eger");
    assert.equal(toPhoneCartCustomer(row).address, null);
    const variant = (id: string, status: string) => ({
      id,
      title: "Default variant",
      sku: `SKU-${id}`,
      product: { title: "Só", status },
    });
    assert.deepEqual(
      toPhoneCartVariants([variant("v1", "published"), variant("v2", "draft")]),
      [{ variantId: "v1", title: "Só", sku: "SKU-v1" }],
    );
  });
});

describe("what the service asks from the shop", () => {
  it("a product is found by its name; one not on sale in the shop is not offered", async () => {
    const row = (sku: string, title: string, status = "published") => ({
      id: `v-${sku}`,
      title: "Default variant",
      sku,
      product: { title, status },
    });
    const { service } = setup({
      searchVariantsBySku: async (skus) =>
        [
          row("KR-1", "Krill 500 g"),
          row("KR-2", "Krill 100 g"),
          row("KR-3", "Krill, draft", "draft"),
        ].filter(({ sku }) => skus.includes(sku)),
      searchVariants: async () => [
        row("FISH", "A fish that eats it"),
        row("OLD", "A draft", "draft"),
      ],
    });
    const titles = async (query: string) =>
      (await service.searchVariants(query)).map((option) => option.title);
    assert.deepEqual(await titles("krill"), ["Krill 100 g", "Krill 500 g"]);
    assert.deepEqual(await titles("eats"), ["A fish that eats it"]);
    // named so, but only as a draft: the shop's own search answers
    assert.deepEqual(await titles("draft"), ["A fish that eats it"]);
    assert.deepEqual(await titles(" k "), []);
  });

  it("a guest's cart: lower-case e-mail, no customer, the actor is the user's id, and the log holds no personal data", async () => {
    const sent: unknown[] = [];
    const { service, steps } = setup({
      create: async (body) => {
        sent.push(body);
        return shopCart();
      },
    });
    const cart = await service.create(input(), user);
    assert.equal(cart.id, "cart_1");
    assert.deepEqual(sent, [
      {
        actor: "cmuser1",
        email: "vevo@pelda.hu",
        shipping_address: {
          last_name: "Minta",
          postal_code: "2600",
          country_code: "hu",
        },
        items: [{ variant_id: "variant_1", quantity: 2 }],
      },
    ]);
    assert.deepEqual(steps, [
      {
        userId: "cmuser1",
        cartId: "cart_1",
        step: { action: "created", account: false, items: 1 },
      },
    ]);
  });

  it("a picked account goes by its id only; both or neither is refused without asking the shop", async () => {
    const sent: { email?: string; customer_id?: string }[] = [];
    const { service, state } = setup({
      create: async (body) => {
        sent.push(body);
        return shopCart();
      },
    });
    await service.create(input({ email: null, customerId: "cus_1" }), user);
    assert.equal(sent[0]!.customer_id, "cus_1");
    assert.ok(!("email" in sent[0]!));
    for (const both of [input({ customerId: "cus_1" }), input({ email: null })])
      assert.equal((await messageOf(service.create(both, user))).status, 400);
    assert.equal(
      (
        await messageOf(
          service.create(input({ address: EMPTY_PHONE_CART_ADDRESS }), user),
        )
      ).status,
      400,
    );
    assert.equal(state.asked, 1);
  });

  it("a refusal is a sentence and leaves no log row", async () => {
    const { service, steps } = setup({
      addItem: async () => {
        throw refused(400, {
          message: "Some variant does not have the required inventory",
        });
      },
      setLine: async () => {
        throw refused(400, { message: "Something unexpected" });
      },
    });
    const item = { variantId: "variant_1", quantity: 1 };
    assert.deepEqual(await messageOf(service.addItem("cart_1", item, user)), {
      message: "Ebből a termékből most nincs ennyi a bolt készletén.",
      status: 422,
    });
    assert.deepEqual(
      await messageOf(service.setLine("cart_1", "li_1", 3, user)),
      {
        message: "A webshop elutasította a kérést (HTTP 400).",
        status: 422,
      },
    );
    assert.deepEqual(steps, []);
  });

  it("no usable answer to a write: the sentence says it may have happened", async () => {
    for (const failure of [
      refused(502, "Bad Gateway"),
      new TypeError("fetch failed"),
      new DOMException("The operation timed out", "TimeoutError"),
    ]) {
      const fail = async () => {
        throw failure;
      };
      const { service } = setup({
        create: fail,
        addItem: fail,
        setLine: fail,
        changeContact: fail,
        sendLink: fail,
        get: fail,
      });
      const item = { variantId: "variant_1", quantity: 1 };
      const contact = { email: null, address };
      const answers = {
        create: await messageOf(service.create(input(), user)),
        add: await messageOf(service.addItem("cart_1", item, user)),
        set: await messageOf(service.setLine("cart_1", "li_1", 0, user)),
        contact: await messageOf(
          service.changeContact("cart_1", contact, user),
        ),
        link: await messageOf(service.sendLink("cart_1", user)),
      };
      assert.deepEqual(
        Object.values(answers).map((one) => one.status),
        [503, 503, 503, 503, 503],
      );
      assert.match(answers.create.message, /nem tudjuk, létrejött-e/);
      for (const one of [answers.add, answers.set, answers.contact])
        assert.match(one.message, /nem tudjuk, megtörtént-e/);
      assert.match(answers.link.message, /nem tudjuk, elment-e/);
      const read = await messageOf(service.get("cart_1"));
      assert.doesNotMatch(
        read.message,
        /nem tudjuk/,
        "a reading changes nothing",
      );
    }
  });

  it("before anything is typed: only a shop without the endpoints is not ready; no such cart, or no answer, is not that", async () => {
    const ready = (failure: Error) =>
      setup({
        get: async () => {
          throw failure;
        },
      }).service.ready();
    assert.deepEqual(
      await ready(refused(404, "<pre>Cannot GET /admin/staff-carts/x</pre>")),
      { ready: false },
    );
    assert.deepEqual(
      await ready(refused(404, { message: "Nincs ilyen telefonos kosár." })),
      { ready: true },
    );
    for (const failure of [
      new TypeError("fetch failed"),
      new DOMException("The operation timed out.", "TimeoutError"),
      refused(502, "Bad gateway"),
    ])
      assert.deepEqual(await ready(failure), {
        ready: true,
        unanswered: true,
      });
  });

  it("asks that question with a five second limit of its own", async () => {
    const limits: (number | undefined)[] = [];
    const { service } = setup({
      get: async (_id, timeoutMs) => {
        limits.push(timeoutMs);
        return shopCart();
      },
    });
    assert.deepEqual(await service.ready(), { ready: true });
    assert.deepEqual(limits, [5_000]);
  });

  it("our sentence comes before the web proxy's 50 seconds, the reading after a link included", async () => {
    const limits: number[] = [];
    const { service } = setup({
      sendLink: async () => ({ sent: true, message: null }),
      get: async (_id, timeoutMs) => {
        limits.push(timeoutMs ?? PHONE_CART_TIMEOUT_MS);
        return shopCart();
      },
    });
    await service.sendLink("cart_1", user);
    assert.equal(limits.length, 1);
    assert.ok(PHONE_CART_TIMEOUT_MS + limits[0]! < 50_000, String(limits));
  });

  it("a shop without the feature, and a cart that is not there, are two sentences", async () => {
    const without = setup({
      create: async () => {
        throw refused(404, "<pre>Cannot POST /admin/staff-carts</pre>");
      },
    });
    assert.match(
      (await messageOf(without.service.create(input(), user))).message,
      /következő kiadásával jön/,
    );
    const missing = setup({
      get: async () => {
        throw refused(404, { message: "Nincs ilyen telefonos kosár." });
      },
    });
    assert.deepEqual(await messageOf(missing.service.get("cart_x")), {
      message: "Nincs ilyen telefonos kosár.",
      status: 404,
    });
  });

  it("the link: a mail that did not go out is an answer, and an unreadable cart does not hide one that did", async () => {
    const message =
      "A levél nem ment el, a korábbi link sem érvényes, küldd újra.";
    const failed = setup({
      sendLink: async (_id, actor) => {
        assert.equal(actor, "cmuser1");
        return { sent: false, message };
      },
      get: async () => shopCart(),
    });
    const answer = await failed.service.sendLink("cart_1", user);
    assert.equal(answer.sent, false);
    assert.equal(answer.message, message);
    assert.equal(answer.cart?.id, "cart_1");
    assert.deepEqual(failed.steps[0]!.step, {
      action: "link-sent",
      sent: false,
    });

    const unreadable = setup({
      sendLink: async () => ({ sent: true, message: null }),
      get: async () => {
        throw refused(502, "");
      },
    });
    assert.deepEqual(await unreadable.service.sendLink("cart_1", user), {
      cart: null,
      sent: true,
      message: null,
    });
  });

  it("a log row that cannot be written does not turn a done change into a failure", async () => {
    const { service, state } = setup({ addItem: async () => shopCart() });
    state.auditFails = true;
    const cart = await service.addItem(
      "cart_1",
      { variantId: "variant_1", quantity: 1 },
      user,
    );
    assert.equal(cart.id, "cart_1");
  });

  it("the list: a cart the shop does not give back stays as a row; when none comes back it is the shop's failure", async () => {
    const half = setup({
      get: async (id) => {
        if (id === "cart_2") throw refused(404, "");
        return shopCart();
      },
    });
    const rows = await half.service.list();
    assert.deepEqual(
      rows.map((row) => [row.id, row.cart?.id ?? null]),
      [
        ["cart_1", "cart_1"],
        ["cart_2", null],
      ],
    );
    const none = setup({
      get: async () => {
        throw refused(502, "");
      },
    });
    assert.equal((await messageOf(none.service.list())).status, 503);
  });
});

describe("the requests themselves", () => {
  it("paths, methods and bodies of the staff cart endpoints", async () => {
    const calls: [string, string, unknown][] = [];
    const client = new HttpMedusaPhoneCartClient(
      { baseUrl: "https://shop.test", apiKey: "k" },
      (async (url: string, init: RequestInit) => {
        assert.ok(init.signal, "every request has its own time limit");
        calls.push([
          init.method ?? "GET",
          url.replace("https://shop.test", ""),
          init.body ? JSON.parse(String(init.body)) : null,
        ]);
        return new Response(
          JSON.stringify({ cart: shopCart(), sent: true, message: null }),
        );
      }) as typeof fetch,
    );
    await client.get("cart/1");
    await client.addItem("c", { variant_id: "v", quantity: 1 });
    await client.setLine("c", "l", 0);
    await client.changeContact("c", { actor: "a", shipping_address: {} });
    await client.sendLink("c", "a");
    assert.deepEqual(calls, [
      ["GET", "/admin/staff-carts/cart%2F1", null],
      ["POST", "/admin/staff-carts/c/items", { variant_id: "v", quantity: 1 }],
      ["POST", "/admin/staff-carts/c/items/l", { quantity: 0 }],
      [
        "POST",
        "/admin/staff-carts/c/contact",
        { actor: "a", shipping_address: {} },
      ],
      ["POST", "/admin/staff-carts/c/link", { actor: "a" }],
    ]);
  });

  it("the body the browser sends: a name for the actor has no place in it, and a broken one is refused", async () => {
    const errorsOf = async (body: unknown) =>
      (
        await validate(plainToInstance(PhoneCartCreateDto, body), {
          whitelist: true,
          forbidNonWhitelisted: true,
        })
      ).map((one) => one.property);
    assert.deepEqual(await errorsOf(input()), []);
    assert.deepEqual(
      await errorsOf(input({ email: null, customerId: "cus_01ABC" })),
      [],
    );
    assert.deepEqual(await errorsOf({ ...input(), actor: "Luca" }), ["actor"]);
    assert.deepEqual(await errorsOf(input({ items: [] })), ["items"]);
    assert.deepEqual(
      await errorsOf(input({ items: [{ variantId: "v", quantity: 0 }] })),
      ["items"],
    );
    assert.deepEqual(
      await errorsOf(input({ email: null, customerId: "../orders" })),
      ["customerId"],
    );
  });
});

describe("the contact's rule, shared by the form and the API", () => {
  const errors = (email: string | null, over: Partial<typeof address>) =>
    Object.keys(
      phoneCartContactErrors({
        email,
        address: { ...EMPTY_PHONE_CART_ADDRESS, ...over },
      }),
    );
  it("one of the postcode and a usable phone number is needed, and a typed phone number has to be one", () => {
    assert.deepEqual(errors("a@b.hu", { postalCode: "2600" }), []);
    assert.deepEqual(errors("a@b.hu", { phone: "06 (30) 123-4567" }), []);
    assert.deepEqual(errors("a@b.hu", {}), ["address"]);
    assert.deepEqual(errors("a@b.hu", { postalCode: "2600", phone: "123" }), [
      "phone",
    ]);
    assert.deepEqual(errors("a@b", { postalCode: "2600" }), ["email"]);
    // the shop refuses these with an English 400, so they are named at the field
    for (const email of ["évi@pelda.hu", "vevo@példa.hu", "a..b@pelda.hu"])
      assert.deepEqual(errors(email, { postalCode: "2600" }), ["email"], email);
    assert.deepEqual(
      errors("o'Ne+il.x@al.pelda.hu", { phone: "+36301234567" }),
      [],
    );
    assert.deepEqual(errors(null, { postalCode: "2600" }), []);
  });
});

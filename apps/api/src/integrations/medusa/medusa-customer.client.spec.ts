import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { HttpMedusaAdminClient } from "./medusa-admin.client.js";

/*
  THE TWO CUSTOMER CALLS OF THE LOYALTY CARD (card e295215d). WHAT TURNS RED: an address not sent as its own `email` filter
  (the shop's filter is an exact match, so every form the caller gives must reach it); the three fields the link needs not
  asked for; the row limit missing; the new customer not posted to the admin route with its body.
*/
type Sent = { url: string; method: string; body: unknown };

const clientOf = (answer: unknown, sent: Sent[]) =>
  new HttpMedusaAdminClient(
    { baseUrl: "https://shop.test", apiKey: "k" },
    (async (url: string, init?: RequestInit) => {
      sent.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(JSON.stringify(answer), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  );

describe("the customer search by address", () => {
  it("sends every address form as an email filter, with the fields and a limit", async () => {
    const sent: Sent[] = [];
    const rows = [{ id: "cus_1", email: "a@b.test", has_account: true }];
    const got = await clientOf({ customers: rows }, sent).findCustomersByEmail([
      "A+x@B.test",
      "a+x@b.test",
    ]);
    assert.equal(sent.length, 1);
    const url = new URL(sent[0]!.url);
    assert.equal(url.pathname, "/admin/customers");
    assert.deepEqual(url.searchParams.getAll("email"), [
      "A+x@B.test",
      "a+x@b.test",
    ]);
    assert.equal(
      url.searchParams.get("fields"),
      "id,email,has_account,metadata",
    );
    assert.equal(url.searchParams.get("limit"), "20");
    assert.deepEqual(got, rows);
  });

  it("answers an empty list when the shop sends no rows", async () => {
    const got = await clientOf({}, []).findCustomersByEmail(["a@b.test"]);
    assert.deepEqual(got, []);
  });
});

describe("the new customer", () => {
  it("posts the body to the admin route and returns the customer", async () => {
    const sent: Sent[] = [];
    const customer = { id: "cus_n", email: "a@b.test", has_account: false };
    const input = {
      email: "a@b.test",
      first_name: "Anna",
      last_name: null,
      metadata: { acropora_customer_number: "VEVO-1" },
    };
    const got = await clientOf({ customer }, sent).createCustomer(input);
    assert.deepEqual(sent, [
      { url: "https://shop.test/admin/customers", method: "POST", body: input },
    ]);
    assert.deepEqual(got, customer);
  });
});

describe("retrieving one customer with its metadata", () => {
  it("asks the admin route by id with the metadata field and returns the customer", async () => {
    const sent: Sent[] = [];
    const customer = {
      id: "cus_g",
      email: "a@b.test",
      has_account: false,
      metadata: { merged_into: "cus_r" },
    };
    const got = await clientOf({ customer }, sent).retrieveCustomer("cus_g");
    assert.deepEqual(got, customer);
    const url = new URL(sent[0]!.url);
    assert.equal(url.pathname, "/admin/customers/cus_g");
    assert.equal(
      url.searchParams.get("fields"),
      "id,email,has_account,metadata",
    );
  });

  it("encodes the id, and a reply without a customer is null", async () => {
    const sent: Sent[] = [];
    assert.equal(await clientOf({}, sent).retrieveCustomer("cus/../x"), null);
    assert.ok(new URL(sent[0]!.url).pathname.endsWith("/cus%2F..%2Fx"));
  });

  it("a 404 from the shop is null (no such customer), any other error is thrown", async () => {
    const withStatus = (status: number) =>
      new HttpMedusaAdminClient(
        { baseUrl: "https://shop.test", apiKey: "k" },
        (async () =>
          new Response(JSON.stringify({ message: "x" }), {
            status,
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
      );
    assert.equal(await withStatus(404).retrieveCustomer("cus_x"), null);
    await assert.rejects(() => withStatus(500).retrieveCustomer("cus_x"));
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  UnasApiClient,
  UnasApiError,
  buildUnasGetCustomerByEmailXml,
  buildUnasSetCustomerPointsXml,
  parseUnasPointsCustomers,
  parseUnasSetCustomerResponse,
} from "./unas-api.client.js";

/*
  THE CUSTOMER'S POINTS IN THE UNAS (c6607f50). WHAT TURNS RED: the read not filtered to one address, or asking for one row only
  (two accounts with the same address must show); the balance not read from `PointsAccount/Balance`, or a missing balance read as
  0 (it is unknown, not zero); a fractional balance (the UNAS keeps them: 902.7, acrobot 65561) refused or rounded; the UNAS's own
  floating-point remainder (0.400000000001, 1265.2925, -4.54747350886E-13, acrobot 65616) refused instead of rounded to the
  hundredth, or the negative zero read as negative; a comma, a letter or a number too big for the column accepted; the write carrying ANY node besides the id and the balance (the UNAS changes every
  node it is sent), a fraction written other than exactly, a negative balance or one with three decimals, or an id that is not
  UNAS's number; a write answer other than `ok` taken as done; a write without the approval reference that names what it relies on.
*/
const customers = (inner: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><Customers>${inner}</Customers>`;

describe("reading a customer's points by address", () => {
  it("asks for the address, two rows at most", () => {
    assert.equal(
      buildUnasGetCustomerByEmailXml(" vevo@example.test "),
      '<?xml version="1.0" encoding="UTF-8"?><Params><Email>vevo@example.test</Email><LimitNum>2</LimitNum></Params>',
    );
    assert.throws(() => buildUnasGetCustomerByEmailXml("  "), UnasApiError);
    assert.throws(
      () => buildUnasGetCustomerByEmailXml("nem-cim"),
      UnasApiError,
    );
  });

  it("reads the id, the address and the balance; a missing balance is unknown, not zero", () => {
    assert.deepEqual(
      parseUnasPointsCustomers(
        customers(
          "<Customer><Id>41704472</Id><Email>vevo@example.test</Email><PointsAccount><Balance>3520</Balance></PointsAccount></Customer>" +
            "<Customer><Id>7</Id><Email>masik@example.test</Email></Customer>",
        ),
      ),
      [
        {
          externalId: "41704472",
          email: "vevo@example.test",
          pointsBalance: 3520,
        },
        { externalId: "7", email: "masik@example.test", pointsBalance: null },
      ],
    );
    assert.deepEqual(parseUnasPointsCustomers(customers("")), []);
  });

  it("reads a fractional balance exactly, up to two decimals with a point (acrobot 65561: 126 live customers have one)", () => {
    assert.deepEqual(
      parseUnasPointsCustomers(
        customers(
          "<Customer><Id>1</Id><PointsAccount><Balance>902.7</Balance></PointsAccount></Customer>" +
            "<Customer><Id>2</Id><PointsAccount><Balance>1574.70</Balance></PointsAccount></Customer>" +
            "<Customer><Id>3</Id><PointsAccount><Balance> 0.05 </Balance></PointsAccount></Customer>",
        ),
      ).map((row) => row.pointsBalance),
      [902.7, 1574.7, 0.05],
    );
  });

  it("rounds the UNAS's floating-point remainder to the hundredth, the exponent form and the negative zero too (acrobot 65616)", () => {
    // the three live raw values
    assert.deepEqual(
      parseUnasPointsCustomers(
        customers(
          "<Customer><Id>221581490</Id><PointsAccount><Balance>0.400000000001</Balance></PointsAccount></Customer>" +
            "<Customer><Id>75150422</Id><PointsAccount><Balance>1265.2925</Balance></PointsAccount></Customer>" +
            "<Customer><Id>233767769</Id><PointsAccount><Balance>-4.54747350886E-13</Balance></PointsAccount></Customer>" +
            "<Customer><Id>4</Id><PointsAccount><Balance>1.5e3</Balance></PointsAccount></Customer>",
        ),
      ).map((row) => [row.externalId, row.pointsBalance]),
      [
        ["221581490", 0.4],
        ["75150422", 1265.29],
        ["233767769", 0],
        ["4", 1500],
      ],
    );
    const [zero] = parseUnasPointsCustomers(
      customers(
        "<Customer><Id>1</Id><PointsAccount><Balance>-4.54747350886E-13</Balance></PointsAccount></Customer>",
      ),
    );
    assert.ok(Object.is(zero!.pointsBalance, 0), "zero, not negative zero");
  });

  it("refuses a comma, a letter, a bare point, a number too big for the column, an id that is not a number, and an error answer", () => {
    for (const balance of ["12,5", "12.", ".5", "abc", "1e999", "12345678901"])
      assert.throws(
        () =>
          parseUnasPointsCustomers(
            customers(
              `<Customer><Id>1</Id><PointsAccount><Balance>${balance}</Balance></PointsAccount></Customer>`,
            ),
          ),
        UnasApiError,
        balance,
      );
    assert.throws(
      () =>
        parseUnasPointsCustomers(customers("<Customer><Id>x1</Id></Customer>")),
      UnasApiError,
    );
    assert.throws(
      () =>
        parseUnasPointsCustomers('<?xml version="1.0"?><Error>nope</Error>'),
      UnasApiError,
    );
  });
});

describe("writing a customer's balance", () => {
  it("sends the id and the balance only, as a modify", () => {
    assert.equal(
      buildUnasSetCustomerPointsXml({ externalId: "41704472", balance: 3820 }),
      '<?xml version="1.0" encoding="UTF-8"?><Customers><Customer><Action>modify</Action><Id>41704472</Id><PointsAccount><Balance>3820</Balance></PointsAccount></Customer></Customers>',
    );
  });

  it("writes a fraction exactly, with a point and without trailing zeros (acrobot 65561)", () => {
    const balanceOf = (balance: number) =>
      /<Balance>([^<]*)<\/Balance>/.exec(
        buildUnasSetCustomerPointsXml({ externalId: "1", balance }),
      )![1];
    assert.equal(balanceOf(929.7), "929.7");
    assert.equal(balanceOf(29.74), "29.74");
    assert.equal(balanceOf(0.05), "0.05");
    assert.equal(balanceOf(1000), "1000");
    // a sum done in floating point (2.74 + 27) still goes out as the two-decimal number it means
    assert.equal(balanceOf(2.74 + 27), "29.74");
  });

  it("refuses a negative balance, one with three decimals, and an id that is not UNAS's number", () => {
    for (const request of [
      { externalId: "1", balance: -1 },
      { externalId: "1", balance: 1.005 },
      { externalId: "1", balance: Number.NaN },
      { externalId: "a@b", balance: 5 },
      { externalId: "", balance: 5 },
    ])
      assert.throws(() => buildUnasSetCustomerPointsXml(request), UnasApiError);
  });

  it("takes only an `ok` status as done", () => {
    assert.deepEqual(
      parseUnasSetCustomerResponse(
        customers(
          "<Customer><Id>41704472</Id><Action>modify</Action><Status>ok</Status></Customer>",
        ),
      ),
      { externalId: "41704472" },
    );
    for (const xml of [
      customers("<Customer><Id>1</Id><Status>error</Status></Customer>"),
      customers(""),
      '<?xml version="1.0"?><Error>nope</Error>',
    ])
      assert.throws(() => parseUnasSetCustomerResponse(xml), UnasApiError);
  });

  it("does not write without the approval reference, and posts to setCustomer with the token", async () => {
    const sent: Array<{ url: string; body: string; auth: string | null }> = [];
    class Client extends UnasApiClient {
      protected override request(url: string, init: RequestInit) {
        sent.push({
          url,
          body: String(init.body),
          auth: new Headers(init.headers).get("authorization"),
        });
        return Promise.resolve(
          new Response(
            customers("<Customer><Id>9</Id><Status>ok</Status></Customer>"),
            { status: 200 },
          ),
        );
      }
    }
    const client = new Client();
    await assert.rejects(
      client.setCustomerPoints("t", {
        externalId: "9",
        balance: 10,
        approval: " ",
      }),
      UnasApiError,
    );
    assert.equal(sent.length, 0);
    assert.deepEqual(
      await client.setCustomerPoints("t", {
        externalId: "9",
        balance: 10,
        approval: "POS_LOYALTY_UNAS_WRITE, Balázs 2026-12-02",
      }),
      { externalId: "9" },
    );
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.url, /\/setCustomer$/);
    assert.equal(sent[0]!.auth, "Bearer t");
    assert.match(sent[0]!.body, /<Balance>10<\/Balance>/);
  });
});

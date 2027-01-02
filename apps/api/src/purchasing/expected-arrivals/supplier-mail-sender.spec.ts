import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { supplierSenderVerified } from "./supplier-mail-sender.js";

/*
  MI PIROSIT: a valodi beszallito DMARC-bejegyzes nelkuli, a sajat tartomanyaval alairt levele nem igazolt; egy bukott DMARC,
  egy mas tartomany alairasa, egy bukott sajat alairas vagy a puszta SPF igazol; vagy egy nem a Gmailtol jovo fejlec szamit.
*/
const from = "orders@supplier.example";
const gmail = (rest: string) => [`mx.google.com; ${rest}`];
const SPF = "spf=pass smtp.mailfrom=orders@supplier.example";

describe("is a supplier mail's sender verified", () => {
  const cases: Array<[string, string[], boolean]> = [
    [
      "a DMARC pass",
      gmail("dmarc=pass (p=NONE) header.from=supplier.example"),
      true,
    ],
    [
      "no DMARC result, signed by the sender's own domain",
      gmail(`dkim=pass header.i=@supplier.example header.s=s1; ${SPF}`),
      true,
    ],
    [
      "a DMARC fail, though its own domain signed it",
      gmail(
        "dkim=pass header.i=@supplier.example; dmarc=fail header.from=supplier.example",
      ),
      false,
    ],
    [
      "signed by another domain",
      gmail(`dkim=pass header.i=@mailer.example; ${SPF}`),
      false,
    ],
    [
      "signed by a domain under the sender's",
      gmail("dkim=pass header.i=@mail.supplier.example"),
      false,
    ],
    [
      "one signature of its own domain passes, the other fails",
      gmail(
        "dkim=pass header.i=@supplier.example; dkim=fail header.i=@supplier.example",
      ),
      false,
    ],
    ["SPF alone", gmail(SPF), false],
    [
      "another system's header",
      ["mx.other.example; dkim=pass header.i=@supplier.example"],
      false,
    ],
    [
      "two Gmail headers, and only one says it",
      [
        ...gmail("dkim=pass header.i=@supplier.example"),
        ...gmail("dkim=pass header.i=@mailer.example"),
      ],
      false,
    ],
    [
      "a broken Gmail header beside a good one",
      [
        ...gmail("dkim=pass header.i=@supplier.example"),
        "mx.google.com; dkim=pass (unclosed",
      ],
      false,
    ],
    ["no header", [], false],
  ];
  for (const [name, headers, verified] of cases)
    it(`${name}: ${verified ? "verified" : "not verified"}`, () => {
      assert.equal(supplierSenderVerified(headers, from), verified);
    });

  it("without one clear address nobody is verified", () => {
    assert.equal(
      supplierSenderVerified(
        gmail("dmarc=pass header.from=supplier.example"),
        null,
      ),
      false,
    );
  });
});

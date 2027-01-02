import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { INSECURE_INVOICE_MESSAGE, openInvoiceLink } from "./invoice-link";

const tried = (url: string) => {
  const opened: string[] = [];
  const refused: string[] = [];
  openInvoiceLink(url, {
    open: (address) => opened.push(address),
    refuse: (message) => refused.push(message),
  });
  return { opened, refused };
};

describe("openInvoiceLink", () => {
  it("opens a secure address", () => {
    const url = "https://www.szamlazz.hu/szamla/?partguid=abc";
    assert.deepEqual(tried(url), { opened: [url], refused: [] });
    assert.deepEqual(tried(" HTTPS://example.test/a.pdf ").opened, [
      "HTTPS://example.test/a.pdf",
    ]);
  });

  it("opens nothing else and says so", () => {
    for (const url of [
      "http://example.test/a.pdf",
      "file:///data/a.pdf",
      "intent://example.test#Intent;end",
      "tel:+3612345678",
      "//example.test/a.pdf",
      "https:/example.test",
      "https://",
      "example.test/https://",
      "",
    ])
      assert.deepEqual(
        tried(url),
        { opened: [], refused: [INSECURE_INVOICE_MESSAGE] },
        url,
      );
  });
});

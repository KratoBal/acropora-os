import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { gmailSenderHeaders } from "../../testing/gmail-sender.fixture.js";
import { senderRefusal } from "./gmail-sender.js";

const from = (value: string) => ({ name: "From", value });

describe("senderRefusal", () => {
  it("accepts a sender Gmail verified, of the expected domain", () => {
    const headers = gmailSenderHeaders("noreply@courier.test");
    assert.equal(senderRefusal(headers, "courier.test"), null);
    // header names come in any case
    assert.equal(
      senderRefusal(
        headers.map(({ name, value }) => ({
          name: name.toUpperCase(),
          value,
        })),
        "courier.test",
      ),
      null,
    );
  });

  it("names why it refuses", () => {
    const expect = (
      headers: Parameters<typeof senderRefusal>[0],
      reason: string,
    ) => assert.equal(senderRefusal(headers, "courier.test"), reason);
    expect(
      gmailSenderHeaders("noreply@courier.test", "fail"),
      "DMARC_NOT_PASS",
    );
    expect([from("noreply@courier.test")], "NO_HEADER");
    expect(undefined, "NO_FROM");
    // verified, and somebody else
    expect(gmailSenderHeaders("noreply@other.test"), "OTHER_DOMAIN");
    expect(gmailSenderHeaders("noreply@notcourier.test"), "OTHER_DOMAIN");
    // two senders are no sender
    expect(
      [...gmailSenderHeaders("noreply@courier.test"), from("x@courier.test")],
      "NO_FROM",
    );
  });
});

import { DOCUMENT_UPLOAD_LIMITS } from "@acropora/types";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import { bySize, tooLargeMessage } from "./upload-size.js";

/*
  RED when: a file over the API's limit is sent (it comes back half a minute later as an error that says nothing); the message does not name the
  file and the limit; a file of exactly the limit is refused, or the portal's own server would cut it on its way.
*/
const LIMIT = DOCUMENT_UPLOAD_LIMITS.fileSizeBytes;
const form = (...sizes: number[]) => {
  const body = new FormData();
  body.append("caption", "x".repeat(20));
  sizes.forEach((size, at) =>
    body.append("file", new File([new Uint8Array(size)], `kep-${at + 1}.jpg`)),
  );
  return body;
};

describe("the size of an upload", () => {
  it("over the limit is said by name, any file of the form; at the limit it goes", () => {
    assert.equal(
      tooLargeMessage(form(LIMIT + 1)),
      "A fájl túl nagy (kep-1.jpg): egy fájl legfeljebb 10 MB lehet.",
    );
    assert.match(tooLargeMessage(form(1, LIMIT + 1)) ?? "", /kep-2\.jpg/);
    assert.equal(tooLargeMessage(form(LIMIT)), null);
    assert.equal(tooLargeMessage("{}"), null);
    assert.equal(tooLargeMessage(undefined), null);
  });

  it("when chosen: the good ones stay, and the sentence names each that is too large", () => {
    const files = form(LIMIT, LIMIT + 1, 3, LIMIT + 2).getAll("file") as File[];
    const { fit, message } = bySize(files);
    assert.deepEqual(
      fit.map(({ name }) => name),
      ["kep-1.jpg", "kep-3.jpg"],
    );
    assert.equal(
      message,
      "A fájl túl nagy (kep-2.jpg, kep-4.jpg): egy fájl legfeljebb 10 MB lehet.",
    );
    assert.equal(bySize(fit).message, null);
  });

  // the client cannot be imported here (this build has no browser types): read, that every call asks first
  it("the client asks before it sends anything", () => {
    const client = readFileSync(
      join(process.cwd(), "src", "lib", "api.ts"),
      "utf8",
    );
    const start = client.indexOf("export async function request<T>");
    const body = client.slice(start, client.indexOf("await fetch(", start));
    assert.match(
      body,
      /const tooLarge = tooLargeMessage\(init\?\.body\);\s+if \(tooLarge\) throw new ApiError\(tooLarge, 413\);/,
    );
    assert.equal(client.match(/method: "POST", body: form/g)?.length, 2);
    assert.doesNotMatch(
      client.slice(client.indexOf("partnerApi =")),
      /fetch\(/,
    );
  });

  it("the largest file fits through the portal's server with its envelope", async () => {
    process.env.API_URL ??= "http://api.test";
    const { default: config } = (await import(
      pathToFileURL(join(process.cwd(), "next.config.ts")).href
    )) as { default: { experimental?: { proxyClientMaxBodySize?: number } } };
    assert.ok(
      (config.experimental?.proxyClientMaxBodySize ?? 0) >= LIMIT + 64 * 1024,
    );
  });
});

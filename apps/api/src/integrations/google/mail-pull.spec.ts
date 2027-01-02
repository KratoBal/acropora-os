import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { prisma } from "@acropora/database";

import { errorKind, goOnAfter } from "./mail-pull.js";

const real = prisma.$queryRaw;
const database = (answer: () => Promise<unknown>) =>
  Object.defineProperty(prisma, "$queryRaw", {
    value: answer,
    configurable: true,
    writable: true,
  });
afterEach(() => database(real as never));

// What must fail: the pull stopping at one bad mail while the database is there, or walking through every mail without it.
describe("after one mail's unexpected error", () => {
  const error = new TypeError("the mail");

  it("the pull goes on while the database answers", async () => {
    database(async () => [{ one: 1 }]);
    await goOnAfter(error);
  });

  it("stops with the mail's own error when the database does not answer", async () => {
    database(async () => {
      throw new Error("no connection");
    });
    await assert.rejects(goOnAfter(error), (thrown) => thrown === error);
  });

  it("the log gets the kind of the error, never its text", () => {
    assert.equal(errorKind(error), "TypeError");
    assert.equal(
      errorKind(Object.assign(new Error("private"), { code: "P2002" })),
      "Error P2002",
    );
    assert.equal(errorKind("text"), "unknown");
  });
});

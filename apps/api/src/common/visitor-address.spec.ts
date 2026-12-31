import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  VISITOR_ADDRESS_HEADER,
  vouchForVisitor,
  WEB_PROXY_SECRET_HEADER,
} from "@acropora/types";
import { UnauthorizedException } from "@nestjs/common";

import { AuthController } from "../auth/auth.controller.js";
import type { AuthService } from "../auth/auth.service.js";
import { LoginThrottle } from "../auth/login-throttle.js";
import { callerAddress } from "./ip-rate-limit.js";
import {
  sayIfSecretMissing,
  vouchedVisitor,
  type Vouching,
} from "./visitor-address.js";

/*
  THE VISITOR THE WEB VOUCHES FOR (card 80d19ef1). RED when: a header is believed without the secret, or beside a wrong, short, blank or unusable one; an unusable secret stops the web's requests; a hop
  the caller wrote is taken for its address; one visitor has two keys (through the web and straight, or as `::ffff:`); a secret missing or
  differing on one side is not told apart in the log, or the log carries the secret or the address.
*/
const SECRET = "a".repeat(40);
const UNUSABLE = ["é", "ő", " ", "\n", "\t", "\u0000", "\u007f"].map(
  (sign) => "a".repeat(20) + sign + "a".repeat(20),
);
const GATEWAY = "10.0.1.1";
const VISITOR = "203.0.113.7";
const through = (
  address: string,
  secret?: string,
  forwarded: string = GATEWAY,
) => ({
  headers: {
    "x-forwarded-for": forwarded,
    [VISITOR_ADDRESS_HEADER]: address,
    ...(secret !== undefined && { [WEB_PROXY_SECRET_HEADER]: secret }),
  },
  ip: "10.0.1.9",
});

describe("the visitor's address", () => {
  it("is believed beside the secret only; otherwise the hop our proxy wrote counts", () => {
    assert.equal(callerAddress(through(VISITOR, SECRET), SECRET), VISITOR);
    for (const [given, mine] of [
      [undefined, SECRET],
      ["", SECRET],
      ["b".repeat(40), SECRET],
      [SECRET, undefined],
      ["", ""],
      ["   ", "   "],
      ["short", "short"],
      // anything but plain visible characters: no secret on either side
      ...UNUSABLE.map((secret) => [secret, secret] as const),
    ] as const)
      assert.equal(
        callerAddress(through(VISITOR, given), mine ?? ""),
        GATEWAY,
        `${given} / ${mine}`,
      );
    // not an address: not a key of the caller's own making either
    assert.equal(callerAddress(through("anybody", SECRET), SECRET), GATEWAY);
    assert.equal(
      callerAddress(through("x", "", `198.51.100.1, ${GATEWAY}`), SECRET),
      GATEWAY,
    );
  });

  it("is one key through the web and straight, IPv4 in an IPv6 coat too", () => {
    const straight = { headers: { "x-forwarded-for": VISITOR } };
    assert.equal(callerAddress(straight), VISITOR);
    assert.equal(
      callerAddress({ headers: {}, ip: `::ffff:${VISITOR}` }),
      VISITOR,
    );
    assert.equal(
      callerAddress(through(`::ffff:${VISITOR}`, SECRET), SECRET),
      VISITOR,
    );
    assert.equal(
      callerAddress(through("2001:db8::7", SECRET), SECRET),
      "2001:db8::7",
    );
  });

  it("says which side lacks the secret, or that the two differ", () => {
    const verdict = (request: ReturnType<typeof through>, mine: string) => {
      const said: Vouching[] = [];
      vouchedVisitor(request, mine, (what) => said.push(what));
      return said;
    };
    assert.deepEqual(verdict(through(VISITOR, SECRET), SECRET), ["vouched"]);
    assert.deepEqual(verdict(through(VISITOR, SECRET), ""), [
      "secret-missing-here",
    ]);
    assert.deepEqual(verdict(through(VISITOR), SECRET), [
      "secret-missing-there",
    ]);
    assert.deepEqual(verdict(through(VISITOR, "b".repeat(40)), SECRET), [
      "mismatch",
    ]);
    const lines: string[] = [];
    for (const value of [
      undefined,
      "",
      " ".repeat(40),
      "a".repeat(31),
      ...UNUSABLE,
      SECRET,
      ` ${SECRET}\n`,
    ])
      sayIfSecretMissing({ OS_WEB_PROXY_SECRET: value }, (line) =>
        lines.push(line),
      );
    assert.equal(lines.length, 4 + UNUSABLE.length);
  });
});

describe("the web's side", () => {
  const sent = (incoming: Record<string, string>, secret?: string) => {
    const headers = new Headers(incoming);
    vouchForVisitor(headers, secret);
    return [
      headers.get(VISITOR_ADDRESS_HEADER),
      headers.get(WEB_PROXY_SECRET_HEADER),
    ];
  };

  it("sends the hop the proxy wrote, and never what the browser wrote under our names", () => {
    const forged = {
      [VISITOR_ADDRESS_HEADER]: "198.51.100.66",
      [WEB_PROXY_SECRET_HEADER]: "from the browser",
    };
    const forwarded = { "x-forwarded-for": `198.51.100.1, ${VISITOR}` };
    assert.deepEqual(sent({ ...forged, ...forwarded }, SECRET), [
      VISITOR,
      SECRET,
    ]);
    // no secret here: the address goes, so that the API can say what is missing
    for (const none of [undefined, "", "short", ...UNUSABLE])
      assert.deepEqual(sent({ ...forged, ...forwarded }, none), [
        VISITOR,
        null,
      ]);
    assert.deepEqual(sent(forged, SECRET), [null, null]);
  });
});

describe("the login lock, by visitor", () => {
  const login = async (secret: string | undefined) => {
    const before = process.env.OS_WEB_PROXY_SECRET;
    if (secret === undefined) delete process.env.OS_WEB_PROXY_SECRET;
    else process.env.OS_WEB_PROXY_SECRET = secret;
    try {
      const controller = new AuthController(
        {
          loginWithPassword: async (_email: string, password: string) => {
            if (password !== "right") throw new UnauthorizedException("wrong");
            return { token: "t", expiresAt: new Date().toISOString() };
          },
        } as unknown as AuthService,
        {},
        new LoginThrottle(),
      );
      const attempt = (visitor: string, email: string, password: string) =>
        controller
          .loginWithPassword(
            { email, password },
            { cookie() {}, clearCookie() {} },
            through(visitor, SECRET) as never,
          )
          .then(() => 200)
          .catch((error: { status: number }) => error.status);
      // thirty different accounts: one alone would be stopped by its own lock at the fifth
      const first: number[] = [];
      for (let i = 0; i < 31; i += 1)
        first.push(await attempt(VISITOR, `nobody${i}@example.invalid`, "x"));
      return {
        first,
        second: await attempt("198.51.100.9", "anna@example.invalid", "right"),
      };
    } finally {
      if (before === undefined) delete process.env.OS_WEB_PROXY_SECRET;
      else process.env.OS_WEB_PROXY_SECRET = before;
    }
  };

  it("one visitor's thirty wrong passwords stop that visitor, not the next one", async () => {
    const { first, second } = await login(SECRET);
    assert.deepEqual(first, [...Array<number>(30).fill(401), 429]);
    assert.equal(second, 200);
  });

  it("without the secret everybody shares one lock: the fault this card is about", async () => {
    assert.equal((await login(undefined)).second, 429);
  });
});

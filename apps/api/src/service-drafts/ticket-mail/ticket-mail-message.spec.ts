import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  authenticationVerdict,
  cleanMailBody,
  cleanSubject,
  parseSingleAddress,
  skipReason,
} from "./ticket-mail-message.js";

/**
 * THE PURE RULES OF AN INCOMING TICKET@ MAIL (card ec7b947b, S2a).
 *
 * WHAT TURNS RED: a forged `From` believed (a bottom Authentication-Results header rescuing a failing top one, another system's authserv-id, a pass
 * for another domain); a machine's mail taken as a report (own address, no-reply, Auto-Submitted, Precedence, List-Id); a report cut wrongly (the
 * quoted reply or the signature left in, or real text cut off); a name or an address redacted in the reading copy (that is a separate, later step).
 */
const PASS =
  "mx.google.com; dkim=pass header.i=@acropora.hu header.s=g; spf=pass (google.com: domain of anna@acropora.hu designates 1.2.3.4 as permitted sender) smtp.mailfrom=anna@acropora.hu; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=acropora.hu";
const FAIL =
  "mx.google.com; dkim=fail header.i=@acropora.hu; spf=fail smtp.mailfrom=anna@acropora.hu; dmarc=fail (p=REJECT sp=REJECT dis=REJECT) header.from=acropora.hu";

describe("parseSingleAddress", () => {
  it("reads one address from a display name form, lower case", () => {
    assert.equal(
      parseSingleAddress('"Kovács Anna" <Anna.Kovacs@Acropora.hu>'),
      "anna.kovacs@acropora.hu",
    );
  });
  it("reads a bare address", () => {
    assert.equal(parseSingleAddress("anna@acropora.hu"), "anna@acropora.hu");
  });
  it("CONTROL: an address with a control character (a NUL, a tab inside) is no sender (barracuda, #2646)", () => {
    assert.equal(parseSingleAddress("anna\u0000@acropora.hu"), null);
    assert.equal(parseSingleAddress("<an\u0001na@acropora.hu>"), null);
    assert.equal(parseSingleAddress("anna@acro\u007fpora.hu"), null);
    assert.equal(parseSingleAddress("anna@acropora.hu"), "anna@acropora.hu");
  });
  it("CONTROL: several addresses, none, or garbage is no sender", () => {
    assert.equal(parseSingleAddress("a@acropora.hu, b@acropora.hu"), null);
    assert.equal(parseSingleAddress("A <a@x.hu>, B <b@x.hu>"), null);
    assert.equal(parseSingleAddress("Anna"), null);
    assert.equal(parseSingleAddress(null), null);
    assert.equal(parseSingleAddress("<>"), null);
  });
});

describe("authenticationVerdict", () => {
  it("believes a Gmail header with dmarc=pass for the From domain", () => {
    assert.deepEqual(authenticationVerdict([PASS], "anna@acropora.hu"), {
      verified: true,
      reason: "DMARC_PASS",
    });
  });
  it("CONTROL: a failing top header is not rescued by a passing one the sender put below it", () => {
    assert.deepEqual(authenticationVerdict([FAIL, PASS], "anna@acropora.hu"), {
      verified: false,
      reason: "DMARC_NOT_PASS",
    });
  });
  it("CONTROL (barracuda, #2649): the rule does not depend on the ORDER: a forged pass and a real fail are not verified in either order", () => {
    const forged = "mx.google.com; dmarc=pass header.from=acropora.hu";
    assert.equal(
      authenticationVerdict([forged, FAIL], "anna@acropora.hu").verified,
      false,
    );
    assert.equal(
      authenticationVerdict([FAIL, forged], "anna@acropora.hu").verified,
      false,
    );
    assert.equal(
      authenticationVerdict([forged, FAIL], "anna@acropora.hu").reason,
      "DMARC_NOT_PASS",
    );
  });
  it("every Gmail header must agree: a real pass with a second header that names another domain is not verified", () => {
    const other = "mx.google.com; dmarc=pass header.from=tamado.hu";
    assert.equal(
      authenticationVerdict([PASS, other], "anna@acropora.hu").reason,
      "FROM_DOMAIN_MISMATCH",
    );
    assert.equal(
      authenticationVerdict([other, PASS], "anna@acropora.hu").reason,
      "FROM_DOMAIN_MISMATCH",
    );
  });
  it("two agreeing Gmail headers are verified, and another system's well-formed header is ignored", () => {
    assert.equal(
      authenticationVerdict([PASS, PASS], "anna@acropora.hu").verified,
      true,
    );
    const foreign = "mx.other.example; dmarc=fail header.from=acropora.hu";
    assert.equal(
      authenticationVerdict([foreign, PASS], "anna@acropora.hu").verified,
      true,
    );
    assert.equal(
      authenticationVerdict([foreign], "anna@acropora.hu").reason,
      "FOREIGN_AUTHSERV",
    );
  });
  it("CONTROL: a malformed header that starts as Gmail's is never believed, in either position; a malformed foreign one is ignored", () => {
    const broken =
      "mx.google.com; spf=pass (unclosed dmarc=pass header.from=acropora.hu";
    assert.equal(
      authenticationVerdict([PASS, broken], "anna@acropora.hu").reason,
      "MALFORMED",
    );
    assert.equal(
      authenticationVerdict([broken, PASS], "anna@acropora.hu").reason,
      "MALFORMED",
    );
    assert.equal(
      authenticationVerdict(["junk ( unbalanced", PASS], "anna@acropora.hu")
        .verified,
      true,
    );
  });
  it("CONTROL: only the topmost header counts: a passing header below an absent top is not read", () => {
    assert.equal(
      authenticationVerdict([], "anna@acropora.hu").reason,
      "NO_HEADER",
    );
  });
  it("CONTROL: another system's authserv-id is not our verdict", () => {
    const foreign = PASS.replace("mx.google.com", "mx.evil.example");
    assert.deepEqual(authenticationVerdict([foreign], "anna@acropora.hu"), {
      verified: false,
      reason: "FOREIGN_AUTHSERV",
    });
  });
  it("CONTROL: a pass for another domain than the From address is not believed", () => {
    assert.deepEqual(authenticationVerdict([PASS], "anna@masik.hu"), {
      verified: false,
      reason: "FROM_DOMAIN_MISMATCH",
    });
  });
  it("CONTROL: dmarc=none or a missing dmarc result is not a pass", () => {
    // card 1eefb610: dmarc=none WITHOUT an aligned DKIM pass (here: only an aligned SPF) is named apart, and it is still NOT verified
    const none =
      "mx.google.com; spf=pass smtp.mailfrom=anna@acropora.hu; dmarc=none header.from=acropora.hu";
    assert.deepEqual(authenticationVerdict([none], "anna@acropora.hu"), {
      verified: false,
      reason: "DMARC_NONE",
    });
    const missing = "mx.google.com; spf=pass smtp.mailfrom=anna@acropora.hu";
    assert.equal(
      authenticationVerdict([missing], "anna@acropora.hu").reason,
      "DMARC_NOT_PASS",
    );
  });
  /*
    DMARC NÉLKÜL, IGAZÍTOTT DKIM-MEL (kártya 1eefb610, acrobot 64122, barracuda 64119 a-e). Egy elfogadó ág és minden feltétel legközelebbi
    tévesztése: más domain, aldomain, szülődomain, helyi részes azonosító, idézett érték, ütköző DKIM-eredmény, csak SPF, dmarc=fail, hiányzó
    és kettős dmarc, és egy második Gmail-fejléc, ami nem egyezik.
  */
  describe("dmarc=none with an exactly aligned DKIM pass (card 1eefb610)", () => {
    const none = (dkim: string, from = "partner.hu") =>
      `mx.google.com; ${dkim}; spf=pass smtp.mailfrom=bounce@esp.example; dmarc=none header.from=${from}`;
    const verdict = (header: string, address = "iroda@partner.hu") =>
      authenticationVerdict([header], address);

    it("a dkim=pass signed for exactly the From domain is verified, with its own reason", () => {
      assert.deepEqual(
        verdict(none("dkim=pass header.i=@partner.hu header.s=s1")),
        { verified: true, reason: "DKIM_ALIGNED_NO_DMARC" },
      );
      assert.deepEqual(verdict(none("dkim=pass header.d=partner.hu")), {
        verified: true,
        reason: "DKIM_ALIGNED_NO_DMARC",
      });
    });

    it("CONTROL: another domain, a subdomain or a parent domain does not align (no relaxed alignment)", () => {
      for (const [dkim, address] of [
        ["dkim=pass header.i=@esp.example", "iroda@partner.hu"],
        ["dkim=pass header.i=@mail.partner.hu", "iroda@partner.hu"],
        ["dkim=pass header.d=mail.partner.hu", "iroda@partner.hu"],
        ["dkim=pass header.i=@partner.hu", "iroda@mail.partner.hu"],
        ["dkim=pass header.d=partner.hu", "iroda@mail.partner.hu"],
      ] as const)
        assert.deepEqual(
          verdict(none(dkim, address.split("@")[1]), address),
          { verified: false, reason: "DMARC_NONE" },
          `${dkim} / ${address}`,
        );
    });

    it("CONTROL: an identity with a local part, a quoted value, or a header.d that names another domain beside a matching header.i is not taken", () => {
      for (const dkim of [
        "dkim=pass header.i=iroda@partner.hu",
        'dkim=pass header.i="@partner.hu"',
        "dkim=pass header.d=esp.example header.i=@partner.hu",
      ])
        assert.deepEqual(
          verdict(none(dkim)),
          { verified: false, reason: "DMARC_NONE" },
          dkim,
        );
    });

    it("CONTROL: a second DKIM result for the same domain that is not a pass spoils it; a pass in a comment is not an entry", () => {
      assert.equal(
        verdict(
          none(
            "dkim=pass header.i=@partner.hu; dkim=fail header.i=@partner.hu",
          ),
        ).verified,
        false,
      );
      assert.equal(
        verdict(
          none(
            "dkim=neutral (dkim=pass header.i=@partner.hu) header.i=@partner.hu",
          ),
        ).verified,
        false,
      );
    });

    it("CONTROL: an aligned DKIM pass never rescues dmarc=fail, a missing or a double dmarc result", () => {
      const dkim = "dkim=pass header.i=@partner.hu";
      assert.equal(
        verdict(
          `mx.google.com; ${dkim}; dmarc=fail (p=NONE) header.from=partner.hu`,
        ).reason,
        "DMARC_NOT_PASS",
      );
      assert.equal(
        verdict(
          `mx.google.com; ${dkim}; spf=pass smtp.mailfrom=iroda@partner.hu`,
        ).reason,
        "DMARC_NOT_PASS",
      );
      assert.equal(
        verdict(
          `mx.google.com; ${dkim}; dmarc=none header.from=partner.hu; dmarc=none header.from=partner.hu`,
        ).reason,
        "DMARC_AMBIGUOUS",
      );
    });

    it("CONTROL: every Gmail header must agree; one verified only by DKIM marks the whole mail so", () => {
      const aligned = none("dkim=pass header.i=@partner.hu");
      const failing =
        "mx.google.com; dkim=fail header.i=@partner.hu; dmarc=fail header.from=partner.hu";
      assert.equal(
        authenticationVerdict([aligned, failing], "iroda@partner.hu").verified,
        false,
      );
      assert.equal(
        authenticationVerdict([failing, aligned], "iroda@partner.hu").verified,
        false,
      );
      const passing =
        "mx.google.com; dkim=pass header.i=@partner.hu; dmarc=pass header.from=partner.hu";
      assert.deepEqual(
        authenticationVerdict([passing, aligned], "iroda@partner.hu"),
        { verified: true, reason: "DKIM_ALIGNED_NO_DMARC" },
      );
      assert.deepEqual(authenticationVerdict([passing], "iroda@partner.hu"), {
        verified: true,
        reason: "DMARC_PASS",
      });
    });
  });

  it("CONTROL (barracuda, #2645): a dmarc=pass and a header.from written by the SENDER into the spf comment or smtp.mailfrom are not the verdict", () => {
    // the envelope sender's local part is the attacker's: in the Gmail comment, and as the smtp.mailfrom value
    const inComment =
      "mx.google.com; dkim=pass header.i=@acropora.hu header.s=g; spf=pass (google.com: domain of x; dmarc=pass header.from=acropora.hu@tamado.hu designates 1.2.3.4 as permitted sender) smtp.mailfrom=x@tamado.hu; dmarc=fail (p=NONE sp=NONE dis=NONE) header.from=acropora.hu";
    assert.equal(
      authenticationVerdict([inComment], "anna@acropora.hu").verified,
      false,
    );
    assert.equal(
      authenticationVerdict([inComment], "anna@acropora.hu").reason,
      "DMARC_NOT_PASS",
    );
    const quotedMailfrom =
      'mx.google.com; spf=pass (google.com: domain of "x" designates 1.2.3.4 as permitted sender) smtp.mailfrom="x; dmarc=pass header.from=acropora.hu"@tamado.hu; dmarc=fail (p=NONE) header.from=acropora.hu';
    assert.equal(
      authenticationVerdict([quotedMailfrom], "anna@acropora.hu").verified,
      false,
    );
    assert.equal(
      authenticationVerdict([quotedMailfrom], "anna@acropora.hu").reason,
      "DMARC_NOT_PASS",
    );
  });
  it("CONTROL: a dmarc=pass inside a dkim selector value is not a dmarc result", () => {
    const selector =
      'mx.google.com; dkim=fail header.i=@acropora.hu header.s="a; dmarc=pass header.from=acropora.hu"; dmarc=fail header.from=acropora.hu';
    assert.equal(
      authenticationVerdict([selector], "anna@acropora.hu").verified,
      false,
    );
    const bare =
      "mx.google.com; dkim=fail header.s=sel header.b=dmarc=pass; dmarc=fail header.from=acropora.hu";
    assert.equal(
      authenticationVerdict([bare], "anna@acropora.hu").verified,
      false,
    );
  });
  it("CONTROL: the header.from must stand in the dmarc result itself, not in another one", () => {
    const elsewhere =
      "mx.google.com; dmarc=pass; spf=pass header.from=acropora.hu";
    assert.equal(
      authenticationVerdict([elsewhere], "anna@acropora.hu").reason,
      "FROM_DOMAIN_MISMATCH",
    );
  });
  it("CONTROL: zero or several dmarc results is not verified, and several is named", () => {
    assert.equal(
      authenticationVerdict(
        ["mx.google.com; spf=pass smtp.mailfrom=a@acropora.hu"],
        "anna@acropora.hu",
      ).verified,
      false,
    );
    const two =
      "mx.google.com; dmarc=pass header.from=acropora.hu; dmarc=fail header.from=acropora.hu";
    assert.deepEqual(authenticationVerdict([two], "anna@acropora.hu"), {
      verified: false,
      reason: "DMARC_AMBIGUOUS",
    });
  });
  it("CONTROL: an unbalanced comment, a stray closing parenthesis or an unclosed quote is malformed, never believed", () => {
    for (const broken of [
      "mx.google.com; spf=pass (google.com: domain of x ( designates 1.2.3.4); dmarc=pass header.from=acropora.hu",
      "mx.google.com; dmarc=pass header.from=acropora.hu)",
      'mx.google.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=acropora.hu',
    ])
      assert.deepEqual(authenticationVerdict([broken], "anna@acropora.hu"), {
        verified: false,
        reason: "MALFORMED",
      });
  });
  it("reads nested comments and quoted text as RFC 8601 does, and still believes a real pass", () => {
    const nested =
      'mx.google.com; spf=pass (google.com: domain of "a;b"@acropora.hu designates (1.2.3.4) as permitted sender) smtp.mailfrom=anna@acropora.hu; dmarc=pass (p=REJECT sp=REJECT (x) dis=NONE) header.from=acropora.hu';
    assert.deepEqual(authenticationVerdict([nested], "anna@acropora.hu"), {
      verified: true,
      reason: "DMARC_PASS",
    });
  });
  it("CONTROL: no From address is no verdict", () => {
    assert.equal(authenticationVerdict([PASS], null).reason, "NO_FROM");
  });
});

describe("skipReason", () => {
  const own = "ticket@acropora.hu";
  const plain = { autoSubmitted: null, precedence: null, listId: null };
  const base = {
    fromAddress: "anna@acropora.hu",
    ownAddress: own,
    headers: plain,
  };
  it("a person's mail is not skipped", () => {
    assert.equal(skipReason(base), null);
    assert.equal(
      skipReason({ ...base, headers: { ...plain, autoSubmitted: "no" } }),
      null,
    );
  });
  it("skips each machine shape with its own reason", () => {
    assert.equal(skipReason({ ...base, fromAddress: null }), "NO_FROM");
    assert.equal(skipReason({ ...base, fromAddress: own }), "OWN_ADDRESS");
    assert.equal(
      skipReason({ ...base, fromAddress: "TICKET@acropora.hu".toLowerCase() }),
      "OWN_ADDRESS",
    );
    assert.equal(
      skipReason({ ...base, fromAddress: "no-reply@x.hu" }),
      "NO_REPLY",
    );
    assert.equal(
      skipReason({ ...base, fromAddress: "noreply@x.hu" }),
      "NO_REPLY",
    );
    assert.equal(
      skipReason({ ...base, fromAddress: "mailer-daemon@googlemail.com" }),
      "NO_REPLY",
    );
    assert.equal(
      skipReason({
        ...base,
        headers: { ...plain, autoSubmitted: "auto-replied" },
      }),
      "AUTO_SUBMITTED",
    );
    assert.equal(
      skipReason({ ...base, headers: { ...plain, precedence: "bulk" } }),
      "PRECEDENCE",
    );
    assert.equal(
      skipReason({
        ...base,
        headers: { ...plain, listId: "<list.example.com>" },
      }),
      "LIST",
    );
  });
  it("CONTROL: a local part that only contains the word is not a no-reply sender", () => {
    assert.equal(skipReason({ ...base, fromAddress: "reply.anna@x.hu" }), null);
    assert.equal(
      skipReason({ ...base, fromAddress: "anna.noreplyfan@x.hu" }),
      null,
    );
  });
});

describe("cleanSubject", () => {
  it("cuts reply and forward prefixes, also repeated, and collapses spaces", () => {
    assert.equal(cleanSubject("Re: RE: Fwd:  Szűrő   hiba"), "Szűrő hiba");
    assert.equal(cleanSubject("Válasz: VS: Tov: Lámpa"), "Lámpa");
  });
  it("keeps a subject that merely starts with those letters", () => {
    assert.equal(cleanSubject("Reaktor cső törött"), "Reaktor cső törött");
    assert.equal(cleanSubject("Fwdlámpa"), "Fwdlámpa");
  });
  it("empty or missing is null; the length is capped at 300", () => {
    assert.equal(cleanSubject("Re:  "), null);
    assert.equal(cleanSubject(null), null);
    assert.equal(cleanSubject("x".repeat(400))?.length, 300);
  });
});

describe("cleanMailBody", () => {
  it("leaves a plain report whole, names and numbers included (this is the reading copy, not a redaction)", () => {
    const body =
      "Szia!\n\nA 3-as medence szivattyúja leállt.\nKovács Anna, +36 30 123 4567";
    assert.deepEqual(cleanMailBody(body), { text: body, truncated: false });
  });
  it("cuts an English quoted reply and drops quote lines", () => {
    const body =
      "A szűrő csöpög.\n> régi sor\n\nOn Mon, 16 Nov 2026 at 10:00, Anna <anna@acropora.hu> wrote:\n> idézett\nmaradék";
    assert.equal(cleanMailBody(body).text, "A szűrő csöpög.");
  });
  it("cuts a quoted reply whose header wraps onto a second line", () => {
    const body =
      "Csöpög.\n\nOn Mon, 16 Nov 2026 at 10:00, Kovács Anna <anna@acropora.hu>\nwrote:\n> régi";
    assert.equal(cleanMailBody(body).text, "Csöpög.");
  });
  it("cuts a Hungarian quoted reply", () => {
    const body =
      "Megjött a szűrő.\n\n2026. nov. 16., H, 10:00 időpontban Anna <anna@acropora.hu> írta:\n> régi";
    assert.equal(cleanMailBody(body).text, "Megjött a szűrő.");
  });
  /*
    THE ec7b947b TEST MAIL (acrobot 2026-11-26 09:02, the mail of 08:01:54 UTC): the writer's own text carries the sentence "A telefonban a szerelő
    ezt írta:" and two lines of their own after it, then the Gmail Hungarian reply header, then the old mail quoted. The cut took the writer's own
    sentence for the header and threw away two lines. WHAT TURNS THIS RED: a cut at any line that merely ends in "ezt írta:"; a header that is not
    cut (the old mail would stay in the report); the quote lines kept; the blank run not collapsed.
  */
  const FLOTTA_PROBA =
    "A szűrő a 3-as medencénél csöpög.\nA telefonban a szerelő ezt írta:\nA cső a csőnél is folyik, kérlek jöjjetek ki.\n\n2026. nov. 25., Sze, 10:12 időpontban Szerelő Sándor <szerelo@acropora.example> ezt írta:\n> Kérlek nézzétek meg a szűrőt.\n> Ez a régi levél, ez összecsukva kell legyen.";
  it("keeps the writer's own 'ezt írta:' sentence and the lines after it, and cuts only the real reply header (the ec7b947b test mail)", () => {
    assert.equal(
      cleanMailBody(FLOTTA_PROBA).text,
      "A szűrő a 3-as medencénél csöpög.\nA telefonban a szerelő ezt írta:\nA cső a csőnél is folyik, kérlek jöjjetek ki.",
    );
  });
  it("a Hungarian 'írta:' line is a header only with 'időpontban' or with the quote right after it", () => {
    // the writer's own sentence, no quote after it: kept
    assert.equal(
      cleanMailBody("Ő ezt írta:\nCsöpög a cső.").text,
      "Ő ezt írta:\nCsöpög a cső.",
    );
    // blank lines between the header and the quote do not hide the quote
    assert.equal(
      cleanMailBody(
        "Csöpög.\n\nKovács Anna <anna@acropora.hu> ezt írta:\n\n> régi",
      ).text,
      "Csöpög.",
    );
    // a header without 'időpontban' (another client) but with the quote after it: cut
    assert.equal(
      cleanMailBody("Csöpög.\nKovács Anna írta:\n> régi\nmaradék").text,
      "Csöpög.",
    );
    // 'időpontban' alone cuts (Gmail's header), even when the quote lines are missing
    assert.equal(
      cleanMailBody(
        "Csöpög.\n2026. nov. 16., H, 10:00 időpontban Anna <a@b.hu> írta:\nrégi",
      ).text,
      "Csöpög.",
    );
  });
  // barracuda's note on #2993: a client that wraps Gmail's Hungarian header (the "időpontban" on the first line, the address and "ezt írta:" on the second)
  // must be cut at the FIRST line, or its half stays in the report text
  it("cuts a wrapped Hungarian reply header at its first line", () => {
    assert.equal(
      cleanMailBody(
        "Csöpög a cső.\n2026. nov. 25., Sze, 10:12 időpontban\nSzerelő Sándor <szerelo@acropora.example> ezt írta:\n> régi levél",
      ).text,
      "Csöpög a cső.",
    );
    // the same wrap with a blank line before it, and the writer's own lines kept above
    assert.equal(
      cleanMailBody(
        "A szűrő csöpög.\nA telefonban a szerelő ezt írta:\nA cső is folyik.\n\n2026. nov. 25., Sze, 10:12 időpontban\nSzerelő Sándor <szerelo@acropora.example> ezt írta:\n> régi levél",
      ).text,
      "A szűrő csöpög.\nA telefonban a szerelő ezt írta:\nA cső is folyik.",
    );
  });
  it("an 'időpontban' line of the writer's own is kept when no 'írta:' line follows", () => {
    assert.equal(
      cleanMailBody("Az időpontban megegyeztünk.\nHétfőn jövünk.").text,
      "Az időpontban megegyeztünk.\nHétfőn jövünk.",
    );
    assert.equal(
      cleanMailBody("Az időpontban megegyeztünk.\nÉs ő ezt írta: igen.").text,
      "Az időpontban megegyeztünk.\nÉs ő ezt írta: igen.",
    );
  });
  it("cuts an Outlook style header block and a forwarded divider", () => {
    const outlook =
      "Lásd lent.\n\nFrom: Anna <anna@acropora.hu>\nSent: Monday, November 16, 2026 10:00\nTo: ticket@acropora.hu\nrégi";
    assert.equal(cleanMailBody(outlook).text, "Lásd lent.");
    const forwarded =
      "Továbbítom.\n---------- Forwarded message ----------\nrégi";
    assert.equal(cleanMailBody(forwarded).text, "Továbbítom.");
  });
  it("cuts the signature delimiter and a phone footer", () => {
    assert.equal(
      cleanMailBody("Csöpög a cső.\n-- \nAnna\nAcropora Kft.").text,
      "Csöpög a cső.",
    );
    assert.equal(
      cleanMailBody("Csöpög a cső.\nSent from my iPhone").text,
      "Csöpög a cső.",
    );
  });
  it("CONTROL: a line that only starts with From: without a header block after it is report text", () => {
    const body = "From: a 2-es medencéből csöpög.\nÉs a 3-asból is.";
    assert.equal(cleanMailBody(body).text, body);
  });
  it("caps the length and says so", () => {
    const out = cleanMailBody("a".repeat(5000), 4000);
    assert.equal(out.text.length, 4000);
    assert.equal(out.truncated, true);
  });
  it("collapses runs of blank lines and normalizes CRLF", () => {
    assert.equal(
      cleanMailBody("egy\r\n\r\n\r\n\r\nkettő").text,
      "egy\n\nkettő",
    );
  });
});

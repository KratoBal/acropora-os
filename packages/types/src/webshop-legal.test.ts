import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ACROPORA_COMPANY } from "./company.js";
import {
  WEBSHOP_LEGAL_BLOCK_IDS,
  WEBSHOP_LEGAL_PLACEHOLDER_MARK,
  WEBSHOP_LEGAL_TEST_VERSION,
  WEBSHOP_LEGAL_VERSIONS,
  webshopLegalBlocks,
  webshopLegalHasOpenMark,
  webshopLegalIsComplete,
  webshopLegalMissing,
  webshopLegalParagraphs,
  webshopLegalPart,
  webshopLegalSendRefusal,
  webshopLegalVersionKnown,
  type WebshopLegalTexts,
  type WebshopLegalVersions,
} from "./webshop-legal.js";
import { SHOP_CONTACT, parseWebshopMailFacts } from "./webshop-mail.js";

/*
  THE LEGAL PART OF THE ORDER CONFIRMATION (P0 #2). What turns these red: a
  version the shop can name that the OS does not know (the two the checkout
  records); a known version without all four documents; an unknown version
  getting a guessed text instead of a refusal; a missing version getting a
  legal part; a placeholder passing for a finished text; the company's lines
  leaving out the seat, the e-mail or the marked gaps.
*/
describe("the legal versions", () => {
  it("every version the checkout records is known, with the four documents in order (the test shop's `teszt-mod` too)", () => {
    for (const version of [
      "unas-shop-2026-09-29",
      "fogyasztobarat-JPNFMVH0",
      "teszt-mod",
    ]) {
      const known = WEBSHOP_LEGAL_VERSIONS[version];
      assert.ok(known, version);
      assert.deepEqual(
        known.blocks.map((b) => b.id),
        [...WEBSHOP_LEGAL_BLOCK_IDS],
      );
    }
  });

  it("no version is complete without saved texts: every block of the code is a marked placeholder", () => {
    for (const version of Object.keys(WEBSHOP_LEGAL_VERSIONS)) {
      assert.equal(webshopLegalIsComplete(version), false, version);
      assert.ok(
        WEBSHOP_LEGAL_VERSIONS[version]!.blocks.every((b) => b.placeholder),
      );
    }
    assert.equal(webshopLegalIsComplete("ismeretlen"), false);
  });
});

describe("webshopLegalPart", () => {
  it("a missing version is no legal part at all", () => {
    for (const version of [null, undefined, "", "   "])
      assert.equal(webshopLegalPart(version), null, String(version));
  });

  it("an unknown version is a refusal that names it, not a guessed text", () => {
    const part = webshopLegalPart("regi-bolt-2020");
    assert.ok(part && !part.ok);
    assert.match(part.reason, /regi-bolt-2020/);
    assert.match(part.reason, /nem küldhető el/);
  });

  it("a known version carries the four documents, the seller's data and the placeholder mark, in html and text", () => {
    const part = webshopLegalPart("unas-shop-2026-09-29");
    assert.ok(part && part.ok);
    for (const title of [
      "Általános szerződési feltételek",
      "Tájékoztató az elállási jogról",
      "Elállási nyilatkozat (minta)",
      "Adatkezelési tájékoztató",
      "Az eladó adatai",
    ]) {
      assert.match(
        part.html,
        new RegExp(title.replace(/[()]/g, "\\$&")),
        title,
      );
      assert.ok(part.text.toUpperCase().includes(title.toUpperCase()), title);
    }
    assert.ok(part.html.includes(ACROPORA_COMPANY.address));
    // THE CUSTOMER'S CONTACT ADDRESS IS webshop@ (Balázs, 2026-12-22, #14), never the office's info@
    assert.ok(part.text.includes(`E-mail: ${SHOP_CONTACT}`));
    assert.ok(part.html.includes(SHOP_CONTACT));
    assert.doesNotMatch(part.text, /info@acropora\.hu/);
    assert.doesNotMatch(part.html, /info@acropora\.hu/);
    // the company's full tax number and registration number are known (acrobot, 2026-12-22): no gap on those two lines
    assert.match(part.text, /Adószám: 23916229-2-42/);
    assert.match(part.text, /Cégjegyzékszám: 01-09-984032/);
    assert.doesNotMatch(part.text, /(Adószám|Cégjegyzékszám): \[HELYŐRZŐ\]/);
    // the four blocks are still placeholders until the settings page holds their texts
    assert.ok(part.html.includes(WEBSHOP_LEGAL_PLACEHOLDER_MARK));
  });

  it("the version is trimmed, and the label is escaped into the html", () => {
    const part = webshopLegalPart("  fogyasztobarat-JPNFMVH0  ");
    assert.ok(part && part.ok);
    assert.doesNotMatch(part.html, /<script/);
  });
});

/*
  THE SEND GATE (card d3ccef2e). What turns these red: a live version sending
  with placeholders; the refusal not naming what is missing; the test shop's
  version held (it sends marked placeholders on purpose); a missing or unknown
  version answered here instead of by the renderer; a complete version held.
*/
describe("webshopLegalSendRefusal", () => {
  it("holds every live version without saved texts, naming the four documents (the company lines are no gap any more)", () => {
    for (const version of Object.keys(WEBSHOP_LEGAL_VERSIONS)) {
      if (version === WEBSHOP_LEGAL_TEST_VERSION) continue;
      const refusal = webshopLegalSendRefusal(` ${version} `);
      assert.ok(refusal, version);
      assert.ok(refusal.includes(version), version);
      for (const block of WEBSHOP_LEGAL_VERSIONS[version]!.blocks)
        assert.ok(refusal.includes(block.title), `${version}: ${block.title}`);
      assert.doesNotMatch(refusal, /Adószám|Cégjegyzékszám/);
      assert.match(refusal, /Webshop jogi szövegek/);
    }
  });

  it("lets the test shop's version through, and leaves a missing or unknown one to the renderer", () => {
    assert.equal(WEBSHOP_LEGAL_TEST_VERSION, "teszt-mod");
    assert.ok(WEBSHOP_LEGAL_VERSIONS[WEBSHOP_LEGAL_TEST_VERSION]);
    for (const version of [
      WEBSHOP_LEGAL_TEST_VERSION,
      null,
      undefined,
      "",
      "regi-bolt-2020",
    ])
      assert.equal(webshopLegalSendRefusal(version), null, String(version));
  });

  it("lets a complete version through", () => {
    assert.equal(
      webshopLegalSendRefusal("fogyasztobarat-JPNFMVH0", {}, () => true),
      null,
    );
  });
});

describe("the facts carry the version", () => {
  const order = {
    display_id: 45,
    items: [],
    shipping: [],
    total: 1000,
    payment: "COD",
    pickup: false,
  };

  it("legal_version is read when sent, null when absent", () => {
    const sent = parseWebshopMailFacts("order-placed", {
      orders: [order],
      legal_version: "unas-shop-2026-09-29",
    });
    assert.ok(sent.ok && sent.facts.template === "order-placed");
    if (sent.ok && sent.facts.template === "order-placed")
      assert.equal(sent.facts.legal_version, "unas-shop-2026-09-29");

    const absent = parseWebshopMailFacts("order-placed", { orders: [order] });
    assert.ok(absent.ok && absent.facts.template === "order-placed");
    if (absent.ok && absent.facts.template === "order-placed")
      assert.equal(absent.facts.legal_version, null);
  });

  it("a legal_version that is not a string is a bad request", () => {
    const bad = parseWebshopMailFacts("order-placed", {
      orders: [order],
      legal_version: 7,
    });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.match(bad.error, /legal_version/);
  });
});

/*
  THE TEXTS THE OS SETTINGS HOLD (acrobot 77757, 2026-12-22): the four blocks are saved text, not code. What turns these red: a saved text that does not reach the
  mail; a saved text that carries markup into the mail; a version complete with one block empty (or only blank lines); a version sending while a block is still a gap; a
  version complete only by ANOTHER version's texts; the test shop's version held; a gap that no longer names the block that is missing.
*/
const TEXTS = (
  versions: string[],
  blocks: readonly string[] = WEBSHOP_LEGAL_BLOCK_IDS,
): WebshopLegalTexts =>
  Object.fromEntries(
    versions.map((v) => [
      v,
      Object.fromEntries(
        blocks.map((b) => [
          b,
          `A(z) ${b} első bekezdése.\n\nMásodik bekezdés, sortöréssel\nés folytatással.`,
        ]),
      ),
    ]),
  ) as WebshopLegalTexts;

describe("saved legal texts", () => {
  it("paragraphs are split on blank lines, a line break inside one becomes a space, empty ones are dropped", () => {
    assert.deepEqual(
      webshopLegalParagraphs("Egy.\n\nKettő\nsoronként.\r\n\r\n  \n\nHárom."),
      ["Egy.", "Kettő soronként.", "Három."],
    );
    for (const none of [null, undefined, "", "  \n \n\n  "])
      assert.deepEqual(webshopLegalParagraphs(none), [], String(none));
  });

  it("a saved text reaches the mail in html and text, and what it carries as markup is escaped", () => {
    const stored: WebshopLegalTexts = {
      "fogyasztobarat-JPNFMVH0": {
        aszf: "Első <b>bekezdés</b> & több.\n\nMásodik.",
      },
    };
    const part = webshopLegalPart("fogyasztobarat-JPNFMVH0", stored);
    assert.ok(part && part.ok);
    assert.ok(
      part.html.includes(
        "<p>Első &lt;b&gt;bekezdés&lt;/b&gt; &amp; több.</p><p>Második.</p>",
      ),
    );
    assert.doesNotMatch(part.html, /<b>/);
    assert.ok(part.text.includes("Első <b>bekezdés</b> & több.\n\nMásodik."));
    // the other three blocks are still the marked placeholders
    assert.equal((part.text.match(/\[HELYŐRZŐ\]/g) ?? []).length, 3);
  });

  it("a version is complete only when every one of the four blocks has a text of its own version", () => {
    const live = "fogyasztobarat-JPNFMVH0";
    assert.equal(webshopLegalIsComplete(live, TEXTS([live])), true);
    // three of four, or a blank text: still a gap
    assert.equal(
      webshopLegalIsComplete(
        live,
        TEXTS([live], ["aszf", "elallasi-tajekoztato", "elallasi-nyilatkozat"]),
      ),
      false,
    );
    assert.equal(
      webshopLegalIsComplete(live, {
        [live]: { ...TEXTS([live])[live], adatkezeles: "  \n\n " },
      }),
      false,
    );
    // another version's texts do not complete this one
    assert.equal(
      webshopLegalIsComplete(live, TEXTS(["unas-shop-2026-09-29"])),
      false,
    );
    assert.deepEqual(
      webshopLegalMissing(
        live,
        TEXTS([live], ["aszf", "elallasi-tajekoztato", "elallasi-nyilatkozat"]),
      ),
      ["Adatkezelési tájékoztató"],
    );
    assert.equal(
      webshopLegalIsComplete("ismeretlen", TEXTS(["ismeretlen"])),
      false,
    );
  });

  it("the send gate lets a live version go exactly when its four blocks are saved, and names the missing one until then", () => {
    const live = "unas-shop-2026-09-29";
    assert.equal(webshopLegalSendRefusal(live, TEXTS([live])), null);
    const refusal = webshopLegalSendRefusal(
      live,
      TEXTS([live], ["aszf", "elallasi-nyilatkozat", "adatkezeles"]),
    );
    assert.ok(refusal);
    assert.match(refusal, /Tájékoztató az elállási jogról/);
    assert.doesNotMatch(
      refusal,
      /Általános szerződési feltételek|Adatkezelési|Elállási nyilatkozat/,
    );
    // a version whose texts are saved still sends in the other live version's absence: they are separate
    assert.ok(
      webshopLegalSendRefusal("fogyasztobarat-JPNFMVH0", TEXTS([live])),
    );
  });

  it("the test shop's version stays through whatever is saved or not, and the blocks keep their order", () => {
    assert.equal(webshopLegalSendRefusal(WEBSHOP_LEGAL_TEST_VERSION, {}), null);
    assert.deepEqual(
      webshopLegalBlocks(
        "fogyasztobarat-JPNFMVH0",
        TEXTS(["fogyasztobarat-JPNFMVH0"]),
      ).map((b) => b.id),
      [...WEBSHOP_LEGAL_BLOCK_IDS],
    );
    assert.deepEqual(webshopLegalBlocks("ismeretlen", {}), []);
  });
});

/*
  A SAVED DRAFT WITH AN OPEN MARK IS NO TEXT (barracuda 77792, acrobot 77794). A legal text's draft is made with `[KITÖLTENDŐ: ...]` in it; saved, it must not make
  the version complete and let the confirmation go out with the mark. What turns these red: a saved mark (any of the three forms, in any paragraph) counting as a
  text; the gap not naming the block; a prose "kitöltendő" or a lower-case "helyőrző" being taken for a mark; the English form not being one.
*/
describe("a saved text that still carries an open mark", () => {
  const live = "fogyasztobarat-JPNFMVH0";
  const withBlock = (aszf: string): WebshopLegalTexts => ({
    [live]: { ...TEXTS([live])[live], aszf },
  });

  it("is no text: the version stays incomplete, the send gate holds, and the gap names the block", () => {
    for (const draft of [
      "Az ÁSZF. [KITÖLTENDŐ: jogi ellenőrzés]",
      "Első bekezdés.\n\nMásodik. [TO BE FILLED IN: legal check]",
      "[HELYŐRZŐ] Ide kerül a szöveg.",
      "Egy.\n\n[ KITÖLTENDŐ ]",
    ]) {
      const stored = withBlock(draft);
      assert.equal(webshopLegalIsComplete(live, stored), false, draft);
      const refusal = webshopLegalSendRefusal(live, stored);
      assert.ok(refusal, draft);
      assert.match(refusal, /Általános szerződési feltételek/);
      assert.doesNotMatch(
        refusal,
        /Tájékoztató az elállási jogról|Adatkezelési/,
      );
      assert.equal(
        webshopLegalBlocks(live, stored)[0]!.placeholder,
        true,
        draft,
      );
      assert.equal(webshopLegalHasOpenMark(draft), true, draft);
    }
  });

  it("the mail prints the placeholder for it, not the draft", () => {
    const part = webshopLegalPart(
      live,
      withBlock("Az ÁSZF. [KITÖLTENDŐ: jogi ellenőrzés]"),
    );
    assert.ok(part && part.ok);
    assert.doesNotMatch(part.text, /Az ÁSZF\. \[KITÖLTENDŐ/);
    assert.match(
      part.text,
      /\[HELYŐRZŐ\] Ide kerül a\(z\) „Általános szerződési feltételek” szövege\./,
    );
  });

  it("a prose word or a lower-case mark is no mark, and the same text without the mark is a text", () => {
    for (const prose of [
      "A nyilatkozatot a vevő kitöltendő űrlapon adja le.",
      "A helyőrző szó itt csak magyarázat.",
      "KITÖLTENDŐ nagybetűvel, de zárójel nélkül.",
    ]) {
      assert.equal(webshopLegalHasOpenMark(prose), false, prose);
      assert.equal(webshopLegalIsComplete(live, withBlock(prose)), true, prose);
    }
    assert.equal(webshopLegalHasOpenMark(null), false);
    assert.equal(webshopLegalHasOpenMark(undefined), false);
  });
});

/*
  THE VERSIONS THE OS STORES (acrobot 77794 / 77796, 2026-12-22): a version an editor created is known to every legal function once it is passed as `versions`. What turns
  these red: a stored version unknown (its mails refused) or the three code versions needing it; an object property name ("constructor", "__proto__", "toString") taken for a
  version; a stored version's label not reaching the mail; a stored version complete without its own four texts; a stored label overriding a code version's.
*/
describe("stored legal versions", () => {
  const mine = "fogyasztobarat-jpnfmvh0-r2";
  const versions: WebshopLegalVersions = {
    [mine]: { label: "Tavaszi módosítás" },
  };

  it("is known only when passed, the code's three always, and an object property name never", () => {
    assert.equal(webshopLegalVersionKnown(mine), false);
    assert.equal(webshopLegalVersionKnown(mine, versions), true);
    for (const v of Object.keys(WEBSHOP_LEGAL_VERSIONS))
      assert.equal(webshopLegalVersionKnown(v), true, v);
    for (const bad of [
      "constructor",
      "__proto__",
      "toString",
      "hasOwnProperty",
      "valueOf",
    ]) {
      assert.equal(webshopLegalVersionKnown(bad), false, bad);
      assert.equal(webshopLegalVersionKnown(bad, versions), false, bad);
      assert.equal(webshopLegalIsComplete(bad, {}, versions), false, bad);
      assert.deepEqual(webshopLegalBlocks(bad, {}, versions), [], bad);
    }
  });

  it("the part carries its label and saved texts; without being passed the version is a refusal", () => {
    const part = webshopLegalPart(mine, TEXTS([mine]), versions);
    assert.ok(part && part.ok);
    assert.match(part.html, /Tavaszi módosítás/);
    assert.match(part.text, /A\(z\) aszf első bekezdése\./);
    assert.doesNotMatch(part.text, /\[HELYŐRZŐ\]/);
    const refused = webshopLegalPart(mine, TEXTS([mine]));
    assert.ok(refused && !refused.ok);
    assert.match(refused.reason, /ismeretlen/);
  });

  it("is complete only with its own four texts, and the send gate follows", () => {
    assert.equal(webshopLegalIsComplete(mine, TEXTS([mine]), versions), true);
    assert.equal(
      webshopLegalIsComplete(
        mine,
        TEXTS(["fogyasztobarat-JPNFMVH0"]),
        versions,
      ),
      false,
    );
    assert.equal(
      webshopLegalIsComplete(mine, TEXTS([mine], ["aszf"]), versions),
      false,
    );
    assert.equal(
      webshopLegalSendRefusal(mine, TEXTS([mine]), undefined, versions),
      null,
    );
    const refusal = webshopLegalSendRefusal(
      mine,
      TEXTS([mine], ["aszf", "adatkezeles"]),
      undefined,
      versions,
    );
    assert.ok(refusal);
    assert.match(refusal, /Tájékoztató az elállási jogról/);
    assert.deepEqual(webshopLegalMissing(mine, {}, versions).length, 4);
    // not passed: the gate leaves an unknown version to the renderer, as before
    assert.equal(webshopLegalSendRefusal(mine, TEXTS([mine])), null);
  });

  it("a code version keeps its own label whatever a stored row says", () => {
    const part = webshopLegalPart(
      "teszt-mod",
      {},
      { "teszt-mod": { label: "ÁTÍRT CÍMKE" } },
    );
    assert.ok(part && part.ok);
    assert.doesNotMatch(part.html, /ÁTÍRT CÍMKE/);
    assert.match(part.html, /teszt kirakat/);
  });
});

describe("the company's full numbers", () => {
  it("the full tax number begins with the base the OS always had, and the registration number has the court's form", () => {
    assert.ok(
      ACROPORA_COMPANY.taxNumber.startsWith(ACROPORA_COMPANY.taxNumberBase),
    );
    assert.match(ACROPORA_COMPANY.taxNumber, /^\d{8}-[1-5]-\d{2}$/);
    assert.match(
      ACROPORA_COMPANY.companyRegistrationNumber,
      /^\d{2}-\d{2}-\d{6}$/,
    );
  });
});

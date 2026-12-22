import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BadRequestException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  WEBSHOP_MAIL_SAMPLE_FACTS,
  type WebshopLegalTexts,
  type WebshopLegalVersions,
} from "@acropora/types";

import type { TicketMailRepository } from "../../notifications/mail/ticket-mail.repository.js";
import type { WebshopLegalRepository } from "../../webshop-legal/webshop-legal.repository.js";
import { WebshopMailController } from "./webshop-mail.controller.js";

const controller = (
  stored: { subject: string; body: string; bodyHtml: string | null } | null,
  asked: string[] = [],
  legal?: {
    texts: () => Promise<WebshopLegalTexts>;
    versionLabels?: () => Promise<WebshopLegalVersions>;
    stampAndRead?: (
      id: string,
      label: string,
      ready: (texts: WebshopLegalTexts) => boolean,
    ) => Promise<{ texts: WebshopLegalTexts; stamped: boolean }>;
  },
) =>
  new WebshopMailController(
    {
      template: async (id: string) => (asked.push(id), stored),
    } as unknown as TicketMailRepository,
    undefined,
    legal
      ? ({
          versionLabels: async () => ({}),
          // the default: the locked read sees what texts() sees
          stampAndRead: async (
            _id: string,
            _label: string,
            ready: (texts: WebshopLegalTexts) => boolean,
          ) => {
            const t = await legal.texts();
            return { texts: t, stamped: ready(t) };
          },
          ...legal,
        } as unknown as WebshopLegalRepository)
      : undefined,
  );

const request = (template: string, extra: Record<string, unknown> = {}) => ({
  template,
  facts_version: 1,
  facts: JSON.parse(
    JSON.stringify(
      WEBSHOP_MAIL_SAMPLE_FACTS[
        template as keyof typeof WEBSHOP_MAIL_SAMPLE_FACTS
      ],
    ),
  ),
  ...extra,
});

/*
  THE STATUS CODE IS THE WEBSHOP'S INSTRUCTION (murena 26552): a 400 or a 422
  is raised at once and not retried, anything 5xx is retried. A wrong code
  here means a broken template is retried every few minutes for an hour, or a
  passing outage is raised as a broken template.
*/
describe("WebshopMailController.render", () => {
  it("renders the default under the OS key, and says it is not customized", async () => {
    const asked: string[] = [];
    const mail = await controller(null, asked).render(request("order-shipped"));
    assert.deepEqual(asked, ["WEBSHOP_ORDER_SHIPPED"]);
    assert.equal(mail.subject, "Feladtuk a csomagodat (#38)");
    assert.equal(mail.customized, false);
    assert.match(mail.html, /CLFOX0000000000/);
  });

  it("a stored template wins, and is reported as customized", async () => {
    const mail = await controller({
      subject: "Úton a #{{rendeles_szam}}",
      body: "",
      bodyHtml: "<p>Szia {{ugyfel_neve}}!</p>",
    }).render(
      request("order-shipped", {
        facts: {
          ...request("order-shipped").facts,
          customer_name: "Nagy Emese",
        },
      }),
    );
    assert.equal(mail.subject, "Úton a #38");
    assert.match(mail.text, /^Szia Nagy Emese!/);
    assert.equal(mail.customized, true);
  });

  /*
    THE LANGUAGE PICKS THE KEY (card d5c6befd). An order without a language is
    Hungarian and never even asks for the English twin; an English order asks
    for the twin first.
  */
  it("an order without a language is Hungarian and does not ask for the twin", async () => {
    const asked: string[] = [];
    const facts = request("order-shipped").facts;
    delete facts.locale;
    const mail = await controller(null, asked).render(
      request("order-shipped", { facts }),
    );
    assert.deepEqual(asked, ["WEBSHOP_ORDER_SHIPPED"]);
    assert.equal(mail.subject, "Feladtuk a csomagodat (#38)");
  });

  it("an English order renders the English default of the twin key", async () => {
    const asked: string[] = [];
    const mail = await controller(null, asked).render(
      request("order-shipped", {
        facts: { ...request("order-shipped").facts, locale: "en" },
      }),
    );
    assert.deepEqual(asked, ["WEBSHOP_ORDER_SHIPPED_EN"]);
    assert.equal(mail.subject, "We have shipped your parcel (#38)");
    assert.match(mail.html, /<html lang="en">/);
    assert.equal(mail.customized, false);
  });

  it("a stored English text wins for the English order, and a stored Hungarian one is not used", async () => {
    const stored = {
      subject: "On its way #{{rendeles_szam}}",
      body: "",
      bodyHtml: "<p>Hello {{ugyfel_neve}}!</p>",
    };
    const onlyEnglish = new WebshopMailController({
      template: async (id: string) =>
        id === "WEBSHOP_ORDER_SHIPPED_EN" ? stored : null,
    } as unknown as TicketMailRepository);
    const english = await onlyEnglish.render(
      request("order-shipped", {
        facts: {
          ...request("order-shipped").facts,
          locale: "en",
          customer_name: "Emese Nagy",
        },
      }),
    );
    assert.equal(english.subject, "On its way #38");
    assert.match(english.text, /^Hello Emese Nagy!/);
    assert.equal(english.customized, true);

    const onlyHungarian = new WebshopMailController({
      template: async (id: string) =>
        id === "WEBSHOP_ORDER_SHIPPED" ? stored : null,
    } as unknown as TicketMailRepository);
    const fallback = await onlyHungarian.render(
      request("order-shipped", {
        facts: { ...request("order-shipped").facts, locale: "en" },
      }),
    );
    assert.equal(fallback.subject, "We have shipped your parcel (#38)");
    assert.equal(fallback.customized, false);
  });

  /*
    THE USAGE GUIDES ARE BEHIND THE OS SWITCH (V3.3, acrobot 50127): the texts wait for Balázs's approval, and the shop
    already sends the guides. WHAT TURNS THIS RED: the section drawn with the switch unset, or with anything but exactly
    "true"; the mail with the switch off differing in any byte from the one the shop would get without guides; the section
    missing with the switch on for a Hungarian order; an English order getting the Hungarian-only section.
  */
  it('usage guides: only with the switch exactly "true", and only for a Hungarian order', async () => {
    const withGuides = (locale: "hu" | "en") =>
      request("order-shipped", {
        facts: {
          ...request("order-shipped").facts,
          locale,
          shipped: {
            ...request("order-shipped").facts.shipped,
            usage_guides: [
              {
                title: "KZ Amino",
                excerpt: "Aminosavat ad a koralloknak.",
                dosing: ["1 drop/100 L/day"],
                url: "https://shop.example/hu/termek/kz-amino",
              },
            ],
          },
        },
      });
    const render = (environment: NodeJS.ProcessEnv, locale: "hu" | "en") =>
      new WebshopMailController(
        { template: async () => null } as unknown as TicketMailRepository,
        environment,
      ).render(withGuides(locale));
    const section = "Használati útmutató a rendelt termékeidhez";

    const without = await new WebshopMailController(
      { template: async () => null } as unknown as TicketMailRepository,
      {},
    ).render(
      request("order-shipped", {
        facts: { ...request("order-shipped").facts, locale: "hu" },
      }),
    );
    for (const value of [undefined, "", "1", "TRUE", "yes"]) {
      const off = await render(
        value === undefined
          ? {}
          : { ACROPORA_WEBSHOP_MAIL_USAGE_GUIDES: value },
        "hu",
      );
      assert.deepEqual(off, without, String(value));
    }

    const on = await render(
      { ACROPORA_WEBSHOP_MAIL_USAGE_GUIDES: "true" },
      "hu",
    );
    assert.match(on.text, new RegExp(section));
    assert.match(
      on.text,
      /Adagolás \(a gyártó szerint\): 1 csepp \/ 100 liter, naponta/,
    );
    assert.match(on.html, new RegExp(section));

    const english = await render(
      { ACROPORA_WEBSHOP_MAIL_USAGE_GUIDES: "true" },
      "en",
    );
    assert.doesNotMatch(english.text, /útmutató|Adagolás/);
    assert.doesNotMatch(english.html, /útmutató|Adagolás/);
  });

  it("400: a language that is neither hu nor en", async () => {
    await assert.rejects(
      controller(null).render(
        request("order-shipped", {
          facts: { ...request("order-shipped").facts, locale: "de" },
        }),
      ),
      (e: unknown) =>
        e instanceof BadRequestException &&
        e.message === "Hibás kérés: facts.locale: hu vagy en kell.",
    );
  });

  it("400: another facts version", async () => {
    await assert.rejects(
      controller(null).render(request("order-shipped", { facts_version: 2 })),
      (e: unknown) =>
        e instanceof BadRequestException &&
        e.message === "A facts_version 1 kell, a kérésben 2 áll.",
    );
  });

  it("400: an unknown template or a wrong fact, named", async () => {
    await assert.rejects(
      controller(null).render({
        template: "order-nincs",
        facts_version: 1,
        facts: {},
      }),
      (e: unknown) =>
        e instanceof BadRequestException &&
        e.message === "Hibás kérés: template: ismeretlen sablon.",
    );
    const facts = request("payment-refunded");
    delete facts.facts.refund.amount;
    await assert.rejects(
      controller(null).render(facts),
      (e: unknown) =>
        e instanceof BadRequestException &&
        e.message === "Hibás kérés: facts.refund.amount: szám kell.",
    );
  });

  it("422: a stored template that cannot be rendered", async () => {
    await assert.rejects(
      controller({
        subject: "x",
        body: "",
        bodyHtml: "<p>{{nincs_ilyen}}</p>",
      }).render(request("order-status-closed")),
      (e: unknown) =>
        e instanceof UnprocessableEntityException &&
        e.message ===
          "A(z) WEBSHOP_ORDER_CLOSED sablonban ismeretlen változó áll: {{nincs_ilyen}}.",
    );
  });

  /*
    P0 #2: a legal version the OS does not know holds the mail with a 422 (the
    shop raises it, does not retry), and the known one renders with the legal
    part. MI PIROSIT: ha az ismeretlen verzioju level kimenne; ha az ismert
    verzio nem jutna el a rendereleshez.
  */
  it("422: an order confirmation naming a legal version the OS does not know", async () => {
    const asked = request("order-placed");
    asked.facts.legal_version = "regi-bolt-2020";
    await assert.rejects(
      controller(null).render(asked),
      (e: unknown) =>
        e instanceof UnprocessableEntityException &&
        /regi-bolt-2020/.test(e.message),
    );
  });

  it("the test shop's confirmation carries the legal part, placeholders marked", async () => {
    const asked = request("order-placed");
    asked.facts.legal_version = "teszt-mod";
    const mail = await controller(null).render(asked);
    assert.match(mail.html, /Jogi tájékoztatók/);
    assert.match(mail.text, /AZ ELADÓ ADATAI/);
    assert.match(mail.text, /\[HELYŐRZŐ\]/);
  });

  /*
    Card d3ccef2e: a live version whose texts are still placeholders holds the
    confirmation with a 422 that names what is missing. MI PIROSIT: ha egy eles
    verzioju visszaigazolo helyorzovel kimenne; ha a kapu mas levelet is
    megallitana (a feladott-level itt ugyanazzal a sablonnal at kell menjen).
  */
  for (const version of ["unas-shop-2026-09-29", "fogyasztobarat-JPNFMVH0"])
    it(`422: a confirmation under ${version} while its texts are placeholders`, async () => {
      const asked = request("order-placed");
      asked.facts.legal_version = version;
      await assert.rejects(
        controller(null).render(asked),
        (e: unknown) =>
          e instanceof UnprocessableEntityException &&
          e.message.includes(version) &&
          /Általános szerződési feltételek/.test(e.message) &&
          // the company lines are known now (acrobot 77757): the gap is the four documents, and the message says where to fill them
          !/Cégjegyzékszám|Adószám/.test(e.message) &&
          /Webshop jogi szövegek/.test(e.message),
      );
    });

  it("the gate is the confirmation's only: a shipped mail still renders", async () => {
    const mail = await controller(null).render(request("order-shipped"));
    assert.equal(mail.subject, "Feladtuk a csomagodat (#38)");
  });
});

/*
  THE SAVED LEGAL TEXTS (acrobot 77757, 2026-12-22): the confirmation of a live version goes out exactly when the settings page holds all four of its
  documents. What turns these red: a saved text that does not reach the mail; the mail going with three of four; the gap not naming the missing document; a
  saved text of ANOTHER version letting this one go; the saved text carrying markup into the mail; the legal texts being read for a mail that has no legal
  part; the test shop's version held by what is (not) saved.
*/
describe("WebshopMailController.render: the saved legal texts", () => {
  const live = "fogyasztobarat-JPNFMVH0";
  const four = (extra: Record<string, string> = {}): WebshopLegalTexts => ({
    [live]: {
      aszf: "ÁSZF első bekezdés.\n\nÁSZF második bekezdés.",
      "elallasi-tajekoztato": "Az elállás 14 nap.",
      "elallasi-nyilatkozat": "Alulírott kijelentem...",
      adatkezeles: "Az adatkezelő az Acropora Kft. <b>nem</b> adja tovább.",
      ...extra,
    },
  });
  const placed = (version: string) => {
    const asked = request("order-placed");
    asked.facts.legal_version = version;
    return asked;
  };

  it("goes out when all four documents are saved, with the saved paragraphs (escaped) and the company's numbers, and no placeholder", async () => {
    const mail = await controller(null, [], {
      texts: async () => four(),
    }).render(placed(live));
    assert.match(
      mail.html,
      /<p>ÁSZF első bekezdés\.<\/p><p>ÁSZF második bekezdés\.<\/p>/,
    );
    assert.match(
      mail.html,
      /Az adatkezelő az Acropora Kft\. &lt;b&gt;nem&lt;\/b&gt; adja tovább\./,
    );
    assert.doesNotMatch(mail.html, /<b>nem<\/b>/);
    assert.match(mail.text, /Adószám: 23916229-2-42/);
    assert.match(mail.text, /Cégjegyzékszám: 01-09-984032/);
    assert.doesNotMatch(mail.text, /\[HELYŐRZŐ\]/);
  });

  it("422 with three of four saved, naming the missing document only", async () => {
    const texts = four();
    delete (texts[live] as Record<string, string>).adatkezeles;
    await assert.rejects(
      controller(null, [], { texts: async () => texts }).render(placed(live)),
      (e: unknown) =>
        e instanceof UnprocessableEntityException &&
        /Adatkezelési tájékoztató/.test(e.message) &&
        !/Általános szerződési feltételek|elállási/i.test(e.message),
    );
  });

  it("422 when a saved text still carries an open mark, naming that document", async () => {
    const texts = four({ aszf: "ÁSZF vázlat. [KITÖLTENDŐ: jogi ellenőrzés]" });
    await assert.rejects(
      controller(null, [], { texts: async () => texts }).render(placed(live)),
      (e: unknown) =>
        e instanceof UnprocessableEntityException &&
        /Általános szerződési feltételek/.test(e.message) &&
        !/Adatkezelési|elállási/i.test(e.message),
    );
  });

  it("422 when only ANOTHER live version's texts are saved", async () => {
    await assert.rejects(
      controller(null, [], { texts: async () => four() }).render(
        placed("unas-shop-2026-09-29"),
      ),
      (e: unknown) => e instanceof UnprocessableEntityException,
    );
  });

  it("the test shop's version goes whatever is saved (marked placeholders, as before)", async () => {
    const mail = await controller(null, [], {
      texts: async () => four(),
    }).render(placed("teszt-mod"));
    assert.match(mail.text, /\[HELYŐRZŐ\]/);
  });

  it("the legal texts are read only for the order confirmation", async () => {
    let reads = 0;
    const legal = {
      texts: async () => (reads++, four()),
    };
    await controller(null, [], legal).render(request("order-shipped"));
    assert.equal(reads, 0);
    await controller(null, [], legal).render(placed(live));
    assert.ok(reads >= 1);
  });
});

/*
  THE LOCK'S STAMP AND THE STORED VERSIONS (acrobot 77794, 77796; barracuda #3634). What turns these red: a live confirmation rendered without stamping its version as used
  (it would stay editable after going out); the stamp written for the test shop's version, for a held (422) mail, for an unknown version, or for a mail that is no
  confirmation; a stamp failure that still hands the mail back (the version would have gone out unlocked); a stored version (one an editor created) unknown to the
  renderer; the stored version's label not reaching the stamp; THE MAIL CARRYING THE TEXT READ BEFORE THE LOCK (a save landing between the unlocked read and the stamp
  would leave the mail with the old text and the version locked with the new one), and a version stamped although its locked texts turned out incomplete.
*/
describe("WebshopMailController.render: the version's first use", () => {
  const live = "fogyasztobarat-JPNFMVH0";
  const BLOCKS = [
    "aszf",
    "elallasi-tajekoztato",
    "elallasi-nyilatkozat",
    "adatkezeles",
  ];
  const texts = (
    version: string,
    over: Record<string, string> = {},
  ): WebshopLegalTexts => ({
    [version]: Object.fromEntries(
      BLOCKS.map((b) => [b, over[b] ?? `A(z) ${b} szövege.`]),
    ),
  });
  const placed = (version: string) => {
    const asked = request("order-placed");
    asked.facts.legal_version = version;
    return asked;
  };
  /** `seen` is what the unlocked read returns; `locked` (default: the same) is what the version holds when the lock is taken. */
  const recorder = (
    seen: WebshopLegalTexts,
    versions: WebshopLegalVersions = {},
    locked: WebshopLegalTexts = seen,
  ) => {
    const used: [string, string][] = [];
    return {
      used,
      legal: {
        texts: async () => seen,
        versionLabels: async () => versions,
        stampAndRead: async (
          id: string,
          label: string,
          ready: (texts: WebshopLegalTexts) => boolean,
        ) => {
          const stamped = ready(locked);
          if (stamped) used.push([id, label]);
          return { texts: locked, stamped };
        },
      },
    };
  };

  it("stamps the version as used when a live confirmation goes out, with the code's label", async () => {
    const { used, legal } = recorder(texts(live));
    await controller(null, [], legal).render(placed(live));
    assert.deepEqual(used, [[live, "a Fogyasztóbarát dokumentumai"]]);
  });

  it("a version an editor created is known, renders its saved texts and is stamped with its own label", async () => {
    const mine = "fogyasztobarat-jpnfmvh0-r2";
    const { used, legal } = recorder(texts(mine), {
      [mine]: { label: "Tavaszi módosítás" },
    });
    const mail = await controller(null, [], legal).render(placed(mine));
    assert.match(mail.text, /A\(z\) aszf szövege\./);
    assert.deepEqual(used, [[mine, "Tavaszi módosítás"]]);
    // without the stored version the same id is unknown: a 422
    await assert.rejects(
      controller(null, [], { texts: async () => texts(mine) }).render(
        placed(mine),
      ),
      UnprocessableEntityException,
    );
  });

  it("the mail carries the text read UNDER the lock: a save between the unlocked read and the stamp is in the mail, not the old text", async () => {
    const { used, legal } = recorder(
      texts(live, { aszf: "RÉGI ÁSZF." }),
      {},
      texts(live, { aszf: "ÚJ ÁSZF." }),
    );
    const mail = await controller(null, [], legal).render(placed(live));
    assert.match(mail.text, /ÚJ ÁSZF\./);
    assert.doesNotMatch(mail.text, /RÉGI ÁSZF/);
    assert.doesNotMatch(mail.html, /RÉGI ÁSZF/);
    assert.deepEqual(used, [[live, "a Fogyasztóbarát dokumentumai"]]);
  });

  it("texts that turn incomplete under the lock hold the mail (422) and do not stamp the version", async () => {
    const { used, legal } = recorder(
      texts(live),
      {},
      texts(live, { adatkezeles: "" }),
    );
    await assert.rejects(
      controller(null, [], legal).render(placed(live)),
      UnprocessableEntityException,
    );
    assert.deepEqual(used, []);
  });

  it("no stamp for the test shop's version, a held mail, an unknown version or a mail that is no confirmation", async () => {
    const { used, legal } = recorder(texts(live));
    await controller(null, [], legal).render(placed("teszt-mod"));
    await assert.rejects(
      controller(null, [], legal).render(placed("unas-shop-2026-09-29")),
      UnprocessableEntityException,
    ); // its texts are not saved: held
    await assert.rejects(
      controller(null, [], legal).render(placed("regi-bolt-2020")),
      UnprocessableEntityException,
    );
    await controller(null, [], legal).render(request("order-shipped"));
    assert.deepEqual(used, []);
  });

  it("a failed stamp fails the render: the mail is not handed back, so no version goes out unlocked", async () => {
    const legal = {
      texts: async () => texts(live),
      stampAndRead: async () => {
        throw new Error("db down");
      },
    };
    await assert.rejects(
      controller(null, [], legal).render(placed(live)),
      /db down/,
    );
  });
});

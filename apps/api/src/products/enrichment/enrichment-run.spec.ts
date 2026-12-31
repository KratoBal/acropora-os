import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  CHALLENGE_PAGE,
  fakeClock,
  productPage,
  scriptedNetwork,
  type ScriptedAnswer,
} from "./enrichment-test-fixtures.js";
import type { DosingExtractorAnswer } from "./dosing-extraction.js";
import {
  MAX_CONSECUTIVE_PRODUCT_FAILURES,
  runEnrichment,
  type EnrichmentRunStore,
  type ProductFailure,
  type ProductFacts,
  type RunDeps,
  type RunProductInput,
  type StoredCheck,
} from "./enrichment-run.js";

const BRS = "https://www.bulkreefsupply.com";
const MA = "https://marine-aquatics.eu";
const MAKER = "https://gyarto.example.invalid";

/** Invented product facts. */
const facts = (over: Partial<ProductFacts> = {}): ProductFacts => ({
  productId: "p-1",
  name: "Kitalált pumpa",
  brandWebsiteUrl: null,
  unasManufacturerUrl: null,
  current: { title: "Kitalált pumpa", ean: "5901234123457" },
  ...over,
});

/** A Prisma P2000 as the client throws it: a value too long for its column. */
class TooLongForColumn extends Error {
  readonly code = "P2000";
  constructor() {
    super(
      "The provided value for the column is too long for the column's type.",
    );
    this.name = "PrismaClientKnownRequestError";
  }
}

function memoryStore(
  failSave: (check: StoredCheck) => Error | null = () => null,
) {
  const runs: {
    id: string;
    status?: string;
    productCount?: number;
    requestCount?: number;
    errorCode?: string | null;
  }[] = [];
  const checks: StoredCheck[] = [];
  const failures: ProductFailure[] = [];
  const store: EnrichmentRunStore = {
    startRun: async () => {
      runs.push({ id: `run-${runs.length + 1}` });
      return runs.at(-1)!.id;
    },
    saveCheck: async (_runId, check) => {
      const error = failSave(check);
      if (error) throw error;
      checks.push(check);
    },
    saveFailure: async (_runId, failure) => {
      failures.push(failure);
    },
    finishRun: async (runId, result) => {
      Object.assign(
        runs.find((r) => r.id === runId)!,
        result,
      );
    },
  };
  return { store, runs, checks, failures };
}

async function run(
  products: RunProductInput[],
  table: Record<string, ScriptedAnswer>,
  options: {
    facts?: Record<string, ProductFacts>;
    productLimit?: number;
    requestLimit?: number;
    suppliers?: Record<string, string>;
    failSave?: (check: StoredCheck) => Error | null;
    dosingExtractor?: RunDeps["dosingExtractor"];
    productFieldExtractor?: RunDeps["productFieldExtractor"];
  } = {},
) {
  const network = scriptedNetwork(table);
  const clock = fakeClock();
  const memory = memoryStore(options.failSave);
  const summary = await runEnrichment(
    products,
    {
      requestedById: "u-1",
      productLimit: options.productLimit ?? 20,
      requestLimit: options.requestLimit ?? 200,
    },
    {
      store: memory.store,
      facts: {
        productFacts: async (id) =>
          (options.facts ?? { "p-1": facts() })[id] ?? null,
        supplierWebsite: async (id) => options.suppliers?.[id] ?? null,
      },
      fetch: network.fetch,
      sleep: clock.sleep,
      now: clock.now,
      ...(options.dosingExtractor
        ? { dosingExtractor: options.dosingExtractor }
        : {}),
      ...(options.productFieldExtractor
        ? { productFieldExtractor: options.productFieldExtractor }
        : {}),
    },
  );
  return { summary, network, ...memory };
}

describe("egy kézi futás, árnyékban", () => {
  it("két független forrás egyezik: ellenőrzött; eltérnek: ütközés, forrással, URL-lel, idővel, bizonyítékkal", async () => {
    const { summary, checks, runs } = await run(
      [
        {
          productId: "p-1",
          sources: [
            { kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/1` },
            { kind: "MARINE_AQUATICS", url: `${MA}/p/1` },
          ],
        },
      ],
      {
        [`${BRS}/p/1`]: {
          status: 200,
          body: productPage({
            gtin13: "5901234123457",
            additionalProperty: [
              { name: "Flow rate", value: 3000, unitText: "l/h" },
            ],
          }),
        },
        [`${MA}/p/1`]: {
          status: 200,
          body: productPage({
            gtin13: "5901234123457",
            additionalProperty: [
              { name: "Flow rate", value: 2500, unitText: "l/h" },
            ],
          }),
        },
      },
    );
    assert.equal(summary.status, "COMPLETED");
    assert.equal(runs[0]!.status, "COMPLETED");
    const fields = Object.fromEntries(
      checks[0]!.fields.map((f) => [f.field, f]),
    );
    assert.equal(fields.ean!.status, "VERIFIED");
    assert.equal(fields.ean!.sourceRef, `${BRS}/p/1`);
    assert.equal(fields.flowRate!.status, "CONFLICTING_SOURCES");
    assert.equal(fields.flowRate!.value, null, "no silent winner");
    const evidence = fields.ean!.evidence.find(
      (e) => e.sourceKind === "BULK_REEF_SUPPLY",
    )!;
    assert.equal(evidence.sourceRef, `${BRS}/p/1`);
    assert.ok(evidence.retrievedAt);
    assert.match(evidence.excerpt!, /gtin13/);
    // our own value alone is never "verified" by itself
    assert.equal(fields.title!.status, "UNVERIFIED");
    assert.equal(fields.weight!.status, "MISSING");
    assert.equal(checks[0]!.sourceCount, 2);
  });

  // First live round, 2026-10-03: our Hungarian title against a shop's English
  // name was always a conflict. The title is now compared page to page only.
  it("a saját magyar címünket nem veti össze a bolt nevével; a marine-aquatics.eu sorait olvassa", async () => {
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [
            { kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/1` },
            { kind: "MARINE_AQUATICS", url: `${MA}/p/1` },
          ],
        },
      ],
      {
        [`${BRS}/p/1`]: {
          status: 200,
          body: productPage({ name: "Invented Pump 3000" }),
        },
        [`${MA}/p/1`]: {
          status: 200,
          body: `<html><ul class="data-row"><li><span>EAN:</span> <strong>5901234123457</strong></li><li><span>Hmotnost: </span> <strong>1,2 kg</strong></li></ul></html>`,
        },
      },
    );
    const fields = Object.fromEntries(
      checks[0]!.fields.map((f) => [f.field, f]),
    );
    assert.equal(fields.title!.status, "VERIFIED");
    assert.equal(fields.title!.currentValue, "Kitalált pumpa");
    assert.equal(fields.ean!.status, "VERIFIED");
    assert.equal(fields.ean!.sourceRef, `${MA}/p/1`);
    assert.equal(fields.weight!.status, "VERIFIED");
    const ma = checks[0]!.fetches.find(
      (f) => f.sourceKind === "MARINE_AQUATICS",
    )!;
    assert.equal(ma.fieldCount, 2);
    assert.equal(ma.reason, null);
  });

  // acrobot 35067: the brand category names the manufacturer's site; the run
  // reads the given manufacturer page, and refuses it without the category
  it("a márka-kategória webhelyén álló gyártói lapot a futás elfogadja forrásnak", async () => {
    const url = "https://aquaforest.eu/en/products/x/";
    const input = [
      { productId: "p-1", sources: [{ kind: "MANUFACTURER" as const, url }] },
    ];
    const table = {
      [url]: { status: 200, body: productPage({ gtin13: "5901234123457" }) },
    };
    const withCategory = await run(input, table, {
      facts: { "p-1": facts({ categoryBrandSites: ["aquaforest.eu"] }) },
    });
    assert.notEqual(withCategory.checks[0]!.fetches[0]!.outcome, "REFUSED");
    assert.equal(
      withCategory.network.requests.some((r) => r.url === url),
      true,
    );
    const without = await run(input, table);
    assert.deepEqual(
      without.checks[0]!.fetches.map((f) => [f.outcome, f.reason]),
      [["REFUSED", "NO_MANUFACTURER_SITE"]],
    );
    assert.equal(without.network.requests.length, 0);
  });

  // PD-013 calibration: a URL outside the four sources is refused, never requested.
  it("a négy forráson kívüli URL-t elutasítja, és le sem kéri", async () => {
    const { checks, network } = await run(
      [
        {
          productId: "p-1",
          sources: [
            {
              kind: "BULK_REEF_SUPPLY",
              url: "https://masik-bolt.example.invalid/p",
            },
          ],
        },
      ],
      {},
    );
    assert.deepEqual(
      checks[0]!.fetches.map((f) => [f.outcome, f.reason]),
      [["REFUSED", "HOST_NOT_ALLOWED"]],
    );
    assert.equal(network.requests.length, 0);
  });

  // PD-013 calibration: a refusing or captcha page is an "unavailable" source.
  it("elutasító vagy captchás oldal: nem elérhető forrás, a futás megy tovább, a mező nem üres érték", async () => {
    const { summary, checks } = await run(
      [
        {
          productId: "p-1",
          sources: [
            { kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/1` },
            { kind: "MARINE_AQUATICS", url: `${MA}/p/1` },
          ],
        },
      ],
      {
        [`${BRS}/p/1`]: { status: 200, body: CHALLENGE_PAGE },
        [`${MA}/p/1`]: { status: 403 },
      },
    );
    assert.equal(summary.status, "COMPLETED");
    assert.deepEqual(
      checks[0]!.fetches.map((f) => [f.outcome, f.reason]),
      [
        ["UNAVAILABLE", "CHALLENGE"],
        ["UNAVAILABLE", "HTTP_403"],
      ],
    );
    const ean = checks[0]!.fields.find((f) => f.field === "ean")!;
    assert.equal(
      ean.status,
      "UNVERIFIED",
      "our own value stays; nothing is invented",
    );
    assert.equal(ean.value, null);
  });

  it("a UNAS gyártói linkje magától forrás lesz, a gyártó saját oldalaként", async () => {
    const { checks } = await run(
      [{ productId: "p-1", sources: [] }],
      {
        [`${MAKER}/p/1`]: {
          status: 200,
          body: productPage({ gtin13: "5901234123457" }),
        },
      },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/1`,
          }),
        },
      },
    );
    assert.deepEqual(
      checks[0]!.fetches.map((f) => [f.sourceKind, f.outcome]),
      [["MANUFACTURER", "FETCHED"]],
    );
    assert.equal(
      checks[0]!.fields.find((f) => f.field === "ean")!.sourceType,
      "MANUFACTURER_PAGE",
    );
  });

  // Product Knowledge, the three dosing states (card 85c38ab1): the AI reads the
  // manufacturer's page only, and its answer becomes ordinary candidates
  it("a gyártói lap szövege az AI-hoz megy, a kereskedőé nem; a válasz mezőként jön", async () => {
    const asked: { productName: string; pageText: string }[] = [];
    const guidance = "Dose according to your weekly KH and calcium tests.";
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [{ kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/1` }],
        },
      ],
      {
        [`${MAKER}/p/1`]: {
          status: 200,
          body: `<html><body><nav>Menü</nav><p>${guidance}</p></body></html>`,
        },
        [`${BRS}/p/1`]: { status: 200, body: productPage({}) },
      },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/1`,
          }),
        },
        dosingExtractor: {
          extract: async (input) => {
            asked.push(input);
            return {
              kind: "ANSWER",
              mode: "TEST_DEPENDENT",
              dose: null,
              tests: ["KH", "KALCIUM"],
              guidance,
              excerpt: guidance,
              reason: "",
            };
          },
        },
      },
    );
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.pageText, guidance);
    const field = (key: string) =>
      checks[0]!.fields.find((f) => f.field === key)!;
    assert.deepEqual(
      [
        field("dosingMode").status,
        field("dosingMode").value,
        field("dosingMode").sourceType,
      ],
      ["VERIFIED", "TEST_DEPENDENT", "MANUFACTURER_PAGE"],
    );
    assert.equal(field("dosingTests").value, "KALCIUM;KH");
    assert.equal(field("dosingGuidance").value, guidance);
  });

  // T4.4 S1b, card 8639ac2a; acrobot 52559 after the fifth pilot run. WHAT TURNS THIS RED: the maker block asked of a
  // product page, or the use or a dose asked of the imprint; the imprint counted against a product page's NO_DATA; a
  // reseller's page sent to the AI; with no imprint in the input, a maker block taken from anywhere.
  const productPageHtml =
    "<html><body><p>Alkalmazás: jódszint pótlására.</p><p>Forgalmazza a Kitalált Kft.</p></body></html>";
  const imprintHtml =
    "<html><body><p>Impressum</p><p>Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros</p></body></html>";
  const fieldsFake = (asked: string[][]) => ({
    extract: async (input: { fields: string[] }) => {
      asked.push(input.fields);
      return {
        kind: "ANSWER" as const,
        fields: [
          ...(input.fields.includes("application")
            ? [
                {
                  field: "application" as const,
                  value: "jódszint pótlására.",
                  anchor: "Alkalmazás: jódszint pótlására.",
                },
              ]
            : []),
          ...(input.fields.includes("manufacturerInfo")
            ? [
                {
                  field: "manufacturerInfo" as const,
                  role: "MAKER" as const,
                  name: "Kitalált Gyártó GmbH",
                  address: "Példa utca 1, 12345 Mintaváros",
                  email: null,
                  anchor:
                    "Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros",
                },
              ]
            : []),
        ],
        refused: [],
      };
    },
  });

  it("a gyártó-blokk csak az impresszumból, a használat csak a terméklapról; a kereskedő lapja nem megy az AI-hoz", async () => {
    const asked: string[][] = [];
    const dosingAsked: string[] = [];
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [
            { kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/2` },
            { kind: "MANUFACTURER", url: `${MAKER}/impressum`, imprint: true },
          ],
        },
      ],
      {
        [`${MAKER}/p/2`]: { status: 200, body: productPageHtml },
        [`${MAKER}/impressum`]: { status: 200, body: imprintHtml },
        [`${BRS}/p/2`]: { status: 200, body: productPage({}) },
      },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/2`,
          }),
        },
        productFieldExtractor: fieldsFake(asked),
        dosingExtractor: {
          extract: async (input) => {
            dosingAsked.push(input.pageText);
            return {
              kind: "ANSWER",
              mode: "NO_DATA",
              dose: null,
              tests: [],
              guidance: null,
              excerpt: null,
              reason: "",
            };
          },
        },
      },
    );
    assert.deepEqual(asked.sort(), [["application"], ["manufacturerInfo"]]);
    // the dose is asked of the product page only, and its NO_DATA stands: the imprint does not count against it
    assert.equal(dosingAsked.length, 1);
    assert.match(dosingAsked[0]!, /Alkalmazás/);
    const field = (key: string) =>
      checks[0]!.fields.find((f) => f.field === key)!;
    assert.deepEqual(
      [field("application").value, field("application").sourceType],
      ["jódszint pótlására.", "MANUFACTURER_PAGE"],
    );
    assert.equal(
      field("manufacturerInfo").value,
      "Gyártó: Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros",
    );
    assert.equal(field("dosingMode").value, "NO_DATA");
  });

  it("impresszum nélkül a gyártó-blokk hiányzik, a terméklapról sem kérjük", async () => {
    const asked: string[][] = [];
    const { checks } = await run(
      [{ productId: "p-1", sources: [] }],
      { [`${MAKER}/p/2`]: { status: 200, body: productPageHtml } },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/2`,
          }),
        },
        productFieldExtractor: fieldsFake(asked),
      },
    );
    assert.deepEqual(asked, [["application"]]);
    assert.equal(
      checks[0]!.fields.find((f) => f.field === "manufacturerInfo")!.status,
      "MISSING",
    );
  });

  // pilot-20, sixth and seventh runs: one imprint asked once per product gave different blocks for one brand. WHAT TURNS
  // THIS RED: the imprint asked again for the next product of the run; the kept answer not checked against the page or not
  // said; a refused whole answer, or an answer that gave no block, kept (the next product must ask again).
  it("egy impresszumot a futás egyszer kérdez: a márka minden terméke ugyanazt a blokkot kapja", async () => {
    const asked: string[][] = [];
    const twoProducts = [
      {
        productId: "p-1",
        sources: [
          {
            kind: "MANUFACTURER" as const,
            url: `${MAKER}/impressum`,
            imprint: true as const,
          },
        ],
      },
      {
        productId: "p-2",
        sources: [
          {
            kind: "MANUFACTURER" as const,
            url: `${MAKER}/impressum`,
            imprint: true as const,
          },
        ],
      },
    ];
    const both = {
      "p-1": facts({ brandWebsiteUrl: MAKER }),
      "p-2": facts({ productId: "p-2", brandWebsiteUrl: MAKER }),
    };
    const { checks } = await run(
      twoProducts,
      { [`${MAKER}/impressum`]: { status: 200, body: imprintHtml } },
      { facts: both, productFieldExtractor: fieldsFake(asked) },
    );
    assert.deepEqual(asked, [["manufacturerInfo"]]);
    assert.deepEqual(
      checks.map(
        (c) => c.fields.find((f) => f.field === "manufacturerInfo")!.value,
      ),
      [
        "Gyártó: Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros",
        "Gyártó: Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros",
      ],
    );
    assert.match(
      checks[1]!.fetches[0]!.reason ?? "",
      /az impresszum válasza a futás korábbi hívásából/,
    );
    assert.doesNotMatch(checks[0]!.fetches[0]!.reason ?? "", /korábbi hívás/);

    // a refused whole answer is not kept: the second product asks again
    let calls = 0;
    await run(
      twoProducts,
      { [`${MAKER}/impressum`]: { status: 200, body: imprintHtml } },
      {
        facts: both,
        productFieldExtractor: {
          extract: async () => {
            calls += 1;
            return { kind: "REFUSED" as const, refusal: "NOT_JSON" };
          },
        },
      },
    );
    assert.equal(calls, 2);

    // an answer that gave no block (here: the anchor is not on the page) is not kept either; the next product's sound
    // answer stands (barracuda on #2567: the Grotech Új Corall A case, first in the run)
    let tries = 0;
    const { checks: second } = await run(
      twoProducts,
      { [`${MAKER}/impressum`]: { status: 200, body: imprintHtml } },
      {
        facts: both,
        productFieldExtractor: {
          extract: async () => {
            tries += 1;
            return {
              kind: "ANSWER" as const,
              fields: [
                {
                  field: "manufacturerInfo" as const,
                  role: "MAKER" as const,
                  name: "Kitalált Gyártó GmbH",
                  address: "Példa utca 1, 12345 Mintaváros",
                  email: null,
                  anchor:
                    tries === 1
                      ? "Kitalált Gyártó GmbH, Példa utca 9, 12345 Mintaváros"
                      : "Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros",
                },
              ],
              refused: [],
            };
          },
        },
      },
    );
    assert.equal(tries, 2);
    assert.deepEqual(
      second.map(
        (c) => c.fields.find((f) => f.field === "manufacturerInfo")!.status,
      ),
      ["MISSING", "VERIFIED"],
    );
  });

  // barracuda on #2565. WHAT TURNS THIS RED: a value read deterministically off the imprint page (a shop's legal notice
  // may carry a Product JSON-LD with a barcode, a flow rate or a dose); the run's evidence from it is the maker only.
  it("az impresszum JSON-LD-je sem ad jelöltet: onnan csak a gyártó-blokk", async () => {
    const asked: string[][] = [];
    const imprintWithProduct = productPage({
      name: "Kitalált nyomelem",
      gtin13: "5901234123457",
      description: "Dose 2 ml per 100 l daily.",
      additionalProperty: [{ name: "Flow rate", value: 3000, unitText: "l/h" }],
    }).replace(
      "<h1>Kitalált</h1>",
      "<p>Impressum</p><p>Kitalált Gyártó GmbH, Példa utca 1, 12345 Mintaváros</p>",
    );
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [
            { kind: "MANUFACTURER", url: `${MAKER}/impressum`, imprint: true },
          ],
        },
      ],
      { [`${MAKER}/impressum`]: { status: 200, body: imprintWithProduct } },
      {
        facts: { "p-1": facts({ brandWebsiteUrl: MAKER }) },
        productFieldExtractor: fieldsFake(asked),
      },
    );
    assert.deepEqual(asked, [["manufacturerInfo"]]);
    const fromImprint = checks[0]!.fields
      .filter((f) =>
        f.evidence.some((e) => e.sourceRef === `${MAKER}/impressum`),
      )
      .map((f) => f.field);
    assert.deepEqual(fromImprint, ["manufacturerInfo"]);
    assert.deepEqual(
      checks[0]!.fetches.map((f) => [f.outcome, f.fieldCount, f.reason]),
      [["FETCHED", 1, null]],
    );
  });

  // barracuda, #2538: the dose only in the JSON-LD description, held back (a range); the visible text has none, the AI says
  // NO_DATA. WHAT TURNS THIS RED: the description's flag not passed from the run to the dosing check.
  it("a leírás visszatartott adagja mellett az AI nincs-adat válasza nem érték", async () => {
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [{ kind: "MANUFACTURER", url: `${MAKER}/p/1` }],
        },
      ],
      {
        [`${MAKER}/p/1`]: {
          status: 200,
          body: productPage({
            name: "Kitalált nyomelem",
            description: "Dose 2-5 ml per 100 l weekly.",
          }),
        },
      },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/1`,
          }),
        },
        dosingExtractor: {
          extract: async () => ({
            kind: "ANSWER",
            mode: "NO_DATA",
            dose: null,
            tests: [],
            guidance: null,
            excerpt: null,
            reason: "nincs adag",
          }),
        },
      },
    );
    const mode = checks[0]!.fields.find((f) => f.field === "dosingMode");
    assert.notEqual(mode?.value, "NO_DATA");
    assert.match(
      checks[0]!.fetches[0]!.reason ?? "",
      /az AI szerint nincs adat, az olvasó adag-mondatot talált.*\(a leírásban\)/,
    );
  });

  // second test round, 2026-10-23: the given URL and the UNAS link lead to one page
  it("ugyanaz a végső lap kétszer: egy olvasás, egy AI-hívás, a második megnevezve", async () => {
    const asked: unknown[] = [];
    const guidance = "Az adagolás a heti magnézium-mérés alapján történik";
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [{ kind: "MANUFACTURER", url: `${MAKER}/p/1` }],
        },
      ],
      {
        [`${MAKER}/p/1`]: {
          status: 200,
          body: `<html><body><p>${guidance}</p></body></html>`,
        },
        // the UNAS link redirects to the very same page
        [`${MAKER}/regi/1`]: {
          status: 301,
          headers: { location: `${MAKER}/p/1` },
        },
      },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/regi/1`,
          }),
        },
        dosingExtractor: {
          extract: async (input) => {
            asked.push(input);
            return {
              kind: "ANSWER",
              mode: "TEST_DEPENDENT",
              dose: null,
              tests: ["MAGNEZIUM"],
              guidance,
              excerpt: guidance,
              reason: "",
            };
          },
        },
      },
    );
    assert.equal(asked.length, 1);
    assert.deepEqual(
      checks[0]!.fetches.map((f) => [f.outcome, f.reason, f.url]),
      [
        ["FETCHED", "NO_STRUCTURED_DATA", `${MAKER}/p/1`],
        ["REFUSED", "SAME_PAGE_ALREADY_READ", `${MAKER}/p/1`],
      ],
    );
    assert.equal(checks[0]!.sourceCount, 1);
    const guidanceField = checks[0]!.fields.find(
      (f) => f.field === "dosingGuidance",
    )!;
    assert.equal(guidanceField.status, "VERIFIED");
  });

  // barracuda, #1821: a supplier link ahead of the manufacturer's, to the same
  // page with a query: one key for both checks, and the manufacturer reads it
  it("beszállítói és gyártói link ugyanarra a lapra: a gyártói olvas, a query nem választ szét", async () => {
    const asked: unknown[] = [];
    const guidance = "Az adagolás a heti magnézium-mérés alapján történik";
    const page = {
      status: 200,
      body: `<html><body><p>${guidance}</p></body></html>`,
    };
    const { checks } = await run(
      [
        {
          productId: "p-1",
          sources: [
            {
              kind: "SUPPLIER",
              supplierId: "s-1",
              url: `${MAKER}/P/1/?utm_source=bolt`,
            },
            { kind: "MANUFACTURER", url: `${MAKER}/p/1` },
          ],
        },
      ],
      { [`${MAKER}/P/1/?utm_source=bolt`]: page, [`${MAKER}/p/1`]: page },
      {
        // the maker's site is known through its UNAS link (the same page)
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/1`,
          }),
        },
        suppliers: { "s-1": MAKER },
        dosingExtractor: {
          extract: async (input) => {
            asked.push(input);
            return {
              kind: "ANSWER",
              mode: "TEST_DEPENDENT",
              dose: null,
              tests: ["MAGNEZIUM"],
              guidance,
              excerpt: guidance,
              reason: "",
            };
          },
        },
      },
    );
    assert.equal(asked.length, 1);
    assert.deepEqual(
      checks[0]!.fetches.map((f) => [f.sourceKind, f.outcome, f.reason]),
      [
        ["MANUFACTURER", "FETCHED", "NO_STRUCTURED_DATA"],
        ["SUPPLIER", "REFUSED", "SAME_PAGE_ALREADY_READ"],
      ],
    );
  });

  // barracuda, #1805: the description's dose (#1800) and an AI "no data" contradict
  it("a leírás adagja mellett az AI nincs-adata nem lesz állapot", async () => {
    const { checks } = await run(
      [{ productId: "p-1", sources: [] }],
      {
        [`${MAKER}/p/1`]: {
          status: 200,
          body: productPage({ description: "Dose 1 drop per 100 l daily." }),
        },
      },
      {
        facts: {
          "p-1": facts({
            brandWebsiteUrl: MAKER,
            unasManufacturerUrl: `${MAKER}/p/1`,
          }),
        },
        dosingExtractor: {
          extract: async () => ({
            kind: "ANSWER",
            mode: "NO_DATA",
            dose: null,
            tests: [],
            guidance: null,
            excerpt: null,
            reason: "nincs adag",
          }),
        },
      },
    );
    const field = (key: string) =>
      checks[0]!.fields.find((f) => f.field === key)!;
    assert.deepEqual(
      [field("dosing").value, field("dosingMode").status],
      ["1 drop/100 L/day", "MISSING"],
    );
    assert.match(
      checks[0]!.fetches[0]!.reason ?? "",
      /az AI szerint nincs adat, az olvasó 1 drop\/100 L\/day/,
    );
  });

  // card 85c38ab1, second Fauna Marin run (Trace 1-3): the brand's info page says NO_DATA, the shop page of the same
  // product has a dose (the AI answer refused) or answers 404. WHAT TURNS THIS RED: one page's NO_DATA as the product's
  // state while another manufacturer source did not say it; NO_DATA held back although every page said it.
  it("a nincs-adat csak akkor termékszintű, ha minden gyártói forrás olvasható és mind ezt mondja", async () => {
    const answers: Record<string, DosingExtractorAnswer> = {
      Infó: {
        kind: "ANSWER",
        mode: "NO_DATA",
        dose: null,
        tests: [],
        guidance: null,
        excerpt: null,
        reason: "nincs adag",
      },
      Bolt: { kind: "REFUSED", refusal: "TEST_CODE_NOT_IN_TEXT" },
    };
    const page = (h1: string) => ({
      status: 200,
      body: `<html><body><h1>${h1}</h1><p>Kitalált.</p></body></html>`,
    });
    const product = async (shop: ScriptedAnswer, shopSays = "Bolt") => {
      const { checks } = await run(
        [
          {
            productId: "p-1",
            sources: [
              { kind: "MANUFACTURER", url: `${MAKER}/info` },
              { kind: "MANUFACTURER", url: `${MAKER}/bolt` },
            ],
          },
        ],
        { [`${MAKER}/info`]: page("Infó"), [`${MAKER}/bolt`]: shop },
        {
          facts: {
            "p-1": facts({
              brandWebsiteUrl: MAKER,
              unasManufacturerUrl: `${MAKER}/info`,
            }),
          },
          dosingExtractor: {
            extract: async ({ pageText }) =>
              answers[pageText.startsWith("Infó") ? "Infó" : shopSays]!,
          },
        },
      );
      const mode = checks[0]!.fields.find((f) => f.field === "dosingMode")!;
      return { mode: [mode.status, mode.value], fetches: checks[0]!.fetches };
    };

    const refused = await product(page("Bolt"));
    assert.deepEqual(refused.mode, ["MISSING", null]);
    assert.match(
      refused.fetches[0]!.reason ?? "",
      /a nincs-adat csak erre a lapra igaz, 1 másik gyártói forrás/,
    );
    assert.equal(refused.fetches[0]!.fieldCount, 0);
    assert.deepEqual((await product({ status: 404 })).mode, ["MISSING", null]);
    // every manufacturer page read and each says NO_DATA: the product's state
    assert.deepEqual((await product(page("Bolt"), "Infó")).mode, [
      "VERIFIED",
      "NO_DATA",
    ]);
  });

  // PD-013 calibration: reaching the limit stops the run and says so.
  it("a lekérés-korlátnál a futás megáll, jelzi, és a félbe maradt terméket nem tárolja", async () => {
    const two = { "p-1": facts(), "p-2": facts({ productId: "p-2" }) };
    const { summary, checks, runs, network } = await run(
      [
        {
          productId: "p-1",
          sources: [{ kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/1` }],
        },
        {
          productId: "p-2",
          sources: [{ kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/2` }],
        },
      ],
      {
        [`${BRS}/p/1`]: { status: 200, body: productPage({}) },
        [`${BRS}/p/2`]: { status: 200, body: productPage({}) },
      },
      { facts: two, requestLimit: 2 },
    );
    assert.equal(summary.status, "LIMIT_REACHED");
    assert.equal(summary.limit, "REQUESTS");
    assert.deepEqual(
      checks.map((c) => c.productId),
      ["p-1"],
    );
    assert.equal(runs[0]!.status, "LIMIT_REACHED");
    assert.equal(runs[0]!.errorCode, "REQUESTS_LIMIT_REACHED");
    assert.equal(network.requests.length, 2);
  });

  it("a termék-korlátnál is megáll és jelzi", async () => {
    const two = { "p-1": facts(), "p-2": facts({ productId: "p-2" }) };
    const { summary } = await run(
      [
        { productId: "p-1", sources: [] },
        { productId: "p-2", sources: [] },
      ],
      {},
      { facts: two, productLimit: 1 },
    );
    assert.deepEqual(
      [summary.status, summary.limit, summary.productCount],
      ["LIMIT_REACHED", "PRODUCTS", 1],
    );
  });

  it("ismeretlen terméknél el sem indul: nincs futás-sor, nincs lekérés", async () => {
    const memory = memoryStore();
    const network = scriptedNetwork({});
    await assert.rejects(() =>
      runEnrichment(
        [{ productId: "nincs", sources: [] }],
        { requestedById: "u-1", productLimit: 20, requestLimit: 200 },
        {
          store: memory.store,
          facts: {
            productFacts: async () => null,
            supplierWebsite: async () => null,
          },
          fetch: network.fetch,
          sleep: async () => {},
          now: () => new Date(),
        },
      ),
    );
    assert.equal(memory.runs.length, 0);
    assert.equal(network.requests.length, 0);
  });

  it("a futás tárolója csak az ellenőrzés tábláit írja: termékhez nincs út", () => {
    const source = readFileSync(
      "src/products/enrichment/enrichment-run.store.ts",
      "utf8",
    );
    const writes = [
      ...source.matchAll(
        /prisma\.(\w+)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/g,
      ),
    ].map((m) => m[1]);
    assert.ok(writes.length > 0, "the file was read");
    assert.deepEqual([...new Set(writes)].sort(), [
      "productEnrichmentRun",
      "productEnrichmentRunProduct",
    ]);
    assert.ok(
      !/\$executeRaw|\$queryRaw/.test(source),
      "no raw SQL in the store",
    );
  });
});

/*
  A VÍZHATÁS AZ EGYEZTETŐBEN (kártya 2b3983e1, D1): a kategória-szabály a
  saját katalógusunk állítása (`UNAS_CURRENT`), a szótár egy független oldalé.
  MI PIROSÍT: a kategória egyedül VERIFIED lesz; egy egyező oldal mellett sem;
  egy bővebb oldal-halmaz csendben összeolvad vele; a tagadás nyom nélkül eltűnik.
*/
describe("a vízhatás a futásban", () => {
  const megkoto = facts({
    name: "Kitalált foszfátmegkötő",
    current: { waterParameterEffects: "FOSZFAT:CSOKKENT" },
    currentSource: {
      waterParameterEffects: {
        sourceType: "UNAS_CURRENT",
        sourceRef: "unas-category:Problémamegoldás > Foszfátmegkötők",
      },
    },
  });
  const egyLap = (description: string) =>
    run(
      [
        {
          productId: "p-1",
          sources: [{ kind: "BULK_REEF_SUPPLY", url: `${BRS}/p/9` }],
        },
      ],
      {
        [`${BRS}/p/9`]: {
          status: 200,
          body: productPage({ name: "Phos Remover", description }),
        },
      },
      { facts: { "p-1": megkoto } },
    );
  const mezo = (checks: StoredCheck[]) =>
    checks[0]!.fields.find((f) => f.field === "waterParameterEffects")!;

  it("a kategória egyedül nem ellenőrzött", async () => {
    const { checks } = await egyLap("A great product for every reef.");
    assert.equal(mezo(checks).status, "UNVERIFIED");
    assert.equal(mezo(checks).currentValue, "FOSZFAT:CSOKKENT");
    // a bizonyíték a kategória-ág, nem a terméktörzs
    assert.deepEqual(
      mezo(checks).evidence.map((e) => e.sourceRef),
      ["unas-category:Problémamegoldás > Foszfátmegkötők"],
    );
  });

  it("egy egyező független oldallal ellenőrzött, az oldal kivonatával", async () => {
    const { checks } = await egyLap(
      "A high capacity phosphate remover for reef aquariums.",
    );
    assert.equal(mezo(checks).status, "VERIFIED");
    assert.equal(mezo(checks).value, "FOSZFAT:CSOKKENT");
    const lap = mezo(checks).evidence.find(
      (e) => e.sourceKind === "BULK_REEF_SUPPLY",
    )!;
    assert.match(lap.excerpt!, /phosphate remover/);
  });

  it("egy bővebb oldal-halmaz ütközés, nem összeolvadás", async () => {
    const { checks } = await egyLap(
      "Phosphate remover that also works as a silicate remover.",
    );
    assert.equal(mezo(checks).status, "CONFLICTING_SOURCES");
    assert.equal(mezo(checks).value, null);
  });

  it("a tagadott találat a lap megjegyzésében marad", async () => {
    const { checks } = await egyLap(
      "Phosphate remover. It does not lower the pH.",
    );
    assert.equal(mezo(checks).status, "VERIFIED");
    assert.match(checks[0]!.fetches[0]!.reason ?? "", /tagadva: PH:CSOKKENT/);
  });
});

describe("a kiszerelés a gyártói lapon (S1a)", () => {
  // card 8639ac2a, T4.4 S1a. WHAT TURNS THIS RED: our name's size not carried as our own value; the manufacturer's h1
  // naming that size not confirming it; a related product's link confirming it; a reseller's page confirming it.
  const url = "https://aquaforest.eu/en/product/x/";
  const adalek = facts({
    name: "Kitalált adalék 100ml",
    current: { title: "Kitalált adalék 100ml", packSize: "100 ml" },
    categoryBrandSites: ["aquaforest.eu"],
  });
  const lap = (
    body: string,
    kind: "MANUFACTURER" | "BULK_REEF_SUPPLY" = "MANUFACTURER",
  ) => {
    const at = kind === "MANUFACTURER" ? url : `${BRS}/p/100`;
    return run(
      [{ productId: "p-1", sources: [{ kind, url: at }] }],
      { [at]: { status: 200, body } },
      { facts: { "p-1": adalek } },
    );
  };
  const mezo = (checks: StoredCheck[]) =>
    checks[0]!.fields.find((f) => f.field === "packSize")!;

  it("a gyártó h1-e a mi méretünket mondja: ellenőrzött, a h1 a kivonat", async () => {
    const { checks } = await lap(
      "<html><body><h1>Additive 100 ml</h1></body></html>",
    );
    assert.equal(mezo(checks).status, "VERIFIED");
    assert.equal(mezo(checks).value, "100 ml");
    const page = mezo(checks).evidence.find(
      (e) => e.sourceKind === "MANUFACTURER",
    )!;
    assert.match(page.excerpt!, /Additive 100 ml/);
  });

  it("csak egy kapcsolódó termék linkjében áll: a saját értékünk marad, ellenőrzés nélkül", async () => {
    const { checks } = await lap(
      '<html><body><h1>Additive</h1><a class="woocommerce-LoopProduct-link">Other 100 ml</a></body></html>',
    );
    assert.equal(mezo(checks).status, "UNVERIFIED");
    assert.equal(mezo(checks).currentValue, "100 ml");
  });

  it("kereskedő lapja nem erősít meg (a megerősítés a gyártóé)", async () => {
    const { checks } = await lap(
      "<html><body><h1>Additive 100 ml</h1></body></html>",
      "BULK_REEF_SUPPLY",
    );
    assert.equal(mezo(checks).status, "UNVERIFIED");
  });
});

describe("egy termék hibája nem állítja meg az adagot", () => {
  const product = (id: string): RunProductInput => ({
    productId: id,
    sources: [
      { kind: "BULK_REEF_SUPPLY", url: `https://www.bulkreefsupply.com/${id}` },
    ],
  });
  const page = { status: 200, body: productPage({ gtin13: "5901234123457" }) };
  const many = (ids: string[]) => ({
    facts: Object.fromEntries(ids.map((id) => [id, facts({ productId: id })])),
    table: Object.fromEntries(
      ids.map((id) => [`https://www.bulkreefsupply.com/${id}`, page]),
    ),
  });

  it("a tárolásnál elhasaló termék hibakóddal rögzül, a futás a következővel megy tovább, és befejezett", async () => {
    const ids = ["p-1", "p-2", "p-3"];
    const { facts: f, table } = many(ids);
    const { summary, runs, checks, failures } = await run(
      ids.map(product),
      table,
      {
        facts: f,
        failSave: (check) =>
          check.productId === "p-2" ? new TooLongForColumn() : null,
      },
    );
    assert.deepEqual(
      [
        summary.status,
        checks.map((c) => c.productId),
        failures.map((x) => [x.productId, x.errorCode]),
        summary.failures.map((x) => x.productId),
        runs[0]!.status,
        runs[0]!.errorCode,
        runs[0]!.productCount,
      ],
      [
        "COMPLETED",
        ["p-1", "p-3"],
        [["p-2", "P2000"]],
        ["p-2"],
        "COMPLETED",
        "1_PRODUCTS_FAILED",
        2,
      ],
    );
  });

  it(`${MAX_CONSECUTIVE_PRODUCT_FAILURES} egymás utáni hiba már nem a termék: a futás FAILED, a hiba továbbmegy`, async () => {
    const ids = ["p-1", "p-2", "p-3", "p-4", "p-5", "p-6", "p-7"];
    const { facts: f, table } = many(ids);
    const memory = memoryStore(() => new TooLongForColumn());
    const clock = fakeClock();
    await assert.rejects(
      runEnrichment(
        ids.map(product),
        { requestedById: "u-1", productLimit: 20, requestLimit: 200 },
        {
          store: memory.store,
          facts: {
            productFacts: async (id) => f[id] ?? null,
            supplierWebsite: async () => null,
          },
          fetch: scriptedNetwork(table).fetch,
          sleep: clock.sleep,
          now: clock.now,
        },
      ),
      TooLongForColumn,
    );
    assert.deepEqual(
      [memory.runs[0]!.status, memory.failures.length, memory.checks.length],
      ["FAILED", MAX_CONSECUTIVE_PRODUCT_FAILURES - 1, 0],
    );
  });

  it("egy jó termék közben lenullázza a számlálót: négy hiba, egy jó, négy hiba még befejezett", async () => {
    const ids = ["p-1", "p-2", "p-3", "p-4", "p-5", "p-6", "p-7", "p-8", "p-9"];
    const { facts: f, table } = many(ids);
    const { summary } = await run(ids.map(product), table, {
      facts: f,
      failSave: (check) =>
        check.productId === "p-5" ? null : new TooLongForColumn(),
    });
    assert.deepEqual(
      [summary.status, summary.failures.length, summary.checks.length],
      ["COMPLETED", 8, 1],
    );
  });
});

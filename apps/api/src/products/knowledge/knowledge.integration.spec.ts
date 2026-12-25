import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Prisma, prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { PrismaEnrichmentReader } from "../enrichment/enrichment-read.repository.js";
import { PrismaEnrichmentFactsReader } from "../enrichment/enrichment-run.store.js";
import type { ProductService } from "../product.service.js";
import { AiProductSearchRepository } from "../../integrations/ai-product-search/ai-product-search.repository.js";
import { writeSearchDocument } from "../../integrations/ai-product-search/ai-product-search.writer.js";
import { PrismaKnowledgeStore } from "./knowledge.repository.js";
import { ProductKnowledgeService } from "./knowledge.service.js";

/**
 * PRODUCT KNOWLEDGE ON A REAL DATABASE (#1431).
 *
 * 1. The conflict path through the Prisma store: two manual entries become
 *    two ordinary finished runs, the second result is CONFLICTING_SOURCES,
 *    and the accepted fact has no value but points at that result.
 * 2. RESTRICT: the run behind an accepted fact cannot be deleted; once the
 *    fact is gone, it can.
 * 3. The review reads the newest result PER FIELD: a one-field manual check
 *    does not hide the fields of an earlier crawl check.
 *
 * Invented product, user and URLs only.
 */
const gate = integrationDatabaseGate(process.env);
const PREFIX = "KNOWLEDGE-INT-";
const EMAIL_DOMAIN = "product-knowledge-integration.invalid";

describe("Termékismeret, adatbázison", { skip: gate.mode === "skip" }, () => {
  const suffix = Date.now() % 1_000_000;
  let productId = "";
  let userId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    const user = await prisma.user.create({
      data: {
        email: `owner-${suffix}@${EMAIL_DOMAIN}`,
        displayName: "Kitalált Elfogadó",
        role: "OWNER",
        isActive: true,
      },
    });
    userId = user.id;
    const product = await prisma.product.create({
      data: { name: `${PREFIX}Amino ${suffix}` },
    });
    productId = product.id;
  });

  after(removeLeftovers);

  async function removeLeftovers() {
    const mine = { product: { name: { startsWith: PREFIX } } };
    // Facts first: they hold the Restrict key on the field results.
    await prisma.productKnowledgeFact.deleteMany({ where: mine });
    // SEO P0 PR 3: the variant the scope test makes (its facts went above)
    await prisma.productVariant.deleteMany({ where: mine });
    await prisma.productCopy.deleteMany({ where: mine });
    // the AI search test's document (4. szelet), if a failure left it behind
    const ids = await prisma.product.findMany({
      where: { name: { startsWith: PREFIX } },
      select: { id: true },
    });
    await prisma.aiProductSearchDocument.deleteMany({
      where: { productId: { in: ids.map((p) => p.id) } },
    });
    await prisma.productEnrichmentRun.deleteMany({
      where: { requestedBy: { email: { endsWith: EMAIL_DOMAIN } } },
    });
    await prisma.product.deleteMany({
      where: { name: { startsWith: PREFIX } },
    });
    await prisma.user.deleteMany({
      where: { email: { endsWith: EMAIL_DOMAIN } },
    });
    nincsMaradek([
      {
        nev: "ProductKnowledgeFact",
        darab: await prisma.productKnowledgeFact.count({ where: mine }),
      },
      {
        nev: "ProductCopy",
        darab: await prisma.productCopy.count({ where: mine }),
      },
      {
        nev: "ProductEnrichmentRun",
        darab: await prisma.productEnrichmentRun.count({
          where: { requestedBy: { email: { endsWith: EMAIL_DOMAIN } } },
        }),
      },
      {
        nev: "Product",
        darab: await prisma.product.count({
          where: { name: { startsWith: PREFIX } },
        }),
      },
      {
        nev: "User",
        darab: await prisma.user.count({
          where: { email: { endsWith: EMAIL_DOMAIN } },
        }),
      },
    ]);
  }

  function knowledge() {
    const products = {
      getProduct: async (id: string) => ({ id }),
    } as unknown as ProductService;
    return new ProductKnowledgeService(
      products,
      new PrismaKnowledgeStore(),
      new PrismaEnrichmentFactsReader(),
    );
  }

  it("két kézi bizonyíték ütközik, az elfogadott tény értéke NULL, és a JEV eredményre mutat", async () => {
    const service = knowledge();
    const actor = { id: userId };
    const daily = await service.addEvidence(
      productId,
      {
        field: "dosing",
        raw: "1 Tropfen je 100 Liter /Tag",
        value: "1 drop/100 L/day",
        url: "https://gyarto.example.invalid/amino",
        sourceType: "MANUFACTURER_PAGE",
      },
      actor,
    );
    assert.equal(daily.status, "VERIFIED");
    const weekly = await service.addEvidence(
      productId,
      {
        field: "dosing",
        raw: "Korallenzucht dosage: 1-2 x/week 1 drop/100L",
        value: "1 drop/100 L, 1-2/week",
        url: "https://gyarto.example.invalid/dosage-2013.pdf",
        sourceType: "MANUFACTURER_DOCUMENT",
      },
      actor,
    );
    assert.equal(weekly.status, "CONFLICTING_SOURCES");

    // Two ordinary finished runs, one FETCHED manual fetch each.
    const runs = await prisma.productEnrichmentRun.findMany({
      where: { requestedById: userId },
      select: {
        status: true,
        requestLimit: true,
        products: { select: { fetches: { select: { outcome: true } } } },
      },
    });
    assert.deepEqual(
      runs.map((r) => [
        r.status,
        r.requestLimit,
        r.products[0]!.fetches.map((f) => f.outcome),
      ]),
      [
        ["COMPLETED", 0, ["FETCHED"]],
        ["COMPLETED", 0, ["FETCHED"]],
      ],
    );

    const view = await service.accept(productId, weekly.fieldResultId, actor);
    assert.deepEqual(
      view.facts.map((f) => [f.field, f.value, f.status, f.revision]),
      [["dosing", null, "CONFLICTING_SOURCES", 1]],
    );
    const stored = await prisma.productKnowledgeFact.findUniqueOrThrow({
      where: {
        productId_scopeKey_field: { productId, scopeKey: "", field: "dosing" },
      },
      select: { value: true, fieldResultId: true },
    });
    assert.equal(stored.value, null);
    assert.equal(stored.fieldResultId, weekly.fieldResultId);
    const pointed = await prisma.productEnrichmentFieldResult.findUniqueOrThrow(
      {
        where: { id: weekly.fieldResultId },
        select: { conflicts: true },
      },
    );
    assert.deepEqual(
      (pointed.conflicts as { value: string }[]).map((c) => c.value),
      ["1 drop/100 L/day", "1 drop/100 L, 1-2/week"],
    );
  });

  it("RESTRICT: az elfogadott tény mögötti futás nem törölhető, a tény nélkül igen", async () => {
    const fact = await prisma.productKnowledgeFact.findUniqueOrThrow({
      where: {
        productId_scopeKey_field: { productId, scopeKey: "", field: "dosing" },
      },
      select: {
        fieldResult: { select: { check: { select: { runId: true } } } },
      },
    });
    const runId = fact.fieldResult.check.runId;
    await assert.rejects(
      prisma.productEnrichmentRun.delete({ where: { id: runId } }),
      (error: unknown) =>
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2003",
    );
    assert.ok(
      await prisma.productEnrichmentRun.findUnique({ where: { id: runId } }),
      "the run must still be there",
    );
    await prisma.productKnowledgeFact.delete({
      where: {
        productId_scopeKey_field: { productId, scopeKey: "", field: "dosing" },
      },
    });
    await prisma.productEnrichmentRun.delete({ where: { id: runId } });
  });

  it("a felülvizsgálat mezőnként a legfrissebb eredményt olvassa: a kézi ellenőrzés nem takarja el a korábbit", async () => {
    // An earlier crawl-like check with two fields, then a manual one for a
    // third field: the review must show all three.
    await prisma.productEnrichmentRun.create({
      data: {
        requestedById: userId,
        status: "COMPLETED",
        productLimit: 1,
        requestLimit: 1,
        products: {
          create: {
            productId,
            checkedAt: new Date("2026-10-01T10:00:00.000Z"),
            sourceCount: 1,
            fieldCount: 2,
            fields: {
              create: ["ean", "brand"].map((field) => ({
                field,
                tier: "C",
                status: "MISSING",
                evidence: [],
              })),
            },
          },
        },
      },
    });
    await knowledge().addEvidence(
      productId,
      {
        field: "packSize",
        raw: "100 ml",
        value: "100 ml",
        url: "https://gyarto.example.invalid/amino",
        sourceType: "MANUFACTURER_PAGE",
      },
      { id: userId },
    );
    const check = await new PrismaEnrichmentReader().latestCheck(productId);
    assert.deepEqual(
      check?.fields.map((f) => f.field),
      ["brand", "dosing", "ean", "packSize"],
    );
  });

  /*
   * A VALTOZAT-SZINTU TENY A VALODI SEMAN (SEO P0 PR 3): a migracio egyedi
   * kulcsa es CHECK-je csak itt talalkozik Postgresszel.
   *
   * MI PIROSIT: az egyvaltozatos termek tomege termekszintu sorba kerul; a
   * termek es a valtozat ugyanazzal a mezovel nem fer meg (a regi
   * `(productId, field)` kulcs); egy `scopeKey`, ami nem a `variantId`, atmegy.
   */
  it("a változat ténye a termékével megfér, és a scopeKey a variantId-hez kötött", async () => {
    const service = knowledge();
    const actor = { id: userId };
    const variant = await prisma.productVariant.create({
      data: { productId, sku: `${PREFIX}v-${suffix}` },
      select: { id: true },
    });
    const weight = await service.addEvidence(
      productId,
      {
        field: "weight",
        raw: "Gewicht: 120 g",
        value: "120 g",
        url: "https://gyarto.example.invalid/amino",
        sourceType: "MANUFACTURER_PAGE",
      },
      actor,
    );
    // one active variant: the weight binds to it unnamed (D2, the main case)
    await service.accept(productId, weight.fieldResultId, actor);
    const stored = await prisma.productKnowledgeFact.findUniqueOrThrow({
      where: {
        productId_scopeKey_field: {
          productId,
          scopeKey: variant.id,
          field: "weight",
        },
      },
      select: { variantId: true, revision: true },
    });
    assert.deepEqual(stored, { variantId: variant.id, revision: 1 });

    // the product's own row of the same field beside it: two rows, one field
    await prisma.productKnowledgeFact.create({
      data: {
        productId,
        field: "weight",
        value: "120",
        unit: "g",
        status: "VERIFIED",
        fieldResultId: weight.fieldResultId,
        acceptedById: userId,
        acceptedAt: new Date(),
        revision: 1,
      },
    });
    assert.equal(
      await prisma.productKnowledgeFact.count({
        where: { productId, field: "weight" },
      }),
      2,
    );

    // the CHECK: a scopeKey that is not the variantId is refused
    await assert.rejects(
      prisma.$executeRaw`UPDATE "ProductKnowledgeFact" SET "scopeKey" = 'masik' WHERE "productId" = ${productId} AND "variantId" IS NOT NULL`,
      /ProductKnowledgeFact_scopeKey_check/,
    );
  });

  /**
   * A SZABÁLY ÍRÁSA (Product Knowledge 2. lépés, barracuda #1801): a jelölés az
   * adatbázisban, az emberi elfogadás nullázza, és a szabály egy emberi tényt
   * az ÍRÁSBAN nem ír felül (nem egy előtte álló olvasásban).
   */
  it("a szabály jelöl, az ember megerősít, és a szabály nem írja felül az embert", async () => {
    const service = knowledge();
    const actor = { id: userId };
    // a saját terméke: a közös termék tényeit a többi teszt számolja
    const { id: productId } = await prisma.product.create({
      data: { name: `${PREFIX}Szabály ${suffix}` },
    });
    const result = await service.addEvidence(
      productId,
      {
        field: "dosing",
        raw: "1 Tropfen je 100 Liter /Tag",
        value: "1 drop/100 L/day",
        url: "https://gyarto.example.invalid/amino-szabaly",
        sourceType: "MANUFACTURER_PAGE",
      },
      actor,
    );
    const sor = () =>
      prisma.productKnowledgeFact.findUniqueOrThrow({
        where: {
          productId_scopeKey_field: {
            productId,
            scopeKey: "",
            field: "dosing",
          },
        },
        select: { acceptedByRule: true, revision: true },
      });
    await service.accept(
      productId,
      result.fieldResultId,
      actor,
      undefined,
      "AUTO_V1",
    );
    assert.equal((await sor()).acceptedByRule, "AUTO_V1");
    // a panel ezt a nézetet olvassa: a szabály neve az adatbázisból jön át
    assert.deepEqual(
      (await service.knowledge(productId)).facts.map((f) => f.acceptedByRule),
      ["AUTO_V1"],
    );
    // egy korábbi szabály-tényt a szabály frissít
    await service.accept(
      productId,
      result.fieldResultId,
      actor,
      undefined,
      "AUTO_V1",
    );
    assert.deepEqual(await sor(), { acceptedByRule: "AUTO_V1", revision: 2 });
    await service.accept(productId, result.fieldResultId, actor);
    assert.equal((await sor()).acceptedByRule, null);
    await assert.rejects(
      service.accept(
        productId,
        result.fieldResultId,
        actor,
        undefined,
        "AUTO_V1",
      ),
      /a person has accepted dosing/,
    );
    assert.deepEqual(await sor(), { acceptedByRule: null, revision: 3 });
  });

  // A három adagolási állapot (Balázs 2026-10-21 22:08 UTC): a definíció a
  // migrációból jön, az érték a mező saját normalizálóján megy át
  it("a mérendő paraméterek és a mód elfogadható, kanonikus alakban", async () => {
    const service = knowledge();
    const actor = { id: userId };
    const { id: productId } = await prisma.product.create({
      data: { name: `${PREFIX}Mód ${suffix}` },
    });
    const url = "https://gyarto.example.invalid/teszt-fuggo";
    for (const [field, raw, value] of [
      ["dosingTests", "Measure KH and calcium first", "KH;KALCIUM"],
      ["dosingMode", "dose according to your test results", "test_dependent"],
    ] as const) {
      const r = await service.addEvidence(
        productId,
        { field, raw, value, url, sourceType: "MANUFACTURER_PAGE" },
        actor,
      );
      await service.accept(
        productId,
        r.fieldResultId,
        actor,
        undefined,
        "AUTO_V1",
      );
    }
    const facts = (await service.knowledge(productId)).facts;
    assert.deepEqual(facts.map((f) => [f.field, f.value, f.public]).sort(), [
      ["dosingMode", "TEST_DEPENDENT", false],
      ["dosingTests", "KALCIUM;KH", false],
    ]);
  });

  // Product Knowledge 4. szelet: the AI search carries the AI-visible facts, from
  // real rows, through the repository's own query; no address, no hidden field
  // V3.3 (card 69b5f2ef): the enum value exists in the database, not only in the schema
  it("a használati útmutató (usage) blokk az adatbázisban is tárolható", async () => {
    const row = await prisma.productCopy.create({
      data: {
        productId,
        block: "usage",
        body: "Rázd fel.\n\nMérd ki.",
        revision: 1,
        basedOn: {},
        editedById: userId,
      },
      select: { block: true },
    });
    assert.equal(row.block, "usage");
    await prisma.productCopy.deleteMany({
      where: { productId, block: "usage" },
    });
  });

  it("az AI keresés a termék AI-nak látható tényeit hozza, a többit nem", async () => {
    const service = knowledge();
    const actor = { id: userId };
    const word = `Kitaláltszó${suffix}`;
    const { id: productId } = await prisma.product.create({
      data: { name: `${PREFIX}${word} Kalcium` },
    });
    const url = "https://gyarto.example.invalid/ai-kereses";
    for (const [field, raw, value] of [
      ["dosingTests", "Measure KH and calcium first", "KH;KALCIUM"],
      ["dosingMode", "dose according to your test results", "TEST_DEPENDENT"],
      ["packSize", "Inhalt: 500 ml", "500 ml"],
    ] as const) {
      const r = await service.addEvidence(
        productId,
        { field, raw, value, url, sourceType: "MANUFACTURER_PAGE" },
        actor,
      );
      await service.accept(productId, r.fieldResultId, actor);
    }
    assert.ok(await writeSearchDocument(prisma, productId));
    const { rows } = await new AiProductSearchRepository().search(word, 10);
    const hit = rows.find((r) => r.id === productId);
    assert.ok(hit, "the product is found");
    // packSize is not aiVisible: it does not travel
    assert.deepEqual(
      (hit.knowledgeFacts ?? []).map((f) => [
        f.field,
        f.value,
        f.fieldResult.sourceType,
      ]),
      [
        ["dosingMode", "TEST_DEPENDENT", "MANUFACTURER_PAGE"],
        ["dosingTests", "KALCIUM;KH", "MANUFACTURER_PAGE"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(hit.knowledgeFacts), /gyarto\.example/);
    await prisma.aiProductSearchDocument.deleteMany({ where: { productId } });
  });

  // card f492ae16: through the real rows, a mode the sources disagree on is not a missing one
  it("az AI keresés az adagot vitatott adagolási mód mellett nem hozza, emberi döntés után igen", async () => {
    const service = knowledge();
    const actor = { id: userId };
    const word = `Vitatottszó${suffix}`;
    const { id: productId } = await prisma.product.create({
      data: { name: `${PREFIX}${word} Amino` },
    });
    assert.ok(await writeSearchDocument(prisma, productId));
    const fields = async () => {
      const { rows } = await new AiProductSearchRepository().search(word, 10);
      const hit = rows.find((r) => r.id === productId);
      assert.ok(hit, "the product is found");
      return (hit.knowledgeFacts ?? []).map((f) => f.field);
    };
    const mode = (value: string, page: string) =>
      service.addEvidence(
        productId,
        {
          field: "dosingMode",
          raw: `mode: ${value}`,
          value,
          url: `https://gyarto.example.invalid/${page}`,
          sourceType: "MANUFACTURER_PAGE",
        },
        actor,
      );

    const dose = await service.addEvidence(
      productId,
      {
        field: "dosing",
        raw: "1 ml per 100 L daily",
        value: "1 ml/100 L/day",
        url: "https://gyarto.example.invalid/adag",
        sourceType: "MANUFACTURER_PAGE",
      },
      actor,
    );
    await service.accept(productId, dose.fieldResultId, actor);
    assert.deepEqual(await fields(), ["dosing"], "no mode recorded");

    assert.equal((await mode("FIXED", "egy")).status, "VERIFIED");
    assert.deepEqual(await fields(), ["dosing"], "the mode agrees");

    const conflict = await mode("TEST_DEPENDENT", "ketto");
    assert.equal(conflict.status, "CONFLICTING_SOURCES");
    assert.deepEqual(await fields(), [], "disputed, nobody accepted it");

    await service.accept(productId, conflict.fieldResultId, actor);
    assert.deepEqual(await fields(), [], "accepted as a conflict");

    await service.resolve(productId, conflict.fieldResultId, "FIXED", actor);
    assert.deepEqual(await fields(), ["dosing", "dosingMode"], "settled");
    await prisma.aiProductSearchDocument.deleteMany({ where: { productId } });
  });

  // task t-20261225-vitatott-adag: the rule's own dose, and a later run
  it("az AI keresés a szabály elfogadta adagot egy későbbi ütközés után nem hozza, emberi döntés után igen", async () => {
    const service = knowledge();
    const actor = { id: userId };
    const word = `Adagvitaszó${suffix}`;
    const { id: productId } = await prisma.product.create({
      data: { name: `${PREFIX}${word} Amino` },
    });
    assert.ok(await writeSearchDocument(prisma, productId));
    const dose = async () => {
      const { rows } = await new AiProductSearchRepository().search(word, 10);
      const hit = rows.find((r) => r.id === productId);
      assert.ok(hit, "the product is found");
      return (hit.knowledgeFacts ?? []).map((f) => f.value);
    };
    const page = "https://gyarto.example.invalid/adag";
    const say = (value: string, url: string) =>
      service.addEvidence(
        productId,
        {
          field: "dosing",
          raw: `dose: ${value}`,
          value,
          url,
          sourceType: "MANUFACTURER_PAGE",
        },
        actor,
      );
    /** A finished run that took no dose from the page. */
    const missing = (outcome: "FETCHED" | "UNAVAILABLE") =>
      prisma.productEnrichmentRun.create({
        data: {
          status: "COMPLETED",
          requestedById: userId,
          productLimit: 1,
          requestLimit: 1,
          products: {
            create: {
              productId,
              checkedAt: new Date(),
              sourceCount: 1,
              fieldCount: 0,
              fetches: {
                create: {
                  sourceKind: "MANUFACTURER",
                  url: page,
                  outcome,
                  fetchedAt: new Date(),
                },
              },
              fields: {
                create: {
                  field: "dosing",
                  tier: "C",
                  status: "MISSING",
                  evidence: [],
                },
              },
            },
          },
        },
        select: { id: true },
      });

    const first = await say("1 ml/100 L/day", page);
    await service.accept(
      productId,
      first.fieldResultId,
      actor,
      undefined,
      "AUTO_V1",
    );
    assert.deepEqual(await dose(), ["1 ml/100 L/day"], "accepted by the rule");

    await missing("UNAVAILABLE");
    assert.deepEqual(await dose(), ["1 ml/100 L/day"], "the page was not read");

    const { id: readRun } = await missing("FETCHED");
    assert.deepEqual(await dose(), [], "the page was read, and has no dose");
    await prisma.productEnrichmentRun.delete({ where: { id: readRun } });

    await say("1 ml/100 L/day", page);
    assert.deepEqual(await dose(), ["1 ml/100 L/day"], "said again");

    const conflict = await say("2 ml/100 L/day", `${page}-2`);
    assert.equal(conflict.status, "CONFLICTING_SOURCES");
    assert.deepEqual(await dose(), [], "disputed");
    await missing("UNAVAILABLE");
    assert.deepEqual(await dose(), [], "still disputed");

    const again = await say("1 ml/100 L/day", page);
    const settled = await say("2 ml/100 L/day", `${page}-2`);
    assert.equal(settled.status, "CONFLICTING_SOURCES", again.status);
    await service.resolve(
      productId,
      settled.fieldResultId,
      "2 ml/100 L/day",
      actor,
    );
    assert.deepEqual(await dose(), ["2 ml/100 L/day"], "a person decided");
    await prisma.aiProductSearchDocument.deleteMany({ where: { productId } });
  });
});

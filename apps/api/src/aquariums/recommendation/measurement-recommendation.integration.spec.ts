import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";
import {
  RECOMMENDATION_REQUEST_FAILED_ACTION,
  type AuthenticatedUser,
  type MeasurementRecommendationCandidate,
} from "@acropora/types";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { CustomersRepository } from "../../customers/customers.repository.js";
import { AquariumMeasurementsRepository } from "../aquarium-measurements.repository.js";
import { AquariumMeasurementsService } from "../aquarium-measurements.service.js";
import { AquariumsRepository } from "../aquariums.repository.js";
import { AquariumsService } from "../aquariums.service.js";
import type { MeasurementRecommendationAiRequest } from "./measurement-recommendation.contract.js";
import { latestJevEffectRows } from "./jev-candidate-source.js";
import { RecommendationAiFailure } from "./measurement-recommendation.ai-client.js";
import { MeasurementRecommendationService } from "./measurement-recommendation.service.js";

/**
 * A VÍZMÉRÉSI AJÁNLÁS A VALÓDI ADATBÁZISON (kártya 2b3983e1). Az AI és a
 * jelöltforrás mock (a terv szerint cserélhető kliens), minden más valódi:
 * az alkalom, a célsáv, a termék és a UNAS-linkje. Kitalált adatok.
 */
const gate = integrationDatabaseGate(process.env);

describe("a vízmérési termékajánlás", { skip: gate.mode === "skip" }, () => {
  const suffix = randomUUID().slice(0, 8);
  const PREFIX = `RECO-INT-${suffix}`;
  const aquariumRepository = new AquariumsRepository();
  const aquariums = new AquariumsService(
    aquariumRepository,
    new CustomersRepository(),
  );
  const repository = new AquariumMeasurementsRepository();
  const aiCalls: MeasurementRecommendationAiRequest[] = [];
  let aiText = "";
  let aiFailure: Error | null = null;
  let candidates: MeasurementRecommendationCandidate[] = [];
  const service = new MeasurementRecommendationService(
    repository,
    aquariums,
    {
      recommend: async (request) => {
        aiCalls.push(request);
        if (aiFailure) throw aiFailure;
        return { text: aiText, model: "mock" };
      },
    },
    { candidates: async () => candidates },
  );
  const measurements = new AquariumMeasurementsService(
    repository,
    aquariums,
    {} as never,
    {} as never,
    {} as never,
    service,
    {} as never,
  );
  const aquariumIds: string[] = [];
  let productId = "";
  let user: AuthenticatedUser;

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    const actor = await prisma.user.create({
      data: {
        email: `${PREFIX.toLowerCase()}@example.invalid`,
        displayName: `${PREFIX} kolléga`,
        role: "OWNER",
      },
      select: { id: true, email: true, displayName: true },
    });
    user = { ...actor, role: "OWNER", customerId: null, supplierId: null };
    const product = await prisma.product.create({
      data: {
        name: `${PREFIX} KH puffer`,
        channelListings: {
          create: {
            channel: "UNAS",
            // what the UNAS sync writes: the status and the url, never isPublished
            externalStatus: "1",
            productUrl: `https://bolt.example.invalid/${suffix}-kh-puffer`,
          },
        },
      },
      select: { id: true },
    });
    productId = product.id;
    candidates = [
      {
        productId,
        name: `${PREFIX} KH puffer`,
        category: "Termékek > Nyomelemek",
        effects: [],
        basis: "CATEGORY",
      },
    ];
  });

  after(async () => {
    if (gate.mode !== "run") return;
    await prisma.aquariumMeasurementRecommendation.deleteMany({
      where: { aquariumId: { in: aquariumIds } },
    });
    await prisma.aquarium.deleteMany({ where: { id: { in: aquariumIds } } });
    await prisma.channelListing.deleteMany({ where: { productId } });
    await prisma.product.deleteMany({ where: { id: productId } });
    await prisma.auditLog.deleteMany({ where: { userId: user.id } });
    await prisma.auditLog.deleteMany({
      where: {
        action: RECOMMENDATION_REQUEST_FAILED_ACTION,
        entityId: { in: aquariumIds },
      },
    });
    await prisma.user.deleteMany({ where: { id: user.id } });
  });

  /** Egy akvárium KH célsávval, és egy alkalom a megadott KH értékkel. */
  async function occasion(kh: number): Promise<{
    aquariumId: string;
    occasionId: string;
  }> {
    const created = await aquariumRepository.create(
      {
        ownershipType: "OWN",
        customerId: null,
        name: `${PREFIX}-${aquariumIds.length}`,
        waterBodyType: "AKVARIUM",
        systemVolumeIsManual: false,
        equipment: [],
        targets: [{ parameterCode: "KH", min: 7, max: 9 }],
      },
      user.id,
    );
    aquariumIds.push(created.id);
    const measuredAt = new Date(Date.UTC(2026, 9, 8, 10, 0, 0));
    await prisma.aquariumMeasurement.create({
      data: {
        aquariumId: created.id,
        parameterCode: "KH",
        value: kh,
        unit: "dKH",
        measuredAt,
      },
    });
    return { aquariumId: created.id, occasionId: measuredAt.toISOString() };
  }

  it("a measurement inside its range: no request, the AI is not called", async () => {
    const { aquariumId, occasionId } = await occasion(8);
    const before = aiCalls.length;
    const refused = await service.request(aquariumId, occasionId, user).then(
      () => null,
      (error: { status?: number }) => error.status,
    );
    assert.deepEqual(
      [refused, aiCalls.length - before],
      [409, 0],
      "RECO-NO-DEVIATION",
    );
  });

  it("a request sends the deviation and the candidates; the draft is not the customer's", async () => {
    const { aquariumId, occasionId } = await occasion(5.5);
    aiText = `Alacsony a KH: {{termek:${productId}}} segít.`;
    const view = await service.request(aquariumId, occasionId, user);
    const sent = aiCalls.at(-1)!;
    const listed = await measurements.list(aquariumId, user);
    assert.deepEqual(
      [
        sent.deviations.map((d) => [d.parameterCode, d.direction, d.status]),
        sent.candidates.map((c) => c.productId),
        view.status,
        view.draftSegments,
        view.unknownProductIds,
        listed.occasions[0]!.recommendation,
      ],
      [
        [["KH", "LOW", "WARN"]],
        [productId],
        "DRAFT",
        [
          { kind: "text", text: "Alacsony a KH: " },
          {
            kind: "product",
            productId,
            name: `${PREFIX} KH puffer`,
            url: `https://bolt.example.invalid/${suffix}-kh-puffer`,
          },
          { kind: "text", text: " segít." },
        ],
        [],
        undefined,
      ],
      "RECO-REQUEST",
    );
  });

  /*
    THE TRACE OF A FAILED REQUEST (t-20261205-ajanlas-bukott-keres). WHAT TURNS IT RED: a failed request that leaves no audit row (the daily
    check would never see an AI that does not answer); a trace that carries a user, a text or anything but the occasion, the category and the
    HTTP status; a trace that changes the error the user gets; a recommendation row created by a failed request; a successful request that
    leaves a failure trace; the summary not counting the failures of the last day, or not naming the newest category.
  */
  it("a failed AI request leaves one trace without text or user, throws what it threw, and the summary counts it", async () => {
    const { aquariumId, occasionId } = await occasion(4.5);
    const before = await service.summary(user);
    const outcome = () =>
      service.request(aquariumId, occasionId, user).then(
        () => null,
        (error: { status?: number; message?: string }) => [
          error.status,
          error.message,
        ],
      );

    aiFailure = new RecommendationAiFailure(
      "Az AI nem válaszolt időben. Próbáld újra.",
      "TIMEOUT",
    );
    assert.deepEqual(await outcome(), [
      503,
      "Az AI nem válaszolt időben. Próbáld újra.",
    ]);
    aiFailure = new RecommendationAiFailure(
      "Az AI nem adott használható ajánlást (HTTP 502).",
      "HTTP_5XX",
      502,
    );
    assert.deepEqual(await outcome(), [
      503,
      "Az AI nem adott használható ajánlást (HTTP 502).",
    ]);
    // an error that is not the client's own (a bug, a timeout of another kind) is traced as UNKNOWN and still thrown as it was
    aiFailure = new Error("váratlan");
    assert.deepEqual((await outcome())?.[1], "váratlan");

    const traces = await prisma.auditLog.findMany({
      where: {
        action: RECOMMENDATION_REQUEST_FAILED_ACTION,
        entityId: aquariumId,
      },
      orderBy: { createdAt: "asc" },
    });
    assert.deepEqual(
      traces.map((row) => [row.userId, row.entityType, row.metadata]),
      [
        [
          null,
          "Aquarium",
          { occasionId, category: "TIMEOUT", httpStatus: null },
        ],
        [
          null,
          "Aquarium",
          { occasionId, category: "HTTP_5XX", httpStatus: 502 },
        ],
        [
          null,
          "Aquarium",
          { occasionId, category: "UNKNOWN", httpStatus: null },
        ],
      ],
      "RECO-FAILED-TRACE",
    );
    assert.equal(
      await prisma.aquariumMeasurementRecommendation.count({
        where: { aquariumId },
      }),
      0,
      "a failed request creates no recommendation row",
    );

    // a request that works leaves no failure trace
    aiFailure = null;
    aiText = "Alacsony a KH.";
    await service.request(aquariumId, occasionId, user);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          action: RECOMMENDATION_REQUEST_FAILED_ACTION,
          entityId: aquariumId,
        },
      }),
      3,
    );

    // a failure two days old does not count in the last day (neither in the total nor in its category), whatever the table holds
    await prisma.auditLog.create({
      data: {
        action: RECOMMENDATION_REQUEST_FAILED_ACTION,
        entityType: "Aquarium",
        entityId: aquariumId,
        metadata: { occasionId, category: "TIMEOUT", httpStatus: null },
        createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      },
    });

    const after = await service.summary(user);
    const delta = (category: "TIMEOUT" | "HTTP_5XX" | "UNKNOWN") =>
      (after.failedRequests.byCategoryLast24h[category] ?? 0) -
      (before.failedRequests.byCategoryLast24h[category] ?? 0);
    assert.deepEqual(
      [
        after.failedRequests.last24h - before.failedRequests.last24h,
        delta("TIMEOUT"),
        delta("HTTP_5XX"),
        delta("UNKNOWN"),
        after.failedRequests.lastFailedCategory,
        Date.now() - new Date(after.failedRequests.lastFailedAt!).getTime() <
          60_000,
      ],
      [3, 1, 1, 1, "UNKNOWN", true],
      "RECO-FAILED-SUMMARY",
    );
    assert.ok(!JSON.stringify(after.failedRequests).includes("váratlan"));
  });

  /**
   * t5-5 (acropora-ai-agent #35): a jelöltforrás `unverified` jelzése
   * változatlanul kerül az AI-kérésbe. MI PIROSÍTJA: ha a szolgáltatás a
   * jelölteket mezőnként másolná, és a jelzés elveszne.
   */
  it("an unverified candidate keeps its mark in the AI request", async () => {
    const regi = candidates;
    candidates = [{ ...regi[0]!, basis: "JEV", unverified: true }];
    try {
      const { aquariumId, occasionId } = await occasion(5.5);
      aiText = `Alacsony a KH: {{termek:${productId}}} segíthet.`;
      await service.request(aquariumId, occasionId, user);
      assert.deepEqual(
        aiCalls.at(-1)!.candidates.map((c) => [c.productId, c.unverified]),
        [[productId, true]],
        "RECO-REQUEST-UNVERIFIED",
      );
    } finally {
      candidates = regi;
    }
  });

  it("an id outside the candidates blocks the approval; the corrected draft is approved and listed", async () => {
    const { aquariumId, occasionId } = await occasion(5);
    aiText = `Próbáld ezt: {{termek:nincs-ilyen-${suffix}}}.`;
    const drafted = await service.request(aquariumId, occasionId, user);
    const refused = await service
      .approve(
        aquariumId,
        occasionId,
        { expectedUpdatedAt: drafted.updatedAt },
        user,
      )
      .then(
        () => null,
        (error: { status?: number }) => error.status,
      );
    const saved = await service.saveDraft(
      aquariumId,
      occasionId,
      {
        text: `Próbáld ezt: {{termek:${productId}}}.`,
        expectedUpdatedAt: drafted.updatedAt,
      },
      user,
    );
    const approved = await service.approve(
      aquariumId,
      occasionId,
      { expectedUpdatedAt: saved.updatedAt },
      user,
    );
    const listed = await measurements.list(aquariumId, user);
    assert.deepEqual(
      [
        drafted.unknownProductIds,
        refused,
        approved.status,
        approved.approvedByName,
        listed.occasions[0]!.recommendation?.map((s) =>
          s.kind === "product" ? s.url : s.text,
        ),
      ],
      [
        [`nincs-ilyen-${suffix}`],
        400,
        "APPROVED",
        `${PREFIX} kolléga`,
        [
          "Próbáld ezt: ",
          `https://bolt.example.invalid/${suffix}-kh-puffer`,
          ".",
        ],
      ],
      "RECO-APPROVE",
    );
  });

  it("a malformed product token blocks the approval", async () => {
    const { aquariumId, occasionId } = await occasion(5.8);
    aiText = `Próbáld ezt: {{termek: ${productId}}}.`;
    const drafted = await service.request(aquariumId, occasionId, user);
    const refused = await service
      .approve(
        aquariumId,
        occasionId,
        { expectedUpdatedAt: drafted.updatedAt },
        user,
      )
      .then(
        () => null,
        (error: { status?: number }) => error.status,
      );
    assert.deepEqual(
      [drafted.malformedReference, refused],
      [true, 400],
      "RECO-MALFORMED-400",
    );
  });

  it("a save against a stale state is refused", async () => {
    const { aquariumId, occasionId } = await occasion(6);
    aiText = "Első vázlat.";
    const first = await service.request(aquariumId, occasionId, user);
    await service.saveDraft(
      aquariumId,
      occasionId,
      { text: "Második.", expectedUpdatedAt: first.updatedAt },
      user,
    );
    const refused = await service
      .saveDraft(
        aquariumId,
        occasionId,
        { text: "Harmadik.", expectedUpdatedAt: first.updatedAt },
        user,
      )
      .then(
        () => null,
        (error: { status?: number }) => error.status,
      );
    assert.equal(refused, 409, "RECO-STALE-409");
  });

  it("a partner may not open the draft", async () => {
    const { aquariumId, occasionId } = await occasion(6.5);
    const refused = await service
      .get(aquariumId, occasionId, {
        ...user,
        role: "PARTNER_SERVICE",
        customerId: `cust-${suffix}`,
      })
      .then(
        () => null,
        (error: { status?: number }) => error.status,
      );
    assert.equal(refused, 403, "RECO-PARTNER-403");
  });

  /*
    THE SUMMARY ON A REAL DATABASE (t-20261205-ajanlas-osszesito): the query shapes Prisma and Postgres must accept (the jsonb
    count, the nulls-last order, the group by) run here, not only in a unit test. WHAT TURNS IT RED: the new draft not among the
    newest, its headings or candidate count wrong, a word of the draft in the answer, a partner let in.
  */
  it("the summary shows the new draft's shape, not its words, and refuses a partner", async () => {
    const { aquariumId, occasionId } = await occasion(6.5);
    aiText =
      "Vélemény: összegzo-szo.\n\nJavaslat:\n- lassan\n\nAjánlott termékek:\n- {{termek:" +
      productId +
      "}}";
    const view = await service.request(aquariumId, occasionId, user);
    const summary = await service.summary(user);
    const draft = summary.latestDrafts.find((row) => row.id === view.id);
    assert.deepEqual(
      draft && [
        draft.status,
        draft.aiModel,
        draft.candidateCount,
        draft.headings,
        draft.draftLength,
      ],
      [
        "DRAFT",
        "mock",
        1,
        ["Vélemény", "Javaslat", "Ajánlott termékek"],
        aiText.length,
      ],
    );
    assert.ok(
      summary.rows.aiAnswered >= 1 &&
        summary.rows.total >= summary.rows.aiAnswered,
    );
    assert.ok(summary.rows.requestedLastDay >= 1);
    assert.equal(
      summary.rows.byStatus.DRAFT + summary.rows.byStatus.APPROVED,
      summary.rows.total,
    );
    assert.equal(typeof summary.rows.emptyCandidateLists, "number");
    assert.ok(!JSON.stringify(summary).includes("összegzo-szo"));

    const refused = await service
      .summary({
        ...user,
        role: "PARTNER_SERVICE",
        customerId: `cust-${suffix}`,
      })
      .then(
        () => null,
        (error: { status?: number }) => error.status,
      );
    assert.equal(refused, 403, "RECO-SUMMARY-PARTNER-403");
  });

  /*
    THE ACTIVE FILTER IN SQL (barracuda on #3236): the summary's JEV supply no longer sends the product ids back as an `IN` list
    (which grows with the JEV rows and would one day pass Prisma's 32767 parameter limit); the query joins the active products.
    WHAT TURNS IT RED: an inactive product's row with the option, or an active product's row missing; the option changing the
    default call that both candidate sources make.
  */
  it("the JEV rows keep only the active products when asked, in SQL, and the default call is unchanged", async () => {
    const inactive = await prisma.product.create({
      data: { name: `${PREFIX} inaktív`, isActive: false },
      select: { id: true },
    });
    const run = await prisma.productEnrichmentRun.create({
      data: {
        requestedById: user.id,
        productLimit: 2,
        requestLimit: 2,
        status: "COMPLETED",
      },
      select: { id: true },
    });
    try {
      for (const id of [productId, inactive.id]) {
        const check = await prisma.productEnrichmentRunProduct.create({
          data: {
            runId: run.id,
            productId: id,
            checkedAt: new Date(),
            sourceCount: 1,
            fieldCount: 1,
          },
          select: { id: true },
        });
        await prisma.productEnrichmentFieldResult.create({
          data: {
            checkId: check.id,
            field: "waterParameterEffects",
            tier: "A",
            status: "VERIFIED",
            evidence: {},
            value: "KH:EMEL",
          },
        });
      }
      const ids = (rows: { productId: string }[]) =>
        new Set(rows.map((row) => row.productId));
      const active = ids(
        await latestJevEffectRows(prisma, { activeProductsOnly: true }),
      );
      const every = ids(await latestJevEffectRows(prisma));
      assert.deepEqual(
        [
          active.has(productId),
          active.has(inactive.id),
          every.has(productId),
          every.has(inactive.id),
        ],
        [true, false, true, true],
      );
    } finally {
      await prisma.productEnrichmentRun.deleteMany({ where: { id: run.id } });
      await prisma.product.deleteMany({ where: { id: inactive.id } });
    }
  });

  it("deleting the occasion deletes its recommendation", async () => {
    const { aquariumId, occasionId } = await occasion(6.2);
    aiText = "Vázlat.";
    await service.request(aquariumId, occasionId, user);
    await measurements.delete(aquariumId, occasionId, user);
    assert.equal(
      await prisma.aquariumMeasurementRecommendation.count({
        where: { aquariumId },
      }),
      0,
      "RECO-DELETE",
    );
  });
});

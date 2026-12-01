import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { PrismaDiscoveryStore } from "../discovery/discovery-run.store.js";
import { PrismaResearchQuestionStore } from "./research-question.service.js";

/**
 * A KUTATÁSI KÉRDÉS TÁROLÓJA ADATBÁZISON (kártya 77f91576, R1): a kérdés a kifejezéseivel együtt tárolódik, a felderítő futás a
 * kérdéshez kötődik (`questionId`), és a lista a kérdés LEGUTÓBBI futását mutatja, a régebbit nem; a kérdés-modell előtti, kérdés
 * nélküli futás egyik kérdéshez sem tartozik. MI PIROSÍT: ha a `questionId` nem íródik a futásra, ha a lista a régebbi futást adja,
 * vagy ha egy kérdés nélküli futás egy kérdés alatt jelenik meg.
 */
const gate = integrationDatabaseGate(process.env);
const EMAIL_DOMAIN = "knowledge-question-integration.invalid";

describe("PrismaResearchQuestionStore", { skip: gate.mode === "skip" }, () => {
  const suffix = Date.now() % 1_000_000;
  const questions = new PrismaResearchQuestionStore();
  const runs = new PrismaDiscoveryStore();
  let userId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    userId = (
      await prisma.user.create({
        data: {
          email: `kerdezo-${suffix}@${EMAIL_DOMAIN}`,
          displayName: "Kitalált Kérdező",
          role: "OWNER",
          isActive: true,
        },
      })
    ).id;
  });

  after(removeLeftovers);

  async function removeLeftovers() {
    const ours = { requestedBy: { email: { endsWith: `@${EMAIL_DOMAIN}` } } };
    await prisma.knowledgeDiscoveryRun.deleteMany({ where: ours });
    await prisma.knowledgeResearchQuestion.deleteMany({
      where: { createdBy: { email: { endsWith: `@${EMAIL_DOMAIN}` } } },
    });
    await prisma.user.deleteMany({
      where: { email: { endsWith: `@${EMAIL_DOMAIN}` } },
    });
    nincsMaradek([
      {
        nev: "KnowledgeDiscoveryRun (teszt-felhasznalo)",
        darab: await prisma.knowledgeDiscoveryRun.count({ where: ours }),
      },
      {
        nev: "KnowledgeResearchQuestion (teszt-felhasznalo)",
        darab: await prisma.knowledgeResearchQuestion.count({
          where: { createdBy: { email: { endsWith: `@${EMAIL_DOMAIN}` } } },
        }),
      },
    ]);
  }

  const input = (label: string) => ({
    label,
    openalex: [],
    europePmc: [],
    dois: [],
    citations: [],
  });

  it("stores the question, ties its runs to it, and lists its latest run, not an older one", async () => {
    const { id } = await questions.create(
      {
        question: "Mennyi foszfát ideális egy SPS-akváriumban?",
        searchTerms: ["phosphate coral", "SPS phosphate"],
      },
      userId,
    );
    assert.deepEqual(await questions.find(id), {
      question: "Mennyi foszfát ideális egy SPS-akváriumban?",
      searchTerms: ["phosphate coral", "SPS phosphate"],
    });
    const older = await runs.startRun({
      input: input("régebbi"),
      requestedById: userId,
      startedAt: new Date("2026-12-01T08:00:00Z"),
      questionId: id,
    });
    await runs.failRun(older, "Error");
    const newer = await runs.startRun({
      input: input("újabb"),
      requestedById: userId,
      startedAt: new Date("2026-12-01T09:00:00Z"),
      questionId: id,
    });
    // a run started by hand, before the question model: tied to no question
    await prisma.knowledgeDiscoveryRun.update({
      where: { id: newer },
      data: {
        status: "FINISHED",
        finishedAt: new Date("2026-12-01T09:05:00Z"),
      },
    });
    const handRun = await prisma.knowledgeDiscoveryRun.create({
      data: {
        label: "kézi",
        status: "FINISHED",
        input: input("kézi"),
        requestedById: userId,
        startedAt: new Date("2026-12-01T10:00:00Z"),
      },
      select: { id: true, questionId: true },
    });
    assert.equal(handRun.questionId, null);

    const row = (await questions.list(50)).find((q) => q.id === id);
    assert.ok(row);
    assert.equal(row.createdBy, "Kitalált Kérdező");
    assert.deepEqual(row.searchTerms, ["phosphate coral", "SPS phosphate"]);
    assert.equal(row.latestRun?.id, newer);
    assert.equal(row.latestRun?.status, "FINISHED");
    assert.equal(
      await prisma.knowledgeDiscoveryRun.count({ where: { questionId: id } }),
      2,
    );
  });
});

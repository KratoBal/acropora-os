import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { PrismaEnrichmentFactsReader } from "../enrichment/enrichment-run.store.js";
import { PrismaKnowledgeStore } from "../knowledge/knowledge.repository.js";
import { ProductKnowledgeService } from "../knowledge/knowledge.service.js";
import type { ProductService } from "../product.service.js";
import { DoseEffectsService } from "./dose-effects.service.js";
import { DoseProjectionService } from "./dose-projection.service.js";

/**
 * THE RUN-OUT REMINDER'S PRODUCT LIST ON A REAL DATABASE (ReefClub V3.2, card cd94ed11, slice 4): the projection build reads the
 * ACCEPTED product facts through the real knowledge path (evidence, then acceptance), and writes one row per product it can count,
 * in the same run as the dose list; a product it cannot count (a mass pack) gets no row, and a fact that leaves the source leaves
 * the list on the next build.
 *
 * Invented products, user and URLs only. Runs only on a database named for testing; see integrationDatabaseGate.
 */
import { CustomerCandidateSource } from "../../aquariums/recommendation/customer-candidate-source.js";
const gate = integrationDatabaseGate(process.env);
const PREFIX = "KIFOGYAS-VETITES-PROBA ";
const EMAIL_DOMAIN = "runout-projection-integration.invalid";

describe(
  "kifogyási emlékeztető termék-listája (ReefClub V3.2, 4. szelet)",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = `${Date.now() % 1_000_000}`;
    const suiteStartedAt = new Date();
    const projection = new DoseProjectionService(
      new DoseEffectsService(),
      new CustomerCandidateSource(),
    );
    const knowledge = new ProductKnowledgeService(
      {
        getProduct: async (id: string) => ({ id }),
      } as unknown as ProductService,
      new PrismaKnowledgeStore(),
      new PrismaEnrichmentFactsReader(),
    );
    let userId = "";
    let counted = "";
    let massPack = "";
    let inactive = "";

    async function removeLeftovers(): Promise<void> {
      const mine = { product: { name: { startsWith: PREFIX } } };
      // facts first: they hold the Restrict key on the field results
      await prisma.productKnowledgeFact.deleteMany({ where: mine });
      await prisma.productEnrichmentRun.deleteMany({
        where: { requestedBy: { email: { endsWith: EMAIL_DOMAIN } } },
      });
      await prisma.reefClubDoseProjectionRun.deleteMany({
        where: { startedAt: { gte: suiteStartedAt } },
      });
      await prisma.product.deleteMany({
        where: { name: { startsWith: PREFIX } },
      });
      await prisma.user.deleteMany({
        where: { email: { endsWith: EMAIL_DOMAIN } },
      });
    }

    async function accepted(productId: string, field: string, value: string) {
      const actor = { id: userId };
      const result = await knowledge.addEvidence(
        productId,
        {
          field,
          raw: value,
          value,
          url: "https://gyarto.example.invalid/vizkezelo",
          sourceType: "MANUFACTURER_PAGE",
        },
        actor,
      );
      await knowledge.accept(productId, result.fieldResultId, actor);
    }

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      userId = (
        await prisma.user.create({
          data: {
            email: `owner-${suffix}@${EMAIL_DOMAIN}`,
            displayName: "Kitalált Elfogadó",
            role: "OWNER",
            isActive: true,
          },
        })
      ).id;
      counted = (
        await prisma.product.create({
          data: { name: `${PREFIX}Kalcium ${suffix}` },
        })
      ).id;
      massPack = (
        await prisma.product.create({
          data: { name: `${PREFIX}Por ${suffix}` },
        })
      ).id;
      await accepted(counted, "dosing", "5 ml/100 L/day");
      await accepted(counted, "packSize", "500 ml");
      await accepted(massPack, "dosing", "5 ml/100 L/day");
      await accepted(massPack, "packSize", "500 g");
      inactive = (
        await prisma.product.create({
          data: { name: `${PREFIX}Kifutott ${suffix}` },
        })
      ).id;
      await accepted(inactive, "dosing", "5 ml/100 L/day");
      await accepted(inactive, "packSize", "500 ml");
      await prisma.product.update({
        where: { id: inactive },
        data: { isActive: false },
      });
    });

    after(async () => {
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "Product (a suite előtagja)",
          darab: await prisma.product.count({
            where: { name: { startsWith: PREFIX } },
          }),
        },
        {
          nev: "vetítési futás",
          darab: await prisma.reefClubDoseProjectionRun.count({
            where: { startedAt: { gte: suiteStartedAt } },
          }),
        },
      ]);
    });

    it("az elfogadott adagolás és kiszerelés egy sor, a futás sora; a tömeg-kiszerelésű és a kifutott (inaktív) termék nem kap sort", async () => {
      const outcome = await projection.rebuild("SCHEDULE");
      assert.equal(outcome.ok, true, outcome.errorMessage ?? "");
      const run = await prisma.reefClubDoseProjectionRun.findFirstOrThrow({
        where: { status: "SUCCEEDED" },
        orderBy: { finishedAt: "desc" },
      });
      const rows = await prisma.reefClubRunOutProduct.findMany({
        where: { productId: { in: [counted, massPack, inactive] } },
      });
      assert.equal(rows.length, 1);
      const row = rows[0]!;
      assert.equal(row.productId, counted);
      assert.equal(row.productName, `${PREFIX}Kalcium ${suffix}`);
      assert.equal(row.dose, "5 ml/100 L/day");
      assert.equal(row.packageText, "500 ml");
      assert.equal(Number(row.packageMl), 500);
      assert.equal(row.runId, run.id);
    });

    // card 654757f2: the AI product search's rule, through the real rows
    it("vitatott adagolási mód vagy vitatott, csak a szabály által elfogadott adag mellett nincs sor; emberi döntés után van", async () => {
      const actor = { id: userId };
      const page = "https://gyarto.example.invalid/vita";
      const say = (id: string, field: string, value: string, url: string) =>
        knowledge.addEvidence(
          id,
          {
            field,
            raw: value,
            value,
            url,
            sourceType: "MANUFACTURER_PAGE",
          },
          actor,
        );
      const listed = async (id: string) => {
        const outcome = await projection.rebuild("EDIT");
        assert.equal(outcome.ok, true, outcome.errorMessage ?? "");
        return prisma.reefClubRunOutProduct.count({ where: { productId: id } });
      };

      const { id: byMode } = await prisma.product.create({
        data: { name: `${PREFIX}Vitatott mód ${suffix}` },
      });
      await accepted(byMode, "dosing", "5 ml/100 L/day");
      await accepted(byMode, "packSize", "500 ml");
      assert.equal(await listed(byMode), 1, "no mode recorded");
      await say(byMode, "dosingMode", "FIXED", page);
      const mode = await say(
        byMode,
        "dosingMode",
        "TEST_DEPENDENT",
        `${page}-2`,
      );
      assert.equal(mode.status, "CONFLICTING_SOURCES");
      assert.equal(await listed(byMode), 0, "the mode is disputed");
      await knowledge.resolve(byMode, mode.fieldResultId, "FIXED", actor);
      assert.equal(await listed(byMode), 1, "a person settled the mode");

      const { id: byDose } = await prisma.product.create({
        data: { name: `${PREFIX}Vitatott adag ${suffix}` },
      });
      const dose = await say(byDose, "dosing", "5 ml/100 L/day", page);
      await knowledge.accept(
        byDose,
        dose.fieldResultId,
        actor,
        undefined,
        "AUTO_V1",
      );
      await accepted(byDose, "packSize", "500 ml");
      assert.equal(await listed(byDose), 1, "accepted by the rule");
      const conflict = await say(
        byDose,
        "dosing",
        "10 ml/100 L/day",
        `${page}-2`,
      );
      assert.equal(conflict.status, "CONFLICTING_SOURCES");
      assert.equal(await listed(byDose), 0, "the dose is disputed");
      await knowledge.resolve(
        byDose,
        conflict.fieldResultId,
        "10 ml/100 L/day",
        actor,
      );
      assert.equal(await listed(byDose), 1, "a person settled the dose");
    });

    // card 5913d106: the rule leaves the old pack size as it is when a later run disputes it
    it("vitatott, csak a szabály által elfogadott kiszerelés mellett nincs sor; emberi döntés után van", async () => {
      const actor = { id: userId };
      const page = "https://gyarto.example.invalid/kiszereles";
      const say = (id: string, value: string, url: string) =>
        knowledge.addEvidence(
          id,
          {
            field: "packSize",
            raw: value,
            value,
            url,
            sourceType: "MANUFACTURER_PAGE",
          },
          actor,
        );
      const listed = async (ids: string[]) => {
        const outcome = await projection.rebuild("EDIT");
        assert.equal(outcome.ok, true, outcome.errorMessage ?? "");
        const rows = await prisma.reefClubRunOutProduct.findMany({
          where: { productId: { in: ids } },
          select: { productId: true, packageText: true },
        });
        return ids.map(
          (id) => rows.find((row) => row.productId === id)?.packageText ?? null,
        );
      };

      const ids: string[] = [];
      for (const [who, rule] of [
        ["szabály", "AUTO_V1"],
        ["ember", undefined],
      ] as const) {
        const { id } = await prisma.product.create({
          data: { name: `${PREFIX}Vitatott kiszerelés, ${who} ${suffix}` },
        });
        await accepted(id, "dosing", "5 ml/100 L/day");
        const pack = await say(id, "500 ml", page);
        await knowledge.accept(id, pack.fieldResultId, actor, undefined, rule);
        ids.push(id);
      }
      const [byRule] = ids as [string, string];
      assert.deepEqual(await listed(ids), ["500 ml", "500 ml"]);

      let conflictId = "";
      for (const id of ids) {
        const conflict = await say(id, "250 ml", `${page}-2`);
        assert.equal(conflict.status, "CONFLICTING_SOURCES");
        if (id === byRule) conflictId = conflict.fieldResultId;
      }
      assert.deepEqual(
        await listed(ids),
        [null, "500 ml"],
        "the rule's pack is disputed, the person's stands",
      );
      await knowledge.resolve(byRule, conflictId, "250 ml", actor);
      assert.deepEqual(await listed(ids), ["250 ml", "500 ml"]);
    });

    it("ami a forrásból eltűnt (a tény törölve), a következő építéssel a listából is eltűnik", async () => {
      await prisma.productKnowledgeFact.deleteMany({
        where: { productId: counted, field: "packSize" },
      });
      const outcome = await projection.rebuild("EDIT");
      assert.equal(outcome.ok, true, outcome.errorMessage ?? "");
      assert.equal(
        await prisma.reefClubRunOutProduct.count({
          where: { productId: counted },
        }),
        0,
      );
    });
  },
);

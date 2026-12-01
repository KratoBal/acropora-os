import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import { ConclusionRepository } from "../conclusions/conclusion.repository.js";
import { sentenceHash } from "./article-citation.js";
import {
  DraftConclusionConflict,
  DraftConclusionNotFound,
  PrismaConclusionArticleDraftStore,
} from "./conclusion-article-draft.service.js";

/**
 * A CIKKVÁZLAT ADATBÁZISON (kártya 77f91576, R2): egy jóváhagyott következtetésből egy tranzakcióban ARTICLE tartalom-tétel jön
 * létre DRAFTING állapotban, a kérő a szerzője, a törzs csatorna nélkül, a hivatkozások a következtetésre és a VERIFIED állításokra;
 * egy közben visszaminősített állításra nem megy hivatkozás. Nem jóváhagyott következtetésből semmi nem jön létre.
 */
const gate = integrationDatabaseGate(process.env);
const EMAIL_DOMAIN = "knowledge-draft-integration.invalid";

describe(
  "PrismaConclusionArticleDraftStore",
  { skip: gate.mode === "skip" },
  () => {
    const suffix = Date.now() % 1_000_000;
    const conclusions = new ConclusionRepository();
    const store = new PrismaConclusionArticleDraftStore();
    let userId = "";
    const claimIds: string[] = [];

    const claim = async () => {
      const id = (
        await prisma.knowledgeClaim.create({
          data: {
            layer: "SCIENTIFIC",
            subject: "PHOSPHATE",
            effect: "CALCIFICATION",
            direction: "DECREASE",
            status: "VERIFIED",
          },
        })
      ).id;
      claimIds.push(id);
      return id;
    };

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      userId = (
        await prisma.user.create({
          data: {
            email: `vazlat-${suffix}@${EMAIL_DOMAIN}`,
            displayName: "Kitalált Szerkesztő",
            role: "OWNER",
            isActive: true,
          },
        })
      ).id;
    });

    after(removeLeftovers);

    async function removeLeftovers() {
      const users = { email: { endsWith: `@${EMAIL_DOMAIN}` } };
      // a ContentItem szerzője sima azonosító (nincs reláció): a teszt-felhasználók azonosítóival szűrünk
      const authorIds = (
        await prisma.user.findMany({ where: users, select: { id: true } })
      ).map((u) => u.id);
      await prisma.articleCitation.deleteMany({ where: { createdBy: users } });
      await prisma.contentItem.deleteMany({
        where: { authorId: { in: authorIds } },
      });
      await prisma.knowledgeConclusion.deleteMany({
        where: { createdBy: users },
      });
      await prisma.knowledgeClaim.deleteMany({
        where: { id: { in: claimIds } },
      });
      await prisma.auditLog.deleteMany({ where: { user: users } });
      await prisma.user.deleteMany({ where: users });
      nincsMaradek([
        {
          nev: "ContentItem (teszt-szerzo)",
          darab: await prisma.contentItem.count({
            where: { authorId: { in: authorIds } },
          }),
        },
        {
          nev: "KnowledgeConclusion (teszt-szerkeszto)",
          darab: await prisma.knowledgeConclusion.count({
            where: { createdBy: users },
          }),
        },
      ]);
    }

    it("an approved conclusion becomes a DRAFTING article with its citations; a claim downgraded since is not cited", async () => {
      const kept = await claim();
      const downgraded = await claim();
      const created = await conclusions.create(
        {
          text: "Az SPS-akváriumban alacsony foszfát mellett a meszesedés nem lassul.",
          reasoning: "Két kontrollált vizsgálat egybehangzó.",
          claimIds: [kept, downgraded],
        },
        userId,
      );
      await conclusions.approve(created.id, userId);
      await prisma.knowledgeClaim.update({
        where: { id: downgraded },
        data: { status: "CANDIDATE" },
      });

      const result = await store.create(created.id, userId);
      const item = await prisma.contentItem.findUniqueOrThrow({
        where: { id: result.contentId },
        select: {
          channel: true,
          state: true,
          authorId: true,
          title: true,
          article: {
            select: {
              slug: true,
              excerpt: true,
              channels: true,
              knowledgeSince: true,
              citations: {
                select: {
                  sentence: true,
                  sentenceHash: true,
                  kind: true,
                  claimId: true,
                  conclusionId: true,
                },
              },
            },
          },
        },
      });
      assert.equal(item.channel, "ARTICLE");
      assert.equal(item.state, "DRAFTING");
      assert.equal(item.authorId, userId);
      assert.equal(
        item.title,
        "Az SPS-akváriumban alacsony foszfát mellett a meszesedés nem lassul.",
      );
      assert.ok(item.article);
      assert.deepEqual(item.article.channels, []);
      assert.ok(item.article.knowledgeSince);
      assert.ok(
        item.article.slug.endsWith(result.contentId.slice(-8).toLowerCase()),
      );
      const cites = item.article.citations;
      assert.equal(cites.length, result.citations);
      assert.ok(
        cites.some(
          (c) => c.kind === "CONCLUSION" && c.conclusionId === created.id,
        ),
      );
      assert.ok(cites.some((c) => c.kind === "CLAIM" && c.claimId === kept));
      assert.ok(!cites.some((c) => c.claimId === downgraded));
      assert.ok(
        cites.every((c) => c.sentenceHash === sentenceHash(c.sentence)),
      );
      assert.equal(
        await prisma.auditLog.count({
          where: {
            action: "ARTICLE_DRAFT_FROM_CONCLUSION",
            entityId: result.contentId,
          },
        }),
        1,
      );

      // a second draft from the same conclusion is its own item, with its own slug
      const second = await store.create(created.id, userId);
      assert.notEqual(second.contentId, result.contentId);
    });

    it("a video script draft is a DRAFTING VIDEO_SCRIPT item with no place to show, citing the same targets", async () => {
      const kept = await claim();
      const created = await conclusions.create(
        {
          text: "Az SPS-akváriumban alacsony foszfát mellett a meszesedés nem lassul.",
          reasoning: "Két kontrollált vizsgálat egybehangzó.",
          claimIds: [kept],
        },
        userId,
      );
      await conclusions.approve(created.id, userId);
      const result = await store.create(created.id, userId, "VIDEO_SCRIPT");
      const item = await prisma.contentItem.findUniqueOrThrow({
        where: { id: result.contentId },
        select: {
          channel: true,
          state: true,
          article: {
            select: {
              bodyHtml: true,
              channels: true,
              citations: { select: { kind: true, targetKey: true } },
            },
          },
        },
      });
      assert.equal(item.channel, "VIDEO_SCRIPT");
      assert.equal(item.state, "DRAFTING");
      assert.deepEqual(item.article?.channels, []);
      assert.match(item.article?.bodyHtml ?? "", /^<h2>Jelenet 1: /);
      assert.ok(
        item.article?.citations.some(
          (c) => c.kind === "CLAIM" && c.targetKey === kept,
        ),
      );
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: {
          action: "ARTICLE_DRAFT_FROM_CONCLUSION",
          entityId: result.contentId,
        },
        select: { metadata: true },
      });
      assert.equal(
        (audit.metadata as { format?: string } | null)?.format,
        "VIDEO_SCRIPT",
      );
    });

    it("CONTROL: a conclusion still in draft makes nothing; an unknown one is not found", async () => {
      const id = (
        await conclusions.create(
          {
            text: "Még nem jóváhagyott következtetés.",
            reasoning: "Indoklás.",
            claimIds: [await claim()],
          },
          userId,
        )
      ).id;
      const before = await prisma.contentItem.count({
        where: { authorId: userId },
      });
      await assert.rejects(store.create(id, userId), DraftConclusionConflict);
      await assert.rejects(
        store.create("nincs-ilyen", userId),
        DraftConclusionNotFound,
      );
      assert.equal(
        await prisma.contentItem.count({ where: { authorId: userId } }),
        before,
      );
    });
  },
);

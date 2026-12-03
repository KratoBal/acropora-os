import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../../common/integration-database.js";
import { nincsMaradek } from "../../common/takaritas-leltar.js";
import {
  ArticleRepository,
  ArticleStepError,
} from "../../content/article.repository.js";
import { ContentRepository } from "../../content/content.repository.js";
import {
  PrismaUnverifiedArticleStore,
  UnverifiedDraftConflict,
  UnverifiedDraftNotFound,
} from "./research-draft-article.service.js";

/**
 * AZ ELLENŐRIZETLEN VÁZLAT ADATBÁZISON (kártya 77f91576, R3): egy kész kutatási vázlatból egy tranzakcióban tudáscikk lesz
 * DRAFTING állapotban, a vázlat jelölésével és hivatkozás nélkül. A jelölés a Tartalom listán látszik, a cikk mentése nem
 * veszi le, és a jóváhagyás hivatkozás nélkül nem megy át. Nem kész vázlatból semmi nem jön létre.
 */
const gate = integrationDatabaseGate(process.env);
const EMAIL_DOMAIN = "unverified-article-integration.invalid";

describe("PrismaUnverifiedArticleStore", { skip: gate.mode === "skip" }, () => {
  const suffix = Date.now() % 1_000_000;
  const store = new PrismaUnverifiedArticleStore();
  const content = new ContentRepository();
  const articles = new ArticleRepository();
  let userId = "";

  before(async () => {
    if (gate.mode === "refuse") throw new Error(gate.reason);
    await removeLeftovers();
    userId = (
      await prisma.user.create({
        data: {
          email: `ellenorizetlen-${suffix}@${EMAIL_DOMAIN}`,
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
    const authorIds = (
      await prisma.user.findMany({ where: users, select: { id: true } })
    ).map((u) => u.id);
    // the item first: its article body holds the draft (Restrict)
    await prisma.contentItem.deleteMany({
      where: { authorId: { in: authorIds } },
    });
    await prisma.knowledgeResearchDraft.deleteMany({
      where: { createdBy: users },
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
        nev: "KnowledgeResearchDraft (teszt-szerkeszto)",
        darab: await prisma.knowledgeResearchDraft.count({
          where: { createdBy: users },
        }),
      },
    ]);
  }

  const researchDraft = async (status: "DRAFT" | "RUNNING") =>
    (
      await prisma.knowledgeResearchDraft.create({
        data: {
          question: "Mennyi foszfát ideális egy SPS-akváriumban?",
          status,
          summary:
            status === "DRAFT"
              ? "A foszfát 0,03 mg/l alatt nem lassítja a meszesedést [[claim:c1]]."
              : null,
          summaryModel: status === "DRAFT" ? "teszt-modell" : null,
          sources: [
            {
              title: "Phosphate and calcification",
              authors: ["Kovács A"],
              year: 2021,
              venue: "Coral Reefs",
            },
          ],
          createdById: userId,
        },
      })
    ).id;

  it("a finished draft becomes a marked knowledge article: no citation, on the list as unverified, the mark survives a save, the approval refused", async () => {
    const draftId = await researchDraft("DRAFT");
    const { contentId } = await store.create(draftId, userId);
    const item = await prisma.contentItem.findUniqueOrThrow({
      where: { id: contentId },
      select: {
        channel: true,
        state: true,
        authorId: true,
        article: {
          select: {
            slug: true,
            bodyHtml: true,
            channels: true,
            knowledgeSince: true,
            unverifiedResearchDraftId: true,
            _count: { select: { citations: true } },
          },
        },
      },
    });
    assert.equal(item.channel, "ARTICLE");
    assert.equal(item.state, "DRAFTING");
    assert.equal(item.authorId, userId);
    assert.ok(item.article?.knowledgeSince);
    assert.equal(item.article?.unverifiedResearchDraftId, draftId);
    assert.equal(item.article?._count.citations, 0);
    assert.deepEqual(item.article?.channels, []);
    assert.doesNotMatch(item.article?.bodyHtml ?? "", /\[\[claim:/);
    assert.equal(
      await prisma.auditLog.count({
        where: {
          action: "ARTICLE_DRAFT_FROM_UNVERIFIED_RESEARCH",
          entityId: contentId,
        },
      }),
      1,
    );

    const [row] = await content.list({ id: contentId });
    assert.equal(row?.unverifiedResearch, true);
    assert.ok(!("article" in (row ?? {})));

    // the editor's save writes the body, never the mark
    assert.equal(
      await articles.save(
        contentId,
        {
          slug: item.article!.slug,
          excerpt: "Átírt kivonat.",
          bodyHtml: "<p>Átírt szöveg.</p>",
          coverImageUrl: null,
          coverImageAlt: null,
          channels: [],
          byline: null,
          seoTitle: null,
          metaDescription: null,
          ogImageUrl: null,
          noindex: false,
          productIds: [],
          taxonKeys: [],
        },
        userId,
      ),
      "ok",
    );
    const saved = await prisma.articleBody.findUniqueOrThrow({
      where: { contentId },
      select: { unverifiedResearchDraftId: true, knowledgeSince: true },
    });
    assert.equal(saved.unverifiedResearchDraftId, draftId);
    assert.ok(saved.knowledgeSince);

    // uncited sentences: the approval does not go through
    await prisma.contentItem.update({
      where: { id: contentId },
      data: { state: "AWAITING_APPROVAL" },
    });
    await assert.rejects(
      content.moveState({
        id: contentId,
        from: "AWAITING_APPROVAL" as never,
        to: "READY_TO_SEND" as never,
        actorUserId: userId,
      }),
      ArticleStepError,
    );
    const after = await prisma.contentItem.findUniqueOrThrow({
      where: { id: contentId },
      select: { state: true },
    });
    assert.equal(after.state, "AWAITING_APPROVAL");
  });

  it("CONTROL: a running draft makes nothing; an unknown one is not found", async () => {
    const running = await researchDraft("RUNNING");
    const before = await prisma.contentItem.count({
      where: { authorId: userId },
    });
    await assert.rejects(
      store.create(running, userId),
      UnverifiedDraftConflict,
    );
    await assert.rejects(
      store.create("nincs-ilyen", userId),
      UnverifiedDraftNotFound,
    );
    assert.equal(
      await prisma.contentItem.count({ where: { authorId: userId } }),
      before,
    );
  });
});

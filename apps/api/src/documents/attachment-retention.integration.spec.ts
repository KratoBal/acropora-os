import "reflect-metadata";

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { prisma } from "@acropora/database";

import { integrationDatabaseGate } from "../common/integration-database.js";
import { nincsMaradek } from "../common/takaritas-leltar.js";
import { thumbnailDocumentId } from "../messages/messages.rules.js";
import { storageKeyFor } from "../service-assets/document-store/document-storage-key.js";
import { InMemoryDocumentStore } from "../service-assets/document-store/in-memory-document-store.js";

import {
  applyAttachmentRetention,
  expiredAttachmentCandidates,
} from "./attachment-retention.js";
import { sumDocumentBytesInUse } from "./document-bytes-in-use.js";
import { VOLUME_TABLES } from "./document-tables.js";

/**
 * THE TWO ATTACHMENT KINDS OUTSIDE THE SHARED STORE, ON A REAL DATABASE (task t-20261205-dokumodell-torlo, slice B).
 *
 * MI PIROSÍT:
 *   - a pending draft's attachment, a recently decided draft's, an unsent chat upload, a partner conversation's or a recent chat
 *     attachment would be listed;
 *   - an expired row would be deleted instead of marked (the message and the draft must still show there was a file), or the draft
 *     bytes would stay, or the chat file and its thumbnail would stay on the volume;
 *   - a draft reopened between the listing and the run would still lose its attachment (the decision is taken again under the lock);
 *   - no audit row, or one for a kept attachment;
 *   - the CHECK would let draft bytes go without the mark, or the mark come with the bytes still there.
 *
 * Every run is handed THIS SUITE'S candidates only: the CI database is shared by the suites.
 */
const gate = integrationDatabaseGate(process.env);

const DOMAIN = "attachment-retention.invalid";
const DAY = 24 * 60 * 60 * 1000;

describe(
  "A takaritas a kozos taron kivuli ket csatolmanyfajtan",
  { skip: gate.mode === "skip" },
  () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const suffix = `${Date.now() % 1_000_000}`;
    let userId = "";
    const ours = new Set<string>();

    async function removeLeftovers() {
      const users = await prisma.user.findMany({
        where: { email: { endsWith: `@${DOMAIN}` } },
        select: { id: true },
      });
      const userIds = users.map((u) => u.id);
      await prisma.auditLog.deleteMany({
        where: {
          action: {
            in: [
              "service-draft.attachment-expired",
              "message.attachment-expired",
            ],
          },
          entityId: { in: [...ours] },
        },
      });
      await prisma.conversation.deleteMany({
        where: { createdByUserId: { in: userIds } },
      });
      await prisma.serviceTicketDraft.deleteMany({
        where: { mailId: { startsWith: `attret-${suffix}` } },
      });
      await prisma.serviceDraftMail.deleteMany({
        where: { id: { startsWith: `attret-${suffix}` } },
      });
      await prisma.user.deleteMany({
        where: { email: { endsWith: `@${DOMAIN}` } },
      });
    }

    const ourCandidates = async () =>
      (await expiredAttachmentCandidates(prisma, now)).filter((c) =>
        ours.has(c.id),
      );

    async function draftAttachment(
      name: string,
      status: "PENDING" | "ACCEPTED" | "REJECTED",
      decidedAt: Date | null,
    ) {
      const mail = await prisma.serviceDraftMail.create({
        data: {
          id: `attret-${suffix}-${name}`,
          source: "TEST",
          mailbox: "teszt",
          messageId: `attret-${suffix}-${name}`,
          originalText: "Teszt level",
        },
        select: { id: true },
      });
      const draft = await prisma.serviceTicketDraft.create({
        data: {
          mailId: mail.id,
          source: "TEST",
          mailbox: "teszt",
          reportDate: new Date("2026-01-10"),
          fingerprint: `${suffix}${name}`.padEnd(64, "0").slice(0, 64),
          originalProblem: "Teszt hiba",
          title: `Teszt piszkozat ${name}`,
          status,
          decidedAt,
        },
        select: { id: true },
      });
      const attachment = await prisma.serviceDraftAttachment.create({
        data: {
          draftId: draft.id,
          fileName: `${name}.jpg`,
          contentType: "image/jpeg",
          content: Uint8Array.from([1, 2, 3]),
          sha256: `${name}`.padEnd(64, "a").slice(0, 64),
          sizeBytes: 3,
        },
        select: { id: true },
      });
      ours.add(attachment.id);
      return { draftId: draft.id, id: attachment.id };
    }

    async function chatAttachment(
      name: string,
      options: {
        audience?: "INTERNAL" | "PARTNER";
        sent?: boolean;
        uploadedAt: Date;
      },
    ) {
      const conversation = await prisma.conversation.create({
        data: {
          type: "GROUP",
          audience: options.audience ?? "INTERNAL",
          title: `attret ${name}`,
          createdByUserId: userId,
        },
        select: { id: true },
      });
      const message =
        options.sent === false
          ? null
          : await prisma.message.create({
              data: {
                conversationId: conversation.id,
                senderUserId: userId,
                text: null,
              },
              select: { id: true },
            });
      const id = `attret${suffix}${name}`;
      const key = {
        owner: "message" as const,
        ownerId: conversation.id,
        documentId: id,
      };
      const attachment = await prisma.messageAttachment.create({
        data: {
          id,
          conversationId: conversation.id,
          uploadedByUserId: userId,
          messageId: message?.id ?? null,
          kind: "IMAGE",
          fileName: `${name}.jpg`,
          contentType: "image/jpeg",
          sizeBytes: 3,
          sha256: `${name}`.padEnd(64, "b").slice(0, 64),
          storageKey: storageKeyFor(key),
          thumbnailKey: storageKeyFor({
            ...key,
            documentId: thumbnailDocumentId(id),
          }),
          createdAt: options.uploadedAt,
        },
        select: { id: true },
      });
      ours.add(attachment.id);
      return { id: attachment.id, conversationId: conversation.id, key };
    }

    const audits = (id: string) =>
      prisma.auditLog.count({ where: { entityId: id } });

    before(async () => {
      if (gate.mode === "refuse") throw new Error(gate.reason);
      await removeLeftovers();
      userId = (
        await prisma.user.create({
          data: {
            email: `uzeno-${suffix}@${DOMAIN}`,
            displayName: "Takarito teszt",
            role: "SERVICE",
          },
          select: { id: true },
        })
      ).id;
    });

    after(async () => {
      if (gate.mode !== "run") return;
      await removeLeftovers();
      nincsMaradek([
        {
          nev: "a suite piszkozata bent maradt",
          darab: await prisma.serviceTicketDraft.count({
            where: { mailId: { startsWith: `attret-${suffix}` } },
          }),
        },
        {
          nev: "a suite felhasznaloja bent maradt",
          darab: await prisma.user.count({
            where: { email: { endsWith: `@${DOMAIN}` } },
          }),
        },
      ]);
    });

    it("csak a 90 napnal regebben lezart piszkozat mellekletet es a 180 napnal regebbi, elkuldott, belso chat-csatolmanyt listazza", async () => {
      const oldRejected = await draftAttachment("rej", "REJECTED", ago(100));
      const oldAccepted = await draftAttachment("acc", "ACCEPTED", ago(91));
      const recentDecided = await draftAttachment("fresh", "REJECTED", ago(10));
      const pending = await draftAttachment("pend", "PENDING", null);
      const oldChat = await chatAttachment("old", { uploadedAt: ago(200) });
      const recentChat = await chatAttachment("new", { uploadedAt: ago(20) });
      const unsent = await chatAttachment("unsent", {
        uploadedAt: ago(200),
        sent: false,
      });
      const partner = await chatAttachment("partner", {
        uploadedAt: ago(200),
        audience: "PARTNER",
      });

      const listed = (await ourCandidates()).map((c) => c.id).sort();
      assert.deepEqual(
        listed,
        [oldRejected.id, oldAccepted.id, oldChat.id].sort(),
      );
      for (const id of [
        recentDecided.id,
        pending.id,
        recentChat.id,
        unsent.id,
        partner.id,
      ])
        assert.ok(!listed.includes(id), id);
    });

    it("elesben a sort megjeloli, nem torli: a piszkozat bajtjai es a chat fajlja a belyegkeppel megy, audit-sorral", async () => {
      const store = new InMemoryDocumentStore();
      const draft = await draftAttachment("apply-d", "REJECTED", ago(120));
      const chat = await chatAttachment("apply-c", { uploadedAt: ago(365) });
      await store.put(chat.key, Uint8Array.from([9]));
      await store.put(
        { ...chat.key, documentId: thumbnailDocumentId(chat.id) },
        Uint8Array.from([8]),
      );
      const candidates = (await ourCandidates()).filter((c) =>
        [draft.id, chat.id].includes(c.id),
      );
      assert.equal(candidates.length, 2);

      const result = await applyAttachmentRetention(candidates, {
        db: prisma,
        store,
        volumeEnabled: true,
        now,
      });
      assert.equal(result.expired, 2, result.lines.join("\n"));
      assert.equal(result.failed + result.orphaned + result.kept, 0);

      const draftRow = await prisma.serviceDraftAttachment.findUniqueOrThrow({
        where: { id: draft.id },
        select: { content: true, expiredAt: true, fileName: true },
      });
      assert.equal(draftRow.content, null);
      assert.ok(draftRow.expiredAt);
      assert.equal(draftRow.fileName, "apply-d.jpg");

      const chatRow = await prisma.messageAttachment.findUniqueOrThrow({
        where: { id: chat.id },
        select: { expiredAt: true, storageKey: true },
      });
      assert.ok(chatRow.expiredAt);
      assert.equal(await store.get(chat.key), null, "a fajl bent maradt");
      assert.equal(
        await store.get({
          ...chat.key,
          documentId: thumbnailDocumentId(chat.id),
        }),
        null,
        "a belyegkep bent maradt",
      );
      assert.equal(await audits(draft.id), 1);
      assert.equal(await audits(chat.id), 1);

      // a second run finds nothing: the marked rows are not candidates
      const again = (await ourCandidates()).filter((c) =>
        [draft.id, chat.id].includes(c.id),
      );
      assert.deepEqual(again, []);
    });

    it("a zar alatt ujraellenoriz: a listazas utan ujranyitott piszkozat melleklete marad; kikapcsolt taroloval a chat-csatolmany is", async () => {
      const draft = await draftAttachment("reopen", "REJECTED", ago(120));
      const chat = await chatAttachment("novolume", { uploadedAt: ago(365) });
      const candidates = (await ourCandidates()).filter((c) =>
        [draft.id, chat.id].includes(c.id),
      );
      assert.equal(candidates.length, 2);
      await prisma.serviceTicketDraft.update({
        where: { id: draft.draftId },
        data: { status: "PENDING", decidedAt: null },
      });

      const result = await applyAttachmentRetention(candidates, {
        db: prisma,
        store: new InMemoryDocumentStore(),
        volumeEnabled: false,
        now,
      });
      assert.equal(result.expired, 0, result.lines.join("\n"));
      assert.equal(result.kept, 2);
      assert.match(result.lines.join("\n"), /allapota azota PENDING/);
      assert.match(result.lines.join("\n"), /DOCUMENT_STORE_ROOT/);
      const draftRow = await prisma.serviceDraftAttachment.findUniqueOrThrow({
        where: { id: draft.id },
        select: { content: true, expiredAt: true },
      });
      assert.ok(draftRow.content);
      assert.equal(draftRow.expiredAt, null);
      assert.equal(await audits(draft.id), 0);
      assert.equal(await audits(chat.id), 0);
    });

    /*
      barracuda on #3225: an expired chat attachment has no file. MI PIROSÍT: it would still count toward the volume quota (the cleanup
      would free nothing), or the store reconciliation would still expect its file and thumbnail (every run would leave "missing" files).
    */
    it("a lejart chat-csatolmany kikerul a keretbol es az egyezteto vart fajljai kozul, a belyegkepevel egyutt", async () => {
      const chat = await chatAttachment("quota", { uploadedAt: ago(365) });
      const store = new InMemoryDocumentStore();
      await store.put(chat.key, Uint8Array.from([1]));
      const expected = async () =>
        (await VOLUME_TABLES.message.rows())
          .map((row) => row.key.documentId)
          .filter((id) => id.startsWith(chat.id));
      assert.deepEqual(
        (await expected()).sort(),
        [chat.id, thumbnailDocumentId(chat.id)].sort(),
      );
      const before = await sumDocumentBytesInUse();
      const candidates = (await ourCandidates()).filter(
        (c) => c.id === chat.id,
      );
      const result = await applyAttachmentRetention(candidates, {
        db: prisma,
        store,
        volumeEnabled: true,
        now,
      });
      assert.equal(result.expired, 1, result.lines.join("\n"));
      assert.equal(before - (await sumDocumentBytesInUse()), 3);
      assert.deepEqual(await expected(), []);
    });

    it("a CHECK a piszkozat bajtjait es a lejart-jelet egyutt tartja", async () => {
      const draft = await draftAttachment("check", "REJECTED", ago(120));
      for (const data of [{ content: null }, { expiredAt: new Date() }])
        await assert.rejects(
          prisma.serviceDraftAttachment.update({
            where: { id: draft.id },
            data,
          }),
          /ServiceDraftAttachment_content_or_expired/,
          JSON.stringify(data),
        );
    });
  },
);

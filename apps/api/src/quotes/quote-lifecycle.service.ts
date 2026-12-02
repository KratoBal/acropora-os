import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { AuthenticatedUser } from "@acropora/types";

import { DOCUMENT_STORE } from "../service-assets/document-store/document-store.provider.js";
import type { DocumentStore } from "../service-assets/document-store/document-store.js";

import { nextQuoteNumber } from "./quote-number.js";
import { copyVersionContent } from "./quote-version-editor.js";

/** Closed quotes: no new version, no reopening; a copy as a new quote is the way on. */

/**
 * The events a quote may have and still be deleted: its creation, a new version, a publish and its cancellation (a cancelled quote that never
 * went out may go too, Luca 2026-12-02). Anything else (a send, a link, an acceptance, a postponement, a handoff, a proforma) means it left
 * the house or was worked on past the draft.
 */
const DELETABLE_EVENT_KINDS: ReadonlySet<string> = new Set([
  "CREATED",
  "VERSION_CREATED",
  "PUBLISHED",
  "CANCELLED",
]);

/** A copy's validity when the source's has already passed. */
const COPY_VALID_DAYS = 30;

function budapestToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Budapest",
  }).format(new Date());
}

function plusDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * THE TWO LIFE-CYCLE MOVES THE QUOTE MODULE LACKED (Luca, card 5937bdf2,
 * 2026-11-02): deleting a draft that was never published, and copying a closed
 * quote as a new editable one.
 *
 * Every relation under a quote is `onDelete: Restrict` on purpose (a published
 * quote, its acceptance and its handoff are records), so a delete is explicit
 * and only for a quote nothing else has ever referred to.
 */
@Injectable()
export class QuoteLifecycleService {
  private readonly database = prisma;
  private readonly logger = new Logger(QuoteLifecycleService.name);

  constructor(@Inject(DOCUMENT_STORE) private readonly store: DocumentStore) {}

  /**
   * DELETE A QUOTE THAT NEVER LEFT THE HOUSE (Luca, card 5937bdf2; widened 2026-12-02, acrobot 64913): a quote whose status is still DRAFT
   * (nothing was sent) and that has no acceptance, acceptance link, mail, handoff, project or partner order, and no event but its
   * creation, a new version and a PUBLISH. A published version is only a locked draft with a stored PDF: the customer has not seen it
   * until it is sent or a link is issued, and both leave a trace that blocks the delete. Hard delete in one transaction, with one audit
   * row that keeps the number, the title, who deleted it and how many published versions went with it; the stored PDFs are removed
   * after the commit (best effort, an orphan is logged). Anything that went out is a cancellation, not a deletion.
   */
  async deleteDraft(quoteId: string, user: AuthenticatedUser) {
    const deleted = await this.database.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ status: string }>>(
        Prisma.sql`SELECT "status" FROM "Quote" WHERE "id" = ${quoteId} FOR UPDATE`,
      );
      if (!rows.length)
        throw new NotFoundException("Az ajánlat nem található.");
      const quote = await tx.quote.findUniqueOrThrow({
        where: { id: quoteId },
        select: {
          quoteNumber: true,
          title: true,
          status: true,
          project: { select: { id: true } },
          handoff: { select: { id: true } },
          partnerOrder: { select: { id: true } },
          versions: { select: { id: true, status: true, pdfStorageKey: true } },
          events: { select: { kind: true } },
          _count: {
            select: {
              acceptances: true,
              acceptanceLinks: true,
              mailDeliveries: true,
            },
          },
        },
      });
      // TERVEZET vagy VISSZAVONT törölhető, de csak ha SOSEM MENT KI (Luca 2026-12-02, 672b8462): a visszavont is eltűnhet, ha az ügyfél
      // sosem látta; amit elküldtek vagy elfogadásra kiadtak, az nyom marad.
      const why =
        quote.status !== "DRAFT" && quote.status !== "CANCELLED"
          ? "Csak tervezet vagy visszavont állapotú ajánlat törölhető; a többi lemondható."
          : quote._count.acceptances ||
              quote._count.acceptanceLinks ||
              quote._count.mailDeliveries ||
              quote.handoff ||
              quote.project ||
              quote.partnerOrder ||
              quote.events.some((e) => !DELETABLE_EVENT_KINDS.has(e.kind))
            ? "Küldött vagy elfogadásra kiadott ajánlat nem törölhető; lemondható."
            : null;
      if (why) throw new ConflictException(why);
      const versionIds = quote.versions.map((v) => v.id);
      const pdfKeys = quote.versions.flatMap((v) =>
        v.pdfStorageKey ? [v.pdfStorageKey] : [],
      );
      await tx.quoteBomItem.deleteMany({
        where: { versionId: { in: versionIds } },
      });
      // KIVÁLTOTT TÉTEL: a tételek egymásra mutathatnak (Restrict): előbb elengedjük, utána törlődhetnek egy lépésben
      await tx.quoteItem.updateMany({
        where: { versionId: { in: versionIds }, replacesItemId: { not: null } },
        data: { replacesItemId: null },
      });
      await tx.quoteItem.deleteMany({
        where: { versionId: { in: versionIds } },
      });
      await tx.quoteBlock.deleteMany({
        where: { versionId: { in: versionIds } },
      });
      await tx.quotePaymentMilestone.deleteMany({
        where: { versionId: { in: versionIds } },
      });
      await tx.quoteEvent.deleteMany({ where: { quoteId } });
      await tx.quoteVersion.deleteMany({ where: { id: { in: versionIds } } });
      await tx.quote.delete({ where: { id: quoteId } });
      await tx.auditLog.create({
        data: {
          action: "quote.draft_deleted",
          entityType: "Quote",
          entityId: quoteId,
          userId: user.id,
          metadata: {
            quoteNumber: quote.quoteNumber,
            title: quote.title,
            // a visszavont ajánlat törlése is ide kerül: a napló megmondja, melyik állapotból ment el
            status: quote.status,
            versionCount: versionIds.length,
            // the published versions that went with it, and their stored PDFs (removed after the commit)
            ...(pdfKeys.length > 0
              ? {
                  publishedVersionCount: quote.versions.filter(
                    (v) => v.status !== "DRAFT",
                  ).length,
                  storedPdfCount: pdfKeys.length,
                }
              : {}),
          },
        },
      });
      return { id: quoteId, quoteNumber: quote.quoteNumber, pdfKeys };
    });
    // the stored files go after the commit: a file left behind is an orphan the store's own check reports, a row left behind would be
    // a quote whose PDF is gone; so the rows decide, and a failed removal is logged, not raised
    for (const documentId of deleted.pdfKeys) {
      try {
        await this.store.delete({
          owner: "quote",
          ownerId: quoteId,
          documentId,
        });
      } catch (error) {
        this.logger.warn(
          `Ajánlat törlése: a tárolt PDF nem törlődött (${deleted.quoteNumber}, ${documentId}): ${error instanceof Error ? error.name : "hiba"}`,
        );
      }
    }
    return { id: deleted.id, quoteNumber: deleted.quoteNumber };
  }

  /**
   * A QUOTE AS A NEW QUOTE, in any status (Luca, card 534b2de4, 2026-11-05: "nyitott ajánlatot másolni ... most írok
   * egyet az állatkertnek": the same lines with a few letters changed, sent in parallel, so the copy is not an
   * accepted quote). A new number, status DRAFT, version 1, a deep copy of the latest PUBLISHED version (blocks,
   * items, BOM lines with their cost snapshots, milestones); the same customer. A quote that was never published
   * (only a draft) copies its latest version. The source is NOT touched, open or closed: it is only locked for the
   * read, its number, its versions and its follow-ups (`quote:<id>:...`, opened by a send or a postponement, which
   * the copy never had) stay as they are. A source validity that has passed becomes today plus 30 days, or the copy
   * could not be published.
   */
  async copyAsNew(quoteId: string, user: AuthenticatedUser) {
    return this.database.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ status: string }>>(
        Prisma.sql`SELECT "status" FROM "Quote" WHERE "id" = ${quoteId} FOR UPDATE`,
      );
      if (!rows.length)
        throw new NotFoundException("Az ajánlat nem található.");
      const quote = await tx.quote.findUniqueOrThrow({
        where: { id: quoteId },
        select: {
          quoteNumber: true,
          title: true,
          status: true,
          customerId: true,
        },
      });
      const sourceInclude = {
        blocks: {
          orderBy: { position: "asc" },
          include: { items: { orderBy: { position: "asc" } } },
        },
        bomItems: { orderBy: [{ quoteItemId: "asc" }, { position: "asc" }] },
        milestones: { orderBy: { position: "asc" } },
      } satisfies Prisma.QuoteVersionInclude;
      // what the customer was offered (the latest published version), else the working draft of a never published one
      const published = await tx.quoteVersion.findFirst({
        where: { quoteId, status: "PUBLISHED" },
        orderBy: { versionNumber: "desc" },
        include: sourceInclude,
      });
      const source =
        published ??
        (await tx.quoteVersion.findFirst({
          where: { quoteId },
          orderBy: { versionNumber: "desc" },
          include: sourceInclude,
        }));
      if (!source)
        throw new ConflictException("Nincs verzió, amiből másolat készíthető.");
      const today = budapestToday();
      const sourceValid = source.validUntil.toISOString().slice(0, 10);
      const validUntil =
        sourceValid >= today ? sourceValid : plusDays(today, COPY_VALID_DAYS);
      const quoteNumber = await nextQuoteNumber(tx);
      const created = await tx.quote.create({
        data: {
          quoteNumber,
          title: `${quote.title} (másolat)`.slice(0, 200),
          customerId: quote.customerId,
          ownerUserId: user.id,
          createdById: user.id,
          versions: {
            create: {
              versionNumber: 1,
              validUntil: new Date(`${validUntil}T00:00:00Z`),
              currency: source.currency,
              priceDisplay: source.priceDisplay,
              customerSnapshot: source.customerSnapshot ?? Prisma.DbNull,
              templateId: source.templateId,
              createdFromVersionId: source.id,
              milestones: {
                create: source.milestones.map((m) => ({
                  position: m.position,
                  label: m.label,
                  percent: m.percent,
                })),
              },
            },
          },
        },
        select: { id: true, versions: { select: { id: true } } },
      });
      const versionId = created.versions[0]!.id;
      await copyVersionContent(tx, source, versionId);
      await tx.quoteEvent.create({
        data: {
          quoteId: created.id,
          versionId,
          kind: "CREATED",
          actorUserId: user.id,
          payload: {
            quoteNumber,
            versionNumber: 1,
            outcome: "COPY",
            copiedFromQuoteNumber: quote.quoteNumber,
          },
        },
      });
      await tx.auditLog.create({
        data: {
          action: "quote.copied",
          entityType: "Quote",
          entityId: created.id,
          userId: user.id,
          metadata: {
            quoteNumber,
            copiedFromQuoteId: quoteId,
            copiedFromQuoteNumber: quote.quoteNumber,
          },
        },
      });
      return { id: created.id, quoteNumber };
    });
  }
}

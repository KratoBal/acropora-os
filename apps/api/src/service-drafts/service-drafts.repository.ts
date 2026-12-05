import { createHash } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  prisma,
  Prisma,
  type ServiceDraftFilterState,
} from "@acropora/database";
import { ServiceJobsRepository } from "../service-jobs/service-jobs.repository.js";
import { lastServiceJobNumber } from "../service-jobs/service-job-last-number.js";
import {
  nextServiceJobNumber,
  serviceJobNumberPrefix,
} from "../service-jobs/service-job-number.js";
import { extractCapasuliReports } from "./capasuli-extractor.js";
import type { CapasuliGmailMessage } from "./capasuli-gmail.client.js";
import { capasuliConfig } from "./capasuli-gmail.config.js";
import { OUR_TECHNICAL_FAULT } from "./capasuli-filter.js";
import {
  ticketAttachmentDocumentType,
  ticketJobOpener,
} from "./ticket-mail/ticket-mail-accept.js";
import { TICKET_MAIL_SOURCE } from "./ticket-mail/ticket-mail.repository.js";

/** Egy tétel szűrési eredménye, ahogy a piszkozatra kerül. */
export interface DraftFilter {
  filterState: ServiceDraftFilterState;
  jevClass: string | null;
  jevConfidence: number | null;
  decisionRunId: string | null;
}

/** A szűrő-térkép kulcsa: a jelentés napja és a tétel ujjlenyomata. */
export const draftFilterKey = (reportDate: string, fingerprint: string) =>
  `${reportDate}:${fingerprint}`;

@Injectable()
export class ServiceDraftsRepository {
  constructor(private readonly jobs: ServiceJobsRepository) {}
  async locations(
    rootId: string | null,
    db: Pick<Prisma.TransactionClient, "worksheetDepartment"> = prisma,
  ) {
    if (!rootId) return [];
    const root = await db.worksheetDepartment.findUnique({
      where: { id: rootId },
    });
    if (!root || !root.isActive) return [];
    const rows = await db.worksheetDepartment.findMany({
      where: { customerId: root.customerId, isActive: true },
      select: { id: true, parentId: true, name: true, customerId: true },
    });
    const ids = new Set([root.id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const r of rows)
        if (r.parentId && ids.has(r.parentId) && !ids.has(r.id)) {
          ids.add(r.id);
          changed = true;
        }
    }
    return rows.filter((r) => ids.has(r.id));
  }
  hasMessage(source: string, mailbox: string, messageId: string) {
    return prisma.serviceDraftMail.findUnique({
      where: { source_mailbox_messageId: { source, mailbox, messageId } },
      select: { id: true },
    });
  }
  /**
   * A `filters` a tételek Jev-szűrése, a tranzakció ELŐTT kiszámolva (a hívás
   * hálózati, a tranzakció zárat tart). Ami nincs benne, az UNFILTERED: látszik,
   * ahogy eddig.
   */
  async ingest(
    message: CapasuliGmailMessage,
    config = capasuliConfig(),
    filters: ReadonlyMap<string, DraftFilter> = new Map(),
  ) {
    const source = "CAPASULI_DAILY_REPORT",
      mailbox = config.user;
    const reports = extractCapasuliReports(message.text);
    return prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`service-drafts-ingest:${source}:${mailbox}`}))`;
        const previous = await tx.serviceDraftMail.findUnique({
          where: {
            source_mailbox_messageId: {
              source,
              mailbox,
              messageId: message.id,
            },
          },
        });
        if (previous) return { mailId: previous.id, added: 0 };
        const mail = await tx.serviceDraftMail.create({
          data: {
            source,
            mailbox,
            messageId: message.id,
            subject: message.subject,
            receivedAt: message.receivedAt,
            originalText: message.text,
          },
        });
        let added = 0;
        for (const report of reports)
          for (const problem of report.problems) {
            const where = {
              source,
              mailbox,
              reportDate: report.reportDate,
              fingerprint: problem.fingerprint,
            };
            const existing = await tx.serviceTicketDraft.findUnique({
              where: { source_mailbox_reportDate_fingerprint: where },
            });
            if (existing) continue;
            const earlier = problem.repeatKey
              ? await tx.serviceTicketDraft.findFirst({
                  where: {
                    source,
                    mailbox,
                    repeatKey: problem.repeatKey,
                    reportDate: { lt: report.reportDate },
                  },
                  orderBy: { reportDate: "desc" },
                })
              : null;
            const files = message.attachments.filter((a) =>
              problem.attachmentNames.some(
                (n) => n.toLowerCase() === a.fileName.toLowerCase(),
              ),
            );
            const unique = new Map(
              files.map((a) => [
                createHash("sha256").update(a.buffer).digest("hex"),
                a,
              ]),
            );
            const filter = filters.get(
              draftFilterKey(
                report.reportDate.toISOString().slice(0, 10),
                problem.fingerprint,
              ),
            );
            await tx.serviceTicketDraft.create({
              data: {
                ...where,
                ...(filter ?? {}),
                mailId: mail.id,
                originalProblem: problem.text,
                title: problem.title,
                reporterPersonName: message.reporterPersonName ?? null,
                repeatKey: problem.repeatKey,
                proposedDepartmentId: config.departmentId,
                repeatedFromId: earlier?.id,
                attachments: {
                  create: [...unique].map(([sha256, a]) => ({
                    fileName: a.fileName,
                    contentType: a.contentType,
                    content: new Uint8Array(a.buffer),
                    sizeBytes: a.buffer.length,
                    sha256,
                  })),
                },
              },
            });
            added++;
          }
        return { mailId: mail.id, added };
      },
      { timeout: 30_000 },
    );
  }
  /**
   * A KISZŰRT TÉTELEK NEM A FŐ LISTÁBAN ÁLLNAK (brief 4. pont): a függőben lévő
   * listából kimaradnak, és a `filtered()` adja őket a "Kiszűrve" szakasznak.
   * Az elfogadott és az elutasított fül változatlan.
   */
  async list(
    status: "PENDING" | "ACCEPTED" | "REJECTED",
    cursor?: string,
    source?: "TICKET_MAIL" | "CAPASULI_DAILY_REPORT",
  ) {
    const rows = await prisma.serviceTicketDraft.findMany({
      where: {
        status,
        // A FORRAS SZERINTI SZURES (kartya ec7b947b, S4): a ticket@ vazlat ranezesre mas es kulon is listazhato
        ...(source ? { source } : {}),
        ...(status === "PENDING" ? { filterState: { not: "FILTERED" } } : {}),
      },
      orderBy: [{ reportDate: "desc" }, { id: "desc" }],
      take: 51,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      include: {
        mail: {
          select: {
            originalText: true,
            subject: true,
            mailbox: true,
            fromAddress: true,
            droppedAttachments: true,
            authVerdict: true,
          },
        },
        attachments: {
          select: {
            id: true,
            fileName: true,
            contentType: true,
            sizeBytes: true,
            expiredAt: true,
          },
        },
      },
    });
    // THE SENDER'S PARTNER (card 1eefb610): a partner account's draft is accepted only on its own partner's places, and the picker narrows to them
    const senderIds = [
      ...new Set(
        rows
          .slice(0, 50)
          .map((r) => r.senderUserId)
          .filter((id): id is string => id !== null),
      ),
    ];
    const senderCustomer = new Map(
      senderIds.length
        ? (
            await prisma.user.findMany({
              where: { id: { in: senderIds }, isActive: true },
              select: { id: true, customerId: true },
            })
          ).map((u) => [u.id, u.customerId] as const)
        : [],
    );
    const items = await Promise.all(
      rows.slice(0, 50).map(async (r) => {
        const earlier = r.repeatKey
          ? await prisma.serviceTicketDraft.findMany({
              where: {
                source: r.source,
                mailbox: r.mailbox,
                repeatKey: r.repeatKey,
                reportDate: { lt: r.reportDate },
              },
              orderBy: { reportDate: "asc" },
              select: {
                id: true,
                reportDate: true,
                acceptedServiceJobId: true,
                status: true,
              },
            })
          : [];
        return {
          ...r,
          senderCustomerId: r.senderUserId
            ? (senderCustomer.get(r.senderUserId) ?? null)
            : null,
          reportDate: r.reportDate.toISOString().slice(0, 10),
          createdAt: r.createdAt.toISOString(),
          decidedAt: r.decidedAt?.toISOString() ?? null,
          occurrence: earlier.length + 1,
          earlier: earlier.map((e) => ({
            ...e,
            reportDate: e.reportDate.toISOString().slice(0, 10),
          })),
        };
      }),
    );
    return { items, nextCursor: rows.length > 50 ? rows[49]!.id : null };
  }
  async decide(
    id: string,
    actorId: string,
    decision: "accept" | "reject",
    departmentId: string | undefined,
    c = capasuliConfig(),
    reporterPersonName?: string | null,
  ) {
    for (let attempt = 0; attempt < 5; attempt++)
      try {
        return await prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('service-drafts-accept-number'))`;
            await tx.$queryRaw`SELECT "id" FROM "ServiceTicketDraft" WHERE "id"=${id} FOR UPDATE`;
            const draft = await tx.serviceTicketDraft.findUnique({
              where: { id },
              include: { attachments: true },
            });
            if (!draft)
              throw new NotFoundException("A piszkozat nem található.");
            if (draft.status !== "PENDING") {
              if (decision === "accept" && draft.status === "ACCEPTED")
                return {
                  serviceJobId: draft.acceptedServiceJobId,
                  created: false,
                  title: draft.title,
                  openedById: c.openedById,
                };
              if (decision === "reject" && draft.status === "REJECTED")
                return {
                  serviceJobId: null,
                  created: false,
                  title: draft.title,
                  openedById: null,
                };
              throw new ConflictException(
                "A piszkozatról már megszületett a döntés.",
              );
            }
            if (decision === "reject") {
              await tx.serviceTicketDraft.update({
                where: { id },
                data: {
                  status: "REJECTED",
                  decidedById: actorId,
                  decidedAt: new Date(),
                },
              });
              return {
                serviceJobId: null,
                created: false,
                title: draft.title,
                openedById: null,
              };
            }
            // A TICKET@ LEVELBOL KESZULT VAZLAT (kartya ec7b947b, S2c): mas helyszin-keszlet es mas nyito, mint a Capasulinal
            if (draft.source === TICKET_MAIL_SOURCE)
              return this.acceptTicketMailDraft(
                tx,
                draft,
                actorId,
                departmentId,
                reporterPersonName,
              );
            const locations = await this.locations(c.departmentId, tx);
            const department = locations.find((d) => d.id === departmentId);
            if (!department)
              throw new BadRequestException(
                "Válassz aktív Cápasuli helyszínt.",
              );
            const opener = c.openedById
              ? await tx.user.findUnique({ where: { id: c.openedById } })
              : null;
            if (
              !opener ||
              !opener.isActive ||
              opener.role !== "PARTNER_SERVICE" ||
              opener.customerId !== department.customerId ||
              opener.supplierId
            )
              throw new BadRequestException(
                "Állítsd be a Cápasuli aktív partnerfelhasználóját (CAPASULI_OPENED_BY_USER_ID).",
              );
            const year = new Date().getFullYear();
            const last = await lastServiceJobNumber(
              tx,
              serviceJobNumberPrefix(year),
            );
            const job = await this.jobs.createInTransaction(
              {
                jobNumber: nextServiceJobNumber({
                  year,
                  lastNumber: last,
                }),
                title: draft.title,
                description: draft.originalProblem,
                customerId: department.customerId,
                departmentId: department.id,
                actorUserId: opener.id,
                reporterPersonName:
                  reporterPersonName === undefined
                    ? draft.reporterPersonName
                    : reporterPersonName?.trim() || null,
                assetIds: [],
                assigneeIds: [],
                kind: "REPAIR",
                contractId: null,
                clientOperationId: `service-draft:${id}`,
              },
              tx,
            );
            const photos = draft.attachments.filter((a) =>
              /^image\/(jpeg|png|webp|gif)$/.test(a.contentType),
            );
            for (const a of photos)
              await tx.serviceJobDocument.create({
                data: {
                  serviceJobId: job.id,
                  type: "PHOTO",
                  fileName: a.fileName,
                  contentType: a.contentType,
                  sizeBytes: a.sizeBytes,
                  sha256: a.sha256,
                  content: liveContent(a),
                  uploadedById: actorId,
                },
              });
            await tx.serviceTicketDraft.update({
              where: { id },
              data: {
                status: "ACCEPTED",
                decidedById: actorId,
                decidedAt: new Date(),
                acceptedServiceJobId: job.id,
                proposedDepartmentId: department.id,
                reporterPersonName:
                  reporterPersonName === undefined
                    ? draft.reporterPersonName
                    : reporterPersonName?.trim() || null,
              },
            });
            return {
              serviceJobId: job.id,
              created: true,
              title: draft.title,
              openedById: opener.id,
            };
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
            timeout: 30_000,
          },
        );
      } catch (error) {
        if (
          attempt < 4 &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (["P2034", "P2002"].includes(error.code) ||
            (error.code === "P2010" &&
              ["40001", "40P01"].includes(String(error.meta?.code))))
        )
          continue;
        throw error;
      }
    throw new ConflictException("Próbáld újra a döntést.");
  }
  /**
   * A TICKET@ VAZLAT ELFOGADASA, a hivo tranzakciojaban (a zarat es a sor-zarolast a `decide` mar megtette). A helyszin BARMELY aktiv helyszin
   * (aktiv, nem archivalt ugyfelnel): a felado hozzarendelt helyszine csak javaslat, a kezelo valaszt. A jegyet az nyitja, aki a bejelentest
   * kuldte (ismert felado, aktiv fiok), kulonben az elfogado kezelo. A jegy ugyanaz a `ServiceJob`, ugyanazzal a szamozassal es kulccsal
   * (`service-draft:<id>`), mint a Capasuli vazlatnal: ketszeri elfogadas nem hoz masodik jegyet.
   */
  private async acceptTicketMailDraft(
    tx: Prisma.TransactionClient,
    draft: Prisma.ServiceTicketDraftGetPayload<{
      include: { attachments: true };
    }>,
    actorId: string,
    departmentId: string | undefined,
    reporterPersonName: string | null | undefined,
  ) {
    const department = departmentId
      ? await tx.worksheetDepartment.findFirst({
          where: {
            id: departmentId,
            isActive: true,
            customer: { isActive: true, archivedAt: null },
          },
          select: { id: true, customerId: true },
        })
      : null;
    if (!department) throw new BadRequestException("Válassz aktív helyszínt.");
    const sender = draft.senderUserId
      ? await tx.user.findFirst({
          where: { id: draft.senderUserId, isActive: true },
          select: { id: true, customerId: true },
        })
      : null;
    /*
      A PARTNER-FIÓK VÁZLATA CSAK A SAJÁT PARTNERE HELYSZÍNÉRE FOGADHATÓ EL (kártya 1eefb610). A jegyet a feladó nyitja, és a partner-fiók a saját
      nyitott jegyeit látja (a nyitó-tengely): egy másik ügyfél helyszínére elfogadva az ő adatait mutatná neki. A belsős feladó helyszíne
      továbbra is szabad, és egy közben kikapcsolt partner-fiók jegyét a kezelő nyitja, tehát arra nincs megkötés.
    */
    if (sender?.customerId && department.customerId !== sender.customerId)
      throw new BadRequestException(
        "A bejelentő partner-fiók: a vázlat csak a saját partnere helyszínére fogadható el.",
      );
    const openerId = ticketJobOpener({
      senderUserId: draft.senderUserId,
      senderActive: sender !== null,
      actorUserId: actorId,
    });
    const year = new Date().getFullYear();
    const last = await lastServiceJobNumber(tx, serviceJobNumberPrefix(year));
    const reporter =
      reporterPersonName === undefined
        ? draft.reporterPersonName
        : reporterPersonName?.trim() || null;
    const job = await this.jobs.createInTransaction(
      {
        jobNumber: nextServiceJobNumber({
          year,
          lastNumber: last,
        }),
        title: draft.title,
        description: draft.originalProblem,
        customerId: department.customerId,
        departmentId: department.id,
        actorUserId: openerId,
        reporterPersonName: reporter,
        assetIds: [],
        assigneeIds: [],
        kind: "REPAIR",
        contractId: null,
        clientOperationId: `service-draft:${draft.id}`,
      },
      tx,
    );
    for (const a of draft.attachments) {
      const type = ticketAttachmentDocumentType(a.contentType);
      if (!type) continue;
      await tx.serviceJobDocument.create({
        data: {
          serviceJobId: job.id,
          type,
          fileName: a.fileName,
          contentType: a.contentType,
          sizeBytes: a.sizeBytes,
          sha256: a.sha256,
          content: liveContent(a),
          uploadedById: actorId,
        },
      });
    }
    await tx.serviceTicketDraft.update({
      where: { id: draft.id },
      data: {
        status: "ACCEPTED",
        decidedById: actorId,
        decidedAt: new Date(),
        acceptedServiceJobId: job.id,
        proposedDepartmentId: department.id,
        reporterPersonName: reporter,
      },
    });
    return {
      serviceJobId: job.id,
      created: true,
      title: draft.title,
      openedById: openerId,
    };
  }
  /**
   * A TICKET@ VAZLAT ELFOGADASANAK HELYSZIN-KESZLETE (kartya ec7b947b, S4): minden aktiv helyszin aktiv, nem archivalt ugyfelnel, az ugyfel nevevel,
   * ugyfel es helyszin szerint rendezve. A Capasuli vazlat a sajat gyokeregyseg-fajat kapja (`locations`), ez attol fuggetlen.
   */
  async places() {
    const rows = await prisma.worksheetDepartment.findMany({
      where: { isActive: true, customer: { isActive: true, archivedAt: null } },
      select: {
        id: true,
        name: true,
        customerId: true,
        customer: { select: { displayName: true } },
      },
      orderBy: [{ customer: { displayName: "asc" } }, { name: "asc" }],
      take: 2000,
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      customerId: row.customerId,
      customerName: row.customer.displayName,
    }));
  }
  attachment(id: string) {
    return prisma.serviceDraftAttachment.findUnique({ where: { id } });
  }
  /** A "Kiszűrve" szakasz: a függő, kiszűrt tételek, a legújabb elöl. */
  async filtered() {
    const rows = await prisma.serviceTicketDraft.findMany({
      where: { status: "PENDING", filterState: "FILTERED" },
      orderBy: [{ reportDate: "desc" }, { id: "desc" }],
      take: 200,
      select: {
        id: true,
        title: true,
        originalProblem: true,
        reportDate: true,
        jevClass: true,
        jevConfidence: true,
      },
    });
    return rows.map((r) => ({
      ...r,
      reportDate: r.reportDate.toISOString().slice(0, 10),
    }));
  }

  /**
   * "MÉGIS PISZKOZAT": a kiszűrt tétel visszakerül a listára, és a döntés
   * futása ezt kapja feloldásként (OVERRIDDEN, nekünk szóló hiba) -- Balázs
   * javításai így a tanító jel (brief 4. pont). Csak függő, kiszűrt tételre.
   */
  async promote(id: string, now = new Date()) {
    return prisma.$transaction(async (tx) => {
      const draft = await tx.serviceTicketDraft.findUnique({
        where: { id },
        select: { status: true, filterState: true, decisionRunId: true },
      });
      if (!draft) throw new NotFoundException("A piszkozat nem található.");
      if (draft.status !== "PENDING" || draft.filterState !== "FILTERED")
        throw new ConflictException(
          "Csak függőben lévő, kiszűrt tétel hozható vissza.",
        );
      await tx.serviceTicketDraft.update({
        where: { id },
        data: { filterState: "PROMOTED" },
      });
      if (draft.decisionRunId)
        await tx.decisionRun.updateMany({
          where: { id: draft.decisionRunId, resolution: null },
          data: {
            resolution: "OVERRIDDEN",
            resolvedValue: OUR_TECHNICAL_FAULT,
            resolvedAt: now,
            exposure: "SHOWN",
          },
        });
      return { id };
    });
  }

  /** A megjelenő tételek futása SHOWN: a Jev javaslata ember elé került. */
  async markRunsShown(runIds: readonly string[]) {
    if (!runIds.length) return;
    await prisma.decisionRun.updateMany({
      where: { id: { in: [...runIds] } },
      data: { exposure: "SHOWN" },
    });
  }

  /** Az egyszeri utólagos szűrés jelöltjei: a még szűretlen függő tételek. */
  unfilteredPending() {
    return prisma.serviceTicketDraft.findMany({
      where: { status: "PENDING", filterState: "UNFILTERED", jevClass: null },
      orderBy: [{ reportDate: "asc" }, { id: "asc" }],
      select: {
        id: true,
        source: true,
        mailbox: true,
        reportDate: true,
        fingerprint: true,
        title: true,
        originalProblem: true,
      },
    });
  }

  /** Egy tétel szűrési eredménye; csak akkor ír, ha még szűretlen és függő. */
  async applyFilter(id: string, filter: DraftFilter) {
    const { count } = await prisma.serviceTicketDraft.updateMany({
      where: { id, status: "PENDING", filterState: "UNFILTERED" },
      data: filter,
    });
    return count;
  }

  async reviewSettings(c = capasuliConfig()) {
    const locations = await this.locations(c.departmentId);
    const opener = c.openedById
      ? await prisma.user.findUnique({
          where: { id: c.openedById },
          select: {
            id: true,
            displayName: true,
            role: true,
            isActive: true,
            customerId: true,
            supplierId: true,
          },
        })
      : null;
    const valid =
      !!opener &&
      opener.isActive &&
      opener.role === "PARTNER_SERVICE" &&
      !opener.supplierId &&
      locations.some((l) => l.customerId === opener.customerId);
    return {
      locations,
      openedBy: valid ? { id: opener.id, name: opener.displayName } : null,
    };
  }
  async reviewer(id: string | null) {
    return id
      ? prisma.user.findFirst({
          where: {
            id,
            isActive: true,
            role: { in: ["OWNER", "ADMIN"] },
            customerId: null,
            supplierId: null,
          },
          select: { id: true },
        })
      : null;
  }
  markNotified(id: string) {
    return prisma.serviceDraftMail.update({
      where: { id },
      data: { notifiedAt: new Date() },
    });
  }
}

/**
 * THE BYTES OF A DRAFT ATTACHMENT, FOR THE COPY ONTO THE NEW TICKET. Only a DECIDED draft's attachment can expire (90 days after the
 * decision, t-20261205-dokumodell-torlo), and only a pending draft is accepted, so an expired one cannot reach this copy. If it ever
 * did, the acceptance fails here with a sentence, instead of the ticket document's CHECK (bytes or a storage key) failing without one.
 */
function liveContent<T extends Uint8Array>(attachment: {
  fileName: string;
  content: T | null;
}): T {
  if (attachment.content === null)
    throw new ConflictException(
      `A piszkozat melléklete („${attachment.fileName}”) lejárt, ezért a piszkozat nem fogadható el.`,
    );
  return attachment.content;
}

import { Injectable, NotFoundException } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import {
  icpRangePosition,
  type AuthenticatedUser,
  type IcpOrganicGroup,
  type IcpReadFailure,
  type IcpReportDetail,
  type IcpReportListItem,
  type IcpReportListResponse,
} from "@acropora/types";

import { AquariumsService } from "../aquariums.service.js";
import { ICP_LETTER_SELECT, icpLetterView } from "./icp-letter.service.js";
import type { IcpReportListQueryDto } from "./icp-reports.dto.js";

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d));

/**
 * THE ICP MENU (task os-icp-faunamarin, card 8c0f2138): the list of the readings across aquariums and one report with its rows
 * against the laboratory's limits. Read only.
 *
 * AN AQUARIUM ROW IS SHOWN ONLY WHERE THE AQUARIUM IS READABLE to the caller: the visibility is the aquarium module's own (a private
 * ReefClub aquarium never, a shared one with a log entry, as the aquarium list and detail do), not a filter written again here.
 * The reading records carry the aquarium's id without a foreign key, so the visible aquariums are asked first and the rows are
 * fetched for them.
 */
@Injectable()
export class IcpReportsService {
  constructor(private readonly aquariums: AquariumsService) {}

  async list(
    query: IcpReportListQueryDto,
    user: AuthenticatedUser,
  ): Promise<IcpReportListResponse> {
    const visibility = await this.aquariums.readVisibility(user);
    const search = query.search?.trim();
    // the aquariums that have a reading record at all, narrowed to the readable ones (and to the asked one)
    const withReads = (
      await prisma.icpDocumentRead.findMany({
        distinct: ["aquariumId"],
        select: { aquariumId: true },
      })
    ).map((row) => row.aquariumId);
    const aquariums = await prisma.aquarium.findMany({
      where: {
        AND: [
          visibility,
          { id: { in: withReads } },
          ...(query.aquariumId ? [{ id: query.aquariumId }] : []),
        ],
      },
      select: {
        id: true,
        name: true,
        sharedWithShopAt: true,
        customer: { select: { displayName: true } },
      },
    });
    const byId = new Map(aquariums.map((a) => [a.id, a]));
    const where: Prisma.IcpDocumentReadWhereInput = {
      aquariumId: { in: [...byId.keys()] },
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              {
                aquariumId: {
                  in: aquariums
                    .filter((a) =>
                      a.name.toLowerCase().includes(search.toLowerCase()),
                    )
                    .map((a) => a.id),
                },
              },
              {
                report: {
                  OR: [
                    { reportNumber: { contains: search, mode: "insensitive" } },
                    { sampleNumber: { contains: search, mode: "insensitive" } },
                  ],
                },
              },
            ],
          }
        : {}),
    };
    const [totalItems, rows] = await Promise.all([
      prisma.icpDocumentRead.count({ where }),
      prisma.icpDocumentRead.findMany({
        where,
        orderBy: [
          { report: { sampledAt: { sort: "desc", nulls: "last" } } },
          { readAt: "desc" },
          { documentId: "asc" },
        ],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          documentId: true,
          aquariumId: true,
          status: true,
          reasonCode: true,
          reportId: true,
          document: { select: { fileName: true, createdAt: true } },
          report: {
            select: {
              laboratoryCode: true,
              reportNumber: true,
              sampleNumber: true,
              sampledAt: true,
              kind: true,
            },
          },
        },
      }),
    ]);
    const items: IcpReportListItem[] = rows.map((row) => {
      const aquarium = byId.get(row.aquariumId)!;
      return {
        documentId: row.documentId,
        documentName: row.document.fileName,
        uploadedAt: row.document.createdAt.toISOString(),
        aquariumId: row.aquariumId,
        aquariumName: aquarium.name,
        customerName: aquarium.customer?.displayName ?? null,
        reefClubShared: aquarium.sharedWithShopAt !== null,
        status: row.status,
        reasonCode: row.reasonCode as IcpReadFailure | null,
        reportId: row.status === "READ" ? row.reportId : null,
        laboratoryCode: row.report?.laboratoryCode ?? null,
        reportNumber: row.report?.reportNumber ?? null,
        sampleNumber: row.report?.sampleNumber ?? null,
        sampledAt: day(row.report?.sampledAt ?? null),
        kind: row.report?.kind ?? null,
      };
    });
    await this.logSharedReads(
      user,
      [
        ...new Set(
          items.filter((i) => i.reefClubShared).map((i) => i.aquariumId),
        ),
      ],
      "ICP lista",
    );
    return {
      items,
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
        totalPages: Math.max(1, Math.ceil(totalItems / query.pageSize)),
      },
    };
  }

  async detail(id: string, user: AuthenticatedUser): Promise<IcpReportDetail> {
    const report = await prisma.icpReport.findUnique({
      where: { id },
      select: {
        id: true,
        aquariumId: true,
        laboratoryCode: true,
        reportNumber: true,
        sampleNumber: true,
        sampledAt: true,
        kind: true,
        unmeasuredRows: true,
        document: { select: { id: true, fileName: true } },
        results: {
          orderBy: [{ sampleKind: "asc" }, { elementCode: "asc" }],
          select: {
            sampleKind: true,
            elementCode: true,
            value: true,
            notDetected: true,
            unit: true,
            minimum: true,
            target: true,
            maximum: true,
            labRating: true,
          },
        },
        organicResults: {
          orderBy: { name: "asc" },
          select: {
            groupCode: true,
            name: true,
            value: true,
            notDetected: true,
            unit: true,
            ideal: true,
            idealNotDetected: true,
            labRating: true,
          },
        },
        screeningHits: {
          orderBy: { name: "asc" },
          select: { name: true, category: true, signal: true },
        },
        letter: { select: ICP_LETTER_SELECT },
      },
    });
    const visibility = await this.aquariums.readVisibility(user);
    const aquarium = report?.aquariumId
      ? await prisma.aquarium.findFirst({
          where: { AND: [visibility, { id: report.aquariumId }] },
          select: {
            id: true,
            name: true,
            sharedWithShopAt: true,
            ownerAccountId: true,
            customer: { select: { displayName: true } },
          },
        })
      : null;
    // the same 404 for a missing report and for one of an aquarium the caller may not read
    if (!report || !aquarium)
      throw new NotFoundException("Az ICP-jelentés nem található.");
    if (aquarium.sharedWithShopAt)
      await this.logSharedReads(user, [aquarium.id], "ICP jelentés");
    // the same aquarium's other sort of report from the same sampling: readable for whoever reads this one
    const companion = report.sampledAt
      ? await prisma.icpReport.findFirst({
          where: {
            aquariumId: aquarium.id,
            sampledAt: report.sampledAt,
            kind: report.kind === "ORGANIC" ? "INORGANIC" : "ORGANIC",
          },
          orderBy: { createdAt: "desc" },
          select: { id: true },
        })
      : null;
    return {
      id: report.id,
      aquariumId: aquarium.id,
      aquariumName: aquarium.name,
      customerName: aquarium.customer?.displayName ?? null,
      reefClubShared: aquarium.sharedWithShopAt !== null,
      laboratoryCode: report.laboratoryCode,
      reportNumber: report.reportNumber,
      sampleNumber: report.sampleNumber,
      sampledAt: day(report.sampledAt),
      documentId: report.document?.id ?? null,
      documentName: report.document?.fileName ?? null,
      kind: report.kind,
      companionReportId: companion?.id ?? null,
      unmeasuredRows: report.unmeasuredRows,
      letter: report.letter
        ? icpLetterView(report.letter, user, aquarium)
        : null,
      organicResults: report.organicResults.map((r) => ({
        // written by the reader from the same closed list
        groupCode: r.groupCode as IcpOrganicGroup,
        name: r.name,
        value: num(r.value),
        notDetected: r.notDetected,
        unit: r.unit,
        ideal: num(r.ideal),
        idealNotDetected: r.idealNotDetected,
        labRating: r.labRating,
      })),
      screeningHits: report.screeningHits.map((hit) => ({
        name: hit.name,
        category: hit.category,
        signal: Number(hit.signal),
      })),
      results: report.results.map((r) => {
        const value = num(r.value);
        const minimum = num(r.minimum);
        const maximum = num(r.maximum);
        return {
          sampleKind: r.sampleKind,
          elementCode: r.elementCode,
          value,
          notDetected: r.notDetected,
          unit: r.unit,
          minimum,
          target: num(r.target),
          maximum,
          labRating: r.labRating,
          position:
            r.sampleKind === "TANK"
              ? icpRangePosition({
                  elementCode: r.elementCode,
                  value,
                  minimum,
                  maximum,
                  target: r.target === null ? null : Number(r.target),
                  labRating: r.labRating,
                })
              : null,
        };
      }),
    };
  }

  /** Every read of a shared ReefClub aquarium is logged for the colleague (plan 4.4), as the aquarium list and detail do. */
  private async logSharedReads(
    user: AuthenticatedUser,
    aquariumIds: readonly string[],
    purpose: string,
  ) {
    if (aquariumIds.length === 0) return;
    await prisma.aquariumShareEvent.createMany({
      data: aquariumIds.map((aquariumId) => ({
        aquariumId,
        kind: "INTERNAL_READ" as const,
        userId: user.id,
        purpose,
      })),
    });
  }
}

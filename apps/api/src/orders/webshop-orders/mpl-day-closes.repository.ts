import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** The saved MPL day closes (card 0588e52b): the rows only, the handover lists' bytes are the document store's. */
@Injectable()
export class MplDayClosesRepository {
  async create(input: {
    closedAt: Date;
    closedByUserId: string;
    refused: number;
    manifestCount: number;
    parcels: { trackingNumber: string; price: number | null }[];
  }): Promise<string> {
    const row = await prisma.mplDayClose.create({
      data: {
        closedAt: input.closedAt,
        closedByUserId: input.closedByUserId,
        refused: input.refused,
        manifestCount: input.manifestCount,
        parcels: {
          create: input.parcels.map((parcel) => ({
            trackingNumber: parcel.trackingNumber,
            priceHuf: parcel.price,
          })),
        },
      },
      select: { id: true },
    });
    return row.id;
  }

  async addManifest(input: {
    id: string;
    dayCloseId: string;
    position: number;
    sizeBytes: number;
    storageKey: string;
  }): Promise<void> {
    await prisma.mplDayCloseManifest.create({ data: input });
  }

  async page(page: number, pageSize: number) {
    const [total, rows] = await Promise.all([
      prisma.mplDayClose.count(),
      prisma.mplDayClose.findMany({
        orderBy: [{ closedAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          closedAt: true,
          refused: true,
          manifestCount: true,
          closedBy: { select: { displayName: true } },
          parcels: {
            select: { trackingNumber: true, priceHuf: true },
            orderBy: { trackingNumber: "asc" },
          },
          manifests: {
            select: { id: true, position: true },
            orderBy: { position: "asc" },
          },
        },
      }),
    ]);
    return { total, rows };
  }

  async manifest(dayCloseId: string, manifestId: string) {
    return prisma.mplDayCloseManifest.findFirst({
      where: { id: manifestId, dayCloseId },
      select: {
        id: true,
        position: true,
        storageKey: true,
        dayClose: { select: { closedAt: true } },
      },
    });
  }
}

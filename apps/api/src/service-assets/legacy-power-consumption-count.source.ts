import { prisma } from "@acropora/database";

import {
  COUNT_ROWS_LIMIT,
  LEGACY_POWER_CONSUMPTION_DROPPED,
  type DropRow,
} from "./legacy-power-consumption-count.js";

/** What the count reads: the drops of the window and the control beside them. The controller asks this, so a spec can answer without a database. */
export interface LegacyPowerConsumptionCountRead {
  rows: DropRow[];
  truncated: boolean;
  allActionRowsInWindow: number;
  assetFamilyRowsInWindow: number;
  newestAuditRowAt: Date | null;
}

export abstract class LegacyPowerConsumptionCountSource {
  abstract read(since: Date): Promise<LegacyPowerConsumptionCountRead>;
}

/** The real reader: `AuditLog`, one fixed action, the control counts, the newest row. Read only. */
export class PrismaLegacyPowerConsumptionCountSource extends LegacyPowerConsumptionCountSource {
  async read(since: Date): Promise<LegacyPowerConsumptionCountRead> {
    const [rows, allActionRowsInWindow, assetFamilyRowsInWindow, newest] =
      await Promise.all([
        prisma.auditLog.findMany({
          where: {
            action: LEGACY_POWER_CONSUMPTION_DROPPED,
            createdAt: { gte: since },
          },
          select: {
            createdAt: true,
            entityId: true,
            userId: true,
            metadata: true,
          },
          orderBy: { createdAt: "asc" },
          take: COUNT_ROWS_LIMIT + 1,
        }),
        prisma.auditLog.count({ where: { createdAt: { gte: since } } }),
        prisma.auditLog.count({
          where: {
            createdAt: { gte: since },
            action: { startsWith: "asset." },
          },
        }),
        prisma.auditLog.findFirst({
          orderBy: { createdAt: "desc" },
          select: { createdAt: true },
        }),
      ]);
    return {
      rows: rows.slice(0, COUNT_ROWS_LIMIT),
      truncated: rows.length > COUNT_ROWS_LIMIT,
      allActionRowsInWindow,
      assetFamilyRowsInWindow,
      newestAuditRowAt: newest?.createdAt ?? null,
    };
  }
}

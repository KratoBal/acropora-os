import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { UnasRelationRebuildRun } from "@acropora/types";

/** THE RUNS OF THE RELATION REBUILD, NEWEST FIRST. READ ONLY: nothing here writes (the table's writer is the rebuild command and its scheduler). */
@Injectable()
export class UnasRelationRebuildRunsRepository {
  async list(limit: number): Promise<UnasRelationRebuildRun[]> {
    const rows = await prisma.unasRelationRebuildRun.findMany({
      orderBy: { startedAt: "desc" },
      take: limit,
      select: {
        id: true,
        startedAt: true,
        completedAt: true,
        applied: true,
        stopped: true,
        errorCode: true,
        rowsBefore: true,
        rowsPlanned: true,
        similarRelationsPlanned: true,
        similarRelationsWritten: true,
        similarRelationsRemoved: true,
        similarReferencesUnresolved: true,
        accessoryRelationsPlanned: true,
        accessoryRelationsWritten: true,
        accessoryRelationsRemoved: true,
        accessoryReferencesUnresolved: true,
        unreadableSnapshots: true,
        withoutExternalId: true,
      },
    });
    return rows.map((row) => ({
      ...row,
      startedAt: row.startedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    }));
  }
}

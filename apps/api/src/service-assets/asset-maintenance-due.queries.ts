import { Prisma, prisma } from "@acropora/database";
import type {
  AssetMaintenanceDueResponse,
  AssetMaintenanceStart,
} from "@acropora/types";

import {
  buildMaintenanceDueItems,
  buildMaintenanceStart,
  type MaintenanceDueAssetRow,
} from "./asset-maintenance-due.js";
import { buildUnitPaths } from "./unit-path.js";
import { collectUnitSubtreeIds } from "./unit-subtree.js";

/**
 * AZ ESEDÉKES KARBANTARTÁSOK LEKÉRDEZÉSE ÉS AZ INDÍTÁS ELŐTÖLTÉSE (kártya c8f4ec0c, 2. PR). A sorok szabálya adatbázis nélkül a
 * `asset-maintenance-due.ts`-ben áll; itt csak az olvasás van.
 *
 * A HATÁR: legfeljebb ennyi eszközt olvasunk be, és ha elérjük, a válasz `truncated`. Egy lista, ami csendben levág, a hiányzó
 * karbantartást úgy mutatná, mintha nem lenne esedékes.
 */
const ASSET_CAP = 2000;

const assetSelect = {
  id: true,
  assetNumber: true,
  name: true,
  customerId: true,
  departmentId: true,
  preventiveIntervalMonths: true,
  generalIntervalMonths: true,
  preventiveLastDoneAt: true,
  generalLastDoneAt: true,
  customer: { select: { displayName: true } },
  supplier: { select: { name: true, customerId: true } },
} satisfies Prisma.AssetSelect;

type AssetRow = Prisma.AssetGetPayload<{ select: typeof assetSelect }>;

/** A munkalap-partner azonosítója és neve: a vevő-tulajdonos, vagy a szállítói tulajdonos tükör-sora. */
function toDueRow(row: AssetRow): MaintenanceDueAssetRow {
  return {
    id: row.id,
    assetNumber: row.assetNumber,
    name: row.name,
    customerId: row.customerId ?? row.supplier?.customerId ?? null,
    customerName: row.customer?.displayName ?? row.supplier?.name ?? null,
    departmentId: row.departmentId,
    preventiveIntervalMonths: row.preventiveIntervalMonths,
    generalIntervalMonths: row.generalIntervalMonths,
    preventiveLastDoneAt: row.preventiveLastDoneAt,
    generalLastDoneAt: row.generalLastDoneAt,
  };
}

export async function queryMaintenanceDue(
  query: {
    kind?: "PREVENTIVE" | "GENERAL";
    customerId?: string;
    departmentId?: string;
    withinDays?: number;
  },
  now: Date,
): Promise<AssetMaintenanceDueResponse> {
  const and: Prisma.AssetWhereInput[] = [
    { archivedAt: null, status: { not: "RETIRED" } },
    query.kind === "PREVENTIVE"
      ? { preventiveIntervalMonths: { not: null } }
      : query.kind === "GENERAL"
        ? { generalIntervalMonths: { not: null } }
        : {
            OR: [
              { preventiveIntervalMonths: { not: null } },
              { generalIntervalMonths: { not: null } },
            ],
          },
  ];
  if (query.customerId)
    and.push({
      OR: [
        { customerId: query.customerId },
        { supplier: { customerId: query.customerId } },
      ],
    });
  if (query.departmentId) {
    // a kért helyszín és az alegységei: egy ismeretlen azonosító a saját magára szűkül (nulla sor), nem a teljes listára
    const root = await prisma.worksheetDepartment.findUnique({
      where: { id: query.departmentId },
      select: { customerId: true },
    });
    const units = root
      ? await prisma.worksheetDepartment.findMany({
          where: { customerId: root.customerId },
          select: { id: true, name: true, parentId: true },
        })
      : [];
    and.push({
      departmentId: { in: collectUnitSubtreeIds(units, query.departmentId) },
    });
  }
  const rows = await prisma.asset.findMany({
    where: { AND: and },
    select: assetSelect,
    orderBy: [{ assetNumber: "asc" }],
    take: ASSET_CAP + 1,
  });
  const truncated = rows.length > ASSET_CAP;
  const dueRows = rows.slice(0, ASSET_CAP).map(toDueRow);

  const departmentIds = [
    ...new Set(
      dueRows
        .map((row) => row.departmentId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const owners = departmentIds.length
    ? await prisma.worksheetDepartment.findMany({
        where: { id: { in: departmentIds } },
        select: { customerId: true },
      })
    : [];
  const customerIds = [...new Set(owners.map((owner) => owner.customerId))];
  const units = customerIds.length
    ? await prisma.worksheetDepartment.findMany({
        where: { customerId: { in: customerIds } },
        select: { id: true, name: true, parentId: true },
      })
    : [];
  const paths = buildUnitPaths(units);

  // a már nyitott, fajtával rendelkező karbantartási lap eszközönként és fajtánként
  const open = dueRows.length
    ? await prisma.serviceJobAsset.findMany({
        where: {
          assetId: { in: dueRows.map((row) => row.id) },
          serviceJob: {
            kind: "MAINTENANCE",
            maintenanceKind: { not: null },
            status: { notIn: ["COMPLETED", "CANCELLED"] },
            hiddenAt: null,
          },
        },
        select: {
          assetId: true,
          serviceJob: {
            select: { id: true, jobNumber: true, maintenanceKind: true },
          },
        },
        orderBy: { createdAt: "asc" },
      })
    : [];
  const openJobs = new Map<string, { id: string; jobNumber: string }>();
  for (const link of open) {
    const key = `${link.assetId}:${link.serviceJob.maintenanceKind}`;
    if (!openJobs.has(key))
      openJobs.set(key, {
        id: link.serviceJob.id,
        jobNumber: link.serviceJob.jobNumber,
      });
  }

  return {
    items: buildMaintenanceDueItems({
      rows: dueRows,
      now,
      kind: query.kind,
      withinDays: query.withinDays ?? 0,
      paths,
      openJobs,
    }),
    truncated,
  };
}

/** A partner a munkalap-szerkesztő azonosítóival: a szállítói eszköz tükör-sora, vagy a vevő-tulajdonos tükör-szállítója. */
export async function queryMaintenanceStart(
  assetId: string,
  now: Date,
): Promise<AssetMaintenanceStart | null> {
  const asset = await prisma.asset.findUnique({
    where: { id: assetId },
    select: assetSelect,
  });
  if (!asset) return null;
  const row = toDueRow(asset);
  const mirror = row.customerId
    ? await prisma.supplier.findFirst({
        where: {
          customerId: row.customerId,
          isService: true,
          isActive: true,
          deletedAt: null,
          worksheetPartnerCode: { not: null },
        },
        select: { name: true, worksheetPartnerCode: true, customerId: true },
      })
    : null;
  return buildMaintenanceStart({
    row,
    now,
    partner:
      mirror?.customerId && mirror.worksheetPartnerCode
        ? {
            customerId: mirror.customerId,
            name: mirror.name,
            partnerCode: mirror.worksheetPartnerCode,
          }
        : null,
  });
}

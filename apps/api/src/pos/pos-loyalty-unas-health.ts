import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** A PENDING sor kora (a létrehozása óta): a próbák tízpercenként jönnek, egy órán túl a sor beragadt. */
export const PENDING_AGE_BUCKETS = [
  ["under15m", 15 * 60_000],
  ["under1h", 60 * 60_000],
  ["under24h", 24 * 60 * 60_000],
] as const;
export type PendingAgeBuckets = Record<
  (typeof PENDING_AGE_BUCKETS)[number][0] | "over24h",
  number
>;

/** Egy emberi döntésre váró sor: csak az eladás azonosítója és száma, az ok és az ideje; vevő-adat és UNAS-azonosító nincs benne. */
export interface UnasPointsDivergedRow {
  salesOrderId: string;
  orderNumber: string;
  reason: string | null;
  updatedAt: string;
}

export interface UnasPointsLedgerSummary {
  byState: Record<string, number>;
  pendingByAge: PendingAgeBuckets;
  skippedByReason: Record<string, number>;
  /** A legutóbbi átment írás (DONE) ideje; `null`, ha még nem volt. */
  lastDoneAt: string | null;
  doneLast24h: number;
  /** A legújabb ELTÉRÉS sorok (legfeljebb 50), a legújabb elöl. */
  diverged: UnasPointsDivergedRow[];
}

/** `GET /health/pos-loyalty-unas`: a bolti pont UNAS-írásának összesítése (kártya e184b859). */
export interface UnasPointsHealth {
  generatedAt: string;
  /** A kapcsolók állása; a jóváhagyás szövege nem, csak az, hogy meg van-e adva. */
  switches: {
    enabled: boolean;
    write: boolean;
    approvalSet: boolean;
    percent: number;
  };
  accruals: UnasPointsLedgerSummary;
  reversals: UnasPointsLedgerSummary;
}

/** Az összesítés nyers adatai egy táblából (jóváírás vagy visszavonás), ahogy a lekérdezések adják. */
export interface LedgerFacts {
  states: { state: string; count: number }[];
  skipped: { reason: string | null; count: number }[];
  pendingCreatedAt: Date[];
  lastDoneAt: Date | null;
  doneLast24h: number;
  diverged: {
    salesOrderId: string;
    orderNumber: string;
    reason: string | null;
    updatedAt: Date;
  }[];
}

/** A tiszta számolás (adatbázis nélkül mérhető): a PENDING sorok kora vödrökbe, a többi átírva. */
export function summarizeLedger(
  facts: LedgerFacts,
  now: Date,
): UnasPointsLedgerSummary {
  const pendingByAge: PendingAgeBuckets = {
    under15m: 0,
    under1h: 0,
    under24h: 0,
    over24h: 0,
  };
  for (const createdAt of facts.pendingCreatedAt) {
    const age = now.getTime() - createdAt.getTime();
    const bucket = PENDING_AGE_BUCKETS.find(([, limit]) => age < limit);
    pendingByAge[bucket ? bucket[0] : "over24h"] += 1;
  }
  return {
    byState: Object.fromEntries(
      facts.states.map((row) => [row.state, row.count]),
    ),
    pendingByAge,
    skippedByReason: Object.fromEntries(
      facts.skipped.map((row) => [row.reason ?? "UNKNOWN", row.count]),
    ),
    lastDoneAt: facts.lastDoneAt?.toISOString() ?? null,
    doneLast24h: facts.doneLast24h,
    diverged: facts.diverged.map((row) => ({
      salesOrderId: row.salesOrderId,
      orderNumber: row.orderNumber,
      reason: row.reason,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

const DIVERGED_LIMIT = 50;
const DAY_MS = 24 * 60 * 60_000;

/** A két tábla lekérdezései: darabszámok, a PENDING sorok létrehozási ideje, az utolsó írás, és a legújabb ELTÉRÉS-ek. */
@Injectable()
export class PosLoyaltyUnasHealthRepository {
  async accruals(now: Date): Promise<LedgerFacts> {
    const [states, skipped, pending, last, doneLast24h, diverged] =
      await Promise.all([
        prisma.posLoyaltyUnasAccrual.groupBy({
          by: ["state"],
          _count: { _all: true },
        }),
        prisma.posLoyaltyUnasAccrual.groupBy({
          by: ["reason"],
          where: { state: "SKIPPED" },
          _count: { _all: true },
        }),
        prisma.posLoyaltyUnasAccrual.findMany({
          where: { state: "PENDING" },
          select: { createdAt: true },
        }),
        prisma.posLoyaltyUnasAccrual.aggregate({ _max: { doneAt: true } }),
        prisma.posLoyaltyUnasAccrual.count({
          where: {
            state: "DONE",
            doneAt: { gte: new Date(now.getTime() - DAY_MS) },
          },
        }),
        prisma.posLoyaltyUnasAccrual.findMany({
          where: { state: "DIVERGED" },
          orderBy: { updatedAt: "desc" },
          take: DIVERGED_LIMIT,
          select: {
            salesOrderId: true,
            reason: true,
            updatedAt: true,
            salesOrder: { select: { orderNumber: true } },
          },
        }),
      ]);
    return {
      states: states.map((row) => ({
        state: row.state,
        count: row._count._all,
      })),
      skipped: skipped.map((row) => ({
        reason: row.reason,
        count: row._count._all,
      })),
      pendingCreatedAt: pending.map((row) => row.createdAt),
      lastDoneAt: last._max.doneAt,
      doneLast24h,
      diverged: diverged.map((row) => ({
        salesOrderId: row.salesOrderId,
        orderNumber: row.salesOrder.orderNumber,
        reason: row.reason,
        updatedAt: row.updatedAt,
      })),
    };
  }

  /** A pont-visszavonás UNAS-úton (a webshop-út nem ír a UNAS-ba, az nem tartozik ide). */
  async reversals(now: Date): Promise<LedgerFacts> {
    const unas = { mode: "UNAS" as const };
    const [states, skipped, pending, last, doneLast24h, diverged] =
      await Promise.all([
        prisma.posLoyaltyReversal.groupBy({
          by: ["state"],
          where: unas,
          _count: { _all: true },
        }),
        prisma.posLoyaltyReversal.groupBy({
          by: ["reason"],
          where: { ...unas, state: "SKIPPED" },
          _count: { _all: true },
        }),
        prisma.posLoyaltyReversal.findMany({
          where: { ...unas, state: "PENDING" },
          select: { createdAt: true },
        }),
        prisma.posLoyaltyReversal.aggregate({
          where: unas,
          _max: { doneAt: true },
        }),
        prisma.posLoyaltyReversal.count({
          where: {
            ...unas,
            state: "DONE",
            doneAt: { gte: new Date(now.getTime() - DAY_MS) },
          },
        }),
        prisma.posLoyaltyReversal.findMany({
          where: { ...unas, state: "DIVERGED" },
          orderBy: { updatedAt: "desc" },
          take: DIVERGED_LIMIT,
          select: {
            salesOrderId: true,
            reason: true,
            updatedAt: true,
            salesOrder: { select: { orderNumber: true } },
          },
        }),
      ]);
    return {
      states: states.map((row) => ({
        state: row.state,
        count: row._count._all,
      })),
      skipped: skipped.map((row) => ({
        reason: row.reason,
        count: row._count._all,
      })),
      pendingCreatedAt: pending.map((row) => row.createdAt),
      lastDoneAt: last._max.doneAt,
      doneLast24h,
      diverged: diverged.map((row) => ({
        salesOrderId: row.salesOrderId,
        orderNumber: row.salesOrder.orderNumber,
        reason: row.reason,
        updatedAt: row.updatedAt,
      })),
    };
  }
}

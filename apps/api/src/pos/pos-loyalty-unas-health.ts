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

/** Egy emberi döntésre váró UNAS-beváltás (e295215d): eladása nincs, ezért a sor azonosítója; vevő-adat és UNAS-azonosító nincs benne. */
export interface UnasRedemptionDivergedRow {
  redemptionId: string;
  reason: string | null;
  points: number;
  updatedAt: string;
}

/** A bolti beváltás a UNAS-egyenlegből (e295215d, a `PosLoyaltyRedemption` UNAS-sorai). */
export interface UnasRedemptionSummary {
  byState: Record<string, number>;
  /**
   * A nyitott sorok kora az utolsó érintésük óta: a visszaírásra váró (UNDO_PENDING) és az eladás nélküli levonás (DEBITED). Az
   * ütemező 15 perc után nyúl hozzájuk, tehát egy órán túl a sor beragadt.
   */
  openByAge: PendingAgeBuckets;
  /** A legújabb ELTÉRÉS sorok (legfeljebb 50), a legújabb elöl. */
  diverged: UnasRedemptionDivergedRow[];
}

/** A beváltás összesítésének nyers adatai, ahogy a lekérdezések adják. */
export interface RedemptionFacts {
  states: { state: string; count: number }[];
  openUpdatedAt: Date[];
  diverged: {
    id: string;
    reason: string | null;
    points: number;
    updatedAt: Date;
  }[];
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
    /** a bolti beváltás a UNAS-egyenlegből (`POS_LOYALTY_UNAS_REDEEM`, az írással és a jóváhagyással együtt) */
    redeem: boolean;
  };
  accruals: UnasPointsLedgerSummary;
  reversals: UnasPointsLedgerSummary;
  redemptions: UnasRedemptionSummary;
  /** A bolti visszavétellel visszajáró pont (3b24c63d): a webshop főkönyvébe megy, nem a UNAS-ba; ugyanaz az őr olvassa. */
  returnCredits: ReturnCreditSummary;
}

export interface ReturnCreditSummary {
  byState: Record<string, number>;
  /** A várakozó sorok kora a visszavétel óta: egy órán túl a sor beragadt. */
  pendingByAge: PendingAgeBuckets;
  /** Emberi döntésre vár (legfeljebb 50), a legújabb elöl; az `updatedAt` az utolsó próba ideje. */
  diverged: UnasPointsDivergedRow[];
}

export interface ReturnCreditFacts {
  states: { state: string; count: number }[];
  pendingSince: Date[];
  diverged: LedgerFacts["diverged"];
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

/** A vödrökbe sorolás: az idő a megadott pillanat óta (létrehozás vagy utolsó érintés). */
function ageBuckets(times: readonly Date[], now: Date): PendingAgeBuckets {
  const buckets: PendingAgeBuckets = {
    under15m: 0,
    under1h: 0,
    under24h: 0,
    over24h: 0,
  };
  for (const at of times) {
    const age = now.getTime() - at.getTime();
    const bucket = PENDING_AGE_BUCKETS.find(([, limit]) => age < limit);
    buckets[bucket ? bucket[0] : "over24h"] += 1;
  }
  return buckets;
}

/** A beváltás összesítése (adatbázis nélkül mérhető). */
export function summarizeRedemptions(
  facts: RedemptionFacts,
  now: Date,
): UnasRedemptionSummary {
  return {
    byState: Object.fromEntries(
      facts.states.map((row) => [row.state, row.count]),
    ),
    openByAge: ageBuckets(facts.openUpdatedAt, now),
    diverged: facts.diverged.map((row) => ({
      redemptionId: row.id,
      reason: row.reason,
      points: row.points,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

/** A visszajáró pontok összesítése (adatbázis nélkül mérhető). */
export function summarizeReturnCredits(
  facts: ReturnCreditFacts,
  now: Date,
): ReturnCreditSummary {
  return {
    byState: Object.fromEntries(
      facts.states.map((row) => [row.state, row.count]),
    ),
    pendingByAge: ageBuckets(facts.pendingSince, now),
    diverged: facts.diverged.map((row) => ({
      ...row,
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

  /** A bolti beváltás UNAS-sorai (a webshop-főkönyvé, a MEDUSA ledger, nem ír a UNAS-ba, az nem tartozik ide). */
  async redemptions(): Promise<RedemptionFacts> {
    const unas = { ledger: "UNAS" as const };
    const [states, open, diverged] = await Promise.all([
      prisma.posLoyaltyRedemption.groupBy({
        by: ["state"],
        where: unas,
        _count: { _all: true },
      }),
      prisma.posLoyaltyRedemption.findMany({
        where: {
          ...unas,
          OR: [
            { state: "UNDO_PENDING" },
            { state: "DEBITED", salesOrderId: null },
          ],
        },
        select: { updatedAt: true },
      }),
      prisma.posLoyaltyRedemption.findMany({
        where: { ...unas, state: "DIVERGED" },
        orderBy: { updatedAt: "desc" },
        take: DIVERGED_LIMIT,
        select: { id: true, reason: true, points: true, updatedAt: true },
      }),
    ]);
    return {
      states: states.map((row) => ({
        state: row.state,
        count: row._count._all,
      })),
      openUpdatedAt: open.map((row) => row.updatedAt),
      diverged,
    };
  }

  /** A bolti visszavétellel visszajáró pontok. */
  async returnCredits(): Promise<ReturnCreditFacts> {
    const [states, pending, diverged] = await Promise.all([
      prisma.posReturn.groupBy({
        by: ["loyaltyState"],
        where: { loyaltyState: { not: null } },
        _count: { _all: true },
      }),
      prisma.posReturn.findMany({
        where: { loyaltyState: "PENDING" },
        select: { occurredAt: true },
      }),
      prisma.posReturn.findMany({
        where: { loyaltyState: "DIVERGED" },
        orderBy: { occurredAt: "desc" },
        take: DIVERGED_LIMIT,
        select: {
          salesOrderId: true,
          loyaltyReason: true,
          loyaltyTriedAt: true,
          occurredAt: true,
          salesOrder: { select: { orderNumber: true } },
        },
      }),
    ]);
    return {
      states: states.flatMap((row) =>
        row.loyaltyState
          ? [{ state: row.loyaltyState, count: row._count._all }]
          : [],
      ),
      pendingSince: pending.map((row) => row.occurredAt),
      diverged: diverged.map((row) => ({
        salesOrderId: row.salesOrderId,
        orderNumber: row.salesOrder.orderNumber,
        reason: row.loyaltyReason,
        updatedAt: row.loyaltyTriedAt ?? row.occurredAt,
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

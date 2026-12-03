import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/**
 * A WALLET-FRISSÍTÉSEK KIMENETE (task t-20261203-wallet-egeszseg, kártya ec749b25). A Google osztály-frissítés és az Apple push-kör kimenete
 * eddig csak a naplóban állt, szövegként; a flotta valódi kártya nélkül nem látta, él-e a lánc. Ez a kimenetet tárolja (név, darabszám, rövid
 * kód; vevőadat és a Google vagy az APNs szövege SOHA), a `GET /health/wallet` olvassa.
 *
 * MIÉRT TÁBLA ÉS NEM MEMÓRIA: egy telepítés (újraindítás) a memóriát nullázza, ezek a frissítések pedig ritkák (egy szövegmentés, egy indulás),
 * tehát egy memóriaszámláló a leggyakoribb pillanatban, egy telepítés után, "nem volt semmi"-t mutatna. Egy sor egy frissítés: a tábla kicsi.
 */
export type WalletRunKind = "GOOGLE_CLASS" | "APPLE_PUSH";

export interface WalletRunInput {
  kind: WalletRunKind;
  /** GOOGLE_CLASS: updated, not_found, rejected, failed. APPLE_PUSH: ok, partial, failed. */
  outcome: string;
  /** A Google HTTP-állapota (`HTTP_403`) vagy a hiba rövid kódja; a push körnél a hibák kódjai vesszővel. Legfeljebb 200 karakter. */
  code?: string | null;
  devices?: number;
  sent?: number;
  removed?: number;
  failed?: number;
}

export interface WalletRunFacts {
  registrations: { total: number; devices: number; createdLast24h: number };
  /** A legutóbbi futás fajtánként, vagy null. */
  last: Record<
    WalletRunKind,
    { at: Date; outcome: string; code: string | null } | null
  >;
  /** A legutóbbi SIKERES futás ideje fajtánként (GOOGLE_CLASS: updated, APPLE_PUSH: ok), vagy null. */
  lastSuccessAt: Record<WalletRunKind, Date | null>;
  /** Az elmúlt 24 óra futásai fajtánként és kimenetenként, a darabszámok összegével. */
  last24h: {
    kind: string;
    outcome: string;
    runs: number;
    devices: number;
    sent: number;
    removed: number;
    failed: number;
  }[];
  /** Az elmúlt 24 óra push-köreinek hibakódjai (a vesszővel tárolt `code` mezők). */
  pushCodes24h: string[];
}

const DAY_MS = 24 * 60 * 60_000;
const SUCCESS: Record<WalletRunKind, string> = {
  GOOGLE_CLASS: "updated",
  APPLE_PUSH: "ok",
};

@Injectable()
export class WalletRunsRepository {
  /** Egy futás kimenete. A hívó nem várhat rá úgy, hogy egy hiba elvigye a frissítést: a hívó elnyeli a hibát. */
  async record(input: WalletRunInput): Promise<void> {
    await prisma.walletRun.create({
      data: {
        kind: input.kind,
        outcome: input.outcome,
        code: input.code ? input.code.slice(0, 200) : null,
        devices: input.devices ?? null,
        sent: input.sent ?? null,
        removed: input.removed ?? null,
        failed: input.failed ?? null,
      },
    });
  }

  async facts(now: Date): Promise<WalletRunFacts> {
    const since = new Date(now.getTime() - DAY_MS);
    const kinds: WalletRunKind[] = ["GOOGLE_CLASS", "APPLE_PUSH"];
    const [
      total,
      createdLast24h,
      deviceRows,
      lastRows,
      okRows,
      grouped,
      codes,
    ] = await Promise.all([
      prisma.appleWalletRegistration.count(),
      prisma.appleWalletRegistration.count({
        where: { createdAt: { gte: since } },
      }),
      prisma.$queryRaw<
        { n: bigint }[]
      >`SELECT COUNT(DISTINCT "deviceLibraryIdentifier") AS n FROM "AppleWalletRegistration"`,
      Promise.all(
        kinds.map((kind) =>
          prisma.walletRun.findFirst({
            where: { kind },
            orderBy: { at: "desc" },
            select: { at: true, outcome: true, code: true },
          }),
        ),
      ),
      Promise.all(
        kinds.map((kind) =>
          prisma.walletRun.findFirst({
            where: { kind, outcome: SUCCESS[kind] },
            orderBy: { at: "desc" },
            select: { at: true },
          }),
        ),
      ),
      prisma.walletRun.groupBy({
        by: ["kind", "outcome"],
        where: { at: { gte: since } },
        _count: { _all: true },
        _sum: { devices: true, sent: true, removed: true, failed: true },
      }),
      prisma.walletRun.findMany({
        where: { kind: "APPLE_PUSH", at: { gte: since }, code: { not: null } },
        select: { code: true },
      }),
    ]);
    return {
      registrations: {
        total,
        devices: Number(deviceRows[0]?.n ?? 0),
        createdLast24h,
      },
      last: {
        GOOGLE_CLASS: lastRows[0] ?? null,
        APPLE_PUSH: lastRows[1] ?? null,
      },
      lastSuccessAt: {
        GOOGLE_CLASS: okRows[0]?.at ?? null,
        APPLE_PUSH: okRows[1]?.at ?? null,
      },
      last24h: grouped.map((row) => ({
        kind: row.kind,
        outcome: row.outcome,
        runs: row._count._all,
        devices: row._sum.devices ?? 0,
        sent: row._sum.sent ?? 0,
        removed: row._sum.removed ?? 0,
        failed: row._sum.failed ?? 0,
      })),
      pushCodes24h: codes.flatMap((row) => (row.code ? [row.code] : [])),
    };
  }
}

/** A push-kör kimenetének neve a darabszámokból: minden elment (ok), egy része (partial), semmi (failed). */
export function pushOutcomeOf(counts: {
  sent: number;
  failed: number;
}): "ok" | "partial" | "failed" {
  if (counts.failed === 0) return "ok";
  return counts.sent > 0 ? "partial" : "failed";
}

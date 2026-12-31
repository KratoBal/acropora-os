import type { UnasApiCustomer } from "@acropora/types";

import { mergedFrom } from "./unas-customer-fill.js";
import { unasImportState } from "../../imports/unas/unas-import-switch.js";

/**
 * A PONT-ONLY SZINKRON TERVE (kártya 5cb844bf; acrobot 65526, Balázs 2026-12-03 07:59 UTC): a UNAS-vevők teljes listájából
 * melyik OS-vevőre mi kerül. CSAK a pontegyenleg és az olvasás ideje, és CSAK a már kötött vevőre: új vevő nem jön létre, név,
 * cím, adószám nem változik, a partnerhez olvasztott sor (`mergedFrom`) kimarad, és egyenleg nélküli válasz semmit nem ír.
 */
export interface UnasPointsReference {
  externalId: string;
  entityId: string;
  metadata: unknown;
}

export interface UnasCustomerPointsCounts {
  /** A UNAS-ból olvasott vevők. */
  customersSeen: number;
  /** Ennyi OS-vevőn írtuk a pontegyenleget. */
  written: number;
  /** A UNAS nem adott (olvasható) egyenleget: a mentett érték marad. */
  unknownBalance: number;
  /** Nincs hozzá kötött OS-vevő: nem hozunk létre (az a teljes szinkron dolga). */
  noOsRow: number;
  /** A partnerhez olvasztott sor: a partnertörzsé, nem írjuk. */
  merged: number;
}

/**
 * A referencia-lekérdezés szeletének mérete. A Prisma az `in`-lista minden elemét külön paraméterként küldi, és 32767 fölött a
 * lekérdezés elhasal (#2019); a teljes UNAS-vevőlista ennél nagyobbra is nőhet (barracuda, #3176).
 */
export const UNAS_POINTS_REFERENCE_CHUNK = 1000;

/** A UNAS-azonosítók szeletei a referencia-lekérdezéshez: ismétlés nélkül, legfeljebb `size` elemmel. */
export function unasPointsReferenceChunks(
  customers: readonly Pick<UnasApiCustomer, "externalId">[],
  size = UNAS_POINTS_REFERENCE_CHUNK,
): string[][] {
  const ids = [...new Set(customers.map((customer) => customer.externalId))];
  const chunks: string[][] = [];
  for (let start = 0; start < ids.length; start += size)
    chunks.push(ids.slice(start, start + size));
  return chunks;
}

export function unasPointsPlan(
  customers: readonly Pick<UnasApiCustomer, "externalId" | "pointsBalance">[],
  references: readonly UnasPointsReference[],
): {
  writes: { entityId: string; balance: number }[];
  counts: UnasCustomerPointsCounts;
} {
  const byExternalId = new Map(
    references.map((reference) => [reference.externalId, reference]),
  );
  const writes: { entityId: string; balance: number }[] = [];
  const counts: UnasCustomerPointsCounts = {
    customersSeen: customers.length,
    written: 0,
    unknownBalance: 0,
    noOsRow: 0,
    merged: 0,
  };
  for (const customer of customers) {
    const reference = byExternalId.get(customer.externalId);
    if (!reference) {
      counts.noOsRow += 1;
      continue;
    }
    if (mergedFrom(reference.metadata)) {
      counts.merged += 1;
      continue;
    }
    if (typeof customer.pointsBalance !== "number") {
      counts.unknownBalance += 1;
      continue;
    }
    writes.push({
      entityId: reference.entityId,
      balance: customer.pointsBalance,
    });
    counts.written += 1;
  }
  return { writes, counts };
}

/**
 * A PONT-ONLY SZINKRON KAPCSOLÓJA, KÜLÖN A TELJES VEVŐ-SZINKRONTÓL (`UNAS_CUSTOMER_SYNC_ENABLED` kikapcsolva maradhat):
 *   UNAS_CUSTOMER_POINTS_SYNC=on                     a pontegyenleg óránként mindenkire (alapból KI)
 *   UNAS_CUSTOMER_POINTS_SYNC_INTERVAL_MINUTES       1-1440, alapból 60
 *   UNAS_CUSTOMER_POINTS_SYNC_STARTUP_DELAY_SECONDS  0-3600, alapból 90 (a teljes szinkron 30 mp-e után)
 * Rossz szám: az indulás megáll a kód nevével, mint a teljes szinkronnál.
 */
export interface UnasCustomerPointsSyncConfig {
  enabled: boolean;
  intervalMs: number;
  startupDelayMs: number;
}

function bounded(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
  errorCode: string,
): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum)
    throw new Error(errorCode);
  return parsed;
}

export function unasCustomerPointsSyncConfig(
  environment: NodeJS.ProcessEnv = process.env,
): UnasCustomerPointsSyncConfig {
  // UNAS_IMPORT=off stops it whatever its own flag says (T7)
  if (
    environment.UNAS_CUSTOMER_POINTS_SYNC?.trim() !== "on" ||
    unasImportState(environment) === "off"
  )
    return { enabled: false, intervalMs: 0, startupDelayMs: 0 };
  return {
    enabled: true,
    intervalMs:
      bounded(
        environment.UNAS_CUSTOMER_POINTS_SYNC_INTERVAL_MINUTES,
        60,
        1,
        1440,
        "INVALID_UNAS_CUSTOMER_POINTS_SYNC_INTERVAL_MINUTES",
      ) * 60_000,
    startupDelayMs:
      bounded(
        environment.UNAS_CUSTOMER_POINTS_SYNC_STARTUP_DELAY_SECONDS,
        90,
        0,
        3600,
        "INVALID_UNAS_CUSTOMER_POINTS_SYNC_STARTUP_DELAY_SECONDS",
      ) * 1000,
  };
}

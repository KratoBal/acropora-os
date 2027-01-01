import { Prisma } from "@acropora/database";
import type { PosRedemptionRules } from "@acropora/types";

import { samePoints } from "../imports/unas/unas-points-amount.js";
import { loyaltyCardOn } from "../loyalty-card/loyalty-card.switch.js";
import { posAccrualPoints } from "./pos-loyalty.rules.js";
import { unasWriteBlock } from "../imports/unas/unas-write-switch.js";

/**
 * A BOLTI PONT A UNAS-EGYENLEGEN: A KAPCSOLÓK (c6607f50, acrobot 65209, 65216).
 *
 *   POS_LOYALTY_UNAS=on          a bolti pont a UNAS-egyenlegre megy (alapból KI); a törzskártya (`LOYALTY_CARD`) alatt áll
 *   POS_LOYALTY_UNAS_WRITE=on    a UNAS-ba ÍR (alapból KI). A teszt OS kulcsa az ÉLŐ boltra mutat (acrobot 65216), ezért a teszten
 *                                is KI: ott a kassza olvas (egyenleg) és a sor próbafuttatás (`DRY_RUN`), írás nélkül
 *   POS_LOYALTY_UNAS_APPROVAL    mire hivatkozva ír (a döntés), mint a `unas.sh` post_write `--approval`-ja; üresen nem ír
 *   POS_LOYALTY_UNAS_PERCENT     egész százalék, alapból 3 (a UNAS mai beállítása: docs/husegpont-mai-szabalyok-unas.md)
 *   POS_LOYALTY_UNAS_REDEEM=on   a kasszán a UNAS-egyenlegből lehet pontot beváltani (alapból KI; e295215d). Csak az írással és a
 *                                jóváhagyással együtt: beváltás levonás nélkül nincs, próbafuttatása sincs. Élesben Balázs szavára
 *                                (a beváltott pont számlasora könyvelői kapu, emlék 2945)
 *   POS_LOYALTY_UNAS_REDEEM_MIN_ORDER_HUF, _MIN_POINTS, _MAX_PERCENT   a beváltás szabálya, alapból a UNAS webshop mai beállítása
 *                                (30 000 Ft, 100 pont, 100 %; exchange/husegpont-2026-11-24/unas-pontgyujtes.png); a boltra MÉG NEM
 *                                jóváhagyott alapértékek, a bekapcsoláskor Balázs dönt róluk (acrobot 66058)
 */
export interface PosLoyaltyUnasConfig {
  enabled: boolean;
  /** Az írás kapcsolója be van-e (a jóváhagyástól függetlenül): a próbafuttatás oka ebből mondja meg, mi hiányzik. */
  writeRequested: boolean;
  /** Írhat-e: a kapcsoló be, ÉS van megnevezett jóváhagyás. */
  write: boolean;
  approval: string | null;
  percent: number;
  /** A bolti beváltás kapcsolója be van-e (az írástól függetlenül): az elutasítás oka ebből mondja meg, mi hiányzik. */
  redeemRequested: boolean;
  /** Beválthat-e: a kapcsoló be, ÉS a UNAS-ba írhat (a beváltás maga is írás). */
  redeem: boolean;
  /** A beváltás szabálya (1 pont = 1 Ft, a UNAS-ban a pont forint). */
  redemption: PosRedemptionRules;
}

/** A UNAS webshop mai beváltási beállítása (2026-11-24), a boltra még nem jóváhagyott alapérték. */
export const POS_LOYALTY_UNAS_REDEEM_DEFAULTS = {
  minOrderHuf: 30_000,
  minPoints: 100,
  maxPercent: 100,
} as const;

/** Egy nemnegatív egész a környezetből, `max` fölött vagy rossz alakban az alapérték. */
const envInt = (
  raw: string | undefined,
  fallback: number,
  max: number,
): number => {
  const parsed = raw?.trim() ? Number(raw.trim()) : NaN;
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= max
    ? parsed
    : fallback;
};

export const POS_LOYALTY_UNAS_DEFAULT_PERCENT = 3;

export function posLoyaltyUnasConfig(
  env: NodeJS.ProcessEnv,
): PosLoyaltyUnasConfig {
  const approval = env.POS_LOYALTY_UNAS_APPROVAL?.trim() || null;
  const rawPercent = env.POS_LOYALTY_UNAS_PERCENT?.trim();
  const parsed = rawPercent ? Number(rawPercent) : NaN;
  const percent =
    Number.isInteger(parsed) && parsed >= 1 && parsed <= 100
      ? parsed
      : POS_LOYALTY_UNAS_DEFAULT_PERCENT;
  const enabled = loyaltyCardOn(env) && env.POS_LOYALTY_UNAS?.trim() === "on";
  // a server that may not write UNAS at all overrides the loyalty switch (card 8dddea07)
  const writeRequested =
    enabled &&
    env.POS_LOYALTY_UNAS_WRITE?.trim() === "on" &&
    !unasWriteBlock(env);
  const write = writeRequested && approval !== null;
  const redeemRequested =
    enabled && env.POS_LOYALTY_UNAS_REDEEM?.trim() === "on";
  return {
    enabled,
    writeRequested,
    write,
    approval,
    percent,
    redeemRequested,
    redeem: redeemRequested && write,
    redemption: {
      pointValueHuf: 1,
      minOrderHuf: envInt(
        env.POS_LOYALTY_UNAS_REDEEM_MIN_ORDER_HUF,
        POS_LOYALTY_UNAS_REDEEM_DEFAULTS.minOrderHuf,
        100_000_000,
      ),
      minPoints: Math.max(
        1,
        envInt(
          env.POS_LOYALTY_UNAS_REDEEM_MIN_POINTS,
          POS_LOYALTY_UNAS_REDEEM_DEFAULTS.minPoints,
          100_000_000,
        ),
      ),
      maxPercent: envInt(
        env.POS_LOYALTY_UNAS_REDEEM_MAX_PERCENT,
        POS_LOYALTY_UNAS_REDEEM_DEFAULTS.maxPercent,
        100,
      ),
    },
  };
}

/** Egy tétel a pont alapjához: a bruttója (a sor kedvezményével), és hogy a terméke most akciós-e. */
export interface UnasBasisLine {
  gross: Prisma.Decimal.Value;
  onSale: boolean;
}

/**
 * A PONT ALAPJA A UNAS MAI SZABÁLYA SZERINT: akciós termék után NEM jár pont (docs/husegpont-mai-szabalyok-unas.md, "Pont akciós
 * termék után: nem jár"). A webshop egyenlegén ugyanez, hacsak a webshop beállítása be nem engedi őket (`PosLoyaltyService`).
 */
export function unasAccrualBasis(
  lines: readonly UnasBasisLine[],
): Prisma.Decimal {
  return lines
    .filter((line) => !line.onSale)
    .reduce(
      (sum, line) => sum.plus(new Prisma.Decimal(line.gross)),
      new Prisma.Decimal(0),
    );
}

/**
 * THE BASE OF A RECEIPT'S POINTS with its sale items left out. A line's gross carries only its own discount; the receipt's discount
 * (barracuda, #3164) and the part paid with points (e295215d) lower every line alike, so the base takes both factors: money only.
 */
export const receiptAccrualBasis = (
  sale: {
    lines: readonly {
      variantId: string | null;
      lineGross: Prisma.Decimal.Value;
    }[];
    /** The whole receipt's discount (`PosSaleDetail.discountPercent`). */
    orderDiscountPercent?: Prisma.Decimal.Value | null;
    /** The share paid in money (0..1); absent: all of it. */
    paidShare?: Prisma.Decimal.Value;
  },
  onSale: ReadonlySet<string>,
): Prisma.Decimal =>
  unasAccrualBasis(
    sale.lines.map((line) => ({
      gross: line.lineGross,
      onSale: line.variantId !== null && onSale.has(line.variantId),
    })),
  )
    .times(
      new Prisma.Decimal(1).minus(
        new Prisma.Decimal(sale.orderDiscountPercent ?? 0).dividedBy(100),
      ),
    )
    .times(new Prisma.Decimal(sale.paidShare ?? 1));

/** The receipt's lines that earn nothing: their product was on sale. Stored with the accrual, for the day the points go back. */
export const leftOutLineIds = (
  lines: readonly { id: string; variantId: string | null }[],
  onSale: ReadonlySet<string>,
): string[] =>
  lines
    .filter((line) => line.variantId !== null && onSale.has(line.variantId))
    .map((line) => line.id);

/** Egész pont: 1 pont = 1 Ft, lefelé kerekítve, ugyanazzal a számolással, mint a Medusa-út. */
export const unasAccrualPoints = (
  basis: Prisma.Decimal.Value,
  percent: number,
): number => posAccrualPoints(basis, percent, 1);

/**
 * AZ ÚJRAPRÓBÁLÁS DÖNTÉSE, mert a UNAS abszolút értéket ír: az eladás sora tudja, mit olvastunk (`before`) és mit írnánk (`after`).
 *   most == after   az írás már átment (egy elveszett válasz mögött): KÉSZ, írás nélkül
 *   most == before  még nem ment át: ÍRHATÓ ugyanaz az `after`
 *   más             valami más is mozgatta az egyenleget: ELTÉRÉS, nem írunk rá (acrobot 65209)
 */
export function unasRetryDecision(
  current: number,
  before: number,
  after: number,
): "done" | "write" | "diverged" {
  // századra (a tört egyenleg miatt, acrobot 65561): a visszaolvasott "929.7" és a kiszámolt 902.7 + 27 ugyanaz
  if (samePoints(current, after)) return "done";
  if (samePoints(current, before)) return "write";
  return "diverged";
}

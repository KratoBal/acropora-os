import { Prisma } from "@acropora/database";

import { samePoints } from "../imports/unas/unas-points-amount.js";
import { loyaltyCardOn } from "../loyalty-card/loyalty-card.switch.js";
import { posAccrualPoints } from "./pos-loyalty.rules.js";

/**
 * A BOLTI PONT A UNAS-EGYENLEGEN: A KAPCSOLÓK (c6607f50, acrobot 65209, 65216).
 *
 *   POS_LOYALTY_UNAS=on          a bolti pont a UNAS-egyenlegre megy (alapból KI); a törzskártya (`LOYALTY_CARD`) alatt áll
 *   POS_LOYALTY_UNAS_WRITE=on    a UNAS-ba ÍR (alapból KI). A teszt OS kulcsa az ÉLŐ boltra mutat (acrobot 65216), ezért a teszten
 *                                is KI: ott a kassza olvas (egyenleg) és a sor próbafuttatás (`DRY_RUN`), írás nélkül
 *   POS_LOYALTY_UNAS_APPROVAL    mire hivatkozva ír (a döntés), mint a `unas.sh` post_write `--approval`-ja; üresen nem ír
 *   POS_LOYALTY_UNAS_PERCENT     egész százalék, alapból 3 (a UNAS mai beállítása: docs/husegpont-mai-szabalyok-unas.md)
 */
export interface PosLoyaltyUnasConfig {
  enabled: boolean;
  /** Az írás kapcsolója be van-e (a jóváhagyástól függetlenül): a próbafuttatás oka ebből mondja meg, mi hiányzik. */
  writeRequested: boolean;
  /** Írhat-e: a kapcsoló be, ÉS van megnevezett jóváhagyás. */
  write: boolean;
  approval: string | null;
  percent: number;
}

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
  const writeRequested = enabled && env.POS_LOYALTY_UNAS_WRITE?.trim() === "on";
  return {
    enabled,
    writeRequested,
    write: writeRequested && approval !== null,
    approval,
    percent,
  };
}

/** Egy tétel a pont alapjához: a bruttója (a sor kedvezményével), és hogy a terméke most akciós-e. */
export interface UnasBasisLine {
  gross: Prisma.Decimal.Value;
  onSale: boolean;
}

/**
 * A PONT ALAPJA A UNAS MAI SZABÁLYA SZERINT: akciós termék után NEM jár pont (docs/husegpont-mai-szabalyok-unas.md, "Pont akciós
 * termék után: nem jár"). Ez eltér a mai Medusa-úttól, ahol az alap a teljes fizetendő; a doksi nyer (acrobot 65216).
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

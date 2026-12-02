import { Prisma } from "@acropora/database";

/**
 * A BOLTI ELADÁS PONTJA: UGYANAZ A SZABÁLY, MINT A WEBSHOPÉ (commerce `accrualPoints`, e295215d): a fizetendő bruttó, a webshop
 * pontgyűjtési százalékával, a ponttérték (Ft/pont) szerint, LEFELÉ kerekítve egész pontra (egy pont egy része nem pont). Pénz a
 * kasszán csak a fizetett összeg; a pontra fizetett rész (4. szelet) nem gyűjt, azt a hívó már levonva adja át.
 */
export function posAccrualPoints(
  basisGross: Prisma.Decimal.Value,
  percent: number,
  pointValueHuf: number,
): number {
  if (!Number.isFinite(percent) || percent <= 0) return 0;
  const basis = new Prisma.Decimal(basisGross);
  if (!basis.isFinite() || basis.lte(0)) return 0;
  return basis
    .times(percent)
    .dividedBy(100)
    .dividedBy(Math.max(1, pointValueHuf))
    .floor()
    .toNumber();
}

/** A jóváírás főkönyvi hivatkozása: egyedi eladásonként, tehát az újraküldés ugyanazt a sort adja (idempotens). */
export const posAccrualReference = (saleId: string): string => `pos:${saleId}`;

/** A főkönyvi sor szövege a webshopban (a vevő is látja az egyenleg-lapján). */
export const posAccrualReason = (orderNumber: string): string =>
  `Bolti vásárlás ${orderNumber}`;

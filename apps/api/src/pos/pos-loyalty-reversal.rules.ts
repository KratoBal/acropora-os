import { Prisma } from "@acropora/database";

/** Egy eladott tétel, ahogy a visszavonás látja: a darab, és a súlya a jóváírás alapjában (0, ha nem gyűjtött pontot). */
export interface ReversalSaleLine {
  id: string;
  quantity: Prisma.Decimal.Value;
  weight: Prisma.Decimal.Value;
}

/** Egy visszavont tétel: a tétel azonosítója és a darab. */
export interface ReversalLine {
  lineId: string;
  quantity: Prisma.Decimal.Value;
}

/** Egy korábbi, levonást lefoglaló visszavonás (`PENDING`, `DONE`, `DIVERGED`): a tételei és a pontja. */
export interface EarlierReversal {
  lines: readonly ReversalLine[];
  points: number;
}

export type ReversalPlan =
  | { ok: true; points: number; lines: { lineId: string; quantity: string }[] }
  | { ok: false; error: string };

/** Az állapotok, amik a tételt és a pontot lefoglalják: ami levont, levonás alatt áll, vagy nem tudni, levont-e. */
export const RESERVING_REVERSAL_STATES = [
  "PENDING",
  "DONE",
  "DIVERGED",
] as const;

export const reservesReversal = (state: string): boolean =>
  (RESERVING_REVERSAL_STATES as readonly string[]).includes(state);

/** A korábbi visszavonások tételenként összeadva. */
export function reversedQuantities(
  earlier: readonly EarlierReversal[],
): Map<string, Prisma.Decimal> {
  const reversed = new Map<string, Prisma.Decimal>();
  for (const reversal of earlier)
    for (const line of reversal.lines)
      reversed.set(
        line.lineId,
        (reversed.get(line.lineId) ?? new Prisma.Decimal(0)).plus(
          new Prisma.Decimal(line.quantity),
        ),
      );
  return reversed;
}

/**
 * A VISSZAVONÁS PONTJA, ARÁNYOSAN (d21d0594; acrobot 65293, a javaslatom). A tétel súlya a jóváírás alapjában ugyanaz a szabály, mint a
 * jóváírásnál (a hívó adja: a UNAS-úton az akciós tétel súlya 0, a webshop-úton minden tételé a bruttója; a nyugta kedvezménye és a
 * pontra fizetett rész minden tételt ugyanannyira csökkent, tehát az arányban kiesik). A pont az eladás ÖSSZES eddigi visszavonásával
 * EGYÜTT számolódik: `lefelé(jóváírt × visszavont arány) - eddig levont`. Így a részletekben visszavont teljes eladás pontosan a
 * jóváírt pontot adja (a kerekítés nem halmozódik), és az összes levonás soha nem több, mint a jóváírt pont.
 */
export function planReversal(input: {
  lines: readonly ReversalSaleLine[];
  accruedPoints: number;
  earlier: readonly EarlierReversal[];
  request: readonly ReversalLine[];
}): ReversalPlan {
  if (input.request.length === 0)
    return { ok: false, error: "Legalább egy tétel kell a visszavonáshoz." };
  const byId = new Map(input.lines.map((line) => [line.id, line]));
  const before = reversedQuantities(input.earlier);
  const requested = new Map<string, Prisma.Decimal>();
  for (const line of input.request) {
    const sold = byId.get(line.lineId);
    if (!sold)
      return { ok: false, error: "A tétel nem ennek az eladásnak a része." };
    if (requested.has(line.lineId))
      return { ok: false, error: "Egy tétel csak egyszer szerepelhet." };
    const quantity = new Prisma.Decimal(line.quantity);
    if (!quantity.isFinite() || quantity.lte(0))
      return { ok: false, error: "A visszavont darab legyen pozitív." };
    const left = new Prisma.Decimal(sold.quantity).minus(
      before.get(line.lineId) ?? 0,
    );
    if (quantity.gt(left))
      return {
        ok: false,
        error: `A tételből legfeljebb ${left.isNegative() ? 0 : left.toString()} darab vonható vissza.`,
      };
    requested.set(line.lineId, quantity);
  }

  const totalWeight = input.lines.reduce(
    (sum, line) => sum.plus(new Prisma.Decimal(line.weight)),
    new Prisma.Decimal(0),
  );
  const earlierPoints = input.earlier.reduce((sum, r) => sum + r.points, 0);
  let points = 0;
  if (totalWeight.gt(0) && input.accruedPoints > 0) {
    const share = input.lines.reduce((sum, line) => {
      const quantity = new Prisma.Decimal(line.quantity);
      if (quantity.lte(0)) return sum;
      const reversed = (before.get(line.id) ?? new Prisma.Decimal(0)).plus(
        requested.get(line.id) ?? 0,
      );
      return sum.plus(
        new Prisma.Decimal(line.weight).times(reversed).dividedBy(quantity),
      );
    }, new Prisma.Decimal(0));
    const cumulative = share
      .dividedBy(totalWeight)
      .times(input.accruedPoints)
      .floor()
      .toNumber();
    points = Math.max(
      0,
      Math.min(input.accruedPoints - earlierPoints, cumulative - earlierPoints),
    );
  }
  return {
    ok: true,
    points,
    lines: [...requested].map(([lineId, quantity]) => ({
      lineId,
      quantity: quantity.toString(),
    })),
  };
}

/** A visszavonás főkönyvi hivatkozása (webshop-út): egyedi a visszavonás soránként, tehát az újrapróbálás ugyanazt a levonást adja. */
export const posReversalReference = (reversalId: string): string =>
  `pos-storno:${reversalId}`;

/** A főkönyvi sor szövege (a vevő az egyenleg-lapján látja). */
export const posReversalReason = (orderNumber: string): string =>
  `Bolti sztornó ${orderNumber}`;

import type { PosRedemptionRules } from "./pos.js";

/**
 * A BOLTI BEVÁLTÁS SZABÁLYA, a webshopé (commerce: ponttérték, minimum rendelés, minimum pont, legfeljebb a rendelés százaléka), EGY helyen,
 * hogy a kassza képernyője és a szerver ugyanazt számolja (e295215d, 4. szelet). A válasz VAGY az érvényes beváltás (pont és forint érték),
 * VAGY a magyar ok, amit az eladó lát. A fizetendő az áru bruttója a kedvezmények után (forint, tizedessel is); a pont értéke sosem lehet
 * több, mint a fizetendő, sem mint a plafon (a plafon lefelé kerekítve egész forintra). A szerver dönt, a képernyő csak előre mutatja.
 */
export type PosRedemptionCheck =
  | { ok: true; points: number; valueHuf: number }
  | { ok: false; reason: string };

const value = (rules: PosRedemptionRules) => Math.max(1, rules.pointValueHuf);
const ceilingHuf = (payable: number, rules: PosRedemptionRules) =>
  Math.floor((payable * Math.min(100, Math.max(0, rules.maxPercent))) / 100);

export function checkPosRedemption(
  points: number,
  payableGross: number,
  rules: PosRedemptionRules,
): PosRedemptionCheck {
  if (!Number.isInteger(points) || points < 1)
    return {
      ok: false,
      reason: "A beváltandó pont egész szám legyen, legalább 1.",
    };
  if (!Number.isFinite(payableGross) || payableGross <= 0)
    return { ok: false, reason: "Nincs mire beváltani: a fizetendő nulla." };
  if (payableGross < rules.minOrderHuf)
    return {
      ok: false,
      reason: `Pont beváltásához legalább ${rules.minOrderHuf} Ft fizetendő kell.`,
    };
  if (points < rules.minPoints)
    return {
      ok: false,
      reason: `Legalább ${rules.minPoints} pont váltható be egyszerre.`,
    };
  const worth = points * value(rules);
  if (worth > payableGross)
    return {
      ok: false,
      reason: "A pont értéke nem lehet több, mint a fizetendő.",
    };
  const ceiling = ceilingHuf(payableGross, rules);
  if (worth > ceiling)
    return {
      ok: false,
      reason: `A fizetendő legfeljebb ${rules.maxPercent}%-a fizethető ponttal (${ceiling} Ft).`,
    };
  return { ok: true, points, valueHuf: worth };
}

/** A legtöbb pont, amit erre a fizetendőre az egyenleg és a szabályok megengednek (a kassza "Mind" gombja); 0, ha nincs beváltható. */
export function maxPosRedeemablePoints(
  balance: number,
  payableGross: number,
  rules: PosRedemptionRules,
): number {
  if (balance < 1 || !(payableGross > 0) || payableGross < rules.minOrderHuf)
    return 0;
  const byCeiling = Math.floor(ceilingHuf(payableGross, rules) / value(rules));
  const points = Math.min(Math.floor(balance), byCeiling);
  return points >= Math.max(1, rules.minPoints) ? points : 0;
}

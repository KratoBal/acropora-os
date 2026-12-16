/**
 * The shape a Hungarian tax number must have before any NAV call is made (acrobot 75504: "csak helyes formájú adószámra"): eight digits of core, then an optional VAT
 * code (1-5) and county code (two digits), with or without the dashes. The core's last digit is a check digit over the first seven (weights 9, 7, 3, 1, 9, 7, 3,
 * the check being `(10 - sum mod 10) mod 10`): a random or mistyped number fails it nine times in ten, so a script guessing numbers mostly costs no NAV query.
 */
const SHAPE = /^(\d{8})(?:-?([1-5])(?:-?(\d{2}))?)?$/;
const WEIGHTS = [9, 7, 3, 1, 9, 7, 3] as const;

/** The eight-digit core of a well-formed tax number, or `null` (a wrong shape, or a core whose check digit does not hold). */
export function wellFormedTaxCore(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const match = SHAPE.exec(input.trim());
  if (!match) return null;
  const core = match[1]!;
  const sum = WEIGHTS.reduce((s, w, i) => s + w * Number(core[i]), 0);
  return (10 - (sum % 10)) % 10 === Number(core[7]) ? core : null;
}

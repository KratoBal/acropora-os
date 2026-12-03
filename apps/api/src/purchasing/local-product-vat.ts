import { Prisma } from "@acropora/database";

/**
 * A SZÁMLASORBÓL FELVETT ÚJ TERMÉK ÁFA-KULCSA (kártya f95615b5, acrobot 64395). Kategória-szabály nélkül: a kulcs a
 * számlasor SAJÁT kulcsa, mert a beszállító ugyanazzal a kulccsal számlázza a terméket, amivel mi továbbadjuk; ez adat,
 * nem döntés.
 *
 *   kézzel megadott kulcs   az nyer (a bevételező űrlapon a felhasználó írta be);
 *   NAV-ból jövő számla      a NAV-sor kulcsa (`vatPercentage`), ha a sor egyértelmű és a kulcs pozitív;
 *   kézi belföldi számla     a számla kulcsa (a kézi belföldi számlának egy kulcsa van);
 *   EU-s számla              nincs (fordított adózás: a számlán nincs a mi kulcsunk).
 *
 * A nulla és a hiányzó kulcs (mentes, AAM, tárgyi hatályon kívüli, fordított adózás) ÜRES marad: nem találunk ki kulcsot,
 * a termék lapja jelzi, hogy kitöltendő.
 */
export function localProductVatRate(input: {
  explicit: number | null | undefined;
  source: "EU" | "HU_MANUAL" | "HU_NAV";
  invoiceVatRate: number | null | undefined;
  navLineVatRate: number | null;
}): Prisma.Decimal | null {
  if (input.explicit !== undefined && input.explicit !== null)
    return new Prisma.Decimal(input.explicit);
  const derived =
    input.source === "HU_NAV"
      ? input.navLineVatRate
      : input.source === "HU_MANUAL"
        ? (input.invoiceVatRate ?? null)
        : null;
  return derived !== null && Number.isFinite(derived) && derived > 0
    ? new Prisma.Decimal(derived)
    : null;
}

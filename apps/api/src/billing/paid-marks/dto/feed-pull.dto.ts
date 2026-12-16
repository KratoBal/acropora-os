import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  Matches,
} from "class-validator";

/** A behúzható számlaszám alakja (lásd `FeedPullDto`). */
export const FEED_PULL_NUMBER = /^(?=[A-Z0-9/-]*\d)[A-Z0-9][A-Z0-9/-]{2,39}$/;

/**
 * A behúzandó számok: PONTOS számlaszámok (`ACRW-2026/00469`, `2026/00083`), legfeljebb 10 egy kérésben, mert minden
 * szám egy Számlázz.hu-lekérdezés. `apply`: false a száraz előnézet, true a behúzás.
 *
 * AZ OS SAJÁT SZÁMALAKJA IS (acrobot 75381, 2026-12-16): az OS által kiállított számla száma kötőjeles (`E-CRPR-2026-40`,
 * `D-CRPR-9`), és eddig 400-at kapott, tehát a gomb épp a saját számláinkat nem tudta behúzni. A szabály most: nagybetű, szám,
 * kötőjel és perjel, betűvel vagy számmal kezdve, legalább egy számjeggyel, legfeljebb 40 jel. Szöveg, szóköz vagy kisbetű nem.
 */
export class FeedPullDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @Matches(FEED_PULL_NUMBER, {
    each: true,
    message:
      "Pontos számlaszám kell, például ACRW-2026/00469 vagy E-CRPR-2026-40.",
  })
  numbers!: string[];

  @IsBoolean()
  apply!: boolean;
}

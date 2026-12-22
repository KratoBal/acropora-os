import { IsInt, Max, Min, ValidateIf } from "class-validator";

/**
 * AZ OS SAJAT RENDELESI KORLATA (acrobot 77810, kartya 53e6be68): a legkisebb rendelheto mennyiseg es a lepeskoz, BARMELY gazdaju termeken. Kulon
 * Acropora-tulajdonu mezo (`Product.ownMinimumOrderQuantity`, `ownOrderQuantityStep`), amit a UNAS-szinkron sosem ir; a vetites mezonkent ezt nezi
 * eloszor, es a `null` a UNAS-tukret hagyja (a korlat torlese). Mindket mezo kotelezo a torzsben: egy kihagyott mezo nem jelenthet "valtozatlant"
 * egy olyan uton, ami a vevo legkisebb vasarlasat donti el.
 *
 * CSAK EGESZ, LEGALABB 1 (barracuda a #3633-on): a kirakat (commerce `minimum-order-quantity.ts`, `metaSzam`) es a backend korlat-ellenorzese
 * csak egesz, >= 1 erteket fogad el, minden mast csendben 1-re ejt. Egy 0,25-os minimum itt sikeresen mentodne, a vetites kivinne, es a boltban
 * nem hatna. A tizedes korlat (sulyra vagy hosszra arult termek) a kirakat oldalan kulon munka.
 */
export class SetProductOrderLimitsDto {
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  minimumOrderQuantity!: number | null;

  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  orderQuantityStep!: number | null;
}

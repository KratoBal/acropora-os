import { IsNumber, Max, Min, ValidateIf } from "class-validator";

/**
 * AZ OS SAJAT RENDELESI KORLATA (acrobot 77810, kartya 53e6be68): a legkisebb rendelheto mennyiseg es a lepeskoz, BARMELY gazdaju termeken. Kulon
 * Acropora-tulajdonu mezo (`Product.ownMinimumOrderQuantity`, `ownOrderQuantityStep`), amit a UNAS-szinkron sosem ir; a vetites mezonkent ezt nezi
 * eloszor, es a `null` a UNAS-tukret hagyja (a korlat torlese). Mindket mezo kotelezo a torzsben: egy kihagyott mezo nem jelenthet "valtozatlant"
 * egy olyan uton, ami a vevo legkisebb vasarlasat donti el.
 */
export class SetProductOrderLimitsDto {
  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.000001)
  @Max(1_000_000)
  minimumOrderQuantity!: number | null;

  @ValidateIf((_, v) => v !== null)
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0.000001)
  @Max(1_000_000)
  orderQuantityStep!: number | null;
}

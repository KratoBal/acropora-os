import { IsIn, ValidateIf } from "class-validator";
import { POS_MANUAL_VAT_RATES } from "@acropora/types";

/**
 * A VÁLTOZAT ÁFA-KULCSA (kártya f95615b5, acrobot 64432). Csak a kódban már használt kulcsok közül (a pénztár kézi
 * tételének készlete: 27, 18, 5), szabad szám nem; a `null` törli (nincs megadva). A 0, az AAM és a fordított adózás
 * a változat decimális kulcs-oszlopában nem különböztethető meg (egy 0 nem mondja meg, melyik), ezért ide nem kerül.
 */
export class SetVariantVatRateDto {
  @ValidateIf((input: SetVariantVatRateDto) => input.vatRate !== null)
  @IsIn([...POS_MANUAL_VAT_RATES], {
    message: `Az ÁFA-kulcs ${POS_MANUAL_VAT_RATES.join(", ")} lehet, vagy null (nincs megadva).`,
  })
  vatRate!: (typeof POS_MANUAL_VAT_RATES)[number] | null;
}

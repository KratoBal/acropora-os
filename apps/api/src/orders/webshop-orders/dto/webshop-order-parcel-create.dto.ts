import {
  WEBSHOP_MPL_WEIGHT_MAX_KG,
  WEBSHOP_MPL_WEIGHT_MIN_KG,
  WEBSHOP_PARCEL_SIZES,
  type WebshopOrderParcelCreate,
  type WebshopParcelSize,
} from "@acropora/types";
import { IsIn, IsNumber, IsOptional, Max, Min } from "class-validator";

export class WebshopOrderParcelCreateDto implements WebshopOrderParcelCreate {
  /** Foxpostnál és MPL-nél megy a szállítónak; GLS-nél a szerver eldobja. */
  @IsOptional()
  @IsIn([...WEBSHOP_PARCEL_SIZES])
  size?: WebshopParcelSize;

  /** Csak MPL-nél, és ott kötelező (a szolgáltatás kéri számon). */
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 3 })
  @Min(WEBSHOP_MPL_WEIGHT_MIN_KG)
  @Max(WEBSHOP_MPL_WEIGHT_MAX_KG)
  weightKg?: number;
}

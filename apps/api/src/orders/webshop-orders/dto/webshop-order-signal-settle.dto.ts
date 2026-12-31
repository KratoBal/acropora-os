import {
  WEBSHOP_ORDER_SIGNALS,
  WEBSHOP_SIGNAL_REASON_MAX,
  WEBSHOP_SIGNAL_REASON_MIN,
  type WebshopOrderSignalKind,
  type WebshopSignalRef,
  type WebshopSignalSettleInput,
} from "@acropora/types";
import { Transform } from "class-transformer";
import { IsIn, IsString, Length, MaxLength } from "class-validator";

/** Which signal, as the page showed it; enough to take a settling back. Who and when are the server's. */
export class WebshopOrderSignalRefDto implements WebshopSignalRef {
  @IsIn([...WEBSHOP_ORDER_SIGNALS])
  signal!: WebshopOrderSignalKind;

  @IsString()
  @MaxLength(200)
  basis!: string;
}

/** „Rendezve” (card 95d0169f): and why. */
export class WebshopOrderSignalSettleDto
  extends WebshopOrderSignalRefDto
  implements WebshopSignalSettleInput
{
  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @Length(WEBSHOP_SIGNAL_REASON_MIN, WEBSHOP_SIGNAL_REASON_MAX, {
    message: `Az indok ${WEBSHOP_SIGNAL_REASON_MIN} és ${WEBSHOP_SIGNAL_REASON_MAX} karakter közötti legyen.`,
  })
  reason!: string;
}

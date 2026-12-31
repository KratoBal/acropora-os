import {
  WEBSHOP_SENT_BACK_HOW,
  WEBSHOP_SIGNAL_REASON_MAX,
  WEBSHOP_SIGNAL_REASON_MIN,
  type WebshopSentBackHow,
  type WebshopSentBackRef,
  type WebshopSentBackSettleInput,
} from "@acropora/types";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsString,
  Length,
  MaxLength,
} from "class-validator";

/** Which note, as the page showed it (card a8daad20); enough to take a settling back. */
export class WebshopSentBackRefDto implements WebshopSentBackRef {
  @IsString() @IsNotEmpty() @MaxLength(100) refundId!: string;
  @IsString() @IsNotEmpty() @MaxLength(100) stripeId!: string;
  @IsBoolean() covered!: boolean;
}

/** And how it was put right: the person says it, nothing stands in for a missing answer. */
export class WebshopSentBackSettleDto
  extends WebshopSentBackRefDto
  implements WebshopSentBackSettleInput
{
  @IsIn([...WEBSHOP_SENT_BACK_HOW], {
    message: "Válaszd ki, hogyan rendezted.",
  })
  how!: WebshopSentBackHow;

  @Transform(({ value }: { value: unknown }) =>
    typeof value === "string" ? value.trim() : value,
  )
  @IsString()
  @Length(WEBSHOP_SIGNAL_REASON_MIN, WEBSHOP_SIGNAL_REASON_MAX, {
    message: `Az indok ${WEBSHOP_SIGNAL_REASON_MIN} és ${WEBSHOP_SIGNAL_REASON_MAX} karakter közötti legyen.`,
  })
  reason!: string;
}

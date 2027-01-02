import type { WebshopOrderParcelCancel } from "@acropora/types";
import { IsString, Matches, MaxLength } from "class-validator";

export class WebshopOrderParcelCancelDto implements WebshopOrderParcelCancel {
  @IsString()
  @MaxLength(100)
  @Matches(/\S/)
  parcelNumber!: string;
}

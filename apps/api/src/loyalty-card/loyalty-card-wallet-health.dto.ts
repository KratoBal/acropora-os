import { IsDateString, IsOptional } from "class-validator";

/** The window of the old cards' count (the same as the settings panel's): the first card mails, up to the update release. Both optional. */
export class LoyaltyCardWalletHealthQueryDto {
  @IsDateString()
  @IsOptional()
  from?: string;

  @IsDateString()
  @IsOptional()
  before?: string;
}

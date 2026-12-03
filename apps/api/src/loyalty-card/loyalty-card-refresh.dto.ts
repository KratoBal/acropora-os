import {
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  Min,
} from "class-validator";

/** The window of the card mails: `from` (optional) up to `before`, the time the update release went live. */
export class LoyaltyCardWalletRefreshWindowDto {
  @IsDateString()
  @IsOptional()
  from?: string;

  @IsDateString()
  before!: string;
}

/**
 * The re-send: the same window, the count the person saw (a changed list is not sent), and the typed confirmation. The send is Balázs's
 * decision, never a default: nothing goes without both.
 */
export class LoyaltyCardWalletRefreshSendDto extends LoyaltyCardWalletRefreshWindowDto {
  @IsInt()
  @Min(0)
  expectedCount!: number;

  @IsString()
  confirm!: string;
}

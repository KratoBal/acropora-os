import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import {
  MAX_STOCK_QUANTITY,
  POS_MANUAL_VAT_RATES,
  POS_REQUEST_KEY_PATTERN,
} from "@acropora/types";

export const POS_PAYMENT_METHODS = [
  "CASH",
  "CARD",
  "TRANSFER",
  "CASH_DESK",
] as const;

export class CreatePosSaleLineDto {
  // VAGY termék, VAGY kézi tétel (hétfői lista M3); hogy pontosan az egyik
  // álljon, azt a service dönti el, mert a két mező együtt értelmes.
  @IsOptional()
  @IsString()
  variantId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @Type(() => Number)
  @IsIn([...POS_MANUAL_VAT_RATES])
  vatRatePercent?: number;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  // a barcode scanned into the quantity
  @Max(MAX_STOCK_QUANTITY, {
    message: "A mennyiség nem lehet ekkora. Nem vonalkód került a mezőbe?",
  })
  quantity!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  unitGross!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  discountPercent?: number;
}

export class PosLoyaltyRedeemDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  points!: number;

  /** A fizetési kísérlet azonosítója (a kliens adja); a szerver mintát is ellenőriz, mert a főkönyvi hivatkozásba kerül. */
  @IsString()
  @Matches(/^[A-Za-z0-9-]{8,64}$/)
  key!: string;
}

export class CreatePosSaleDto {
  /** Optional: a till page opened before the key existed sends none. */
  @IsOptional()
  @IsString()
  @Matches(POS_REQUEST_KEY_PATTERN)
  key?: string;

  @IsIn(POS_PAYMENT_METHODS)
  paymentMethod!: (typeof POS_PAYMENT_METHODS)[number];

  @IsOptional()
  @IsString()
  customerId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PosLoyaltyRedeemDto)
  loyaltyRedeem?: PosLoyaltyRedeemDto;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  @IsOptional()
  discountPercent?: number;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreatePosSaleLineDto)
  lines!: CreatePosSaleLineDto[];
}

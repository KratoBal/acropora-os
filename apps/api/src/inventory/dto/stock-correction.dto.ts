import { Transform } from "class-transformer";
import { IsString, Matches, MaxLength, MinLength } from "class-validator";

// a stock value as text (the column is Decimal(19, 6)): the current one may be negative, the target may not
const CURRENT_PATTERN = /^-?\d{1,13}(\.\d{1,6})?$/;
const TARGET_PATTERN = /^\d{1,13}(\.\d{1,6})?$/;

/// One variant's stock set by hand (stock-correction.ts). The actor is @CurrentUser(), never the body; the idempotency key is
/// derived on the server.
export class StockCorrectionRequestDto {
  @IsString()
  @MaxLength(64)
  variantId!: string;

  @IsString()
  @Matches(CURRENT_PATTERN, {
    message:
      'Az expectedOnHand a mostani készlet, szövegként (pl. "2" vagy "-1.5").',
  })
  expectedOnHand!: string;

  @IsString()
  @Matches(TARGET_PATTERN, {
    message: 'Az onHand az új készlet, nem negatív szám szövegként (pl. "1").',
  })
  onHand!: string;

  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(3, {
    message: "Az indoklás (reason) kötelező, legalább 3 karakter.",
  })
  @MaxLength(500)
  reason!: string;
}

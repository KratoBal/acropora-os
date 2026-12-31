import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import type { CorrectPurchaseInvoiceLinesInput } from "@acropora/types";

class PurchaseInvoiceLineCorrectionDto {
  @IsString() @MaxLength(100) lineId!: string;
  @IsOptional() @IsString() @MaxLength(100) variantId?: string;
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 6 })
  @Min(0)
  @Max(1_000_000_000)
  actualQuantity?: number;
}

/** The shape; the meaning (unlinked line to link, no product swap, no reserved line) is the service's. */
export class CorrectPurchaseInvoiceLinesDto implements CorrectPurchaseInvoiceLinesInput {
  /** Required over HTTP: a correction that does not say which state it saw cannot be protected. */
  @IsISO8601({ strict: true }) expectedUpdatedAt!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PurchaseInvoiceLineCorrectionDto)
  lines!: PurchaseInvoiceLineCorrectionDto[];
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  /** The answer to the count's question (`arrival-after-count.ts`). */
  @IsOptional() @IsBoolean() arrivedAfterCount?: boolean;
}

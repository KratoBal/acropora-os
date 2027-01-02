import type { ApplyInventoryCountInput } from "@acropora/types";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";

/** The whole body may be missing: a page loaded before this field existed sends none, and that confirms nothing. */
export class ApplyInventoryCountDto implements ApplyInventoryCountInput {
  @IsOptional()
  @IsInt()
  @Min(0)
  confirmedZeroedLines?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20_000)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  confirmedSuspicious?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20_000)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  confirmedMoved?: string[];
}

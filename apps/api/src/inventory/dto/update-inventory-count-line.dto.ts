import type { UpdateInventoryCountLineInput } from "@acropora/types";
import { Type } from "class-transformer";
import { IsBoolean, IsNumber, IsOptional, Min } from "class-validator";

export class UpdateInventoryCountLineDto implements UpdateInventoryCountLineInput {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  countedQty!: number;

  // null is a statement (the page saw an uncounted line), a missing field is an older page: both pass as they are
  @IsOptional()
  @IsNumber()
  @Min(0)
  seenCountedQty?: number | null;

  @IsOptional()
  @IsBoolean()
  repeat?: boolean;
}

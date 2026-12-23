import type { ApplyInventoryCountInput } from "@acropora/types";
import { IsInt, IsOptional, Min } from "class-validator";

/** The whole body may be missing: a page loaded before this field existed sends none, and that confirms nothing. */
export class ApplyInventoryCountDto implements ApplyInventoryCountInput {
  @IsOptional()
  @IsInt()
  @Min(0)
  confirmedZeroedLines?: number;
}

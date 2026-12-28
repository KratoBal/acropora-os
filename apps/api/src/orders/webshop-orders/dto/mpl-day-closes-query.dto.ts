import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

export class MplDayClosesQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  @IsOptional()
  page: number = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  @IsOptional()
  pageSize: number = 10;
}

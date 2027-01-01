import { Type } from "class-transformer";
import { IsBoolean, IsInt, IsOptional, Max, Min } from "class-validator";

/** A feed visszatöltése (6fd8c574): `apply: false` a száraz kör (csak kérdez), `true` a behúzás. */
export class FeedBackfillDto {
  @IsBoolean()
  apply!: boolean;

  /** the year of the series; without it, the current one */
  @IsOptional()
  @IsInt()
  @Min(2020)
  @Max(2100)
  year?: number;
}

/** Which year's series the page shows; without it, the current one. */
export class FeedBackfillQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(2020)
  @Max(2100)
  year?: number;
}

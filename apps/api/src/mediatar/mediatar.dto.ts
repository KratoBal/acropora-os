import { Type } from "class-transformer";
import {
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  MEDIA_LIBRARY_ASSET_TYPES,
  type MediaLibraryAssetType,
} from "@acropora/types";

/** The query of `GET /mediatar/search`: the filters of `MediaLibrarySearchQuery`, bounded, so nothing unchecked reaches the library. */
export class MediatarSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  text?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsIn(MEDIA_LIBRARY_ASSET_TYPES)
  type?: MediaLibraryAssetType;

  @IsOptional()
  @IsISO8601()
  takenAfter?: string;

  @IsOptional()
  @IsISO8601()
  takenBefore?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  size?: number;
}

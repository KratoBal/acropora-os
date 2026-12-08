import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import {
  MEDIA_COLLECTION_DESCRIPTION_MAX,
  MEDIA_COLLECTION_MEMBER_MODES,
  MEDIA_COLLECTION_NAME_MAX,
  MEDIA_LIBRARY_SORTS,
  type MediaCollectionMemberMode,
  type MediaLibrarySort,
  type MediaTagExpression,
} from "@acropora/types";

/**
 * `POST /mediatar/collections`. The name and the description are bounded here; the EXPRESSION is only checked to be an object here and the
 * service checks it field by field (`mediaTagExpressionProblem`): a decorator tree would say the same thing twice, and say it worse.
 */
export class MediaCollectionCreateDto {
  @IsString()
  @MaxLength(MEDIA_COLLECTION_NAME_MAX * 2)
  name!: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(MEDIA_COLLECTION_DESCRIPTION_MAX * 2)
  description?: string | null;

  @IsObject()
  expression!: MediaTagExpression;
}

/** `PATCH /mediatar/collections/:id`: any of the three; the service refuses none. */
export class MediaCollectionUpdateDto {
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_COLLECTION_NAME_MAX * 2)
  name?: string;

  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(MEDIA_COLLECTION_DESCRIPTION_MAX * 2)
  description?: string | null;

  @IsOptional()
  @IsObject()
  expression?: MediaTagExpression;
}

/** `GET /mediatar/collections/:id/assets`: the page, the order, and an album to narrow to, as the search takes them. */
export class MediaCollectionAssetsQueryDto {
  @IsOptional()
  @IsIn(MEDIA_LIBRARY_SORTS)
  sort?: MediaLibrarySort;

  @IsOptional()
  @IsUUID()
  albumId?: string;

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

/** `PUT /mediatar/collections/:id/assets/:assetId`: put in or taken out by hand. */
export class MediaCollectionMemberDto {
  @IsIn(MEDIA_COLLECTION_MEMBER_MODES)
  mode!: MediaCollectionMemberMode;
}

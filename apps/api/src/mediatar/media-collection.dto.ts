import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

import {
  MEDIA_COLLECTION_DESCRIPTION_MAX,
  MEDIA_COLLECTION_MEMBER_MODES,
  MEDIA_COLLECTION_NAME_MAX,
  MEDIA_LIBRARY_SORTS,
  MEDIA_SHARE_MAX_DAYS,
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

/** `POST /mediatar/collections/:id/shares`: the picture link's own fields, bounded here, and the service checks them again (a collection has no pictures or album of its own to send). */
export class MediaCollectionShareDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MEDIA_SHARE_MAX_DAYS)
  expiresInDays?: number;

  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(100)
  password?: string;

  /** Only `false` is accepted: `true` is 400 `download_not_allowed` (the share service). */
  @IsOptional()
  @IsBoolean()
  allowDownload?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

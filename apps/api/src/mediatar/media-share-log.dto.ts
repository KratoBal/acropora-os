import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  MEDIA_SHARE_EVENT_KINDS,
  MEDIA_SHARE_LOG_MAX_PAGE_SIZE,
  type MediaShareEventKind,
} from "@acropora/types";

/** `GET /mediatar/share-log`: every filter optional and bounded, so nothing unchecked reaches the query. */
export class MediaShareLogQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  linkId?: string;

  @IsOptional()
  @IsUUID()
  assetId?: string;

  @IsOptional()
  @IsUUID()
  albumId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  actorId?: string;

  @IsOptional()
  @IsIn(MEDIA_SHARE_EVENT_KINDS)
  kind?: MediaShareEventKind;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MEDIA_SHARE_LOG_MAX_PAGE_SIZE)
  size?: number;
}

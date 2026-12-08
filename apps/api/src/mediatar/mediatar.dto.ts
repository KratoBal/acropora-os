import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import {
  MEDIA_LIBRARY_ASSET_TYPES,
  MEDIA_LIBRARY_SORTS,
  MEDIA_LINK_SUBJECT_TYPES,
  MEDIA_TAG_MATCHES,
  MEDIA_SHARE_MAX_ASSETS,
  MEDIA_SHARE_MAX_DAYS,
  type MediaLibraryAssetType,
  type MediaLibrarySort,
  type MediaLinkSubjectType,
  type MediaTagMatch,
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

  /** One album of the library: the search is narrowed to the pictures in it (the library's `albumIds`). Combines with the other filters, and with a tag (the tag then counts within the album). */
  @IsOptional()
  @IsUUID()
  albumId?: string;

  /** `<KIND>:<KEY>` (`TAXON:ACROPORA`): stands alone, the service refuses it next to another filter. */
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]+:[A-Z0-9_]{1,80}$/)
  tag?: string;

  /** Several tags (card 5fe0bd74): `<KIND>:<KEY>` separated by commas, at most 10; the service reads and checks the list. Not with `tag`. */
  @IsOptional()
  @IsString()
  @MaxLength(900)
  @Matches(/^[A-Z]+:[A-Z0-9_]{1,80}(,[A-Z]+:[A-Z0-9_]{1,80})*$/)
  tags?: string;

  /** `all` (the default): a picture with every tag; `any`: with at least one. */
  @IsOptional()
  @IsIn(MEDIA_TAG_MATCHES)
  match?: MediaTagMatch;

  /** `newest`, `oldest` or `name`; without it, the library's own order. */
  @IsOptional()
  @IsIn(MEDIA_LIBRARY_SORTS)
  sort?: MediaLibrarySort;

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

/** The query of `GET /mediatar/links`: the records whose links are wanted. */
export class MediaLinkListQueryDto {
  @IsIn(MEDIA_LINK_SUBJECT_TYPES)
  subjectType!: MediaLinkSubjectType;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  subjectId!: string;
}

/** The body of `POST /mediatar/links`. The asset id is the library's own UUID. */
export class MediaLinkCreateDto {
  @IsUUID()
  assetId!: string;

  @IsIn(MEDIA_LINK_SUBJECT_TYPES)
  subjectType!: MediaLinkSubjectType;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  subjectId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/**
 * The body of `POST /mediatar/shares`: bounded here, and the service checks the same limits again. EXACTLY ONE of `assetIds` and `albumId`
 * (the service refuses both and neither).
 */
export class MediaShareCreateDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MEDIA_SHARE_MAX_ASSETS)
  @IsUUID(undefined, { each: true })
  assetIds?: string[];

  @IsOptional()
  @IsUUID()
  albumId?: string;

  /** Required (true) with `albumId`, checked again by the service: an album link shows the album as it is while the link lives. */
  @IsOptional()
  @IsBoolean()
  acknowledgeLiveAlbum?: boolean;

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

  /** Only `false` is accepted: `true` is 400 `download_not_allowed` (the service). Kept so a caller that sends `false` still works. */
  @IsOptional()
  @IsBoolean()
  allowDownload?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string;
}

/** The query of `GET /mediatar/shares`: the links that name one picture, or all of ours. */
export class MediaShareListQueryDto {
  @IsOptional()
  @IsUUID()
  assetId?: string;

  /** Only the picture links (`ASSETS`) or only the album links (`ALBUM`). */
  @IsOptional()
  @IsIn(["ASSETS", "ALBUM"])
  kind?: "ASSETS" | "ALBUM";
}

/** The query of `GET /mediatar/downloads` (the download log): one picture's rows or all, paged, newest first. */
export class MediaDownloadLogQueryDto {
  @IsOptional()
  @IsUUID()
  assetId?: string;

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

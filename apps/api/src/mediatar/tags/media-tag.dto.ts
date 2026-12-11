import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
} from "class-validator";

import {
  MEDIA_LIBRARY_THUMBNAIL_SIZES,
  MEDIA_TAGGING_ALBUM_REASON_MAX,
  MEDIA_TAGGING_ALBUM_REASON_MIN,
  MEDIA_TAG_KINDS,
  MEDIA_TAGGING_PROMPT_VARIANTS,
  type MediaLibraryThumbnailSize,
  type MediaTagKind,
  type MediaTaggingPromptVariant,
} from "@acropora/types";

import { MAX_RUN_ASSETS } from "./media-tag.service.js";

/** `POST /mediatar/assets/:id/tags`: a key of the kind's list (the service checks the list itself). */
export class MediaTagAddDto {
  @IsIn(MEDIA_TAG_KINDS)
  kind!: MediaTagKind;

  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{0,63}$/)
  key!: string;
}

/** `POST /mediatar/tagging/runs`: chosen pictures, the size sent and the provider's detail. */
export class MediaTaggingRunDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RUN_ASSETS)
  @IsUUID("all", { each: true })
  assetIds!: string[];

  @IsIn(MEDIA_LIBRARY_THUMBNAIL_SIZES)
  imageSize!: MediaLibraryThumbnailSize;

  @IsIn(["low", "high"])
  detail!: "low" | "high";

  /** The AI service's instruction text: `v1` (the default, as every live picture was tagged) or the experimental `v2` (card ce7a1796). */
  @IsOptional()
  @IsIn(MEDIA_TAGGING_PROMPT_VARIANTS)
  promptVariant?: MediaTaggingPromptVariant;

  /** False: the answer is only recorded on the run row (two sizes of one picture compared), no tag is written. */
  @IsOptional()
  @IsBoolean()
  apply?: boolean;

  /** True: a picture already tagged in this size and detail is tagged again. */
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

/** The tag filter of the search, for the search's own query (murena's side reads it). */
export class MediaTagFilterDto {
  @IsIn(MEDIA_TAG_KINDS)
  kind!: MediaTagKind;

  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{0,63}$/)
  key!: string;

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

/** `PUT /mediatar/tagging/albums/:albumId`: the switch and the person's reason for the log (task os-mediatar-cimkezes-albumok). */
export class MediaTaggingAlbumSetDto {
  @IsBoolean()
  enabled!: boolean;

  @IsString()
  @Length(MEDIA_TAGGING_ALBUM_REASON_MIN, MEDIA_TAGGING_ALBUM_REASON_MAX)
  reason!: string;
}

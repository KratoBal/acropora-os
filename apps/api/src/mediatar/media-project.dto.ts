import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import {
  MEDIA_PROJECT_LIBRARY_FOLDERS,
  MEDIA_PROJECT_STATUSES,
  MEDIA_PROJECT_TITLE_MAX,
  type MediaProjectLibraryFolder,
  type MediaProjectStatus,
} from "@acropora/types";

/** `POST /mediatar/projects`: bounded here, checked again by the service (the title cleaned, the month `YYYY-MM`). */
export class MediaProjectCreateDto {
  @IsString()
  @MaxLength(MEDIA_PROJECT_TITLE_MAX * 2)
  title!: string;

  @IsString()
  @MaxLength(7)
  month!: string;
}

/** `GET /mediatar/projects`: the active projects, or only the archived ones with `archived=true`. */
export class MediaProjectListQueryDto {
  @IsOptional()
  @IsIn(["true", "false"])
  archived?: "true" | "false";
}

/** `PATCH /mediatar/projects/:id`: any of the five; the code is not among them. */
export class MediaProjectUpdateDto {
  @IsOptional()
  @IsString()
  @MaxLength(MEDIA_PROJECT_TITLE_MAX * 2)
  title?: string;

  @IsOptional()
  @IsIn(MEDIA_PROJECT_STATUSES)
  status?: MediaProjectStatus;

  @IsOptional()
  @IsBoolean()
  cutDone?: boolean;

  /** The link or the id; null clears it. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(300)
  youtube?: string | null;

  /** An Immich asset id in the project's 08_render; null clears the mark. */
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  publishedRender?: string | null;

  /** True archives the project, false puts it back; the project is never deleted. */
  @IsOptional()
  @IsBoolean()
  archived?: boolean;
}

/** `GET /mediatar/projects/:id/assets`: one of the folders the library sees, and the page. */
export class MediaProjectAssetsQueryDto {
  @IsIn(MEDIA_PROJECT_LIBRARY_FOLDERS)
  folder!: MediaProjectLibraryFolder;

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

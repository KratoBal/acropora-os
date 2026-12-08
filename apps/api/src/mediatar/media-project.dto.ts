import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";

import {
  MEDIA_PROJECT_STATUSES,
  MEDIA_PROJECT_TITLE_MAX,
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

/** `PATCH /mediatar/projects/:id`: any of the four; the code is not among them. */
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
}

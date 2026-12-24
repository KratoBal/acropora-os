import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from "class-validator";
import {
  AQUARIUM_DOCUMENT_ROLES,
  type AquariumDocumentRole,
} from "@acropora/types";

import { DOCUMENT_CAPTION_MAX_LENGTH } from "../documents/document-caption.js";

export class UploadAquariumDocumentDto {
  @IsIn(AQUARIUM_DOCUMENT_ROLES)
  role!: AquariumDocumentRole;

  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  @IsOptional()
  caption?: string;
}

export class UpdateAquariumDocumentCaptionDto {
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  caption?: string | null;
}

/** Reading an ICP document again, with the sampling day where the report prints none. */
export class ReadIcpDocumentDto {
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  sampledAt?: string | null;
}

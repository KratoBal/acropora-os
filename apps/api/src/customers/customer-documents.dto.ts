import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";
import {
  PARTNER_DOCUMENT_ROLES,
  type PartnerDocumentRole,
} from "@acropora/types";

import { DOCUMENT_CAPTION_MAX_LENGTH } from "../documents/document-caption.js";

export class UploadCustomerDocumentDto {
  @IsIn(PARTNER_DOCUMENT_ROLES)
  role!: PartnerDocumentRole;

  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  @IsOptional()
  caption?: string;
}

export class UpdateCustomerDocumentCaptionDto {
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  caption?: string | null;
}

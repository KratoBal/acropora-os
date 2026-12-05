import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
} from "class-validator";
import {
  SUPPLIER_DOCUMENT_ROLES,
  type SupplierDocumentRole,
} from "@acropora/types";

import { DOCUMENT_CAPTION_MAX_LENGTH } from "../documents/document-caption.js";

export class UploadSupplierDocumentDto {
  @IsIn(SUPPLIER_DOCUMENT_ROLES)
  role!: SupplierDocumentRole;

  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  @IsOptional()
  caption?: string;
}

export class UpdateSupplierDocumentCaptionDto {
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  caption?: string | null;
}

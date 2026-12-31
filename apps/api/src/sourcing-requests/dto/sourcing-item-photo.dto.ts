import { IsOptional, IsString, MaxLength } from "class-validator";

import { DOCUMENT_CAPTION_MAX_LENGTH } from "../../documents/document-caption.js";

/** A sourcing item's photo upload (beszerzes-kep): the role is always PHOTO, so only an optional caption comes with the files. */
export class UploadSourcingItemPhotoDto {
  @IsString()
  @MaxLength(DOCUMENT_CAPTION_MAX_LENGTH)
  @IsOptional()
  caption?: string;
}

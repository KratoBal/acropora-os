import { IsOptional, IsString, MaxLength, MinLength } from "class-validator";

/**
 * THE OPTIONAL BODY OF A DOCUMENT-ROW DELETION (acrobot 66351). Without a reason the deletion behaves as it always did, and a document with a claim
 * (PERMANENT, a dated class not yet expired) answers 409. With a reason, an OWNER or ADMIN may delete such a document's row (never one under a hold),
 * and the reason goes to the audit log (`documents/document-retention-guard.ts`). The upper bound is the hold reason's (300).
 */
export class DeleteDocumentDto {
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(300)
  reason?: string;
}

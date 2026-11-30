import { IsBoolean, IsOptional, IsString, MinLength } from "class-validator";

/** Egy nem párosodott, tárolt fájl hozzárendelése a bejövő számlához. */
export class IncomingAssignDocumentDto {
  @IsString()
  @MinLength(1)
  documentId!: string;

  /** a hívó megerősítette, hogy a PDF más számot visel, mint a sor (`PDF_NUMBER_MISMATCH` után) */
  @IsOptional()
  @IsBoolean()
  confirmNumberMismatch?: boolean;
}

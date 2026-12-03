import { Transform } from "class-transformer";
import { IsString, MaxLength, MinLength } from "class-validator";

/** A DIVERGED UNAS-beváltás lezárása kézi rendezés után (e295215d): mit ellenőrzött vagy javított a lezáró, röviden. */
export class ResolvePosRedemptionDto {
  // trimmed BEFORE the length check (barracuda, #3201): ten spaces around one letter is not a note
  @Transform(({ value }) => (typeof value === "string" ? value.trim() : value))
  @IsString()
  @MinLength(10, {
    message:
      "Írd le röviden, mit ellenőriztél vagy javítottál a webshopban (legalább 10 karakter).",
  })
  @MaxLength(500)
  note!: string;
}

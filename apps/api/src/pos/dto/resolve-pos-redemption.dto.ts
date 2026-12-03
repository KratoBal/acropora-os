import { IsString, MaxLength, MinLength } from "class-validator";

/** A DIVERGED UNAS-beváltás lezárása kézi rendezés után (e295215d): mit ellenőrzött vagy javított a lezáró, röviden. */
export class ResolvePosRedemptionDto {
  @IsString()
  @MinLength(10, {
    message:
      "Írd le röviden, mit ellenőriztél vagy javítottál a webshopban (legalább 10 karakter).",
  })
  @MaxLength(500)
  note!: string;
}

import { IsString, MaxLength, MinLength } from "class-validator";

/** The old UNAS sign-in to check: the customer's UNAS username (the webshop sends the STORED one, never what was typed) and the typed password. */
export class WebshopUnasLoginCheckDto {
  @IsString()
  @MinLength(1)
  @MaxLength(254)
  username!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(256)
  password!: string;
}

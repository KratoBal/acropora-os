import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  MAX_STOCK_QUANTITY,
  POS_INTERNAL_USE_NOTE_MAX,
  POS_REQUEST_KEY_PATTERN,
} from "@acropora/types";

/** Csak termék: a belső felhasználásnak nincs kézi tétele (kártya ec51e614). */
export class CreatePosInternalUseLineDto {
  @IsString()
  @MinLength(1)
  variantId!: string;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  // a barcode scanned into the quantity
  @Max(MAX_STOCK_QUANTITY, {
    message: "A mennyiség nem lehet ekkora. Nem vonalkód került a mezőbe?",
  })
  quantity!: number;
}

export class CreatePosInternalUseDto {
  /** Optional: a till page opened before the key existed sends none. */
  @IsOptional()
  @IsString()
  @Matches(POS_REQUEST_KEY_PATTERN)
  key?: string;

  // a csupa szóköz megjegyzést a service utasítja el (trim után), mert a DTO a nyers szöveget látja
  @IsString()
  @MaxLength(POS_INTERNAL_USE_NOTE_MAX)
  note!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreatePosInternalUseLineDto)
  lines!: CreatePosInternalUseLineDto[];
}

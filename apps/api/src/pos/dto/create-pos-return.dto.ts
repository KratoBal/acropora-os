import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  POS_RETURN_KEY_PATTERN,
  POS_RETURN_NOTE_MAX,
  type CreatePosReturnInput,
  type PosReturnBack,
} from "@acropora/types";

import { POS_PAYMENT_METHODS } from "./create-pos-sale.dto.js";

export class CreatePosReturnLineDto {
  @IsString()
  @MinLength(1)
  lineId!: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 6 })
  @IsPositive()
  quantity!: number;

  // no default: a missing answer must not put a damaged piece back on the shelf
  @IsBoolean()
  restock!: boolean;
}

/** What the till's screen said goes back: whole forints and whole points. */
export class PosReturnShownDto implements PosReturnBack {
  @IsInt()
  @Min(0)
  money!: number;

  @IsInt()
  @Min(0)
  points!: number;
}

/** A till return (card 0beddccf). */
export class CreatePosReturnDto implements CreatePosReturnInput {
  @IsString()
  @Matches(POS_RETURN_KEY_PATTERN)
  key!: string;

  @IsIn(POS_PAYMENT_METHODS)
  refundMethod!: (typeof POS_PAYMENT_METHODS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(POS_RETURN_NOTE_MAX)
  note?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreatePosReturnLineDto)
  lines!: CreatePosReturnLineDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => PosReturnShownDto)
  shown?: PosReturnShownDto;
}

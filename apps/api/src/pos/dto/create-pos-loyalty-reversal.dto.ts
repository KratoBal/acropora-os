import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsPositive,
  IsString,
  Matches,
  MinLength,
  ValidateNested,
} from "class-validator";
import {
  POS_LOYALTY_REVERSAL_KEY_PATTERN,
  type CreatePosLoyaltyReversalInput,
} from "@acropora/types";

export class CreatePosLoyaltyReversalLineDto {
  @IsString()
  @MinLength(1)
  lineId!: string;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  quantity!: number;
}

/** A pont visszavonása egy eladás néhány tételére (d21d0594): a kassza kulcsa és a tételek. */
export class CreatePosLoyaltyReversalDto implements CreatePosLoyaltyReversalInput {
  @IsString()
  @Matches(POS_LOYALTY_REVERSAL_KEY_PATTERN)
  key!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreatePosLoyaltyReversalLineDto)
  lines!: CreatePosLoyaltyReversalLineDto[];
}

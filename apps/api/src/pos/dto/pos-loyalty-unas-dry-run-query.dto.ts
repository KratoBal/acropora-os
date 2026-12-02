import { Type } from "class-transformer";
import {
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  MaxLength,
} from "class-validator";

/** A próbafuttatás egy vevőn (c6607f50): az OS vevő azonosítója és a bruttó, amire a pont járna. A cím a szerveren marad. */
export class PosLoyaltyUnasDryRunQueryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  customerId!: string;

  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  gross!: number;
}

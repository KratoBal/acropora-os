import {
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export class GameStudioKeyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  /** how long it lives; a studio key always expires */
  @IsInt()
  @Min(1)
  @Max(30)
  days!: number;
}

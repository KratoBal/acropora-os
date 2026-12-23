import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateNested,
} from "class-validator";

export class PackageComponentDto {
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  /** Whole pieces of the component in one package. */
  @IsInt()
  @Min(1)
  @Max(10_000)
  quantity!: number;
}

/** The whole composition at once, in the order it is to be shown; an empty list means the product is no package (card 808dbbbe). */
export class SetProductPackageComponentsDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PackageComponentDto)
  components!: PackageComponentDto[];
}

import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsString,
  MinLength,
  ValidateNested,
} from "class-validator";
import { PRODUCT_STORE_CATEGORY_MAX } from "@acropora/types";

export class ProductStoreCategoryAssignmentDto {
  @IsString()
  @MinLength(1)
  storeCategoryId!: string;

  @IsBoolean()
  isPrimary!: boolean;
}

/**
 * A TERMÉK WEBSHOP-KATEGÓRIÁI (kártya 94f8e5d0, S2b): a teljes lista cseréje. Az üres lista törli a kategóriákat. A szabályt (legfeljebb tíz, különböző, aktív, pontosan egy elsődleges)
 * a `product-store-category-rules.ts` adja, a szerver ott utasít el; a DTO csak az alakot védi.
 */
export class SetProductStoreCategoriesDto {
  @IsArray()
  @ArrayMaxSize(PRODUCT_STORE_CATEGORY_MAX + 1)
  @ValidateNested({ each: true })
  @Type(() => ProductStoreCategoryAssignmentDto)
  assignments!: ProductStoreCategoryAssignmentDto[];
}

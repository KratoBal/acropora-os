import { STORE_CATEGORY_LIMITS } from "@acropora/types";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

/*
  THE CATEGORY MANAGER'S INPUT (card adf9ee85). On update `null` clears a text field or moves the category to the root; a field not
  sent stays as it is. The image is an https address (the shop's file store hands it out, the storefront shows it).
*/
const HTTPS = /^https:\/\/\S+$/;

export class CreateStoreCategoryDto {
  @IsString()
  @MinLength(1)
  @MaxLength(STORE_CATEGORY_LIMITS.name)
  name!: string;
  @IsOptional()
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.slug)
  slug?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() parentId?:
    string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.seoTitle)
  seoTitle?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.metaDescription)
  metaDescription?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.text)
  intro?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.text)
  descriptionBottom?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== "")
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.imageUrl)
  @Matches(HTTPS)
  imageUrl?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() showInMenu?: boolean;
  @IsOptional() @IsBoolean() showOnHomepage?: boolean;
}

export class UpdateStoreCategoryDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(STORE_CATEGORY_LIMITS.name)
  name?: string;
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(STORE_CATEGORY_LIMITS.slug)
  slug?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() parentId?:
    string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.seoTitle)
  seoTitle?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.metaDescription)
  metaDescription?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.text)
  intro?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.text)
  descriptionBottom?: string | null;
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== "")
  @IsString()
  @MaxLength(STORE_CATEGORY_LIMITS.imageUrl)
  @Matches(HTTPS)
  imageUrl?: string | null;
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsBoolean() showInMenu?: boolean;
  @IsOptional() @IsBoolean() showOnHomepage?: boolean;
  /** The row's `updatedAt` the form was loaded with: a save in between is refused, not overwritten. */
  @IsString() @MinLength(1) expectedUpdatedAt!: string;
}

export class ReorderStoreCategoriesDto {
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() parentId!:
    string | null;
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  orderedIds!: string[];
}

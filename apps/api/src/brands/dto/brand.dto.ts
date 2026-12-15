import {
  BRAND_LIST_SORT_FIELDS,
  type BrandListSortField,
} from "@acropora/types";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  MaxLength,
  MinLength,
  ValidateNested,
} from "class-validator";

export class BrandAliasDto {
  @IsString() @MinLength(1) alias!: string;
  @IsString() @IsOptional() source = "MANUAL";
  @IsString() @IsOptional() sourceExternalId?: string;
  @IsBoolean() @IsOptional() isPreferred = false;
  @IsString() @IsOptional() expectedUpdatedAt?: string;
}

export class CreateBrandDto {
  @IsString() @MinLength(1) name!: string;
  @IsString() @IsOptional() description?: string;
  @IsUrl({ require_protocol: true }) @IsOptional() websiteUrl?: string;
  @IsUrl({ require_protocol: true }) @IsOptional() logoUrl?: string;
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BrandAliasDto)
  @IsOptional()
  aliases: BrandAliasDto[] = [];
  @IsString() @IsOptional() unasExternalId?: string;
}

export class UpdateBrandDto {
  @IsString() @MinLength(1) @IsOptional() name?: string;
  @IsString() @IsOptional() description?: string | null;
  @IsUrl({ require_protocol: true }) @IsOptional() websiteUrl?: string | null;
  @IsUrl({ require_protocol: true }) @IsOptional() logoUrl?: string | null;
  // SEO P0 PR 11 (C7): the brand page's own texts; `null` clears them
  @IsString() @MaxLength(120) @IsOptional() seoTitle?: string | null;
  @IsString() @MaxLength(320) @IsOptional() metaDescription?: string | null;
  @IsString() @IsOptional() intro?: string | null;
  @IsString() @MaxLength(120) @IsOptional() merchantBrandName?: string | null;
  /*
    THE BRAND PAGE TEMPLATE (card 15b5ad54): absent = unchanged, `null` = cleared. The DECORATORS only say "the right kind of value" (the whitelist needs each key);
    every RULE (the colour's 4.5:1, https and the webshop's own image address, the alt texts, the caps) is `brandTemplateErrors` in `@acropora/types`, run by the
    service, so the editor and the API say the same Hungarian sentence.
  */
  @IsString() @MaxLength(20) @IsOptional() accentColor?: string | null;
  @IsString() @MaxLength(2000) @IsOptional() heroImageUrl?: string | null;
  @IsString() @MaxLength(2000) @IsOptional() heroImageMobileUrl?: string | null;
  @IsString() @MaxLength(400) @IsOptional() tagline?: string | null;
  @IsArray() @ArrayMaxSize(10) @IsOptional() facts?: unknown[] | null;
  @IsArray() @ArrayMaxSize(10) @IsOptional() gallery?: unknown[] | null;
  @IsObject() @IsOptional() categoryImages?: Record<string, unknown> | null;
  @IsBoolean() @IsOptional() showTileSection?: boolean;
  @IsString() expectedUpdatedAt!: string;
}

export class BrandListQueryDto {
  @Type(() => Number) @IsInt() @Min(1) @IsOptional() page = 1;
  @Type(() => Number) @IsInt() @Min(10) @Max(100) @IsOptional() pageSize = 25;
  @IsString() @IsOptional() search?: string;
  @IsIn(["ACTIVE", "ARCHIVED", "ALL"]) @IsOptional() status:
    "ACTIVE" | "ARCHIVED" | "ALL" = "ACTIVE";
  @IsString() @IsOptional() source?: string;
  @Type(() => Boolean) @IsBoolean() @IsOptional() hasProducts?: boolean;
  /** The sort column and direction (whitelist: `BRAND_LIST_SORT_FIELDS`); without them the name, ascending. */
  @IsIn(BRAND_LIST_SORT_FIELDS) @IsOptional() sort?: BrandListSortField;
  @IsIn(["asc", "desc"]) @IsOptional() direction?: "asc" | "desc";
}

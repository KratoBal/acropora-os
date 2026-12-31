import { POS_MANUAL_VAT_RATES } from "@acropora/types";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";

export const PRODUCT_TYPES = ["PHYSICAL", "SERVICE", "LIVESTOCK"] as const;
export type ProductTypeValue = (typeof PRODUCT_TYPES)[number];

export class CreateProductDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @IsIn(PRODUCT_TYPES)
  productType!: ProductTypeValue;

  @IsOptional()
  @IsString()
  brandId?: string;

  @IsOptional()
  @IsString()
  primaryCategoryId?: string;

  /** @deprecated Használd a primaryCategoryId mezőt. */
  @IsOptional()
  @IsString()
  categoryId?: string;

  /**
   * AZ OS "ÚJ TERMÉK" ŰRLAPJA (Balázs, 2026-12-12 12:27 UTC; kártya 94f8e5d0, acrobot 70958). A létrehozás MINDIG egy változatot is ír
   * (ACR-L- cikkszám, mértékegység), mert a pénztár és a számla a változaton keresztül ad el; az alábbi mezők a változatra mennek.
   *
   * A saját bruttó eladási ár: EGÉSZ FORINT szövegként, ugyanaz a szabály, mint az ár-szerkesztőnél (`SetVariantPriceDto`): a lebegőpontos
   * szám a JSON-ban kerekíthetne, a nulla elírás, nem ár. Üres: nincs saját ár (a termék ár nélkül nem adható el).
   */
  @IsOptional()
  @IsString()
  @Matches(/^[1-9]\d{0,8}$/, {
    message: "Az ár pozitív egész forint legyen (például 12990).",
  })
  sellingGrossPrice?: string;

  /** A változat ÁFA-kulcsa, csak a kódban már használt kulcsok (27, 18, 5), mint a `SetVariantVatRateDto`-nál. Üres: nincs megadva (ÁFA nélkül a pénztár nem ad el). */
  @IsOptional()
  @IsIn([...POS_MANUAL_VAT_RATES], {
    message: `Az ÁFA-kulcs ${POS_MANUAL_VAT_RATES.join(", ")} lehet.`,
  })
  vatRate?: (typeof POS_MANUAL_VAT_RATES)[number];

  /** A változat mértékegysége; üres: "db". */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(16)
  unit?: string;

  /**
   * Készletkezelt-e (`Product.stockTracked`); üres: igen. A hamis (vízmérés, ozmózisvíz) terméknél az eladás nem ír készletmozgást.
   */
  @IsOptional()
  @IsBoolean()
  stockTracked?: boolean;

  /**
   * Igaz: a termék webshop-piszkozatként bekerülhet a webshopba (`webshopExcluded` hamis). Üres vagy hamis: a termék a webshopot kihagyja
   * (`webshopExcluded` igaz), ahogy a beszállítói számlasorból felvett termék is (Balázs, 2026-09-28). `webshopSellable` mindig hamis marad.
   */
  @IsOptional()
  @IsBoolean()
  webshopDraft?: boolean;
}

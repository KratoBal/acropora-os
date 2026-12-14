import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from "class-validator";

import { MedusaCategoryDto } from "./category-redirect-backfill.dto.js";

/**
 * A TERMÉK-ÁTIRÁNYÍTÁS (backfill) KÉRÉSE. Alapból SZÁRAZFUTÁS; íráshoz az utolsó szárazfutás `planHash`-e kell (ugyanaz a rend, mint a
 * kategória-betöltőnél). Az `inspect` a régi címek listája, amelyekről a jelentés külön megmondja, MIÉRT van vagy nincs szabályuk (melyik
 * termékhez tartozik a UNAS-címük, van-e webshop-slugja, áll-e már szabály rajta): a kimaradt címek okát egy szárazfutásból lehet olvasni.
 * Az `inspect` csak a jelentést bővíti, a tervet és a `planHash`-t nem.
 */
export class ProductRedirectBackfillDto {
  @IsOptional()
  @IsBoolean()
  apply?: boolean;

  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  planHash?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  inspect?: string[];

  /**
   * A NEM VETÍTETT TERMÉK TARTALÉKA (acrobot 72720, B): a kirakat tényleges kategóriái (a `/store/product-categories` listából, mint a
   * kategória-betöltőnél). Ha meg van adva, a UNAS `Inquire=1` / `base 3` termék régi címe az elsődleges kategória oldalára mutat, nem a nem létező
   * termékoldalra; ha hiányzik, a terv a régi. A szárazfutás és az írás UGYANAZT a listát adja, különben a `planHash` nem egyezik.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(2000)
  @ValidateNested({ each: true })
  @Type(() => MedusaCategoryDto)
  medusaCategories?: MedusaCategoryDto[];
}

import { IsBoolean } from "class-validator";

/**
 * AZ OS-BEN FELVETT TERMÉK KÉSZLETKEZELÉSE (kártya 94f8e5d0, acrobot 71040): igaz = készletkezelt, hamis = készlet nélküli (vízmérés, ozmózisvíz). Az átkapcsolás szabályait a
 * `local-product-stock-rules.ts` adja: ha a készlet vagy a mozgás miatt nem egyértelmű, a szerver 409-et ad, és megmondja, miért.
 */
export class SetProductStockTrackedDto {
  @IsBoolean()
  stockTracked!: boolean;
}

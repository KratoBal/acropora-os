import { IsBoolean } from "class-validator";

/**
 * A TERMÉK "VÁSÁROLHATÓ" JELÖLÉSE, MINDEN GAZDÁJÚ TERMÉKEN (task os-webshop-kategoria-felulir, acrobot 74669). A jelölés Acropora-tulajdonú üzleti döntés, a UNAS-szinkron nem írja; a
 * vetítés ezt nézi (`decidePublication`): hamisra állítva a termék a következő körben piszkozat lesz és lekerül az értékesítési csatornáról, tehát a boltban nem látszik. Ez a szűk
 * út a UNAS-gazdájú terméknek, amin a teljes szerkesztés 409 (`PRODUCT_MANAGED_BY_UNAS`): csak ezt az egy jelölést írja.
 */
export class SetProductWebshopSellableDto {
  @IsBoolean()
  sellable!: boolean;
}

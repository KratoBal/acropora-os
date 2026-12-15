import { IsBoolean } from "class-validator";

/**
 * AZ OS ELREJTI A TERMÉKET A WEBSHOPBÓL, MINDEN GAZDÁJÚ TERMÉKEN (task os-webshop-kategoria-felulir, acrobot 74679). Külön Acropora-tulajdonú mező (`Product.webshopHiddenByOs`), amit a UNAS-szinkron és a
 * `webshopSellable` újraszámolása (reconcile) sosem ír: igaz esetén a vetítés a terméket piszkozatként, értékesítési csatorna nélkül tartja, akkor is, ha a UNAS szerint vásárolható. Hamis: a termék
 * követi a UNAS-t. A teljes szerkesztés a UNAS-terméken 409 (`PRODUCT_MANAGED_BY_UNAS`): ez a szűk út csak ezt az egy jelölést írja.
 */
export class SetProductWebshopHiddenDto {
  @IsBoolean()
  hidden!: boolean;
}

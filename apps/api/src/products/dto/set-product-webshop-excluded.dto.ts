import { IsBoolean } from "class-validator";

/**
 * AZ OS-BEN FELVETT TERMÉK WEBSHOPRA FELVÉTELE ÉS KIZÁRÁSA (kártya 94f8e5d0, S1, acrobot 71091): igaz = csak bolti termék (a vetítés kihagyja), hamis = a webshopra is felkerül
 * (piszkozatként). A szabályt a `local-product-webshop-rules.ts` adja: vásárolható vagy már kivetített terméket nem lehet kizárni, a szerver 409-et ad, és megmondja, miért.
 */
export class SetProductWebshopExcludedDto {
  @IsBoolean()
  excluded!: boolean;
}

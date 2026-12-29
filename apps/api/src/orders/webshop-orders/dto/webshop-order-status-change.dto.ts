import {
  PICKUP_RECEIPT_NUMBER_MAX,
  WEBSHOP_ORDER_STATUSES,
  type WebshopOrderStatus,
} from "@acropora/types";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

export class WebshopOrderStatusChangeDto {
  @IsIn([...WEBSHOP_ORDER_STATUSES])
  status!: WebshopOrderStatus;

  /** A „Vevő értesítése” jelölő; ha nincs, a webshop alapja (küld). */
  @IsOptional()
  @IsBoolean()
  notifyCustomer?: boolean;

  /**
   * A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSÁNAK INDOKA (kártya 33a0d3c7). Csak akkor számít, ha a kapu tart (számla vagy csomag hiányzik), és csak
   * a `orders.shipping-override` joggal; a hossz-határokat a szabály (`shippingGateDecision`) őrzi, hogy egy üres indok 400 legyen, ne csendes
   * elutasítás.
   */
  @IsOptional()
  @IsString()
  overrideReason?: string;

  /**
   * A SZEMÉLYES KISZÁLLÍTÁS (Luca, 2026-11-20): a kolléga viszi ki, csomag nélkül. Csak a Kiszállításra számít (nem bolti átvételnél); számla ilyenkor is
   * kell. Külön választás, nem felülbírálás: nem kell hozzá külön jog és indok, de saját naplósora van. Ha mindkettő jön, ez dönt (az indok figyelmen kívül marad).
   */
  @IsOptional()
  @IsBoolean()
  personalDelivery?: boolean;

  /** Bolti átvétel lezárása számla nélkül: a kezelő kimondja, hogy a vevő nyugtát kapott. Csak akkor számít, ha nincs számla. */
  @IsOptional()
  @IsBoolean()
  withoutInvoice?: boolean;

  /** A pénztárgép-nyugta száma a `withoutInvoice` mellé, ha a kezelő tudja. */
  @IsOptional()
  @IsString()
  @MaxLength(PICKUP_RECEIPT_NUMBER_MAX)
  receiptNumber?: string;
}

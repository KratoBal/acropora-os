/**
 * A BOLTI HŰSÉGPONT KÉT KAPUJA (e295215d). Ezeken át éri el a POS a webshopot, és ezek mögött cserélhető ki, amit más szelet ad:
 * a vevő webshop-kötését az 1. szelet modulja adja (nautilus, `LoyaltyCardLinkService`), a főkönyvet a webshop.
 */

/** A webshop pontgyűjtési beállításai és főkönyve, annyi, amennyi a kasszának kell. */
export interface PosLoyaltyShop {
  /** A webshop által MOST használt pontgyűjtés: kapcsoló, százalék, akciós termék után jár-e, ponttérték (Ft/pont). Hiba: átmeneti (`PosLoyaltyShopError`). */
  settings(): Promise<{
    accrualEnabled: boolean;
    percent: number;
    onSaleItems: boolean;
    pointValueHuf: number;
    /** A webshop beváltási szabályai (4. szelet): kapcsoló, minimumok, plafon. */
    redemption: {
      enabled: boolean;
      minPoints: number;
      minOrderHuf: number;
      maxPercent: number;
    };
  }>;
  /** Egy jóváírás a főkönyvbe; az ismétlés (ugyanaz a `reference`) a tárolt sort adja, `created: false`-szal. */
  adjust(input: {
    customerId: string;
    points: number;
    reason: string;
    reference: string;
  }): Promise<{ entryId: string; balance: number; created: boolean }>;
  /** A vevő egyenlege. */
  balance(customerId: string): Promise<number>;
}

export const POS_LOYALTY_SHOP = Symbol("POS_LOYALTY_SHOP");

/**
 * A webshop-hiba fajtája a kassza szemével: `transient` (újrapróbálható: nincs kapcsolat, 5xx), `no_customer` (a webshop nem
 * ismeri a vevőt), `conflict` (a webshop elutasította: ugyanaz a hivatkozás másik adattal).
 */
export class PosLoyaltyShopError extends Error {
  constructor(
    readonly kind: "transient" | "no_customer" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "PosLoyaltyShopError";
  }
}

/**
 * Az OS vevő -> webshop vevő (1. szelet, nautilus): a meglévő kötés, vagy ugyanazzal az e-mail-címmel a meglévő/létrehozott vevő.
 * A hibák HTTP-kivételek: 400 (nincs e-mail), 409 (másik OS vevőhöz kötött / két regisztrált vevő), 503 (nincs webshop-kapcsolat).
 */
export interface PosLoyaltyLinker {
  /** A MEGLÉVŐ kötés (létrehozás nélkül), az összevonást követve; `null`, ha az OS-vevőnek még nincs webshop-vevője. */
  existingFor(osCustomerId: string): Promise<string | null>;
  medusaCustomerFor(
    osCustomerId: string,
  ): Promise<{ medusaCustomerId: string; source: string }>;
}

export const POS_LOYALTY_LINKER = Symbol("POS_LOYALTY_LINKER");

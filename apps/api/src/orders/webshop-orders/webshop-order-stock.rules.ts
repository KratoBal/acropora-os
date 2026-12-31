import type { WebshopOrderLine, WebshopOrderStatus } from "@acropora/types";

/**
 * A RENDELT MENNYISÉG ÉS AZ OS KÉSZLETE (acrobot, 2026-12-15, task os-webshop-rendeles-keszlet-jelzo).
 *
 * A bolt a legtöbb terméknél utánrendelést enged (`allow_backorder`, Balázs döntése 2026-08-27), ezért a kosár a készlet feletti
 * mennyiséget is átengedi, és a készlethiányt eddig csak az ügyintéző fedezte fel, ha észrevette (a készlethiány-rögzítés kézi, a
 * `WebshopOrderShortage` sort senki nem hozza létre magától). Ez a szabály a rendelés megnyitásakor kiszámolja tételenként, hogy a
 * rendelt mennyiség meghaladja-e az OS készletét. SZÁMÍTOTT, nem tárolt: a készlet közben változik, és egy tárolt jelző elavulna.
 *
 * CSAK A SZÁLLÍTÁS ELŐTTI RENDELÉSRE: a kiszállítás levonja a készletet, tehát egy szállítás alatti vagy lezárt rendelésen a rendelt
 * mennyiség a levont készlethez hasonlítva hamisan hiányt mutatna.
 *
 * AMIT NEM TESZ: nem számolja össze az ugyanarra a cikkszámra nyitott TÖBBI rendelést (két rendelés, egyenként elég készlet, együtt
 * nem), és nem ír a készlethiány-rekordhoz. Egy tételen csak a saját rendelt mennyiségét veti a készlethez.
 */
export const STOCK_FLAG_STATUSES: readonly WebshopOrderStatus[] = [
  "pending_processing",
  "confirmed",
  "stocking",
];

export function withStockFlags(
  lines: readonly WebshopOrderLine[],
  statusCode: WebshopOrderStatus | null,
  stockBySku: ReadonlyMap<string, number>,
): WebshopOrderLine[] {
  const applies =
    statusCode !== null && STOCK_FLAG_STATUSES.includes(statusCode);
  return lines.map((line) => {
    const onHand =
      applies && line.sku ? (stockBySku.get(line.sku) ?? null) : null;
    return {
      ...line,
      stockOnHand: onHand,
      exceedsStock: onHand !== null && line.quantity > onHand,
    };
  });
}

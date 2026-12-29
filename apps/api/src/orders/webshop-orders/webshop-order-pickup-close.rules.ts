import {
  PICKUP_INVOICE_SENTENCE_PREFIX,
  PICKUP_RECEIPT_NUMBER_MAX,
  type WebshopOrderStatus,
} from "@acropora/types";

/**
 * A BOLTI ÁTVÉTEL LEZÁRÁSA (acrobot 85698, mérés: exchange/commerce/bolti-atvetel-szamla-2026-12-29.txt). A számlát eddig csak a Kiszállítás
 * kapuja kérte, a bolti átvétel azon nem megy át: számla nélkül is lezárult, és utána semmi nem jelezte. A webshop-rendelésnél a készlet
 * levonása és a bolt foglalásának feloldása is a számlán áll.
 *
 * KÉRDEZ, NEM TILT:
 *   go        nem bolti átvétel lezárása, vagy van számla. Egy mégis elküldött választás nem hagy nyomot: nem volt rá szükség
 *   ask       nincs számla, és nem jött választás: a 409 mondata mondja meg, mi a teendő
 *   without   a kezelő kimondta, hogy a vevő nyugtát kapott: a lépés megy, a választás a naplóba és a rendelésre kerül
 */
export type PickupCloseDecision =
  | { kind: "go" }
  | { kind: "ask"; sentence: string }
  | { kind: "without"; receiptNumber: string | null };

export function pickupCloseDecision(input: {
  to: WebshopOrderStatus;
  storePickup: boolean;
  invoiceNumber: string | null;
  withoutInvoice: boolean;
  receiptNumber?: string;
}): PickupCloseDecision {
  if (input.to !== "closed" || !input.storePickup || input.invoiceNumber)
    return { kind: "go" };
  if (!input.withoutInvoice)
    return {
      kind: "ask",
      sentence: `${PICKUP_INVOICE_SENTENCE_PREFIX} Állítsd ki a számlát, vagy jelöld, hogy a vevő nyugtát kapott a pénztárgépből.`,
    };
  return {
    kind: "without",
    receiptNumber:
      input.receiptNumber?.trim().slice(0, PICKUP_RECEIPT_NUMBER_MAX) || null,
  };
}

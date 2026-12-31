import {
  PICKUP_INVOICE_SENTENCE_PREFIX,
  PICKUP_RECEIPT_NUMBER_MAX,
  pickupUnpaidSentence,
  type WebshopOrderStatus,
  type WebshopPickupCloseChoice,
  type WebshopPickupUnpaid,
  type WebshopTransferReceipt,
} from "@acropora/types";

import type { MedusaOrderDetailRow } from "../../integrations/medusa/medusa-admin.client.js";
import { nothingToPayOf } from "./webshop-order-credits.rules.js";
import {
  outstandingCapturedOf,
  paymentOf,
  relatedOf,
} from "./webshop-order-detail.rules.js";
import { PAY_AT_STORE_PROVIDER_ID } from "./webshop-order-invoice.rules.js";
import {
  BANK_TRANSFER_PROVIDER_ID,
  COD_PROVIDER_ID,
  orderPaymentProviderId,
  primaryPaymentCollection,
} from "./webshop-orders.rules.js";

/** `at_counter`: paid when the goods are handed over; `settled`: the money is in, the closing takes it, or there is none to wait for. */
export type PickupMoney = "at_counter" | "settled" | WebshopPickupUnpaid;

/** What the OS knows of a transfer: the shop may not have booked it. */
export type PickupTransfer = {
  receipt?: Pick<WebshopTransferReceipt, "advance"> | null;
  balance?: object | null;
  external?: { paid?: boolean } | null;
};
/** The whole of it, not the advance alone. */
export const transferArrived = (transfer: PickupTransfer): boolean =>
  !!(
    (transfer.receipt && !transfer.receipt.advance) ||
    transfer.balance ||
    transfer.external?.paid
  );

/**
 * WHERE THE MONEY OF A STORE PICKUP IS WHEN IT IS CLOSED (barracuda 85961). The shop's closing takes a plain card's hold and books what was
 * paid at the counter; it lets everything else through without a word: a transfer that has not come, a mixed cart's card (taken by the OTHER
 * order's Kiszállítás), a card without a live hold whose link was not paid (a released hold, the new half of a split order).
 */
export function pickupMoneyOf(
  order: Pick<
    MedusaOrderDetailRow,
    | "total"
    | "status"
    | "discount_total"
    | "credit_lines"
    | "payment_collections"
    | "metadata"
  >,
  transfer: PickupTransfer,
): PickupMoney {
  if (nothingToPayOf(order)) return "settled";
  const collections = order.payment_collections;
  const total = Number(order.total);
  // paid through a link the money stands on another payment than the first one
  if (total > 0 && (outstandingCapturedOf(collections) ?? 0) >= total)
    return "settled";
  const provider = orderPaymentProviderId(
    primaryPaymentCollection(collections),
  );
  if (provider === PAY_AT_STORE_PROVIDER_ID || provider === COD_PROVIDER_ID)
    return "at_counter";
  const state = paymentOf(collections ?? [], total)?.state;
  if (
    state === "CAPTURED" ||
    state === "REFUNDED" ||
    state === "PARTIALLY_REFUNDED"
  )
    return "settled";
  if (provider === BANK_TRANSFER_PROVIDER_ID) {
    if (transferArrived(transfer)) return "settled";
    return transfer.receipt || state === "PARTIALLY_CAPTURED"
      ? "balance"
      : "transfer";
  }
  if (provider !== "pp_stripe_stripe") return "unknown";
  if (relatedOf(order.metadata)?.role === "parent") return "shared_card";
  // the plain card's live hold: the closing itself takes it, or refuses
  return state === "AUTHORIZED" ? "settled" : "card";
}

export const pickupUnpaidOf = (
  money: PickupMoney,
): WebshopPickupUnpaid | null =>
  money === "at_counter" || money === "settled" ? null : money;

/** A till receipt can only be there where the money goes through the till, and never beside an invoice being issued (two documents). */
export const receiptPossible = (money: PickupMoney, issuing: boolean) =>
  money === "at_counter" && !issuing;

/**
 * A BOLTI ÁTVÉTEL LEZÁRÁSA (acrobot 85698, 85963; mérés: exchange/commerce/bolti-atvetel-szamla-2026-12-29.txt). A számlát eddig csak a
 * Kiszállítás kapuja kérte, a bolti átvétel azon nem megy át: számla és pénz nélkül is lezárult, és utána semmi nem jelezte.
 *
 * KÉRDEZ, NEM TILT:
 *   go      nem bolti átvétel lezárása, vagy van számla és a pénz is rendben. Egy mégis elküldött választás nem hagy nyomot
 *   ask     hiányzik a számla vagy a pénz, és nem jött rá kimondott választás: a 409 mondata mondja meg, mi a teendő
 *   trace   a kezelő kimondta: a lépés megy, a választás a naplóba és a rendelésre kerül
 */
export type PickupCloseDecision =
  | { kind: "go" }
  | { kind: "ask"; sentence: string }
  | {
      kind: "trace";
      invoice: WebshopPickupCloseChoice | null;
      receiptNumber: string | null;
      unpaid: WebshopPickupUnpaid | null;
    };

export function pickupCloseDecision(input: {
  to: WebshopOrderStatus;
  storePickup: boolean;
  invoiceNumber: string | null;
  /** The invoice is being issued, or the answer to it never came. */
  issuing: boolean;
  money: PickupMoney;
  choice?: WebshopPickupCloseChoice;
  receiptNumber?: string;
  closeUnpaid: boolean;
}): PickupCloseDecision {
  if (input.to !== "closed" || !input.storePickup) return { kind: "go" };
  const unpaid = pickupUnpaidOf(input.money);
  const uninvoiced = !input.invoiceNumber;
  if (!unpaid && !uninvoiced) return { kind: "go" };

  const receipt = receiptPossible(input.money, input.issuing);
  const asked: string[] = [];
  if (unpaid && !input.closeUnpaid)
    asked.push(
      `${pickupUnpaidSentence(unpaid)} Ha így is lezárod, azt külön jelölni kell.`,
    );
  if (uninvoiced && (!input.choice || (input.choice === "receipt" && !receipt)))
    asked.push(
      `${PICKUP_INVOICE_SENTENCE_PREFIX} ${
        input.issuing
          ? "A kiállítása folyamatban van, vagy az eredménye bizonytalan: előbb nézd meg a számlát, vagy jelöld, hogy a számla később készül."
          : receipt
            ? "Állítsd ki a számlát, vagy jelöld, hogy a vevő nyugtát kapott a pénztárgépből, vagy hogy a számla később készül."
            : "Állítsd ki a számlát, vagy jelöld, hogy a számla később készül. Nyugta csak a boltban fizetett rendelésnél választható."
      }`,
    );
  if (asked.length) return { kind: "ask", sentence: asked.join(" ") };
  const choice = uninvoiced ? input.choice! : null;
  return {
    kind: "trace",
    invoice: choice,
    receiptNumber:
      (choice === "receipt" &&
        input.receiptNumber?.trim().slice(0, PICKUP_RECEIPT_NUMBER_MAX)) ||
      null,
    unpaid,
  };
}

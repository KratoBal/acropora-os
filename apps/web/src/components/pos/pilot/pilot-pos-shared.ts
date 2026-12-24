import type { PosPaymentMethod } from "@acropora/types";

import { ApiError } from "@/lib/api/client";

export const POS_PAYMENT_METHOD_LABEL: Record<PosPaymentMethod, string> = {
  CASH: "Pénztárgép",
  CARD: "Kártya",
  TRANSFER: "Utalás",
  CASH_DESK: "Kassza",
};

/** A kérés kulcsa: a szerver ebből tudja, hogy az ismétlés (egy elveszett válasz után) ugyanaz a művelet, nem egy második. */
export function newPosRequestKey(prefix: string): string {
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${id}`;
}

const REFUSED = new Set([400, 404, 409, 422]);

/**
 * THE SERVER REFUSED WHAT WAS ASKED, so it was not recorded, and a corrected request may go with a new key.
 *
 * Everything else is a LOST ANSWER: the request may have been recorded, and only the same one may be sent again, with its key. That
 * holds for a broken connection (`apiRequest` gives it as an `ApiError` with status 0, not as a `TypeError`), for 5xx, and for 401,
 * 403, 408 and 429: refusing the retry, they say nothing about the first request (barracuda, #3671).
 */
export function posRequestRefused(cause: unknown): cause is ApiError {
  return cause instanceof ApiError && REFUSED.has(cause.status);
}

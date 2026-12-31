import type { PosPaymentMethod } from "@acropora/types";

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

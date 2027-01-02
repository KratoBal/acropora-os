import type {
  WebshopLineTotalLimits,
  WebshopOrderDetail,
  WebshopOrderStatus,
} from "@acropora/types";

import { forints } from "./webshop-order-card-payment.rules.js";

/**
 * A TÉTELMŰVELETEK SZABÁLYAI (Rendelések, 6. PR; a prompt 12. pontja: mennyiség,
 * csere, törlés soronként). A Kiszállítás előtt a tételművelet csak
 * előkészít: a rendelés összege változik, a levonás a Kiszállításkor megy,
 * a csökkentett összegre (acrobot 26310, 1. döntés; commerce #482).
 */

/** Ezekben az állapotokban módosíthatók a tételek: a Kiszállítás előtt. */
const EDITABLE: readonly WebshopOrderStatus[] = [
  "pending_processing",
  "confirmed",
  "stocking",
];

/**
 * Miért NEM módosíthatók most a tételek; `null`, ha módosíthatók. A kiállított
 * számla és a feladott csomag a rendelés régi összegét viseli: a tétel csak
 * azok rendezése után változhat. A számla-VÁZLAT nem akadály, a kiállítás a
 * rendelésből újraírja.
 */
export function lineEditRefusal(input: {
  status: WebshopOrderStatus | null;
  invoice: WebshopOrderDetail["invoice"];
  parcel: WebshopOrderDetail["parcel"];
  /** The order's invoice was storno'd: the next one is made from the same lines. */
  cancelledInvoice?: WebshopOrderDetail["cancelledInvoice"];
}): string | null {
  if (!input.status || !EDITABLE.includes(input.status))
    return "A tételek a Kiszállítás előtt módosíthatók.";
  if (input.invoice?.status === "ISSUED" || input.invoice?.status === "ISSUING")
    return "A számla már ki van állítva: a tétel nem módosítható.";
  if (input.cancelledInvoice)
    return "A rendelés korábbi számláját sztornózták. A tételek ettől nem módosíthatók: az új számla ugyanezekkel a tételekkel készül.";
  if (input.parcel)
    return "A csomag már fel van adva: a tétel csak a csomag lemondása után módosítható.";
  return null;
}

/**
 * WHAT THE MONEY ALREADY IN LETS THE TOTAL BECOME; `undefined` if it decides nothing. Above it nothing would collect the rest: the
 * shop refuses it for a captured card itself, but knows nothing of a transfer the OS recorded, and an order its credits paid in full
 * has no payment that could take a new amount. Up to it the total may always go back: a slipped price must have a way out.
 *
 * A TRANSFER PAID IN FULL HOLDS FROM BELOW TOO: the invoice is issued only for exactly the received sum (`requireTransferGross`),
 * so a cheaper order would have no invoice, no parcel and no dispatch.
 */
export function lineTotalLimits(input: {
  total: number;
  payment: WebshopOrderDetail["payment"];
  transferReceipt: { amount: string; advance: boolean } | null;
  balanceReceipt: { amount: string } | null;
  externalPaid: boolean;
}): WebshopLineTotalLimits | undefined {
  const { payment, transferReceipt: receipt, balanceReceipt: balance } = input;
  const rest = "A többletre új rendelés kell.";
  if (receipt?.advance && !balance)
    return {
      max: null,
      over: `A rendelés előlege már megérkezett: a végösszeg nem nőhet. ${rest}`,
      paid: Number(receipt.amount),
    };
  if (receipt) {
    const received = Number(receipt.amount) + Number(balance?.amount ?? 0);
    return {
      max: received,
      over: `A rendelés utalása már megérkezett (${forints(received)} Ft): a végösszeg ennél több nem lehet. ${rest}`,
      min: received,
      under: `A rendelés utalása már megérkezett (${forints(received)} Ft): kisebb végösszegről a számla nem állítható ki, ezért a végösszeg nem csökkenthető.`,
    };
  }
  if (input.externalPaid)
    return {
      max: null,
      over: `A rendelés utalása már megérkezett: a végösszeg nem nőhet. ${rest}`,
      min: input.total,
      under:
        "A rendelés utalása már megérkezett, és a számlája ki van egyenlítve: a végösszeg nem csökkenthető.",
    };
  if (payment?.paidByCredits)
    return {
      max: null,
      over: `A rendelést ajándékkártya vagy hűségpont fizette ki, nincs fizetés, ami a többletet beszedné. ${rest}`,
    };
  // while the hold waits, money paid on top by link does not cap the total: more can still be asked for
  if ((payment?.captured ?? 0) > 0 && payment?.state !== "AUTHORIZED") {
    const kept = payment!.captured - payment!.refunded;
    return {
      max: kept,
      over: `A fizetés már le van vonva (${forints(kept)} Ft): a végösszeg ennél több nem lehet. ${rest}`,
      paid: kept,
    };
  }
  return undefined;
}

/**
 * THE RATE A LINE NAMED BY HAND WILL GET (card 551c792e, 2): the shop puts its default rate on it, and the goods of the order carry that.
 * Where they do not agree the page does not guess.
 */
export function customLineVatRateOf(
  items: readonly { tax_lines?: { rate: number }[] | null }[],
): number | undefined {
  const rates = new Set(
    items.flatMap((item) => (item.tax_lines ?? []).map((line) => line.rate)),
  );
  return rates.size === 1 ? [...rates][0] : undefined;
}

/** A hand-set price in the order's history: what, from what to what, who. */
export function linePriceText(trace: {
  kind: "price" | "add";
  title: string;
  quantity: number | null;
  price: { from: number | null; to: number };
  by: string | null;
}): string {
  const { from, to } = trace.price;
  const what =
    trace.kind === "price"
      ? `Ár módosítva: ${trace.title}, ${from === null ? "" : `${forints(from)} Ft → `}${forints(to)} Ft`
      : `Tétel hozzáadva: ${trace.title}, ${trace.quantity ?? "?"} db × ${forints(to)} Ft${from === null || from === to ? "" : ` (bolti ár: ${forints(from)} Ft)`}`;
  return [what, trace.by].filter(Boolean).join(" · ");
}

/**
 * A SZÉTBONTÁS KÉRÉSE AZ ADATLAP SORAIHOZ MÉRVE (kártya 0a14f739 C/3). A
 * webshop ugyanezt elutasítja (422), de a kezelő itt a saját sorainak nevével
 * kapja meg az okot, és a hibás kérés el sem indul. Ami nem bontás: üres
 * kijelölés, és minden tétel teljes mennyisége (üres rendelés maradna).
 */
export function splitRequestRefusal(
  lines: readonly { id: string; title: string; quantity: number }[],
  wanted: readonly { itemId: string; quantity: number }[],
): string | null {
  if (!wanted.length) return "Jelölj ki legalább egy tételt a bontáshoz.";
  const seen = new Set<string>();
  for (const item of wanted) {
    const line = lines.find((candidate) => candidate.id === item.itemId);
    if (!line || seen.has(item.itemId))
      return "A kijelölt tétel nincs a rendelésen: töltsd újra az oldalt.";
    seen.add(item.itemId);
    if (
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > line.quantity
    )
      return `${line.title}: 1 és ${line.quantity} közötti mennyiség bontható.`;
  }
  const whole = lines.every(
    (line) =>
      wanted.find((item) => item.itemId === line.id)?.quantity ===
      line.quantity,
  );
  return whole
    ? "Minden tétel teljes mennyisége nem bontás: az eredeti rendelésben maradnia kell valaminek."
    : null;
}

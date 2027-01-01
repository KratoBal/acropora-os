import type { WebshopOrderDetail, WebshopOrderStatus } from "@acropora/types";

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
 * WHY THE ORDER CANNOT COST MORE NOW; `null` if it can. Once the money is in there is nothing that would collect the rest:
 * the shop refuses it for a captured card itself, but knows nothing of a transfer the OS recorded, and an order its credits
 * paid in full has no payment that could take a new amount. A lower total stays allowed, as before.
 */
export function lineIncreaseRefusal(input: {
  payment: WebshopOrderDetail["payment"];
  transferReceipt: unknown;
  externalPaid: boolean;
}): string | null {
  if (input.transferReceipt || input.externalPaid)
    return "A rendelés utalása már megérkezett: a végösszeg nem nőhet. A többletre új rendelés kell.";
  if (input.payment?.paidByCredits)
    return "A rendelést ajándékkártya vagy hűségpont fizette ki, nincs fizetés, ami a többletet beszedné. A többletre új rendelés kell.";
  if ((input.payment?.captured ?? 0) > 0)
    return "A kártyás fizetés már le van vonva: a végösszeg nem nőhet. A többletre új rendelés kell.";
  return null;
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

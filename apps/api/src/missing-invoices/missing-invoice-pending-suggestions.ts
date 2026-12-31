import type { MissingInvoicePendingSuggestion } from "@acropora/types";

import { nameSigns, senderDomain } from "./collection/invoice-corroboration.js";
import { normalizeName } from "./missing-invoice-matching.js";

/**
 * A JAVASOLT SZÁMLÁK KÖZÖTT VÁRÓ DOKUMENTUM JELZÉSE A HIÁNYZÓ SZÁMLÁK SORÁN (kártya 3e166786, acrobot 64151, J1). A begyűjtés a nem kötött,
 * számlának látszó PDF-et `UNASSIGNED` (vagy a Jev javaslataként `SUGGESTED`) állapotban tárolja, és ember hagyja jóvá a Javasolt számlák
 * lapon; addig nem jelölt (`candidatesWithExclusions`: `reviewState: null`). Ez a szabály marad. A sor csak MEGMUTATJA, hogy van ilyen
 * dokumentum, és hova kell menni érte (Aquarioom FA00009368: a számla megjött, a sor mégis "Nem párosodott" volt, és semmi nem mondta meg,
 * hol vár). NEM KÖT, és nem tesz jelöltté semmit.
 *
 * KÉT JEL, BÁRMELYIK ELÉG A JELZÉSHEZ (egy jelzés nem döntés, egy fölösleges sor olcsóbb, mint egy elveszett számla):
 *   AMOUNT  a dokumentum olvasott bruttója és pénzneme fillérre a terhelés könyvelt vagy eredeti (deviza) összege;
 *   SENDER  a terhelés partnerének első jellemző szava a feladó tartományában áll (a begyűjtés `corroboratedBy` feladó-jele, ugyanazzal a
 *           szóválasztással: négybetűs, nem általános szó).
 * Az időablak a terhelés napja körül, mindkét irányban `WINDOW_DAYS` (a számla jöhet a fizetés előtt és után is).
 */
export const WINDOW_DAYS = 60;
/** Egy sorra legfeljebb ennyi: a jelzés útmutatás, nem lista. */
export const MAX_HINTS = 3;

export interface PendingSuggestionDocument {
  id: string;
  reviewState: string | null;
  fileName: string;
  sender: string | null;
  receivedAt: Date | null;
  createdAt: Date;
  textReading: unknown;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const cents = (amount: string | number): number | null => {
  const value = Number(amount);
  return Number.isFinite(value) ? Math.round(value * 100) : null;
};

function reading(document: Pick<PendingSuggestionDocument, "textReading">): {
  gross: string | null;
  currency: string | null;
  supplier: string | null;
} {
  const r =
    document.textReading && typeof document.textReading === "object"
      ? (document.textReading as Record<string, unknown>)
      : {};
  const gross =
    typeof r.gross === "string" || typeof r.gross === "number"
      ? String(r.gross)
      : null;
  const currency =
    typeof r.currency === "string" && r.currency.trim()
      ? r.currency.trim().toUpperCase()
      : null;
  const name = [r.supplierName, r.sellerName].find(
    (value): value is string => typeof value === "string" && !!value.trim(),
  );
  return { gross, currency, supplier: name ?? null };
}

/**
 * A JAVASLAT ÉS A TERHELÉS KÉT JELE KÜLÖN (acrobot 64552: a lista elejére az megy, amelyiknek a szállítója ÉS összege is egyezik egy nyitott terheléssel). Ugyanaz az
 * ablak és ugyanaz a két jel, mint a `pendingSuggestionsFor`-nál; `inWindow` hamis, ha a dokumentum a terhelés napjától `WINDOW_DAYS`-nál távolabb érkezett.
 * A SZÁLLÍTÓ KÉT HELYRŐL ISMERHETŐ FEL (kártya 448a20e7): a feladó tartományából, vagy a PDF-ből olvasott eladó nevéből (egy továbbított levél feladója nem a szállító).
 */
export function pairSignals(
  item: {
    bookingDate: string;
    partner: string | null;
    amount: string;
    currency: string;
    original: { amount: string; currency: string } | null;
  },
  document: Pick<
    PendingSuggestionDocument,
    "sender" | "receivedAt" | "createdAt" | "textReading"
  >,
): { inWindow: boolean; byAmount: boolean; bySupplier: boolean } {
  const booked = new Date(`${item.bookingDate}T00:00:00Z`).getTime();
  const day = (document.receivedAt ?? document.createdAt).getTime();
  const inWindow = Math.abs(day - booked) <= WINDOW_DAYS * DAY_MS;
  const amounts = [
    { amount: item.amount, currency: item.currency },
    ...(item.original ? [item.original] : []),
  ].map((a) => ({
    cents: cents(a.amount),
    currency: a.currency.toUpperCase(),
  }));
  const { gross, currency, supplier } = reading(document);
  const grossCents = gross === null ? null : cents(gross);
  const byAmount =
    grossCents !== null &&
    grossCents > 0 &&
    currency !== null &&
    amounts.some((a) => a.cents === grossCents && a.currency === currency);
  const sign = item.partner ? nameSigns(item.partner, normalizeName)[0] : null;
  const domain = senderDomain(document.sender);
  return {
    inWindow,
    byAmount,
    bySupplier: Boolean(
      sign &&
      (domain?.includes(sign) ||
        (supplier && normalizeName(supplier).split(" ").includes(sign))),
    ),
  };
}

export function pendingSuggestionsFor(
  item: {
    bookingDate: string;
    partner: string | null;
    amount: string;
    currency: string;
    original: { amount: string; currency: string } | null;
  },
  documents: readonly PendingSuggestionDocument[],
): MissingInvoicePendingSuggestion[] {
  const booked = new Date(`${item.bookingDate}T00:00:00Z`).getTime();
  const amounts = [
    { amount: item.amount, currency: item.currency },
    ...(item.original ? [item.original] : []),
  ].map((a) => ({
    cents: cents(a.amount),
    currency: a.currency.toUpperCase(),
  }));
  const sign = item.partner ? nameSigns(item.partner, normalizeName)[0] : null;
  const hints: MissingInvoicePendingSuggestion[] = [];
  for (const document of documents) {
    if (
      document.reviewState !== "UNASSIGNED" &&
      document.reviewState !== "SUGGESTED"
    )
      continue;
    const day = (document.receivedAt ?? document.createdAt).getTime();
    if (Math.abs(day - booked) > WINDOW_DAYS * DAY_MS) continue;
    const { gross, currency } = reading(document);
    const grossCents = gross === null ? null : cents(gross);
    const byAmount =
      grossCents !== null &&
      grossCents > 0 &&
      currency !== null &&
      amounts.some((a) => a.cents === grossCents && a.currency === currency);
    const domain = senderDomain(document.sender);
    const bySender = Boolean(sign && domain && domain.includes(sign));
    if (!byAmount && !bySender) continue;
    hints.push({
      documentId: document.id,
      state: document.reviewState,
      fileName: document.fileName,
      sender: document.sender,
      receivedAt: (document.receivedAt ?? document.createdAt).toISOString(),
      gross,
      currency,
      match: byAmount ? "AMOUNT" : "SENDER",
    });
  }
  // az összeg-egyezés előre, azon belül a terheléshez közelebbi
  return hints
    .sort(
      (a, b) =>
        (a.match === "AMOUNT" ? 0 : 1) - (b.match === "AMOUNT" ? 0 : 1) ||
        Math.abs(new Date(a.receivedAt).getTime() - booked) -
          Math.abs(new Date(b.receivedAt).getTime() - booked),
    )
    .slice(0, MAX_HINTS);
}

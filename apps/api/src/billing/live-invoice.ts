import type { Prisma } from "@acropora/database";

/**
 * WHICH OUTGOING DOCUMENT MAY BE MARKED AS PAID by a cash-on-delivery settlement: an issued invoice that was not stornoed (or is
 * not being stornoed) and that Számlázz.hu does not have as cancelled (`cancelled-outside.ts`, asked by the caller). One rule for
 * the GLS and the Foxpost approval, so the two cannot drift apart.
 */

/** A kifizetettnek jelölhető kimenő bizonylatok: a számla fajtái; a sztornó, a helyesbítő és a díjbekérő nem. */
export const LIVE_DOCUMENT_TYPES = [
  "INVOICE",
  "FINAL_INVOICE",
  "ADVANCE_INVOICE",
] as const;

export const INVOICE_LIVENESS_SELECT = {
  documentType: true,
  status: true,
  // a sztornó, ami erre a számlára mutat: kiállított vagy kiállítás alatt álló sztornó kiveszi a számlát (mint a webshop élő számlái)
  correctionInvoices: {
    where: {
      documentType: "STORNO",
      status: { in: ["ISSUED", "ISSUING"] },
    },
    select: { id: true },
    take: 1,
  },
} satisfies Prisma.InvoiceSelect;

/** `isLiveInvoice` as a query filter, for a caller that wants only the live rows. */
export const LIVE_INVOICE_WHERE = {
  status: "ISSUED",
  documentType: { in: [...LIVE_DOCUMENT_TYPES] },
  correctionInvoices: {
    none: {
      documentType: "STORNO",
      status: { in: ["ISSUED", "ISSUING"] },
    },
  },
} satisfies Prisma.InvoiceWhereInput;

/** By the OS's own rows only; a cancellation known only from Számlázz.hu is not seen here. */
export function isLiveInvoice(invoice: {
  documentType: string;
  status: string;
  correctionInvoices: readonly unknown[];
}): boolean {
  return (
    invoice.status === "ISSUED" &&
    (LIVE_DOCUMENT_TYPES as readonly string[]).includes(invoice.documentType) &&
    invoice.correctionInvoices.length === 0
  );
}

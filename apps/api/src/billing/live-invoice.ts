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

/**
 * The storno that takes an invoice out, as a filter on its `correctionInvoices`: issued, or still being issued (outcome unknown),
 * as for the webshop's live invoices. The callers write the fields they read at their own query, where the schema guard sees them.
 */
export const STANDING_STORNO = {
  documentType: "STORNO",
  status: { in: ["ISSUED", "ISSUING"] },
} satisfies Prisma.InvoiceWhereInput;

/** `isLiveInvoice` as a query filter, for a caller that wants only the live rows. */
export const LIVE_INVOICE_WHERE = {
  status: "ISSUED",
  documentType: { in: [...LIVE_DOCUMENT_TYPES] },
  correctionInvoices: { none: STANDING_STORNO },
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

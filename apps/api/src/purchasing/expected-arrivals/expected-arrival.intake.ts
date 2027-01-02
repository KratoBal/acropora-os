import type { SupplierInvoiceImportResult } from "@acropora/types";

import {
  isPaymentReminderText,
  normalizeVatId,
  supplierTaxKey,
} from "../supplier-invoice-import/supplier-invoice-import.common.js";
import type { SupplierPdfAdapter } from "../supplier-invoice-import/supplier-pdf-adapter.js";

/**
 * WHAT AN ARRIVED DOCUMENT OPENS OR JOINS (Várható beérkezések).
 *
 * One expected arrival is one supplier ORDER: the proforma opens it, the
 * invoice arrives to the same one, and the order number ties them together
 * (Aquarioom, measured by nautilus: both documents' first line is
 * "AQUARIOOM Order n° 13858"). Without an order number, the invoice number
 * is the key. The supplier's key is its normalised VAT id, or its name when
 * the document carries none.
 *
 * The order number and the document kind come from the adapter
 * (`orderReference`, `documentKind`, #1235); both are optional, so an adapter
 * that does not give them yields an invoice keyed by its number.
 */

export interface ArrivalIdentity {
  supplierKey: string;
  arrivalKey: string;
  supplierName: string;
  kind: "INVOICE" | "PROFORMA";
  orderReference: string | null;
  invoiceNumber: string | null;
}

export function arrivalIdentity(
  result: SupplierInvoiceImportResult,
): ArrivalIdentity | null {
  const kind = result.documentKind === "PROFORMA" ? "PROFORMA" : "INVOICE";
  const orderReference = result.orderReference?.trim() || null;
  const invoiceNumber = result.invoiceNumber?.trim() || null;
  const supplierName = result.supplier.name?.trim() || "";
  const supplierKey =
    normalizeVatId(result.supplier.vatId) ??
    (supplierName.toLowerCase() || null);

  if (!supplierKey) return null;
  // A proforma's number is not the invoice's: only an order number ties it.
  const arrivalKey = orderReference
    ? `order:${orderReference}`
    : kind === "INVOICE" && invoiceNumber
      ? `invoice:${invoiceNumber}`
      : null;
  if (!arrivalKey) return null;

  return {
    supplierKey,
    arrivalKey,
    supplierName: supplierName || supplierKey,
    kind,
    orderReference,
    invoiceNumber: kind === "INVOICE" ? invoiceNumber : null,
  };
}

/**
 * What an invoice SAYS, for telling a re-sent copy from a corrected one: the
 * header figures and every line, not the bytes. A reminder re-attaches the
 * same invoice (De Jong's finance@, nautilus measured 8), possibly as a new
 * file; a corrected invoice keeps its number and changes a line (Marine
 * Aquatics 32600434, 2026-06-18: the "UPDATED INVOICE" 15 minutes later has
 * one more line, 180 -> 254 EUR).
 */
export function documentContent(
  result: SupplierInvoiceImportResult | null | undefined,
): string {
  if (!result) return "";
  return JSON.stringify([
    result.invoiceDate,
    result.currency,
    result.netTotal,
    result.lines.map((line) => [
      line.supplierSku,
      line.description,
      line.quantity,
      line.unitNet,
      line.discountPercent,
      line.lineNet,
    ]),
  ]);
}

/** The error code a document waits with (see `DocumentPlacement`). */
export const SENDER_NOT_VERIFIED = "SENDER_NOT_VERIFIED";

export interface PlacedDocument {
  sha256: string;
  kind: "INVOICE" | "PROFORMA" | null;
  invoiceNumber: string | null;
  /** `documentContent` of its reading. */
  content: string;
  /** When the mail arrived: the later mail is the newer document. */
  receivedAt: Date;
  /** False when nobody vouches for the sender: neither Gmail nor a person. */
  trusted: boolean;
}

/**
 * - READ: a new document on the arrival; `supersedes` lists the earlier READ
 *   documents it replaces (by their index in `existing`).
 * - DUPLICATE: the same bytes, or the same kind, number and content, as ANY
 *   version already kept: a reminder that re-attaches the original after its
 *   correction is a copy, not a newer version.
 * - SUPERSEDED: a corrected version of it is already on the arrival, from a
 *   LATER mail. The mailbox lists the newest mail first, so a correction is
 *   often read before its original: the order of reading decides nothing.
 * - LATE_CORRECTION: a different version of an invoice whose arrival is no
 *   longer open (booked): it replaces nothing, the list shows it.
 * - SENDER_NOT_VERIFIED: nobody vouches for the sender, and the arrival
 *   already has a document of this kind. It waits beside it for a person: the
 *   editor opens with the newest invoice, so ANY second one would take its
 *   place, with another number too.
 */
export type DocumentPlacement =
  | { status: "READ"; supersedes: number[] }
  | {
      status:
        "DUPLICATE" | "SUPERSEDED" | "LATE_CORRECTION" | "SENDER_NOT_VERIFIED";
    };

/**
 * Where an arrived document goes (acrobot's decision, 2026-09-30 10:42): an
 * invoice with the same number and DIFFERENT content replaces the earlier
 * one while the arrival is open; on a booked arrival it replaces nothing and
 * is flagged. The same content is still a duplicate.
 */
export function placeDocument(
  incoming: PlacedDocument,
  existing: readonly PlacedDocument[],
  arrivalOpen: boolean,
): DocumentPlacement {
  const sameNumber = (document: PlacedDocument) =>
    document.kind === incoming.kind &&
    incoming.invoiceNumber !== null &&
    document.invoiceNumber === incoming.invoiceNumber;
  const sameFile = (document: PlacedDocument) =>
    document.sha256 === incoming.sha256;
  const copies = existing.filter(
    (document) =>
      sameFile(document) ||
      (sameNumber(document) && document.content === incoming.content),
  );
  // a vouched document is no copy of an unvouched one: it stands in its place, though a person set that one aside.
  // Unless a vouched version came after that one: then it is the original sent again, and the correction stays.
  const corrected = (copy: PlacedDocument) =>
    existing.some(
      (document) =>
        document.trusted &&
        sameNumber(document) &&
        document.receivedAt.getTime() > copy.receivedAt.getTime(),
    );
  const standing =
    arrivalOpen && incoming.trusted
      ? copies.filter((document) => document.trusted || corrected(document))
      : copies;
  if (standing.length > 0) return { status: "DUPLICATE" };

  // every kept version counts; replacing an already replaced one is a no-op
  const versions = existing
    .map((document, index) => ({ document, index }))
    .filter(({ document }) => sameNumber(document) || sameFile(document));
  if (!arrivalOpen)
    return versions.length > 0
      ? { status: "LATE_CORRECTION" }
      : { status: "DUPLICATE" };
  if (
    versions.some(
      ({ document }) =>
        // an unvouched later version does not outrank this one
        document.trusted &&
        document.receivedAt.getTime() > incoming.receivedAt.getTime(),
    )
  )
    return { status: "SUPERSEDED" };
  if (
    !incoming.trusted &&
    existing.some((document) => document.kind === incoming.kind)
  )
    return { status: "SENDER_NOT_VERIFIED" };
  return { status: "READ", supersedes: versions.map(({ index }) => index) };
}

/**
 * The supplier a document's tax id names: the one non-deleted supplier whose
 * tax number gives the same `supplierTaxKey`, else null (none, or two).
 *
 * The same key the Jev gate uses: a foreign VAT id however written, and a
 * Hungarian tax number in any of its forms ("14116380-2-06", "HU14116380").
 * The earlier `normalizeVatId` match gave null for every Hungarian domestic
 * number, and missed a supplier recorded that way.
 */
export function supplierIdByTaxKey(
  vatId: string | null | undefined,
  suppliers: readonly { id: string; taxNumber: string | null }[],
): string | null {
  const wanted = supplierTaxKey(vatId);
  if (!wanted) return null;
  const matches = suppliers.filter(
    (supplier) => supplierTaxKey(supplier.taxNumber) === wanted,
  );
  return matches.length === 1 ? matches[0]!.id : null;
}

/** The senders the PDF adapters name (`SupplierPdfAdapter.senders`, #1235). */
export function adapterSenders(
  adapters: readonly Pick<SupplierPdfAdapter, "senders">[],
): string[] {
  return adapters.flatMap((adapter) => adapter.senders ?? []);
}

/**
 * DOES A FILE THE READER REFUSED STAY KEPT (as a FAILED document, with its
 * bytes)? Yes, except a PDF no adapter recognises from a shared invoicing
 * platform (`SHARED_INVOICE_PLATFORM_SENDERS`, Exact Online): that address
 * sends every issuer's invoices, so such a PDF is another issuer's, not a
 * watched supplier's that failed. Any other refusal (a credit note, a
 * proforma) means an adapter did recognise it, and it is kept as before.
 */
export function keepsUnreadFile(
  sender: string | null,
  errorCode: string,
  sharedSenders: readonly string[],
): boolean {
  if (errorCode !== "PDF_LAYOUT_UNKNOWN") return true;
  const address = sender?.trim().toLowerCase();
  return !address || !sharedSenders.includes(address);
}

/** An attachment of a supplier mail, as the client hands it over. */
export interface MailFile {
  fileName: string;
  buffer: Buffer;
}

/**
 * IS THIS XML A CII E-INVOICE: its root element is `CrossIndustryInvoice`,
 * with any namespace prefix. Only the start of the file is read: the root
 * stands there, and a large non-invoice XML is not parsed for it.
 */
export function isCiiXml(buffer: Buffer): boolean {
  const head = buffer.subarray(0, 4096).toString("utf8");
  return /<(?:[\w-]+:)?CrossIndustryInvoice[\s>/]/.test(head);
}

/**
 * WHICH ATTACHMENTS OF A MAIL ARE READ AS THE INVOICE (acrobot's decision,
 * 2026-09-30).
 *
 * A supplier can send the same invoice twice in one mail: as an e-invoice XML
 * and as a PDF (CoralSands does, with every invoice, and even the PDF twice).
 * The XML wins: it is the invoice's own data, the PDF only its picture, and
 * reading both would make two documents of one invoice. The XML counts only
 * when it IS a CII invoice: another XML in the mail (a delivery note, a
 * catalogue) must not push the PDF out. Without such an XML, the PDFs, as
 * before.
 */
export function invoiceFiles(message: {
  pdfs: readonly MailFile[];
  xmls: readonly MailFile[];
}): { source: "XML" | "PDF"; files: MailFile[] } {
  const invoices = message.xmls.filter((xml) => isCiiXml(xml.buffer));
  return invoices.length
    ? { source: "XML", files: invoices }
    : { source: "PDF", files: [...message.pdfs] };
}

/**
 * A PAYMENT REMINDER IS NOT AN ARRIVAL (Balázs, 2026-09-30 12:23 UTC,
 * message_id 1554831001858080882). A supplier's reminder often carries the
 * original invoice beside the reminder itself (De Jong: "First reminder
 * 11069-<no>.pdf" and "inv<no>.pdf"), and reading that invoice opened an
 * arrival for goods long received. A mail is a reminder when its subject or
 * any attachment's name says so; then none of its files is read.
 */
export function isPaymentReminder(message: {
  subject: string | null;
  pdfs: readonly MailFile[];
  xmls: readonly MailFile[];
}): boolean {
  return (
    isPaymentReminderText(message.subject) ||
    [...message.pdfs, ...message.xmls].some((file) =>
      isPaymentReminderText(file.fileName),
    )
  );
}

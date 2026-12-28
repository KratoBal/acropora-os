import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { UnasOrderDetail } from "@acropora/types";

import { issuedPdfKey } from "../../billing/issued-pdf-key.js";
import { assertStorageKeyMatches } from "../../service-assets/document-store/document-storage-key.js";
import type {
  DocumentKey,
  DocumentStore,
} from "../../service-assets/document-store/document-store.js";
import { DOCUMENT_STORE } from "../../service-assets/document-store/document-store.provider.js";

export interface StoredInvoicePdf {
  invoiceId: string;
  invoiceNumber: string;
  storedKey: string;
  key: DocumentKey;
}

/**
 * THE INVOICE PDFS WE KEEP FOR ONE OLD WEBSHOP ORDER (16e1caf1, 33d62d78). The order page only showed the cmfx link, so a PDF we
 * had already stored could not be opened, and the page would lose the invoice the day the cmfx subscription ends.
 *
 * A webshop invoice's PDF hangs in one of two places: on the order's own mirror row (`Invoice`, source UNAS; the `--unas-link`
 * filler, only for a number without an external twin), or on the external row of the same number (`ExternalBillingDocument`: the
 * cmfx letter or the NAV row). The numbers match as in the filler: whitespace out, upper case. The mirror row's own PDF wins.
 */
export async function storedInvoicePdfsOfOrder(
  orderId: string,
): Promise<StoredInvoicePdf[]> {
  const rows = await prisma.$queryRaw<
    {
      invoiceId: string;
      invoiceNumber: string;
      ownKey: string | null;
      externalId: string | null;
      externalKey: string | null;
    }[]
  >`
    SELECT i."id" AS "invoiceId", i."invoiceNumber", i."pdfStorageKey" AS "ownKey",
      e."id" AS "externalId", e."pdfStorageKey" AS "externalKey"
    FROM "Invoice" i
    LEFT JOIN LATERAL (
      SELECT d."id", d."pdfStorageKey" FROM "ExternalBillingDocument" d
      WHERE d."pdfStorageKey" IS NOT NULL
        AND upper(regexp_replace(d."documentNumber", '[[:space:]]', '', 'g'))
          = upper(regexp_replace(i."invoiceNumber", '[[:space:]]', '', 'g'))
      ORDER BY d."id" LIMIT 1
    ) e ON true
    WHERE i."salesOrderId" = ${orderId}
      AND i."source" = 'UNAS'
      AND i."direction" = 'OUTBOUND'
      AND i."invoiceNumber" IS NOT NULL
      AND (i."pdfStorageKey" IS NOT NULL OR e."id" IS NOT NULL)`;
  return rows.map(
    ({ invoiceId, invoiceNumber, ownKey, externalId, externalKey }) =>
      ownKey
        ? {
            invoiceId,
            invoiceNumber,
            storedKey: ownKey,
            key: issuedPdfKey({ id: invoiceId, pdfStorageKey: ownKey }),
          }
        : {
            invoiceId,
            invoiceNumber,
            storedKey: externalKey!,
            key: {
              owner: "external-invoice" as const,
              ownerId: externalId!,
              documentId: externalKey!.split("/").pop() ?? "",
            },
          },
  );
}

/**
 * The order's mirrored invoices whose EXTERNAL row (Számlázz.hu or NAV, the same number) is cancelled. UNAS does not say it: the
 * cancelled invoice's number and link stay on the order, with the same status as a valid one's (33d62d78, measured 2026-12-28).
 */
export async function cancelledInvoiceIdsOfOrder(
  orderId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT i."id" FROM "Invoice" i
    WHERE i."salesOrderId" = ${orderId}
      AND i."source" = 'UNAS'
      AND i."direction" = 'OUTBOUND'
      AND EXISTS (
        SELECT 1 FROM "ExternalBillingDocument" d
        WHERE d."cancelled"
          AND upper(regexp_replace(d."documentNumber", '[[:space:]]', '', 'g'))
            = upper(regexp_replace(i."invoiceNumber", '[[:space:]]', '', 'g')))`;
  return rows.map((row) => row.id);
}

@Injectable()
export class UnasOrderInvoicePdfService {
  constructor(
    @Inject(DOCUMENT_STORE)
    private readonly documents: Pick<DocumentStore, "get">,
  ) {}

  /** The order's detail with `pdfAvailable` on the invoices whose PDF we keep, `cancelled` on the cancelled ones; nothing else changes. */
  async mark<T extends Pick<UnasOrderDetail, "id" | "invoices">>(
    order: T,
  ): Promise<T> {
    if (order.invoices.length === 0) return order;
    const [pdfs, cancelledIds] = await Promise.all([
      storedInvoicePdfsOfOrder(order.id),
      cancelledInvoiceIdsOfOrder(order.id),
    ]);
    const stored = new Set(pdfs.map((pdf) => pdf.invoiceId));
    const cancelled = new Set(cancelledIds);
    return {
      ...order,
      invoices: order.invoices.map((invoice) => ({
        ...invoice,
        ...(stored.has(invoice.id) ? { pdfAvailable: true as const } : {}),
        ...(cancelled.has(invoice.id) ? { cancelled: true as const } : {}),
      })),
    };
  }

  /** The stored PDF of ONE invoice of THIS order; an invoice of another order is not found here. */
  async read(
    orderId: string,
    invoiceId: string,
  ): Promise<{ bytes: Uint8Array; fileName: string }> {
    const pdf = (await storedInvoicePdfsOfOrder(orderId)).find(
      (row) => row.invoiceId === invoiceId,
    );
    if (!pdf)
      throw new NotFoundException("Ehhez a számlához nincs nálunk tárolt PDF.");
    assertStorageKeyMatches(pdf.storedKey, pdf.key);
    const bytes = await this.documents.get(pdf.key);
    if (!bytes)
      throw new NotFoundException("A PDF nem található a dokumentumtárban.");
    return { bytes, fileName: `${pdf.invoiceNumber}.pdf` };
  }
}

import type {
  ExpectedArrivalDetail,
  ExpectedArrivalListResponse,
  SupplierDocumentRereadResult,
  SupplierDocumentUnread,
  SupplierInvoiceMailSyncRunSummary,
  SupplierInvoiceMailSyncStatus,
} from "@acropora/types";
import { apiRequest } from "./client";

/** Várható beérkezések: a lista, egy tétel a szerkesztőnek, és a levél-behúzás. */
export const expectedArrivalsApi = {
  list(token: string, signal?: AbortSignal) {
    return apiRequest<ExpectedArrivalListResponse>(
      `/purchasing/expected-arrivals`,
      token,
      { signal },
    );
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<ExpectedArrivalDetail>(
      `/purchasing/expected-arrivals/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  syncStatus(token: string, signal?: AbortSignal) {
    return apiRequest<SupplierInvoiceMailSyncStatus>(
      `/purchasing/expected-arrivals/sync`,
      token,
      { signal },
    );
  },
  /** "Nem kell": a tétel lekerül a listáról; a `restore` visszaveszi. */
  dismiss(token: string, id: string) {
    return apiRequest<void>(
      `/purchasing/expected-arrivals/${encodeURIComponent(id)}/dismiss`,
      token,
      { method: "POST" },
    );
  },
  restore(token: string, id: string) {
    return apiRequest<void>(
      `/purchasing/expected-arrivals/${encodeURIComponent(id)}/restore`,
      token,
      { method: "POST" },
    );
  },
  /** Olvasatlan levélmellékletek: amit egyik illesztő sem olvasott be, és azóta senki nem kezelt. */
  unreadDocuments(token: string, signal?: AbortSignal) {
    return apiRequest<SupplierDocumentUnread[]>(
      `/purchasing/expected-arrivals/documents/unread`,
      token,
      { signal },
    );
  },
  /** Újraolvasás: a tárolt PDF újra az illesztőkön át (illesztő-javítás után); auditált. */
  reread(token: string, documentId: string) {
    return apiRequest<SupplierDocumentRereadResult>(
      `/purchasing/expected-arrivals/documents/${encodeURIComponent(documentId)}/reread`,
      token,
      { method: "POST" },
    );
  },
  /** A nem igazolt feladójú, döntésre váró változat elvetése: nem ír felül semmit; auditált. */
  rejectDocument(token: string, documentId: string) {
    return apiRequest<void>(
      `/purchasing/expected-arrivals/documents/${encodeURIComponent(documentId)}/reject`,
      token,
      { method: "POST" },
    );
  },
  sync(token: string) {
    return apiRequest<SupplierInvoiceMailSyncRunSummary>(
      `/purchasing/expected-arrivals/sync`,
      token,
      { method: "POST" },
    );
  },
};

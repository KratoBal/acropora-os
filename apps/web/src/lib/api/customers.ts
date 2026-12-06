import {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
  type OwnedDocumentSummary,
  type PartnerDocumentRole,
} from "@acropora/types";
import type {
  CreateCustomerInput,
  CustomerDetail,
  CustomerListResponse,
  CustomerOrderListResponse,
  LoyaltyCardRequestResult,
  UpdateCustomerInput,
} from "@acropora/types";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";
import { API_PREFIX } from "./api-prefix";

export const customersApi = {
  list(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<CustomerListResponse>(`/customers?${query}`, token, {
      signal,
    });
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<CustomerDetail>(
      `/customers/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  create(token: string, input: CreateCustomerInput) {
    return apiRequest<CustomerDetail>("/customers", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /** The customer asked for the digital loyalty card: recorded, linked to the webshop customer, and the card mailed. */
  requestLoyaltyCard(token: string, id: string) {
    return apiRequest<LoyaltyCardRequestResult>(
      `/customers/${encodeURIComponent(id)}/loyalty-card`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customerRequested: true }),
      },
    );
  },
  /**
   * A vevő minden eddig kiadott Wallet letöltő linkjének visszavonása (B56, task b56-wallet-visszavonas): a levélben lévő Apple és
   * Google linkek ezután "nem érvényes" választ adnak. A telepített kártyát nem érinti. Jog: vevők kezelése.
   */
  revokeWalletLinks(token: string, id: string) {
    return apiRequest<{ revoked: boolean; walletLinkVersion: number }>(
      `/loyalty-wallet/customers/${encodeURIComponent(id)}/revoke-links`,
      token,
      { method: "POST" },
    );
  },
  /** A vevő rendelései (kártya 5cb844bf), a legújabb elöl, az adatlapjuk útjával. */
  orders(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<CustomerOrderListResponse>(
      `/customers/${encodeURIComponent(id)}/orders`,
      token,
      { signal },
    );
  },
  /** A vevő UNAS-pontegyenlegének frissítése (csak olvas a UNAS-ból, a tükröt írja). */
  refreshUnasPoints(token: string, id: string) {
    return apiRequest<{ balance: number; readAt: string }>(
      `/customers/${encodeURIComponent(id)}/unas-points/refresh`,
      token,
      { method: "POST" },
    );
  },
  update(token: string, id: string, input: UpdateCustomerInput) {
    return apiRequest<CustomerDetail>(
      `/customers/${encodeURIComponent(id)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /*
    THE PARTNER'S DOCUMENTS (t-20261204-dokumodell-tar, step 2): the contract and other files, on the customer row. The addresses are written out, not
    built with a helper: the route-similarity spec reads them from this file and cannot resolve a helper call inside a template.
  */
  documents(token: string, customerId: string, signal?: AbortSignal) {
    return apiRequest<{ items: OwnedDocumentSummary[] }>(
      `/customers/${encodeURIComponent(customerId)}/documents`,
      token,
      { signal },
    );
  },
  uploadDocuments(
    token: string,
    customerId: string,
    role: PartnerDocumentRole,
    files: File[],
  ) {
    const body = new FormData();
    body.append("role", role);
    // the same field name for every file: the server reads `FilesInterceptor("file")`
    for (const file of files) body.append("file", file);
    return apiRequest<OwnedDocumentSummary[]>(
      `/customers/${encodeURIComponent(customerId)}/documents`,
      token,
      { method: "POST", body },
    );
  },
  async downloadDocument(
    token: string,
    customerId: string,
    documentId: string,
  ) {
    const response = await fetch(
      `${API_PREFIX}/customers/${encodeURIComponent(customerId)}/documents/${encodeURIComponent(documentId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  async downloadDocumentThumbnail(
    token: string,
    customerId: string,
    documentId: string,
  ) {
    const response = await fetch(
      `${API_PREFIX}/customers/${encodeURIComponent(customerId)}/documents/${encodeURIComponent(documentId)}?${DOCUMENT_VARIANT_PARAM}=${DOCUMENT_THUMBNAIL_VARIANT}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  setDocumentCaption(
    token: string,
    customerId: string,
    documentId: string,
    caption: string | null,
  ) {
    return apiRequest<{ ok: true }>(
      `/customers/${encodeURIComponent(customerId)}/documents/${encodeURIComponent(documentId)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption }),
      },
    );
  },
  deleteDocument(token: string, customerId: string, documentId: string) {
    return apiRequest<{ removed: true; documentDeleted: boolean }>(
      `/customers/${encodeURIComponent(customerId)}/documents/${encodeURIComponent(documentId)}`,
      token,
      { method: "DELETE" },
    );
  },
};

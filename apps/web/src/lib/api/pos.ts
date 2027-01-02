import type {
  CreatePosInternalUseInput,
  CreatePosLoyaltyReversalInput,
  CreatePosReturnInput,
  CreatePosSaleInput,
  PosCustomerLookup,
  PosInternalUseListResponse,
  PosInternalUseResult,
  PosInternalUseSummaryResponse,
  PosLoyaltyReversalView,
  PosProductSearchResult,
  PosPaymentSummaryResponse,
  PosReturnLoyaltyIssue,
  PosReturnView,
  PosSaleDetail,
  PosSaleListResponse,
  PosSaleLoyaltyReversals,
  PosSaleResult,
  PosSaleReturns,
  PosWebshopOrders,
} from "@acropora/types";

import { apiRequest } from "./client";

export interface PosSaleListQuery {
  page?: number;
  pageSize?: number;
  createdFrom?: string;
  createdTo?: string;
}

function listQueryString(query: PosSaleListQuery): string {
  const params = new URLSearchParams();
  if (query.page) params.set("page", String(query.page));
  if (query.pageSize) params.set("pageSize", String(query.pageSize));
  if (query.createdFrom) params.set("createdFrom", query.createdFrom);
  if (query.createdTo) params.set("createdTo", query.createdTo);
  return params.toString();
}

/** The payment waits for a scanned code's answer too, and the scans behind it queue: a hung request must not stop the till. */
export const POS_PRODUCT_SEARCH_TIMEOUT_MS = 8_000;

/** The payment waits for this answer. The server waits 3 seconds for the shop, so a longer silence is a broken connection. */
export const POS_CUSTOMER_LOOKUP_TIMEOUT_MS = 8_000;

/** The server answers within 2 seconds whatever the shop does; a longer silence is a broken connection. */
export const POS_WEBSHOP_ORDERS_TIMEOUT_MS = 5_000;

export const posApi = {
  searchProducts(token: string, q: string) {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    return apiRequest<PosProductSearchResult[]>(
      `/pos/products?${params.toString()}`,
      token,
      { signal: AbortSignal.timeout(POS_PRODUCT_SEARCH_TIMEOUT_MS) },
    );
  },
  /** A vevő-mező: vevőszám szerint (a QR is ezt hordozza); 404, ha nincs ilyen. */
  lookupCustomer(token: string, number: string) {
    const params = new URLSearchParams({ number });
    return apiRequest<PosCustomerLookup>(
      `/pos/customers/lookup?${params.toString()}`,
      token,
      { signal: AbortSignal.timeout(POS_CUSTOMER_LOOKUP_TIMEOUT_MS) },
    );
  },
  createSale(token: string, input: CreatePosSaleInput) {
    return apiRequest<PosSaleResult>(`/pos/sales`, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  listSales(token: string, query: PosSaleListQuery) {
    return apiRequest<PosSaleListResponse>(
      `/pos/sales?${listQueryString(query)}`,
      token,
    );
  },
  paymentSummary(token: string, query: { from: string; to: string }) {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    return apiRequest<PosPaymentSummaryResponse>(
      `/pos/summary?${params.toString()}`,
      token,
    );
  },
  // a „Belső felhasználás” (kártya ec51e614): saját rekord, nem eladás
  createInternalUse(token: string, input: CreatePosInternalUseInput) {
    return apiRequest<PosInternalUseResult>(`/pos/internal-uses`, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  listInternalUses(token: string, query: PosSaleListQuery) {
    return apiRequest<PosInternalUseListResponse>(
      `/pos/internal-uses?${listQueryString(query)}`,
      token,
    );
  },
  // a budapesti napok belső felhasználása beszerzési értéken, az ár nélküli tételek külön (kártya ada14a7c)
  internalUseSummary(token: string, query: { from: string; to: string }) {
    const params = new URLSearchParams({ from: query.from, to: query.to });
    return apiRequest<PosInternalUseSummaryResponse>(
      `/pos/internal-uses/summary?${params.toString()}`,
      token,
    );
  },
  getSale(token: string, id: string) {
    return apiRequest<PosSaleDetail>(
      `/pos/sales/${encodeURIComponent(id)}`,
      token,
    );
  },
  // a pénztári visszavétel (0beddccf): az eladás nem változik, a visszavétel külön rekord
  saleReturns(token: string, id: string) {
    return apiRequest<PosSaleReturns>(
      `/pos/sales/${encodeURIComponent(id)}/returns`,
      token,
    );
  },
  returnSale(token: string, id: string, input: CreatePosReturnInput) {
    return apiRequest<PosReturnView>(
      `/pos/sales/${encodeURIComponent(id)}/returns`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  // a visszavétellel visszajáró pont, ami még nem ért a vevőhöz (3b24c63d)
  returnLoyaltyIssues(token: string) {
    return apiRequest<PosReturnLoyaltyIssue[]>(
      "/pos/returns/loyalty-issues",
      token,
    );
  },
  retryReturnLoyalty(token: string, returnId: string) {
    return apiRequest<PosReturnView>(
      `/pos/returns/${encodeURIComponent(returnId)}/loyalty/retry`,
      token,
      { method: "POST" },
    );
  },
  resolveReturnLoyalty(token: string, returnId: string, note: string) {
    return apiRequest<PosReturnView>(
      `/pos/returns/${encodeURIComponent(returnId)}/loyalty/resolve`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note }),
      },
    );
  },
  // az eladás pontja és visszavonásai (d21d0594): csak a pont, a pénz és a készlet nem változik
  saleLoyaltyReversals(token: string, id: string) {
    return apiRequest<PosSaleLoyaltyReversals>(
      `/pos/sales/${encodeURIComponent(id)}/loyalty-reversals`,
      token,
    );
  },
  reverseSaleLoyalty(
    token: string,
    id: string,
    input: CreatePosLoyaltyReversalInput,
  ) {
    return apiRequest<PosLoyaltyReversalView>(
      `/pos/sales/${encodeURIComponent(id)}/loyalty-reversals`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /** How many pieces the webshop keeps for its orders; the server waits 2 seconds for the shop. */
  webshopOrders(token: string, variantId: string) {
    return apiRequest<PosWebshopOrders>(
      `/pos/products/${encodeURIComponent(variantId)}/webshop-orders`,
      token,
      { signal: AbortSignal.timeout(POS_WEBSHOP_ORDERS_TIMEOUT_MS) },
    );
  },
};

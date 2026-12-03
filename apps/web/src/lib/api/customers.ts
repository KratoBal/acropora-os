import type {
  CreateCustomerInput,
  CustomerDetail,
  CustomerListResponse,
  CustomerOrderListResponse,
  LoyaltyCardRequestResult,
  UpdateCustomerInput,
} from "@acropora/types";
import { apiRequest } from "./client";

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
};

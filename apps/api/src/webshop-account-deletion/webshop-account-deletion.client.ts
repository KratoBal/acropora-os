import { medusaAdminBaseUrlFromEnv } from "../integrations/medusa/medusa-admin.client.js";
import { medusaAdminRequest } from "../webshop-coupons/webshop-coupons.client.js";
import type { MedusaCustomerRow } from "../webshop-customer-discounts/webshop-customer-discounts.rules.js";

export type MedusaAccountRow = MedusaCustomerRow & {
  metadata?: Record<string, unknown> | null;
};

/** The shop's answer to the deletion (commerce `POST /admin/customers/:id/delete-account`): states and counts, no name or address. */
export type MedusaAccountDeleted = {
  deleted: boolean;
  repeated?: boolean;
  loyalty_forfeited?: number;
  newsletter_left?: boolean;
  mail?: string;
};

export interface MedusaAccountDeletionClient {
  searchCustomers(q: string, timeoutMs?: number): Promise<MedusaCustomerRow[]>;
  getCustomer(id: string): Promise<MedusaAccountRow>;
  loyaltyBalance(id: string): Promise<number>;
  deleteAccount(
    id: string,
    body: { email: string; actor: string },
  ): Promise<MedusaAccountDeleted>;
}

const FIELDS = "id,email,first_name,last_name,company_name,has_account";

/** Shorter than the web server's own limit (about 50 s), so the staff member reads our sentence and not an empty error. */
export const ACCOUNT_DELETION_TIMEOUT_MS = 40_000;
/** The look-up after a repeated deletion comes on top of it: the two together stay under that limit. */
export const LIVE_ACCOUNT_LOOKUP_MS = 6_000;

export class HttpMedusaAccountDeletionClient implements MedusaAccountDeletionClient {
  constructor(
    private readonly config: { baseUrl: string; apiKey: string },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = ACCOUNT_DELETION_TIMEOUT_MS,
  ) {}

  private request<T>(
    path: string,
    init?: RequestInit,
    timeoutMs = this.timeoutMs,
  ): Promise<T> {
    return medusaAdminRequest<T>(this.config, this.fetchImpl, path, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  async searchCustomers(
    q: string,
    timeoutMs?: number,
  ): Promise<MedusaCustomerRow[]> {
    const params = new URLSearchParams({ q, limit: "10", fields: FIELDS });
    return (
      (
        await this.request<{ customers: MedusaCustomerRow[] }>(
          `/admin/customers?${params.toString()}`,
          undefined,
          timeoutMs,
        )
      ).customers ?? []
    );
  }

  async getCustomer(id: string): Promise<MedusaAccountRow> {
    return (
      await this.request<{ customer: MedusaAccountRow }>(
        `/admin/customers/${encodeURIComponent(id)}?fields=${FIELDS},metadata`,
      )
    ).customer;
  }

  async loyaltyBalance(id: string): Promise<number> {
    return (
      await this.request<{ balance: number }>(
        `/admin/loyalty/${encodeURIComponent(id)}?limit=1`,
      )
    ).balance;
  }

  deleteAccount(
    id: string,
    body: { email: string; actor: string },
  ): Promise<MedusaAccountDeleted> {
    return this.request<MedusaAccountDeleted>(
      `/admin/customers/${encodeURIComponent(id)}/delete-account`,
      { method: "POST", body: JSON.stringify(body) },
    );
  }
}

export function accountDeletionClientFromEnvironment(
  apiKey: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): MedusaAccountDeletionClient {
  return new HttpMedusaAccountDeletionClient(
    { baseUrl: medusaAdminBaseUrlFromEnv(env), apiKey },
    fetchImpl,
  );
}

import { medusaAdminBaseUrlFromEnv } from "../../integrations/medusa/medusa-admin.client.js";
import { medusaAdminRequest } from "../../webshop-coupons/webshop-coupons.client.js";

export type MedusaPhoneCartAddress = {
  first_name?: string | null;
  last_name?: string | null;
  company?: string | null;
  address_1?: string | null;
  address_2?: string | null;
  city?: string | null;
  postal_code?: string | null;
  phone?: string | null;
  country_code?: string | null;
};

export type MedusaPhoneCart = {
  id: string;
  email: string | null;
  completed_at: string | null;
  items: {
    id: string;
    product_title: string | null;
    variant_title: string | null;
    title: string | null;
    quantity: number;
    unit_price: number;
    total: number;
  }[];
  item_total: number;
  shipping_address: MedusaPhoneCartAddress | null;
  account_bound: boolean;
  has_payment_session: boolean;
  link: {
    sent_at: string;
    sent_by: string;
    expires_at: string;
    valid: boolean;
    locked: boolean;
  } | null;
};

export type MedusaPhoneCartCustomer = {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  company_name: string | null;
  has_account: boolean | null;
  addresses?:
    | (MedusaPhoneCartAddress & { is_default_shipping?: boolean | null })[]
    | null;
};

export type MedusaPhoneCartVariant = {
  id: string;
  title: string | null;
  sku: string | null;
  product?: { title?: string | null; status?: string | null } | null;
};

type Item = { variant_id: string; quantity: number };

/** The shop's telephone-order endpoints (`/admin/staff-carts`, commerce #1412 and #1413). `actor` is an OS user id, never a name. */
export interface MedusaPhoneCartClient {
  create(body: {
    actor: string;
    email?: string;
    customer_id?: string;
    shipping_address: MedusaPhoneCartAddress;
    items: Item[];
  }): Promise<MedusaPhoneCart>;
  get(id: string, timeoutMs?: number): Promise<MedusaPhoneCart>;
  addItem(id: string, item: Item): Promise<MedusaPhoneCart>;
  /** 0 removes the line. */
  setLine(
    id: string,
    lineId: string,
    quantity: number,
  ): Promise<MedusaPhoneCart>;
  changeContact(
    id: string,
    body: {
      actor: string;
      email?: string;
      shipping_address: MedusaPhoneCartAddress;
    },
  ): Promise<MedusaPhoneCart>;
  /** The mail with the link. The link itself is the customer's, the shop does not give it back. */
  sendLink(
    id: string,
    actor: string,
  ): Promise<{ sent: boolean; message: string | null }>;
  searchCustomers(q: string): Promise<MedusaPhoneCartCustomer[]>;
  searchVariants(q: string): Promise<MedusaPhoneCartVariant[]>;
  searchVariantsBySku(skus: string[]): Promise<MedusaPhoneCartVariant[]>;
}

/**
 * An added piece can wait for the shop's own locks; past this the answer is not coming. Under the web proxy's 50 seconds
 * (`proxyTimeout` in apps/web/next.config), so that our own sentence reaches the page and not the proxy's.
 */
export const PHONE_CART_TIMEOUT_MS = 45_000;
/** The reading after a mailed link: what the link's answer leaves of the same 50 seconds. */
export const PHONE_CART_READ_AFTER_LINK_MS = 4_000;
/** The question whether the shop has telephone carts at all: the page waits with the form for this answer. */
export const PHONE_CART_READY_MS = 5_000;

const CUSTOMER_FIELDS =
  "id,email,first_name,last_name,company_name,has_account,*addresses";

export class HttpMedusaPhoneCartClient implements MedusaPhoneCartClient {
  constructor(
    private readonly config: { baseUrl: string; apiKey: string },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs: number = PHONE_CART_TIMEOUT_MS,
  ) {}

  private request<T>(
    path: string,
    body?: unknown,
    timeoutMs = this.timeoutMs,
  ): Promise<T> {
    return medusaAdminRequest<T>(this.config, this.fetchImpl, path, {
      signal: AbortSignal.timeout(timeoutMs),
      ...(body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body) }),
    });
  }

  private async cart(
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<MedusaPhoneCart> {
    return (
      await this.request<{ cart: MedusaPhoneCart }>(
        `/admin/staff-carts${path}`,
        body,
        timeoutMs,
      )
    ).cart;
  }

  create(body: Parameters<MedusaPhoneCartClient["create"]>[0]) {
    return this.cart("", body);
  }

  get(id: string, timeoutMs?: number) {
    return this.cart(`/${encodeURIComponent(id)}`, undefined, timeoutMs);
  }

  addItem(id: string, item: Item) {
    return this.cart(`/${encodeURIComponent(id)}/items`, item);
  }

  setLine(id: string, lineId: string, quantity: number) {
    return this.cart(
      `/${encodeURIComponent(id)}/items/${encodeURIComponent(lineId)}`,
      { quantity },
    );
  }

  changeContact(
    id: string,
    body: Parameters<MedusaPhoneCartClient["changeContact"]>[1],
  ) {
    return this.cart(`/${encodeURIComponent(id)}/contact`, body);
  }

  sendLink(id: string, actor: string) {
    return this.request<{ sent: boolean; message: string | null }>(
      `/admin/staff-carts/${encodeURIComponent(id)}/link`,
      { actor },
    );
  }

  async searchCustomers(q: string) {
    const params = new URLSearchParams({
      q,
      limit: "10",
      // a guest's row is made again by every guest order: only an account can be picked
      has_account: "true",
      fields: CUSTOMER_FIELDS,
    });
    return (
      (
        await this.request<{ customers?: MedusaPhoneCartCustomer[] }>(
          `/admin/customers?${params.toString()}`,
        )
      ).customers ?? []
    );
  }

  async searchVariants(q: string) {
    return this.variantRows({ q, limit: "20" });
  }

  async searchVariantsBySku(skus: string[]) {
    return this.variantRows({ limit: String(skus.length) }, skus);
  }

  private async variantRows(
    filter: Record<string, string>,
    skus: string[] = [],
  ) {
    const params = new URLSearchParams({
      ...filter,
      fields: "id,title,sku,product.title,product.status",
    });
    for (const sku of skus) params.append("sku[]", sku);
    return (
      (
        await this.request<{ variants?: MedusaPhoneCartVariant[] }>(
          `/admin/product-variants?${params.toString()}`,
        )
      ).variants ?? []
    );
  }
}

export function phoneCartClientFromEnvironment(
  apiKey: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): MedusaPhoneCartClient {
  return new HttpMedusaPhoneCartClient(
    { baseUrl: medusaAdminBaseUrlFromEnv(env), apiKey },
    fetchImpl,
  );
}

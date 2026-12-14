import { medusaAdminBaseUrlFromEnv } from "../integrations/medusa/medusa-admin.client.js";
import { medusaAdminRequest } from "../webshop-coupons/webshop-coupons.client.js";

/** A gift card as the web shop's Admin API answers it (commerce #813): never the code's hash, only its last four. */
export type MedusaGiftCardRow = {
  id: string;
  code_last4: string;
  currency_code?: string | null;
  initial_amount: number;
  balance: number;
  status: string;
  expires_at?: string | null;
  recipient_email?: string | null;
  note?: string | null;
  created_at?: string | null;
  /** `sale`: bought in the shop, its order in `order_id` (commerce #1041; OS card fc2b3d19, S5); null: issued from the OS. */
  source?: string | null;
  order_id?: string | null;
};

export type MedusaGiftCardTransactionRow = {
  id: string;
  kind: string;
  amount: number;
  balance_after: number;
  reference?: string | null;
  created_at?: string | null;
};

/** A gift card design as the web shop's Admin API answers it (commerce #985, card fc2b3d19 S3). */
export type MedusaGiftCardDesignRow = {
  slug: string;
  name_hu: string;
  name_en: string;
  image_url: string | null;
  sort: number;
  active: boolean;
};

/** The calls the gift card page needs from the Medusa admin (card 495c0007). */
export interface MedusaGiftCardClient {
  list(): Promise<{ gift_cards: MedusaGiftCardRow[]; truncated: boolean }>;
  get(
    id: string,
  ): Promise<
    MedusaGiftCardRow & { transactions: MedusaGiftCardTransactionRow[] }
  >;
  issue(body: {
    amount: number;
    recipient_email: string | null;
    note: string | null;
  }): Promise<{ gift_card: MedusaGiftCardRow; code: string }>;
  disable(id: string): Promise<MedusaGiftCardRow>;
  /** Every design, the inactive ones too (S3). */
  designs(): Promise<MedusaGiftCardDesignRow[]>;
  /** The whole list of active designs, in order; one left out goes inactive in the shop (S3). */
  putDesigns(
    designs: {
      slug: string;
      name_hu: string;
      name_en: string;
      image_url: string | null;
    }[],
  ): Promise<MedusaGiftCardDesignRow[]>;
}

export class HttpMedusaGiftCardClient implements MedusaGiftCardClient {
  constructor(
    private readonly config: { baseUrl: string; apiKey: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private request<T>(path: string, init?: RequestInit): Promise<T> {
    return medusaAdminRequest<T>(this.config, this.fetchImpl, path, init);
  }

  list() {
    return this.request<{
      gift_cards: MedusaGiftCardRow[];
      truncated: boolean;
    }>("/admin/gift-cards");
  }

  async get(id: string) {
    return (
      await this.request<{
        gift_card: MedusaGiftCardRow & {
          transactions: MedusaGiftCardTransactionRow[];
        };
      }>(`/admin/gift-cards/${encodeURIComponent(id)}`)
    ).gift_card;
  }

  issue(body: {
    amount: number;
    recipient_email: string | null;
    note: string | null;
  }) {
    return this.request<{ gift_card: MedusaGiftCardRow; code: string }>(
      "/admin/gift-cards",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    );
  }

  async designs() {
    return (
      await this.request<{ designs: MedusaGiftCardDesignRow[] }>(designsPath())
    ).designs;
  }

  async putDesigns(
    designs: {
      slug: string;
      name_hu: string;
      name_en: string;
      image_url: string | null;
    }[],
  ) {
    return (
      await this.request<{ designs: MedusaGiftCardDesignRow[] }>(
        designsPath(),
        {
          method: "PUT",
          body: JSON.stringify({ designs }),
        },
      )
    ).designs;
  }

  async disable(id: string) {
    return (
      await this.request<{ gift_card: MedusaGiftCardRow }>(
        `/admin/gift-cards/${encodeURIComponent(id)}/disable`,
        { method: "POST" },
      )
    ).gift_card;
  }
}

export function designsPath() {
  return "/admin/gift-card-designs";
}

export function giftCardClientFromEnvironment(
  apiKey: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): MedusaGiftCardClient {
  return new HttpMedusaGiftCardClient(
    { baseUrl: medusaAdminBaseUrlFromEnv(env), apiKey },
    fetchImpl,
  );
}

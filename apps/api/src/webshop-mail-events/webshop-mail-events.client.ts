import type { WebshopMailEventFromShop } from "@acropora/types";

import { medusaAdminBaseUrlFromEnv } from "../integrations/medusa/medusa-admin.client.js";
import { medusaAdminRequest } from "../webshop-coupons/webshop-coupons.client.js";

/** A hívások, amiket a vevői levelek kapcsolói kérnek a webshop admin felületétől (kártya cdb171a9). */
export interface MedusaMailEventsClient {
  /** Az események és a kapcsolók állapota (`GET /admin/webshop-mail/events`). */
  listEvents(): Promise<WebshopMailEventFromShop[]>;
  /** Egy esemény kapcsolójának írása: a webshop beállítás-sora, 1 be, 0 ki. */
  setSwitch(key: string, enabled: boolean): Promise<void>;
}

export class HttpMedusaMailEventsClient implements MedusaMailEventsClient {
  constructor(
    private readonly config: { baseUrl: string; apiKey: string },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private request<T>(path: string, init?: RequestInit): Promise<T> {
    return medusaAdminRequest<T>(this.config, this.fetchImpl, path, init);
  }

  async listEvents(): Promise<WebshopMailEventFromShop[]> {
    return (
      await this.request<{ events: WebshopMailEventFromShop[] }>(
        "/admin/webshop-mail/events",
      )
    ).events;
  }

  async setSwitch(key: string, enabled: boolean): Promise<void> {
    await this.request(`/admin/commerce-settings/${encodeURIComponent(key)}`, {
      method: "POST",
      body: JSON.stringify({ value: enabled ? 1 : 0 }),
    });
  }
}

export function mailEventsClientFromEnvironment(
  apiKey: string,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): MedusaMailEventsClient {
  return new HttpMedusaMailEventsClient(
    { baseUrl: medusaAdminBaseUrlFromEnv(env), apiKey },
    fetchImpl,
  );
}

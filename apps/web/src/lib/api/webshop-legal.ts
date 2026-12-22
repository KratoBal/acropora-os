import type { WebshopLegalOverview } from "@acropora/types";

import { apiRequest } from "./client";

/** A visszaigazoló levél jogi szövegei (acrobot 77757). Az utakban csak sima szöveg áll: a route-ellenőrzés a forrásból olvassa. */
export const webshopLegalApi = {
  get(token: string, signal?: AbortSignal) {
    return apiRequest<WebshopLegalOverview>("/settings/webshop-legal", token, {
      signal,
    });
  },
  createVersion(
    token: string,
    input: { id: string; label: string; copyFrom?: string },
  ) {
    return apiRequest<WebshopLegalOverview>(
      "/settings/webshop-legal/versions",
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  activate(token: string, version: string) {
    return apiRequest<WebshopLegalOverview>(
      "/settings/webshop-legal/active",
      token,
      { method: "PUT", body: JSON.stringify({ version }) },
    );
  },
  save(token: string, version: string, blockId: string, text: string) {
    return apiRequest<WebshopLegalOverview>(
      `/settings/webshop-legal/${encodeURIComponent(version)}/${encodeURIComponent(blockId)}`,
      token,
      { method: "PUT", body: JSON.stringify({ text }) },
    );
  },
};

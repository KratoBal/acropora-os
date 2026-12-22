import type { WebshopLegalOverview } from "@acropora/types";

import { apiRequest } from "./client";

/** A visszaigazoló levél jogi szövegei (acrobot 77757). Az utakban csak sima szöveg áll: a route-ellenőrzés a forrásból olvassa. */
export const webshopLegalApi = {
  get(token: string, signal?: AbortSignal) {
    return apiRequest<WebshopLegalOverview>("/settings/webshop-legal", token, {
      signal,
    });
  },
  save(token: string, version: string, blockId: string, text: string) {
    return apiRequest<WebshopLegalOverview>(
      `/settings/webshop-legal/${encodeURIComponent(version)}/${encodeURIComponent(blockId)}`,
      token,
      { method: "PUT", body: JSON.stringify({ text }) },
    );
  },
};

import type { WebshopMailEvents } from "@acropora/types";

import { apiRequest } from "./client";

/** A webshop vevői leveleinek kapcsolói (kártya cdb171a9). Az utakban csak sima szöveg áll: a route-ellenőrzés a forrásból olvassa. */
export const webshopMailEventsApi = {
  get(token: string, signal?: AbortSignal) {
    return apiRequest<WebshopMailEvents>("/webshop-mail-events", token, {
      signal,
    });
  },
  setEnabled(token: string, id: string, enabled: boolean) {
    return apiRequest<WebshopMailEvents>(
      `/webshop-mail-events/${encodeURIComponent(id)}`,
      token,
      { method: "PUT", body: JSON.stringify({ enabled }) },
    );
  },
};

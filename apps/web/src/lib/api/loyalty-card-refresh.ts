import type {
  LoyaltyCardWalletRefreshPreview,
  LoyaltyCardWalletRefreshResult,
} from "@acropora/types";

import { apiRequest } from "./client";

/** A kártya-levél újraküldése (kártya ec749b25). Az utakban csak sima szöveg áll: a route-ellenőrzés a forrásból olvassa őket. */
export const loyaltyCardRefreshApi = {
  /** Megszámolja, kinek menne: csak olvas, semmit nem küld. */
  preview(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<LoyaltyCardWalletRefreshPreview>(
      `/loyalty-card/wallet-refresh?${query}`,
      token,
      { signal },
    );
  },
  /** Elküldi: csak a begépelt szóval és a megmutatott számmal fogadja el a szerver. */
  send(
    token: string,
    input: {
      from?: string;
      before: string;
      expectedCount: number;
      confirm: string;
    },
  ) {
    return apiRequest<LoyaltyCardWalletRefreshResult>(
      "/loyalty-card/wallet-refresh",
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
};

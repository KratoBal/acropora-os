import type {
  LoyaltyCardImageInfo,
  LoyaltyCardImageSlot,
  WebshopCustomerText,
  WebshopCustomerTextInput,
  WebshopCustomerTexts,
} from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";

/** A webshop vevői szövegei (kártya 7bfca4eb). Az utakban csak sima szöveg áll: a route-ellenőrzés a forrásból olvassa őket. */
export const webshopCustomerTextsApi = {
  get(token: string, signal?: AbortSignal) {
    return apiRequest<WebshopCustomerTexts>("/webshop-customer-texts", token, {
      signal,
    });
  },
  save(token: string, input: WebshopCustomerTextInput) {
    return apiRequest<WebshopCustomerText>("/webshop-customer-texts", token, {
      method: "PUT",
      body: JSON.stringify(input),
    });
  },

  /** A törzskártya Wallet-képei (55864e4c): a helyek állapota, csere, törlés és a tartalom az előnézethez (a saját hitelesítéssel). */
  images(token: string, signal?: AbortSignal) {
    return apiRequest<LoyaltyCardImageInfo[]>(
      "/webshop-customer-texts/images",
      token,
      { signal },
    );
  },
  uploadImage(token: string, slot: LoyaltyCardImageSlot, file: File) {
    const form = new FormData();
    form.append("file", file);
    return apiRequest<LoyaltyCardImageInfo>(
      `/webshop-customer-texts/images/${encodeURIComponent(slot)}`,
      token,
      { method: "PUT", body: form },
    );
  },
  removeImage(token: string, slot: LoyaltyCardImageSlot) {
    return apiRequest<LoyaltyCardImageInfo>(
      `/webshop-customer-texts/images/${encodeURIComponent(slot)}`,
      token,
      { method: "DELETE" },
    );
  },
  async imageContent(token: string, slot: LoyaltyCardImageSlot): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/webshop-customer-texts/images/${encodeURIComponent(slot)}/content`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
};

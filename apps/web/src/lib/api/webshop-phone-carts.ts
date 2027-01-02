import type {
  WebshopPhoneCart,
  WebshopPhoneCartContactInput,
  WebshopPhoneCartCreateInput,
  WebshopPhoneCartCustomer,
  WebshopPhoneCartItemInput,
  WebshopPhoneCartLinkResult,
  WebshopPhoneCartReady,
  WebshopPhoneCartRow,
  WebshopVariantOption,
} from "@acropora/types";

import { apiRequest } from "./client";

const json = (method: "POST" | "PUT", body?: unknown) => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

/** Telephone orders (card 551c792e): a cart put together for a customer, and the link they finish it with. */
export const webshopPhoneCartsApi = {
  list(token: string) {
    return apiRequest<WebshopPhoneCartRow[]>("/webshop-phone-carts", token);
  },
  ready(token: string) {
    return apiRequest<WebshopPhoneCartReady>(
      "/webshop-phone-carts/ready",
      token,
    );
  },
  searchCustomers(token: string, query: string) {
    return apiRequest<WebshopPhoneCartCustomer[]>(
      `/webshop-phone-carts/customers?q=${encodeURIComponent(query)}`,
      token,
    );
  },
  searchVariants(token: string, query: string) {
    return apiRequest<WebshopVariantOption[]>(
      `/webshop-phone-carts/variants?q=${encodeURIComponent(query)}`,
      token,
    );
  },
  get(token: string, id: string) {
    return apiRequest<WebshopPhoneCart>(
      `/webshop-phone-carts/${encodeURIComponent(id)}`,
      token,
    );
  },
  create(token: string, input: WebshopPhoneCartCreateInput) {
    return apiRequest<WebshopPhoneCart>(
      "/webshop-phone-carts",
      token,
      json("POST", input),
    );
  },
  addLine(token: string, id: string, item: WebshopPhoneCartItemInput) {
    return apiRequest<WebshopPhoneCart>(
      `/webshop-phone-carts/${encodeURIComponent(id)}/lines`,
      token,
      json("POST", item),
    );
  },
  /** 0 removes the line. */
  setLine(token: string, id: string, lineId: string, quantity: number) {
    return apiRequest<WebshopPhoneCart>(
      `/webshop-phone-carts/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}`,
      token,
      json("PUT", { quantity }),
    );
  },
  changeContact(
    token: string,
    id: string,
    input: WebshopPhoneCartContactInput,
  ) {
    return apiRequest<WebshopPhoneCart>(
      `/webshop-phone-carts/${encodeURIComponent(id)}/contact`,
      token,
      json("PUT", input),
    );
  },
  sendLink(token: string, id: string) {
    return apiRequest<WebshopPhoneCartLinkResult>(
      `/webshop-phone-carts/${encodeURIComponent(id)}/link`,
      token,
      json("POST"),
    );
  },
};

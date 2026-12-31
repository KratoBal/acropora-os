import type {
  WebshopAccountDeletion,
  WebshopAccountDeletionInput,
  WebshopAccountToDelete,
  WebshopCustomerHit,
} from "@acropora/types";

import { apiRequest } from "./client";

/** Webshop-fiók törlése a vevő kérésére (kártya 73bc282f). Az utakban csak sima `${...}` áll: a route-ellenőrzés a forrásból olvassa őket. */
export const webshopAccountsApi = {
  search(token: string, q: string) {
    const query = encodeURIComponent(q);
    return apiRequest<WebshopCustomerHit[]>(
      `/webshop-accounts?q=${query}`,
      token,
    );
  },
  get(token: string, customer: string) {
    const id = encodeURIComponent(customer);
    return apiRequest<WebshopAccountToDelete>(`/webshop-accounts/${id}`, token);
  },
  delete(token: string, customer: string, input: WebshopAccountDeletionInput) {
    const id = encodeURIComponent(customer);
    return apiRequest<WebshopAccountDeletion>(
      `/webshop-accounts/${id}/delete`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
};

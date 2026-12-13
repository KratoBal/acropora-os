import type {
  StoreCategoryAdminDetail,
  StoreCategoryAdminInput,
  StoreCategoryAdminNode,
  StoreCategoryReorderInput,
} from "@acropora/types";
import { apiRequest } from "./client";

const json = { "Content-Type": "application/json" };

/** The store tree's manager (card adf9ee85): the API's `/store-categories` routes. */
export const storeCategoriesApi = {
  tree(token: string, signal?: AbortSignal) {
    return apiRequest<StoreCategoryAdminNode[]>(
      "/store-categories/tree",
      token,
      { signal },
    );
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<StoreCategoryAdminDetail>(
      `/store-categories/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  create(token: string, input: StoreCategoryAdminInput & { name: string }) {
    return apiRequest<StoreCategoryAdminDetail>("/store-categories", token, {
      method: "POST",
      headers: json,
      body: JSON.stringify(input),
    });
  },
  /** `expectedUpdatedAt` is the version the form was loaded from: a newer save answers 409. */
  update(
    token: string,
    id: string,
    input: StoreCategoryAdminInput & { expectedUpdatedAt: string },
  ) {
    return apiRequest<StoreCategoryAdminDetail>(
      `/store-categories/${encodeURIComponent(id)}`,
      token,
      { method: "PATCH", headers: json, body: JSON.stringify(input) },
    );
  },
  reorder(token: string, input: StoreCategoryReorderInput) {
    return apiRequest<void>("/store-categories/order", token, {
      method: "PUT",
      headers: json,
      body: JSON.stringify(input),
    });
  },
  remove(token: string, id: string) {
    return apiRequest<void>(
      `/store-categories/${encodeURIComponent(id)}`,
      token,
      { method: "DELETE" },
    );
  },
};

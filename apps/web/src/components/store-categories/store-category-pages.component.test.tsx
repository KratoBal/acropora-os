import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Session,
  StoreCategoryAdminDetail,
  StoreCategoryAdminNode,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import { StoreCategoryEditorPage } from "./store-category-editor-page";
import { StoreCategoryTreePage } from "./store-category-tree-page";

const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  session: null as Session | null,
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const api = vi.hoisted(() => ({
  tree: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  reorder: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/admin/kategoriak",
  useSearchParams: () => state.params,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: state.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));
vi.mock("@/lib/api/store-categories", () => ({ storeCategoriesApi: api }));
vi.mock("@/lib/api/homepage-content", () => ({
  homepageContentApi: { uploadImage: vi.fn() },
}));

const sessionOf = (role: Session["user"]["role"]): Session => ({
  id: "s",
  token: "token",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "u",
    email: "u@acropora.local",
    displayName: "U",
    role,
    customerId: null,
    supplierId: null,
  },
});

const node = (
  id: string,
  parentId: string | null,
  sortOrder: number,
  extra: Partial<StoreCategoryAdminNode> = {},
): StoreCategoryAdminNode => ({
  id,
  parentId,
  name: id,
  slug: id,
  sortOrder,
  isActive: true,
  showInMenu: true,
  showOnHomepage: false,
  imageUrl: null,
  productCount: 0,
  childCount: 0,
  ...extra,
});
const TREE = [
  node("Korallok", null, 10, { childCount: 1, productCount: 4 }),
  node("LPS", "Korallok", 10, { productCount: 4, showOnHomepage: true }),
  node("Technika", null, 20, { showInMenu: false }),
];
const detail: StoreCategoryAdminDetail = {
  ...node("Technika", null, 20),
  slug: "technika",
  seoTitle: null,
  metaDescription: null,
  intro: "Felül",
  descriptionBottom: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-13T10:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  state.params = new URLSearchParams();
  state.session = sessionOf("OWNER");
  api.tree.mockResolvedValue(TREE);
  api.detail.mockResolvedValue(detail);
  api.reorder.mockResolvedValue(undefined);
  api.remove.mockResolvedValue(undefined);
  api.update.mockImplementation(async (_t, _id, input) => ({
    ...detail,
    ...input,
    updatedAt: "2026-12-13T11:00:00.000Z",
  }));
  api.create.mockResolvedValue({ ...detail, id: "uj-id" });
});
afterEach(cleanup);

describe("the category tree page", () => {
  it("shows the roots with their marks; a child appears when its parent is opened", async () => {
    render(<StoreCategoryTreePage />);
    const rows = await screen.findAllByTestId("store-category-row");

    expect(
      rows.map((row) => within(row).getAllByRole("link")[0]?.textContent),
    ).toEqual(["Korallok", "Technika"]);
    expect(within(rows[1]!).getByText("Menüben nem")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Kinyitás: Korallok" }));
    expect(await screen.findByText("Nyitólap bal oszlop")).toBeTruthy();
    expect(screen.getByRole("link", { name: "LPS" })).toHaveAttribute(
      "href",
      "/admin/kategoriak/LPS",
    );
  });

  it("moving a root down sends the whole sibling order and reloads the tree", async () => {
    render(<StoreCategoryTreePage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Lejjebb: Korallok" }),
    );

    await waitFor(() =>
      expect(api.reorder).toHaveBeenCalledWith("token", {
        parentId: null,
        orderedIds: ["Technika", "Korallok"],
      }),
    );
    await waitFor(() => expect(api.tree).toHaveBeenCalledTimes(2));
    // the first root can not go up, the last can not go down
    expect(
      screen.getByRole("button", { name: "Feljebb: Korallok" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Lejjebb: Technika" }),
    ).toBeDisabled();
  });

  it("a search shows a match with its path, open, and switches the reordering off", async () => {
    render(<StoreCategoryTreePage />);
    fireEvent.change(
      await screen.findByRole("textbox", { name: "Kategória keresése" }),
      { target: { value: "lps" } },
    );

    const rows = await screen.findAllByTestId("store-category-row");
    expect(rows).toHaveLength(2); // Korallok (the path) and LPS
    expect(screen.queryByRole("link", { name: "Technika" })).toBeNull();
    expect(screen.getByRole("button", { name: "Lejjebb: LPS" })).toBeDisabled();

    // two matching roots: the first could go down if the search did not switch it off
    fireEvent.change(
      screen.getByRole("textbox", { name: "Kategória keresése" }),
      {
        target: { value: "k" },
      },
    );
    expect(
      await screen.findByRole("button", { name: "Lejjebb: Korallok" }),
    ).toBeDisabled();
    expect(screen.getByRole("link", { name: "Technika" })).toBeTruthy();
  });

  it("without products.manage the tree is read-only: no new, no reorder", async () => {
    state.session = sessionOf("VIEWER");
    render(<StoreCategoryTreePage />);
    await screen.findAllByTestId("store-category-row");

    expect(
      screen.queryByRole("button", { name: /Feljebb|Lejjebb/ }),
    ).toBeNull();
    expect(screen.queryByText("Új főkategória")).toBeNull();
    expect(screen.queryByText("+ Alkategória")).toBeNull();
  });
});

describe("the category editor", () => {
  it("a new category under the parent from the link is created and opened", async () => {
    state.params = new URLSearchParams("szulo=Korallok");
    render(<StoreCategoryEditorPage />);
    fireEvent.change(
      await screen.findByRole("textbox", { name: "Kategória neve" }),
      { target: { value: "SPS" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Létrehozás" }));

    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        "token",
        expect.objectContaining({ name: "SPS", parentId: "Korallok" }),
      ),
    );
    expect(api.create.mock.calls[0]![1]).not.toHaveProperty("slug");
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/admin/kategoriak/uj-id"),
    );
  });

  it("a changed webcím shows the redirect it makes and is sent with the loaded version; an unchanged one is not sent", async () => {
    render(<StoreCategoryEditorPage categoryId="Technika" />);
    const slug = await screen.findByRole("textbox", { name: "Webcím" });
    expect(screen.queryByTestId("store-category-redirect-note")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Változások mentése" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0]![2]).not.toHaveProperty("slug");

    fireEvent.change(slug, { target: { value: "akvarium-technika" } });
    expect(
      screen.getByTestId("store-category-redirect-note").textContent,
    ).toContain("/hu/categories/technika");
    fireEvent.click(screen.getByRole("button", { name: "Változások mentése" }));

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]![2]).toMatchObject({
      slug: "akvarium-technika",
      // the version the form now holds: the first save's answer
      expectedUpdatedAt: "2026-12-13T11:00:00.000Z",
    });
  });

  it("a save refused as stale shows the reason and reloads what is stored", async () => {
    api.update.mockRejectedValueOnce(
      new ApiError("A kategóriát közben más módosította.", 409),
    );
    render(<StoreCategoryEditorPage categoryId="Technika" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Változások mentése" }),
    );

    expect(
      await screen.findByText("A kategóriát közben más módosította."),
    ).toBeTruthy();
    expect(api.detail).toHaveBeenCalledTimes(2);
  });

  it("the parent list leaves out the category itself", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      id: "Korallok",
      name: "Korallok",
    });
    render(<StoreCategoryEditorPage categoryId="Korallok" />);
    const select = await screen.findByRole("combobox", {
      name: "Szülő kategória",
    });

    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Nincs (főkategória)", "Technika"]);
  });

  it("a category with products can not be deleted, and says what to do instead", async () => {
    api.detail.mockResolvedValue({ ...detail, productCount: 3 });
    render(<StoreCategoryEditorPage categoryId="Technika" />);

    expect(
      await screen.findByRole("button", { name: "Kategória törlése" }),
    ).toBeDisabled();
    expect(
      screen.getByTestId("store-category-delete-blocker").textContent,
    ).toContain("inaktiváld");
  });

  it("an empty category is deleted only after the confirmation, then the list opens", async () => {
    render(<StoreCategoryEditorPage categoryId="Technika" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Kategória törlése" }),
    );
    expect(api.remove).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Kategória törlése" }),
    );

    await waitFor(() =>
      expect(api.remove).toHaveBeenCalledWith("token", "Technika"),
    );
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/admin/kategoriak"),
    );
  });
});

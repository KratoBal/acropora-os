import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PosQrSheetItem, PosQrSheetResponse } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductQrSheetPage } from "./product-qr-sheet-page";

const navigation = vi.hoisted(() => ({ params: new URLSearchParams() }));
const api = vi.hoisted(() => ({ posQrSheet: vi.fn() }));
const auth = vi.hoisted(() => ({ permissions: ["products.view"] as string[] }));

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
  usePathname: () => "/products/qr-lap",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token-1",
      user: {
        id: "u1",
        email: "u@acropora.local",
        displayName: "Teszt",
        role: "OWNER",
        permissions: auth.permissions,
        customerId: null,
        supplierId: null,
      },
    },
    isLoading: false,
  }),
}));
vi.mock("@/lib/api/products", () => ({ productApi: api }));

const item = (n: number): PosQrSheetItem => ({
  productId: `p${n}`,
  name: `Vízmérés ${n}`,
  sku: `ACR-L-0000${String(n).padStart(2, "0")}`,
  grossPrice: String(2500 + n),
  qrSvg: `<svg data-n="${n}"></svg>`,
});

beforeEach(() => {
  api.posQrSheet.mockReset();
  auth.permissions = ["products.view"];
  navigation.params = new URLSearchParams("ids=p1,p2");
});

/*
  A BOLTI TERMÉKEK QR-LAPJA (Balázs, 2026-12-12). MI PIROSÍT: ha tíznél több kód egy oldalra kerülne (a lap nem férne az A4-re); ha egy kód mellől a név, az ár vagy a cikkszám hiányozna; ha az ár nem
  forintos magyar alakban állna; ha a kihagyott termék ok nélkül tűnne el; ha kijelölés nélkül mégis lekérdezne; ha jog nélkül lekérdezne; ha a Nyomtatás nem a böngésző nyomtatását hívná.
*/
describe("ProductQrSheetPage", () => {
  it("asks for the selected ids, and puts ten codes on a page: twelve codes make two pages", async () => {
    const items = Array.from({ length: 12 }, (_, i) => item(i + 1));
    api.posQrSheet.mockResolvedValue({
      items,
      skipped: [],
    } satisfies PosQrSheetResponse);
    navigation.params = new URLSearchParams(
      `ids=${items.map((entry) => entry.productId).join(",")}`,
    );
    render(createElement(ProductQrSheetPage));
    const pages = await screen.findAllByTestId("qr-page");
    expect(api.posQrSheet).toHaveBeenCalledWith(
      "token-1",
      items.map((entry) => entry.productId),
    );
    expect(pages).toHaveLength(2);
    expect(pages[0]!.querySelectorAll(".qr-cell")).toHaveLength(10);
    expect(pages[1]!.querySelectorAll(".qr-cell")).toHaveLength(2);
    expect(screen.getByText("12 kód, 2 oldal")).toBeInTheDocument();
  });

  it("shows the name, the price in forints and the sku under every code, and the code itself", async () => {
    api.posQrSheet.mockResolvedValue({ items: [item(1)], skipped: [] });
    const { container } = render(createElement(ProductQrSheetPage));
    expect(await screen.findByText("Vízmérés 1")).toBeInTheDocument();
    expect(screen.getByText("2 501 Ft")).toBeInTheDocument();
    expect(screen.getByText("ACR-L-000001")).toBeInTheDocument();
    expect(container.querySelector('.qr-code svg[data-n="1"]')).not.toBeNull();
    expect(
      screen.getByRole("img", { name: "QR-kód: ACR-L-000001" }),
    ).toBeInTheDocument();
  });

  it("names what got no code and why", async () => {
    api.posQrSheet.mockResolvedValue({
      items: [item(1)],
      skipped: [
        { productId: "p2", reason: "NOT_SHOP_ONLY" },
        { productId: "p3", reason: "NOT_FOUND" },
      ],
    });
    render(createElement(ProductQrSheetPage));
    const alert = await screen.findByText("2 termékre nem készült kód");
    expect(alert).toBeInTheDocument();
    expect(screen.getByText(/p2: nem bolti termék/)).toBeInTheDocument();
    expect(screen.getByText(/p3: nincs ilyen termék/)).toBeInTheDocument();
  });

  it("asks nothing without a selection or without the viewing right, and prints through the browser", async () => {
    navigation.params = new URLSearchParams("");
    const first = render(createElement(ProductQrSheetPage));
    expect(
      await screen.findByText("Nincs kijelölt termék"),
    ).toBeInTheDocument();
    first.unmount();
    auth.permissions = [];
    navigation.params = new URLSearchParams("ids=p1");
    const second = render(createElement(ProductQrSheetPage));
    expect(await screen.findByText("Nincs jogosultságod")).toBeInTheDocument();
    expect(api.posQrSheet).not.toHaveBeenCalled();
    second.unmount();
    auth.permissions = ["products.view"];
    api.posQrSheet.mockResolvedValue({ items: [item(1)], skipped: [] });
    const print = vi.fn();
    Object.defineProperty(window, "print", {
      value: print,
      configurable: true,
      writable: true,
    });
    render(createElement(ProductQrSheetPage));
    fireEvent.click(await screen.findByRole("button", { name: "Nyomtatás" }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
  });
});

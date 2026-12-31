import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  Session,
  UnasOrderDetail,
  UnasOrderRefreshResult,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  oldPickupTillNote,
  WebshopOrderDetailPage,
} from "./webshop-order-detail-page";

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
}));

const api = vi.hoisted(() => ({
  getOne: vi.fn(),
  refreshOrder: vi.fn(),
  invoicePdf: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  session: null as Session | null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
}));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: auth.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/api/unas-orders", () => ({ unasOrdersApi: api }));

const ownerSession: Session = {
  id: "session-owner",
  token: "token-owner",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "owner",
    email: "owner@acropora.local",
    displayName: "Acropora Tulajdonos",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};

const viewerSession: Session = {
  id: "session-viewer",
  token: "token-viewer",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "viewer",
    email: "viewer@acropora.local",
    displayName: "Acropora Néző",
    role: "VIEWER",
    customerId: null,
    supplierId: null,
  },
};

function baseDetail(overrides: Partial<UnasOrderDetail> = {}): UnasOrderDetail {
  return {
    id: "order-1",
    orderNumber: "UNAS-47679-738905",
    status: "CONFIRMED",
    unasStatusLabel: "Kiszállítás",
    buyerName: "Nagy Péter",
    buyerEmail: "nagy.peter@example.com",
    paymentName: "Bankkártya",
    paymentStatus: "paid",
    shippingName: "GLS",
    currency: "HUF",
    totalNet: "10000",
    totalTax: "2700",
    totalGross: "12700",
    orderedAt: "2026-07-20T14:05:00.000Z",
    createdAt: "2026-07-20T14:06:00.000Z",
    unasDeletedAt: null,
    lines: [],
    unasInvoiceStatus: null,
    invoices: [],
    ...overrides,
  };
}

/*
  A RÉGI BOLT NYITOTT BOLTI ÁTVÉTELE (kártya 37232444). MI PIROSÍT: ha a nyitott átvételen nem áll ott, hogy az OS pénztárába nem való; ha
  futáros, lezárt vagy törölt rendelésen is ott áll; ha előre kifizetett vagy számlázott rendelésnél pénztárgépet kér.
*/
describe("the till note of an open store pickup from the old shop", () => {
  const pickup = {
    shippingName: "Személyes átvétel az üzletünkben",
    paymentName: "Készpénzzel vagy bankkártyával üzletünkben",
    unasStatusLabel: "Átvehető",
  };
  const note = (overrides: Partial<UnasOrderDetail>) =>
    oldPickupTillNote(baseDetail({ ...pickup, ...overrides }));

  it("stands on the page, with both halves when it is paid in the shop", async () => {
    auth.session = viewerSession;
    api.getOne.mockResolvedValue(baseDetail(pickup));
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    expect(
      await screen.findByText(/Az OS pénztárában ne add el/),
    ).toHaveTextContent("Átadáskor a pénztárgépbe be kell ütni.");
  });

  it("asks for no cash register receipt when it is prepaid or already invoiced", () => {
    const invoiced = {
      invoices: [
        { id: "i", invoiceNumber: "ACRW-1" },
      ] as UnasOrderDetail["invoices"],
    };
    for (const other of [
      { paymentName: "Kedvezményes SIMPLEPAY Bankkártyás fizetés" },
      invoiced,
    ]) {
      expect(note(other)).toContain("Az OS pénztárában ne add el");
      expect(note(other)).not.toContain("pénztárgép");
    }
  });

  it("is gone from a finished order, and never stands on a shipped one", () => {
    for (const other of [
      { status: "COMPLETED" },
      { status: "CANCELLED" },
      { unasStatusLabel: "Megrendelés lezárva" },
      { unasDeletedAt: "2026-12-29T10:00:00.000Z" },
      { shippingName: "GLS házhozszállítás" },
      { shippingName: null },
    ] as Partial<UnasOrderDetail>[])
      expect(note(other), JSON.stringify(other)).toBeNull();
  });
});

function refreshResult(
  detailOverrides: Partial<UnasOrderDetail> = {},
  publishOverrides: Partial<UnasOrderRefreshResult["stockPublish"]> = {},
): UnasOrderRefreshResult {
  return {
    ...baseDetail(detailOverrides),
    stockPublish: {
      claimed: 1,
      succeeded: 1,
      superseded: 0,
      retried: 0,
      deadLettered: 0,
      ...publishOverrides,
    },
  };
}

beforeEach(() => {
  auth.session = ownerSession;
  navigation.push.mockReset();
  api.getOne.mockReset();
  api.refreshOrder.mockReset();
  api.invoicePdf.mockReset();
});

describe("WebshopOrderDetailPage - Számla kártya", () => {
  it("megjeleníti a UNAS-tükrözött számla adatait és a linket, ha van externalUrl", async () => {
    api.getOne.mockResolvedValue(
      baseDetail({
        unasInvoiceStatus: "BILLED",
        invoices: [
          {
            id: "invoice-1",
            invoiceNumber: "SZ-2026-000123",
            externalUrl: "https://szamlazz.hu/szamla/SZ-2026-000123.pdf",
            syncStatus: "RECEIVED",
            createdAt: "2026-07-21T09:00:00.000Z",
          },
        ],
      }),
    );

    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(await screen.findByText("Számlázva")).toBeInTheDocument();
    expect(screen.getByText("SZ-2026-000123")).toBeInTheDocument();
    expect(screen.getByText("Fogadva")).toBeInTheDocument();

    const link = screen.getByRole("link", { name: /Számla megnyitása/ });
    expect(link).toHaveAttribute(
      "href",
      "https://szamlazz.hu/szamla/SZ-2026-000123.pdf",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(link).toHaveAttribute("rel", expect.stringContaining("noreferrer"));
  });

  it("nem jelenít meg linket, ha a mirroroltak számlához nincs externalUrl", async () => {
    api.getOne.mockResolvedValue(
      baseDetail({
        unasInvoiceStatus: "BILLED",
        invoices: [
          {
            id: "invoice-1",
            invoiceNumber: "SZ-2026-000124",
            externalUrl: null,
            syncStatus: "RECEIVED",
            createdAt: "2026-07-21T09:00:00.000Z",
          },
        ],
      }),
    );

    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(await screen.findByText("SZ-2026-000124")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Számla megnyitása/ }),
    ).not.toBeInTheDocument();
  });

  // RED WHEN: the invoice's own sentence (another total than the order's) is not shown, or stands at another invoice.
  it("a számla megjegyzése a saját számlájánál áll", async () => {
    const invoice = {
      externalUrl: null,
      syncStatus: "RECEIVED" as const,
      createdAt: "2022-03-21T09:00:00.000Z",
    };
    api.getOne.mockResolvedValue(
      baseDetail({
        invoices: [
          { ...invoice, id: "invoice-1", invoiceNumber: "ACRW-2022/00076" },
          {
            ...invoice,
            id: "invoice-2",
            invoiceNumber: "ACRW-2022/00077",
            note: "A számla 22 840 Ft, a rendelés 21 650 Ft.",
          },
        ],
      }),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    const note = await screen.findByText(/a rendelés 21 650 Ft/);
    expect(note.closest("li")?.textContent).toContain("ACRW-2022/00077");
  });

  // RED WHEN: a cancelled invoice looks like a valid one, or a valid one is called cancelled.
  it("csak az érvénytelenített számlán áll ott, hogy érvénytelen", async () => {
    const invoice = {
      externalUrl: "https://www.cmfx.hu/FxPrint/?x",
      syncStatus: "RECEIVED" as const,
      createdAt: "2026-07-21T09:00:00.000Z",
    };
    api.getOne.mockResolvedValue(
      baseDetail({
        unasInvoiceStatus: "BILLABLE",
        invoices: [
          { ...invoice, id: "invoice-1", invoiceNumber: "ACRW-2026/00558" },
          {
            ...invoice,
            id: "invoice-2",
            invoiceNumber: "ACRW-2026/00570",
            cancelled: true,
          },
        ],
      }),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    const mark = await screen.findByText("Érvénytelenítve");
    expect(mark.closest("li")?.textContent).toContain("ACRW-2026/00570");
  });

  // RED WHEN: the page still sends the person to the outside link although we keep the PDF; the button asks for another invoice's
  // PDF; a failed download stays silent.
  it("a nálunk tárolt PDF-et nyitja, nem a külső linket, és a hibát kiírja", async () => {
    const invoice = {
      externalUrl: "https://www.cmfx.hu/FxPrint/?x",
      syncStatus: "RECEIVED" as const,
      createdAt: "2026-07-21T09:00:00.000Z",
    };
    api.getOne.mockResolvedValue(
      baseDetail({
        unasInvoiceStatus: "BILLED",
        invoices: [
          { ...invoice, id: "invoice-1", invoiceNumber: "ACRW-2022/00001" },
          {
            ...invoice,
            id: "invoice-2",
            invoiceNumber: "ACRW-2022/00002",
            pdfAvailable: true,
          },
        ],
      }),
    );
    const blob = new Blob(["%PDF-"], { type: "application/pdf" });
    api.invoicePdf.mockResolvedValueOnce(blob);
    const create = vi.fn(() => "blob:szamla");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create }));
    const tab = { location: { href: "" }, close: vi.fn() };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValue(tab as unknown as Window);

    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    const button = await screen.findByRole("button", {
      name: "Számla megnyitása (PDF)",
    });
    // the invoice without our PDF keeps its link, the one with it does not show one
    expect(
      screen.getAllByRole("link", { name: /Számla megnyitása/ }),
    ).toHaveLength(1);
    fireEvent.click(button);
    // on the click itself, before the download: later it would be a blocked popup
    expect(open.mock.calls).toEqual([["", "_blank"]]);
    expect(tab.location.href).toBe("");
    await waitFor(() => expect(tab.location.href).toBe("blob:szamla"));
    expect(tab.close).not.toHaveBeenCalled();
    expect(api.invoicePdf).toHaveBeenCalledWith(
      "token-owner",
      "order-1",
      "invoice-2",
    );
    expect(create).toHaveBeenCalledWith(blob);

    api.invoicePdf.mockRejectedValueOnce(
      new Error("A PDF nem található a dokumentumtárban."),
    );
    fireEvent.click(button);
    expect(
      await screen.findByText("A PDF nem található a dokumentumtárban."),
    ).toBeInTheDocument();
    // no empty tab is left behind
    expect(tab.close).toHaveBeenCalledTimes(1);

    // the browser gave no tab: the second try is with the finished file
    open.mockReturnValue(null);
    api.invoicePdf.mockResolvedValueOnce(blob);
    fireEvent.click(button);
    await waitFor(() =>
      expect(open).toHaveBeenLastCalledWith("blob:szamla", "_blank"),
    );
    open.mockRestore();
    vi.unstubAllGlobals();
  });

  it("egyértelmű üres állapotot mutat, ha a rendeléshez még nincs UNAS-számla", async () => {
    api.getOne.mockResolvedValue(
      baseDetail({ unasInvoiceStatus: "BILLABLE", invoices: [] }),
    );

    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(await screen.findByText("Számlázható")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Ehhez a rendeléshez a UNAS egyelőre nem jelentett kiállított számlát.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Számla megnyitása/ }),
    ).not.toBeInTheDocument();
  });

  it('"Nincs adat" jelzést mutat, ha unasInvoiceStatus null (nem UNAS-eredetű vagy még nem szinkronizált rendelés)', async () => {
    api.getOne.mockResolvedValue(
      baseDetail({ unasInvoiceStatus: null, invoices: [] }),
    );

    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(await screen.findByText("Nincs adat")).toBeInTheDocument();
  });
});

describe("WebshopOrderDetailPage - rendeléstétel audit", () => {
  it("az eltávolított sort auditként mutatja, de csak az aktív sorokat számolja", async () => {
    api.getOne.mockResolvedValue(
      baseDetail({
        lines: [
          {
            id: "line-active",
            variantId: "variant-1",
            sku: "pump_1",
            description: "Reef Pump",
            quantity: "2",
            unit: "db",
            unitNet: "5000",
            taxRate: "27",
            lineGross: "12700",
            syncStatus: "OK",
            syncError: null,
            unasRemovedAt: null,
          },
          {
            id: "line-removed",
            variantId: "variant-2",
            sku: "filter_1",
            description: "Régi Reef Filter",
            quantity: "1",
            unit: "db",
            unitNet: "3000",
            taxRate: "27",
            lineGross: "3810",
            syncStatus: "OK",
            syncError: null,
            unasRemovedAt: "2026-08-09T09:00:00.000Z",
          },
        ],
      }),
    );

    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(await screen.findByText("1 aktív tétel")).toBeInTheDocument();
    expect(screen.getByText("Régi Reef Filter")).toBeInTheDocument();
    expect(screen.getByText("Eltávolítva az UNAS-ból")).toBeInTheDocument();
  });
});

describe("WebshopOrderDetailPage - Rendelés frissítése gomb", () => {
  it("megjelenik orders.manage jogosultsággal", async () => {
    api.getOne.mockResolvedValue(baseDetail());
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(
      await screen.findByRole("button", { name: "Rendelés frissítése" }),
    ).toBeInTheDocument();
  });

  it("nem jelenik meg orders.manage jogosultság nélkül", async () => {
    // VIEWER has orders.view (sees the page normally) but not orders.manage
    // (per ROLE_PERMISSIONS) - the order detail still renders, but the
    // mutating "Rendelés frissítése" button must not.
    auth.session = viewerSession;
    api.getOne.mockResolvedValue(baseDetail());
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    expect(await screen.findByText("UNAS-47679-738905")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Rendelés frissítése" }),
    ).not.toBeInTheDocument();
  });

  it("frissítés közben letiltott, betöltés-feliratú állapotot mutat", async () => {
    api.getOne.mockResolvedValue(baseDetail());
    let resolveRefresh: (value: UnasOrderRefreshResult) => void = () => {};
    api.refreshOrder.mockReturnValue(
      new Promise<UnasOrderRefreshResult>((resolve) => {
        resolveRefresh = resolve;
      }),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    const button = await screen.findByRole("button", {
      name: "Rendelés frissítése",
    });

    fireEvent.click(button);

    const loadingButton = await screen.findByRole("button", {
      name: "Frissítés…",
    });
    expect(loadingButton).toBeDisabled();

    resolveRefresh(refreshResult());
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Rendelés frissítése" }),
      ).not.toBeDisabled(),
    );
  });

  it("sikeres frissítés után lecseréli a képernyőn látható rendelés- és számlaadatokat", async () => {
    api.getOne.mockResolvedValue(
      baseDetail({
        status: "CONFIRMED",
        unasInvoiceStatus: null,
        invoices: [],
      }),
    );
    api.refreshOrder.mockResolvedValue(
      refreshResult({
        status: "COMPLETED",
        // Overrides baseDetail's default "Kiszállítás" - the status badge
        // prefers unasStatusLabel over the STATUS_LABEL[status] fallback
        // (see the component), so this must be cleared for the refreshed
        // "Lezárva" (COMPLETED) label to actually be the one rendered.
        unasStatusLabel: null,
        unasInvoiceStatus: "BILLED",
        invoices: [
          {
            id: "invoice-1",
            invoiceNumber: "SZ-2026-000200",
            externalUrl: "https://szamlazz.hu/szamla/SZ-2026-000200.pdf",
            syncStatus: "RECEIVED",
            createdAt: "2026-07-26T09:00:00.000Z",
          },
        ],
      }),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    const button = await screen.findByRole("button", {
      name: "Rendelés frissítése",
    });

    fireEvent.click(button);

    expect(await screen.findByText("Lezárva")).toBeInTheDocument();
    expect(await screen.findByText("SZ-2026-000200")).toBeInTheDocument();
    expect(screen.getByText("Számlázva")).toBeInTheDocument();
    expect(
      screen.getByText(/A rendelés adatai frissültek/),
    ).toBeInTheDocument();
    expect(api.refreshOrder).toHaveBeenCalledWith("token-owner", "order-1");
  });

  it("egyértelműen jelzi, ha egy élő UNAS-rendelés stabil Id alapján helyreállította a korábbi téves törlésjelölést", async () => {
    api.getOne.mockResolvedValue(
      baseDetail({
        status: "CANCELLED",
        unasDeletedAt: "2026-08-08T20:13:16.000Z",
      }),
    );
    api.refreshOrder.mockResolvedValue(
      refreshResult({ status: "CONFIRMED", unasDeletedAt: null }),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    const button = await screen.findByRole("button", {
      name: "Rendelés frissítése",
    });

    fireEvent.click(button);

    expect(
      await screen.findByText("A téves törlésjelölés helyreállt"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/auditált készletmozgással megtörtént/),
    ).toBeInTheDocument();
    expect(screen.getByText("Az UNAS készlet frissült")).toBeInTheDocument();
    expect(screen.queryByText(/Törölve a UNAS-ban/)).not.toBeInTheDocument();
  });

  it("külön jelzi, ha a célzott UNAS készletpublikálás hibára fut", async () => {
    api.getOne.mockResolvedValue(baseDetail());
    api.refreshOrder.mockResolvedValue(
      refreshResult(
        {},
        { claimed: 1, succeeded: 0, retried: 1, deadLettered: 0 },
      ),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));

    fireEvent.click(
      await screen.findByRole("button", { name: "Rendelés frissítése" }),
    );

    expect(
      await screen.findByText("Az UNAS készletfrissítés nem fejeződött be"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Újrapróbálásra vár: 1/)).toBeInTheDocument();
  });

  it("hiba esetén egyértelmű hibaüzenetet mutat, és nem cseréli le a meglévő adatokat", async () => {
    api.getOne.mockResolvedValue(baseDetail({ status: "CONFIRMED" }));
    api.refreshOrder.mockRejectedValue(
      new Error("A UNAS API átmenetileg nem elérhető."),
    );
    render(createElement(WebshopOrderDetailPage, { orderId: "order-1" }));
    const button = await screen.findByRole("button", {
      name: "Rendelés frissítése",
    });

    fireEvent.click(button);

    expect(
      await screen.findByText("A UNAS API átmenetileg nem elérhető."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("A rendelés frissítése nem sikerült"),
    ).toBeInTheDocument();
    // The order detail already on screen is untouched by the failed refresh.
    expect(screen.getByText("Nagy Péter")).toBeInTheDocument();
  });
});

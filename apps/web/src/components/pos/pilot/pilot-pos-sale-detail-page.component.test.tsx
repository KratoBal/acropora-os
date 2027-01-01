import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  BillingPosSale,
  PosSaleDetail,
  PosSaleReturns,
  Session,
} from "@acropora/types";
import { PERMISSIONS } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotPosSaleDetailPage } from "./pilot-pos-sale-detail-page";

/**
 * A `next/font/local` HÍVÁSA A NEXT.JS FORDÍTÓI MAKRÓJA -- vitest alatt,
 * Next build nélkül nem futtatható, `TypeError: default is not a
 * function`-nal bukik. Tranzitíven kerül ide (`pilot-ui.tsx` ->
 * `pilot-font.ts`), lásd ugyanezt a mockot a
 * `pilot-service-job-detail-page.component.test.tsx`-ben.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

/**
 * A `pilot-pos-sale-detail-page.tsx` LOGIKÁJA SZÓ SZERINT A RÉGI
 * `pos-sale-detail-page.tsx`-BŐL JÖN -- lásd `pilot-pos-terminal-page.tsx`
 * fejlécét ugyanerről az elvről. Ez a fájl a régi
 * `pos-sale-detail-page.component.test.tsx` állításait ismétli a pilot
 * komponensre.
 */

const navigation = vi.hoisted(() => ({
  push: vi.fn(),
}));

const api = vi.hoisted(() => ({
  getSale: vi.fn(),
  // the point reversal card (d21d0594): no accrued point here, so the card stays away
  saleLoyaltyReversals: vi.fn(),
  saleReturns: vi.fn(),
  returnSale: vi.fn(),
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

const billing = vi.hoisted(() => ({ posSale: vi.fn() }));

vi.mock("@/lib/api/pos", () => ({ posApi: api }));
vi.mock("@/lib/api/billing-documents", () => ({
  billingDocumentsApi: billing,
}));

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

const saleDetail: PosSaleDetail = {
  id: "sale-1",
  orderNumber: "POS-0001",
  status: "COMPLETED",
  paymentMethod: "CASH",
  customerName: null,
  soldByName: "Acropora Tulajdonos",
  currency: "HUF",
  totalNet: "19606",
  totalTax: "5294",
  totalGross: "24900",
  discountPercent: "5",
  createdAt: "2026-07-25T10:00:00.000Z",
  completedAt: "2026-07-25T10:00:01.000Z",
  lines: [
    {
      id: "line-1",
      variantId: "variant-1",
      sku: "RS-RM500",
      productName: "Red Sea ReefMat 500",
      quantity: "1",
      unit: "db",
      unitNet: "19606",
      taxRate: "27",
      lineGross: "24900",
      discountPercent: "10",
      syncStatus: "OK",
      syncError: null,
    },
  ],
};

const saleInvoice = (over: Partial<BillingPosSale> = {}): BillingPosSale => ({
  saleId: "sale-1",
  orderNumber: "POS-0001",
  customerId: null,
  soldOn: "2026-07-25",
  paymentMethod: "CASH",
  lines: [],
  loyaltyLines: [],
  invoice: null,
  draft: null,
  refusal: null,
  ...over,
});

// the return card (0beddccf) has its own spec; here one line can come back
const nothingReturned: PosSaleReturns = {
  refusal: null,
  wholeOnly: false,
  loyalty: null,
  lines: [
    {
      lineId: "line-1",
      quantity: "1",
      returnedQuantity: "0",
      returnableQuantity: "1",
      paidGross: "24900",
      returnableGross: "24900",
    },
  ],
  returns: [],
};

beforeEach(() => {
  auth.session = ownerSession;
  navigation.push.mockReset();
  api.getSale.mockReset();
  api.saleLoyaltyReversals.mockReset();
  api.saleLoyaltyReversals.mockResolvedValue({ mode: null });
  api.returnSale.mockReset();
  api.saleReturns.mockReset();
  api.saleReturns.mockResolvedValue(nothingReturned);
  billing.posSale.mockReset();
  billing.posSale.mockResolvedValue(saleInvoice());
});

/*
  THE SALE'S INVOICE (card 159ffef1). WHAT TURNS IT RED: the button starts an ordinary invoice instead of the sale's own; it is offered
  beside a live invoice, against the server's refusal, or without the right to make one; the finished invoice cannot be reached.
*/
describe("the sale's invoice", () => {
  const show = async () => {
    api.getSale.mockResolvedValue(saleDetail);
    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));
    await screen.findByRole("heading", { name: "Számla" });
  };
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));

  it("starts the invoice from the sale, and says the stock is already done", async () => {
    await show();
    expect(
      screen.getByText(/A készletet az eladás már levonta/),
    ).toBeInTheDocument();
    press("Számla készítése");
    expect(navigation.push).toHaveBeenCalledWith(
      "/penzugy/szamlazas/uj?eladas=sale-1",
    );
  });

  it("opens the live invoice, and offers no new one", async () => {
    billing.posSale.mockResolvedValue(
      saleInvoice({
        invoice: { id: "inv-1", number: "E-7", holdsReturned: false },
        refusal: "már van számla",
      }),
    );
    await show();
    expect(screen.getByText(/számla készült: E-7/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /készítése/ })).toBeNull();
    press("Számla megnyitása");
    expect(navigation.push).toHaveBeenCalledWith("/penzugy/szamlazas/inv-1");
  });

  it("an invoice that still holds returned goods asks to be cancelled; read again after a return is recorded", async () => {
    billing.posSale.mockResolvedValueOnce(
      saleInvoice({
        invoice: { id: "inv-1", number: "E-7", holdsReturned: false },
        refusal: "már van számla",
      }),
    );
    await show();
    expect(screen.queryByText(/Sztornózd a számlát/)).toBeNull();
    billing.posSale.mockResolvedValue(
      saleInvoice({
        invoice: { id: "inv-1", number: "E-7", holdsReturned: true },
        refusal: "már van számla",
      }),
    );
    api.returnSale.mockResolvedValue({
      id: "r1",
      number: "VISSZ-1",
      totalGross: "24900",
      refundMethod: "CASH",
      lines: [],
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Minden tétel" }),
    );
    press("Visszavétel");
    press("Visszavétel rögzítése");
    expect(await screen.findByText(/Sztornózd a számlát/)).toBeInTheDocument();
  });

  it("continues the draft", async () => {
    billing.posSale.mockResolvedValue(saleInvoice({ draft: { id: "d-1" } }));
    await show();
    press("Vázlat folytatása");
    expect(navigation.push).toHaveBeenCalledWith(
      "/penzugy/szamlazas/d-1/szerkesztes",
    );
  });

  it("shows the refusal without a button", async () => {
    billing.posSale.mockResolvedValue(
      saleInvoice({ refusal: "Hűségponttal fizették." }),
    );
    await show();
    expect(screen.getByText("Hűségponttal fizették.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Számla|Vázlat/ })).toBeNull();
  });

  it("without the billing rights neither the button nor the question is there", async () => {
    auth.session = {
      ...ownerSession,
      user: {
        ...ownerSession.user,
        role: "WAREHOUSE",
        permissions: [PERMISSIONS.ORDERS_VIEW],
      },
    } as Session;
    api.getSale.mockResolvedValue(saleDetail);
    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));
    await screen.findByText("Tételek");
    expect(billing.posSale).not.toHaveBeenCalled();
  });
});

describe("PilotPosSaleDetailPage", () => {
  it("visszalép a pénztárhoz a közös nyíl-linkkel", async () => {
    api.getSale.mockResolvedValue(saleDetail);
    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));
    const back = await screen.findByRole("link", { name: "Pénztár" });
    expect(back).toHaveAttribute("href", "/pos");
  });

  it("orders.view jogosultság nélkül megtagadja a hozzáférést, és nem indul API-hívás", () => {
    auth.session = null;

    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));

    expect(
      screen.getByText("Nincs hozzáférésed ehhez az eladáshoz"),
    ).toBeInTheDocument();
    expect(api.getSale).not.toHaveBeenCalled();
  });

  it("betölti és megjeleníti az eladás tételeit és összegeit", async () => {
    api.getSale.mockResolvedValue(saleDetail);

    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));

    await waitFor(() =>
      expect(api.getSale).toHaveBeenCalledWith("token-owner", "sale-1"),
    );
    expect(await screen.findByText("Red Sea ReefMat 500")).toBeInTheDocument();

    // A "24 900 Ft" összeg szándékosan jelenik meg kétszer: egyszer az
    // összesítő "Bruttó" mezőjében, egyszer a tételsor "Bruttó" oszlopában
    // -- ugyanaz a kalibrált állítás, mint a régi komponens tesztjében.
    expect(screen.getAllByText(/24.900\s?Ft/)).toHaveLength(2);
    const lineRow = screen.getByRole("row", { name: /RS-RM500/ });
    expect(within(lineRow).getByText(/24.900\s?Ft/)).toBeInTheDocument();
    expect(within(lineRow).getByText("10%")).toBeInTheDocument();
    expect(screen.getByText("5%")).toBeInTheDocument();
  });

  /**
   * T1.5: a POS amount reads as stored. The net unit price and the net and VAT parts keep their
   * fillér, so net + VAT reads as the gross; and the gross keeps it too, because the server
   * stores the payable gross after the discount without rounding (`pos-sale.service.ts`): a
   * whole-forint button would show 1000 Ft for a 999,50 Ft charge (barracuda, msg 41657). A
   * whole amount stays whole. MI PIROSÍT: a fillér lekerekítve (787 Ft, 1000 Ft a 999,50
   * helyett), vagy egy egész összeg tizedesekkel (1000,00 Ft).
   */
  it("a nettó és az ÁFA fillérrel, az egész bruttó egészként", async () => {
    api.getSale.mockResolvedValue({
      ...saleDetail,
      totalNet: "787.4",
      totalTax: "212.6",
      totalGross: "1000",
      lines: [{ ...saleDetail.lines[0]!, unitNet: "787.4", lineGross: "1000" }],
    });

    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));

    expect(await screen.findByText("Red Sea ReefMat 500")).toBeInTheDocument();
    expect(screen.getAllByText("787,40 Ft")).toHaveLength(2);
    expect(screen.getByText("212,60 Ft")).toBeInTheDocument();
    expect(screen.getAllByText("1000 Ft")).toHaveLength(2);
  });

  it("a kedvezmény utáni filléres bruttó fillérrel látszik, nem kerekítve", async () => {
    api.getSale.mockResolvedValue({
      ...saleDetail,
      totalNet: "787",
      totalTax: "212.5",
      totalGross: "999.5",
      lines: [{ ...saleDetail.lines[0]!, unitNet: "787", lineGross: "999.5" }],
    });

    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));

    expect(await screen.findByText("Red Sea ReefMat 500")).toBeInTheDocument();
    expect(screen.getAllByText("999,50 Ft")).toHaveLength(2);
    expect(screen.queryByText("1000 Ft")).toBeNull();
  });

  /**
   * TASK pos-penztargep-kassza: a CASH eladás felirata "Pénztárgép" (a régi
   * "Készpénz" már nem jelenhet meg), a CASH_DESK-é "Kassza". MI PIROSÍT: ha a
   * címketérkép nem ismerné a CASH_DESK-et (üres felirat), vagy a CASH
   * felirata visszaállna.
   */
  it("a fizetési mód felirata: CASH Pénztárgép, CASH_DESK Kassza", async () => {
    api.getSale.mockResolvedValue(saleDetail);
    const first = render(
      createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }),
    );
    expect((await screen.findAllByText("Pénztárgép")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("Készpénz")).toBeNull();
    first.unmount();

    api.getSale.mockResolvedValue({
      ...saleDetail,
      paymentMethod: "CASH_DESK",
    });
    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));
    expect((await screen.findAllByText("Kassza")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Pénztárgép")).toBeNull();
  });

  it("API-hibát jelenít meg", async () => {
    api.getSale.mockRejectedValue(
      new Error("Az eladás betöltése nem sikerült."),
    );

    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));

    expect(
      await screen.findByText("Az eladás betöltése nem sikerült."),
    ).toBeInTheDocument();
  });
  it("függő és hibás UNAS-szinkron mellett az eladás és összegei érvényesek maradnak", async () => {
    api.getSale.mockResolvedValue({
      ...saleDetail,
      lines: [
        { ...saleDetail.lines[0], syncStatus: "PENDING" },
        {
          ...saleDetail.lines[0],
          id: "failed",
          sku: "FAIL",
          syncStatus: "FAILED",
          syncError: "UNAS nem elérhető",
        },
      ],
    });
    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));
    expect(await screen.findByText("UNAS nem elérhető")).toBeInTheDocument();
    expect(screen.getByText("Függőben")).toBeInTheDocument();
    expect(screen.getByText("Hiba")).toBeInTheDocument();
    expect(
      screen.getByText(/0 tétel szinkronizálva · 1 függőben · 1 hiba/),
    ).toHaveTextContent("A POS eladás ettől függetlenül érvényes.");
    expect(
      screen.getByRole("heading", { name: "POS-0001" }),
    ).toBeInTheDocument();
  });

  // A KÉZI TÉTEL (hétfői lista M3): nem termék, tehát nincs szinkronja. MI
  // PIROSÍT: ha „Függőben” jelvényt kapna, vagy a szinkron-számlálóba esne.
  it("a kézi tétel jelvénye „Kézi tétel”, és nem számít a szinkronba", async () => {
    api.getSale.mockResolvedValue({
      ...saleDetail,
      lines: [
        saleDetail.lines[0],
        {
          ...saleDetail.lines[0],
          id: "manual",
          variantId: null,
          sku: "KÉZI",
          productName: "Akvárium beüzemelés",
          syncStatus: "PENDING",
        },
      ],
    });
    render(createElement(PilotPosSaleDetailPage, { saleId: "sale-1" }));
    const row = await screen.findByRole("row", { name: /Akvárium beüzemelés/ });
    expect(
      [
        within(row).queryByText("Kézi tétel") !== null,
        within(row).queryByText("Függőben"),
        screen
          .getByText(/tétel szinkronizálva/)
          .textContent?.match(
            /\d+ tétel szinkronizálva · \d+ függőben · \d+ hiba/,
          )?.[0],
      ],
      "POS-WEB-MANUAL-DETAIL",
    ).toEqual([true, null, "1 tétel szinkronizálva · 0 függőben · 0 hiba"]);
  });
});

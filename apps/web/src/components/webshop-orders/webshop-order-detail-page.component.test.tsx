import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { PERMISSIONS, ROLE_PERMISSIONS } from "@acropora/types";
import type {
  Session,
  WebshopOrderDetail,
  WebshopSentBackRefund,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  WebshopOrderDetailPage,
  mailStateOf,
  methodChangeText,
  statusMailText,
} from "./webshop-order-detail-page";
import { ApiError } from "@/lib/api/client";

/*
  A WEBSHOP RENDELÉS ADATLAPJA, OLVASVA. MI PIROSÍT: a csomag lépés nem mondja,
  hogy előbb a számla kell; az utánvét díja nem külön sor; a zárolt és a
  levonandó összeg nem látszik; a Stripe ID nem másolható; a kapcsolódó
  rendelés nem nyitható; egy még be nem kötött művelet gombként áll
  (Státusz módosítása, ceruza); hibánál nincs „Újra”; jog nélkül betölt.
*/
const api = vi.hoisted(() => ({
  detail: vi.fn(),
  changeStatus: vi.fn(),
  resendStatusMail: vi.fn(),
  editLine: vi.fn(),
  addLine: vi.fn(),
  addCustomLine: vi.fn(),
  releaseHold: vi.fn(),
  switchToTransfer: vi.fn(),
  settleManualRefund: vi.fn(),
  settleSignal: vi.fn(),
  reopenSignal: vi.fn(),
  settleSentBackRefund: vi.fn(),
  reopenSentBackRefund: vi.fn(),
  sendPaymentLink: vi.fn(),
  updateAddress: vi.fn(),
  saveInternalNote: vi.fn(),
  pickupPoints: vi.fn(),
  changePoint: vi.fn(),
  shippingOptions: vi.fn(),
  shippingOptionPoints: vi.fn(),
  changeShippingMethod: vi.fn(),
  saveNotes: vi.fn(),
  split: vi.fn(),
  shortages: vi.fn(),
  openShortage: vi.fn(),
  agreeShortage: vi.fn(),
  resolveShortage: vi.fn(),
  replacementVariants: vi.fn(),
  issueInvoice: vi.fn(),
  invoiceSummary: vi.fn(),
  issueAdvanceInvoice: vi.fn(),
  advanceInvoiceSummary: vi.fn(),
  issueFinalInvoice: vi.fn(),
  finalInvoiceSummary: vi.fn(),
  issueDeliveryNote: vi.fn(),
  sendProforma: vi.fn(),
  proformaSummary: vi.fn(),
  recordTransferReceived: vi.fn(),
  recordTransferRefund: vi.fn(),
  recordBalanceReceived: vi.fn(),
  syncTransferToShop: vi.fn(),
  createParcel: vi.fn(),
  parcelLabel: vi.fn(),
  releaseParcel: vi.fn(),
  cancelParcel: vi.fn(),
  parcelCancelledAtCarrier: vi.fn(),
  parcelTracking: vi.fn(),
  loyalty: vi.fn(),
  adjustLoyalty: vi.fn(),
}));
const billing = vi.hoisted(() => ({ pdf: vi.fn() }));
const auth = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/webshop-orders", () => ({ webshopOrdersApi: api }));

/* the order invoice's confirmation window (card 7ba97e0d, S2): what the server's summary says */
const INVOICE_SUMMARY = {
  documentId: "webshop-order_38",
  buyerName: "Nagy Emese",
  buyerAddress: "1011 Budapest, Fő utca 1.",
  buyerTaxNumber: null,
  buyerEuTaxNumber: null,
  buyerEmail: "emese@example.hu",
  issueDate: "2026-11-11",
  fulfillmentDate: "2026-11-11",
  dueDate: "2026-11-19",
  paymentMethod: "Átutalás",
  showsPaymentFields: true,
  dueDateFollowsIssueDate: false,
  fingerprint: "f".repeat(64),
};
const CONFIRMED = {
  issueDate: INVOICE_SUMMARY.issueDate,
  fulfillmentDate: INVOICE_SUMMARY.fulfillmentDate,
  dueDate: INVOICE_SUMMARY.dueDate,
  fingerprint: INVOICE_SUMMARY.fingerprint,
};
const ISSUE_DIALOG = "Biztos, hogy kiállítod a számlát?";
/* the proforma's window (card 7ba97e0d follow-up): its send address is the ORDER's e-mail */
const PROFORMA_SUMMARY = {
  ...INVOICE_SUMMARY,
  documentId: "doc_p1",
  buyerEmail: "rendeles@example.hu",
  grossAmount: "20840.0000",
  advance: false,
};
const PROFORMA_CONFIRMED = {
  issueDate: PROFORMA_SUMMARY.issueDate,
  fulfillmentDate: PROFORMA_SUMMARY.fulfillmentDate,
  dueDate: PROFORMA_SUMMARY.dueDate,
  fingerprint: PROFORMA_SUMMARY.fingerprint,
};
/** The window, once the summary is in (its buttons wait for it). */
async function invoiceDialog() {
  const dialog = await screen.findByRole("dialog", { name: ISSUE_DIALOG });
  await within(dialog).findByText(INVOICE_SUMMARY.buyerName);
  return dialog;
}
vi.mock("@/lib/api/billing-documents", () => ({
  billingDocumentsApi: billing,
}));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "font-pilot" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/webshop/rendelesek/order_38",
  useSearchParams: () => new URLSearchParams(),
}));

const session = (
  role: "OWNER" | "SERVICE" | "WAREHOUSE" | "SALES",
): Session => ({
  id: "s",
  token: "token",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "u",
    email: "u@acropora.local",
    displayName: "Felhasználó",
    role,
    customerId: null,
    supplierId: null,
  },
});

/**
 * AN ORDER HANDLER WITHOUT THE INVOICE RIGHTS. Since 2026-10-08 the SALES
 * template issues invoices (Balázs), so "orders.manage without billing.issue"
 * is a SALES user whose billing writes were taken away person by person.
 */
const salesWithoutBilling = (): Session => {
  const base = session("SALES");
  return {
    ...base,
    user: {
      ...base.user,
      permissions: ROLE_PERMISSIONS.SALES.filter(
        (permission) =>
          permission !== PERMISSIONS.BILLING_CREATE &&
          permission !== PERMISSIONS.BILLING_ISSUE &&
          permission !== PERMISSIONS.BILLING_RESEND,
      ),
    },
  };
};

const detail: WebshopOrderDetail = {
  id: "order_38",
  displayId: 38,
  createdAt: "2026-10-05T11:21:00.000Z",
  currency: "HUF",
  status: {
    code: "confirmed",
    label: "Visszaigazolva",
    changedAt: new Date(Date.now() - 2 * 3_600_000).toISOString(),
    stale: false,
  },
  nextStatuses: [{ status: "stocking", label: "Készletezés alatt" }],
  customer: {
    name: "Nagy Emese",
    email: "emese@example.hu",
    phone: "+36 30 555 0137",
    isNew: true,
    guest: false,
    unsuccessfulOrderCount: 0,
    hasOtherOpenOrder: false,
  },
  dispatchPreview: { ready: true, reason: null, codHuf: null },

  billingAddress: {
    name: "Nagy Emese",
    company: null,
    line: "1117 Budapest, Fehérvári út 24.",
    countryCode: "HU",
    phone: null,
    fields: {
      lastName: "Nagy",
      firstName: "Emese",
      company: null,
      taxNumber: null,
      postalCode: "1117",
      city: "Budapest",
      line1: "Fehérvári út 24.",
      line2: null,
      phone: null,
      countryCode: "HU",
    },
  },
  shippingAddress: null,
  shipping: {
    method: "Foxpost csomagpont",
    storePickup: false,
    carrier: "FOXPOST",
    pickupPoint: {
      id: "HU12345",
      name: "FOXPOST Allee",
      address: "1117 Budapest, Október huszonharmadika u. 8–10.",
      kind: null,
      type: "FOXPOST automata",
    },
  },
  lines: [
    {
      id: "i1",
      title: "Reef Salt Pro 20 kg",
      variantTitle: null,
      sku: "RSP-20",
      quantity: 1,
      unitPrice: 18900,
      total: 18900,
    },
  ],
  totals: {
    subtotal: 18900,
    discount: 0,
    shipping: 1490,
    codFee: 450,
    credits: [],
    total: 20840,
  },
  payment: {
    method: "Stripe",
    state: "AUTHORIZED",
    authorized: 20840,
    toCapture: 20840,
    captured: 0,
    refunded: 0,
    stripePaymentIntentId: "pi_3QX8fJ",
  },
  invoiceNumber: null,
  invoice: null,
  deliveryNote: null,
  advanceInvoice: null,
  finalInvoice: null,
  bankTransfer: false,
  proforma: null,
  transferReceipt: null,
  balanceReceipt: null,
  balanceDue: null,
  externalInvoice: null,
  parcel: null,
  cardPayment: null,
  osCustomer: null,
  internalNote: null,
  notes: { customer: null, carrier: null },
  notesEdit: {
    customer: { allowed: true, reason: null },
    carrier: { allowed: true, reason: null },
  },
  pointEdit: { allowed: true, reason: null },
  methodEdit: { allowed: true, reason: null },
  addressEdit: {
    billing: { allowed: true, reason: null },
    shipping: { allowed: true, reason: null },
  },
  lineEdit: { allowed: true, reason: null },
  transferSwitch: { allowed: false, reason: null },
  splitEdit: { allowed: true, reason: null },
  split: { from: null, into: [] },
  steps: [
    {
      key: "confirm",
      label: "Visszaigazolás",
      detail: "Visszaigazolva",
      state: "done",
    },
    {
      key: "invoice",
      label: "Számla",
      detail: "Számla kiállítása",
      state: "current",
    },
    {
      key: "parcel",
      label: "Csomag",
      detail: "Előbb állítsd ki a számlát",
      state: "blocked",
    },
    {
      key: "delivery",
      label: "Kiszállítás",
      detail: "Levonás a kártyáról",
      state: "todo",
    },
    {
      key: "closed",
      label: "Átvéve / Lezárva",
      detail: "Végállapot",
      state: "todo",
    },
  ],
  relatedOrder: { id: "order_39", displayId: 39, role: "pickup" },
  history: [
    {
      at: "2026-10-05T11:21:00.000Z",
      text: "Rendelés létrejött · Feldolgozásra vár",
      mail: null,
    },
  ],
};

beforeEach(() => {
  // the loyalty card loads on its own; a guest-like answer keeps it out of the way of the page's own tests
  api.loyalty.mockReset().mockResolvedValue({ available: false });
  api.adjustLoyalty.mockReset();
  api.parcelTracking.mockReset().mockResolvedValue({
    events: [],
    checkedAt: "2026-10-06T08:00:00.000Z",
  });
  auth.session = session("OWNER");
  api.detail.mockReset();
  api.changeStatus.mockReset();
  api.resendStatusMail.mockReset();
  api.editLine.mockReset();
  api.addLine.mockReset();
  api.addCustomLine.mockReset();
  api.releaseHold.mockReset();
  api.switchToTransfer.mockReset();
  api.settleManualRefund.mockReset();
  api.settleSignal.mockReset();
  api.reopenSignal.mockReset();
  api.settleSentBackRefund.mockReset();
  api.reopenSentBackRefund.mockReset();
  api.sendPaymentLink.mockReset();
  api.updateAddress.mockReset();
  api.saveInternalNote.mockReset();
  api.split.mockReset();
  api.shortages.mockReset().mockResolvedValue([]);
  api.shippingOptions.mockReset();
  api.shippingOptionPoints.mockReset();
  api.changeShippingMethod.mockReset();
  api.replacementVariants.mockReset();
  api.issueInvoice.mockReset();
  api.invoiceSummary.mockReset().mockResolvedValue(INVOICE_SUMMARY);
  api.issueAdvanceInvoice.mockReset();
  api.advanceInvoiceSummary.mockReset().mockResolvedValue(INVOICE_SUMMARY);
  api.issueFinalInvoice.mockReset();
  api.finalInvoiceSummary.mockReset().mockResolvedValue(INVOICE_SUMMARY);
  api.issueDeliveryNote.mockReset();
  api.sendProforma.mockReset();
  api.proformaSummary.mockReset().mockResolvedValue(PROFORMA_SUMMARY);
  api.recordTransferReceived.mockReset();
  api.recordBalanceReceived.mockReset();
  api.syncTransferToShop.mockReset();
  api.createParcel.mockReset();
  api.parcelLabel.mockReset();
  api.releaseParcel.mockReset();
  api.cancelParcel.mockReset();
  api.parcelCancelledAtCarrier.mockReset();
  billing.pdf.mockReset();
});

describe("WebshopOrderDetailPage", () => {
  // card c550937d: what the close would end with the shipped order, said before it is confirmed
  it.each([
    [
      "the hold released",
      { cardHeld: true, closeCancels: true },
      /zárolás is feloldódik/,
    ],
    [
      "the hold staying",
      { cardHeld: true, closeCancels: false },
      /zárolás viszont megmarad/,
    ],
    [
      "no card",
      { cardHeld: false, closeCancels: true },
      /bolti rendelés nem lesz\.$/,
    ],
  ])(
    "warns before the unsuccessful close while the pickup order is missing: %s",
    async (_name, pickupMissing, words) => {
      api.detail.mockResolvedValue({
        ...detail,
        pickupMissing,
        nextStatuses: [
          { status: "stocking", label: "Készletezés alatt" },
          {
            status: "closed_unsuccessfully",
            label: "Sikertelenül lezárt rendelés",
          },
        ],
      });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Státusz módosítása" }),
      );
      const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
      expect(within(dialog).queryByTestId("lezaras-bolti-hianyzik")).toBeNull();
      fireEvent.change(within(dialog).getByLabelText("Következő státusz"), {
        target: { value: "closed_unsuccessfully" },
      });
      expect(
        within(dialog).getByTestId("lezaras-bolti-hianyzik").textContent,
      ).toMatch(words);
    },
  );

  it("says nothing before the close when the webshop names no missing pickup order", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      nextStatuses: [
        {
          status: "closed_unsuccessfully",
          label: "Sikertelenül lezárt rendelés",
        },
      ],
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Státusz módosítása" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
    expect(within(dialog).queryByTestId("lezaras-bolti-hianyzik")).toBeNull();
  });

  // card 24a40d20: what the invoice does not take from stock is said on the invoice card
  it("lists the stock warnings on the invoice card, and none without them", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      stockWarnings: ["„A”: ezt a tételt az OS készletéből nem vonjuk le."],
    });
    const view = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    const card = await screen.findByRole("region", { name: "Számla" });
    expect(
      within(card).getByTestId("webshop-stock-warnings").textContent,
    ).toContain("„A”: ezt a tételt");
    view.unmount();
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("region", { name: "Számla" });
    expect(screen.queryByTestId("webshop-stock-warnings")).toBeNull();
  });

  // card 24a40d20: a storno'd invoice does not count and is named, and the card offers the button again
  it("names the storno'd invoice and offers a new one", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      cancelledInvoice: { id: "webshop-order_38", number: "E-2027-1" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    const note = within(card).getByTestId("webshop-cancelled-invoice");
    expect(note.textContent).toContain("E-2027-1 számlát sztornózták");
    expect(
      within(note).getByRole("link", { name: "E-2027-1" }).getAttribute("href"),
    ).toBe("/penzugy/szamlazas/webshop-order_38");
    expect(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    ).toBeTruthy();
  });

  // card d305e78a: more gift card than the order costs (the test shop's #333)
  it("says why there is no invoice button on a total below zero", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      totals: { ...detail.totals, total: -500 },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    expect(
      within(card).getByTestId("webshop-negative-total").textContent,
    ).toContain("A rendelés végösszege negatív (-500 Ft)");
    expect(
      within(card).queryByRole("button", { name: "Számla kiállítása" }),
    ).toBeNull();
  });

  // card d305e78a: the surplus of a gift card went back to the card
  it("says on the credit's row how much went back to the card", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      totals: {
        ...detail.totals,
        credits: [
          {
            id: "cl_1",
            kind: "gift_card",
            label: "Ajándékkártya",
            amount: 11500,
            points: null,
            returned: 500,
          },
        ],
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(
      (await screen.findByTestId("order-credit-label")).textContent,
    ).toMatch(/^Ajándékkártya \(500\sFt visszaírva a kártyára\)$/);
  });

  // card b5677bad: the same for the points of the customer
  it("says on the points' row how much went back to the customer", async () => {
    const credit = {
      id: "cl_1",
      kind: "loyalty",
      label: "Hűségpont",
      amount: 8000,
      returned: 8500,
    };
    api.detail.mockResolvedValue({
      ...detail,
      totals: {
        ...detail.totals,
        credits: [
          { ...credit, points: 8000 },
          { ...credit, id: "cl_2", points: null },
        ],
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(
      (await screen.findAllByTestId("order-credit-label")).map(
        (label) => label.textContent,
      ),
    ).toEqual([
      expect.stringMatching(
        /^Hűségpont \(8000 pont, 8500\sFt pontként visszaírva\)$/,
      ),
      expect.stringMatching(/^Hűségpont \(8500\sFt pontként visszaírva\)$/),
    ]);
  });

  it("shows the order the way the design does", async () => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));

    expect(await screen.findByRole("heading", { name: "#38" })).toBeTruthy();
    expect(
      screen.getByText("Visszaigazolva", { selector: "span.rounded-full" }),
    ).toBeTruthy();

    const steps = screen.getByRole("list", { name: "Feldolgozási lépések" });
    const parcel = within(steps).getByRole("listitem", {
      name: "3. Csomag: várakozik",
    });
    expect(within(parcel).getByText("Előbb állítsd ki a számlát")).toBeTruthy();
    expect(
      within(steps).getByRole("listitem", { name: "2. Számla: folyamatban" }),
    ).toBeTruthy();

    const banner = screen.getByRole("link", { name: "Megnyitás" });
    expect(banner.getAttribute("href")).toBe("/webshop/rendelesek/order_39");
    expect(
      screen.getByText(/Kapcsolódó rendelés: #39 · bolti átvétel/),
    ).toBeTruthy();

    const items = screen.getByRole("region", { name: "Tételek" });
    expect(within(items).getByText("Utánvét kezelési díj")).toBeTruthy();
    expect(within(items).getByText("450 Ft")).toBeTruthy();
    expect(within(items).getByText("Zárolva: 20 840 Ft")).toBeTruthy();
    expect(within(items).getByText("Levonásra kerül: 20 840 Ft")).toBeTruthy();

    expect(
      screen.getByRole("link", { name: "E-mail küldése" }).getAttribute("href"),
    ).toBe("mailto:emese@example.hu");
    expect(
      screen.getByRole("link", { name: "Hívás" }).getAttribute("href"),
    ).toBe("tel:+36305550137");
  });

  // the back-step is the shared small left arrow link to the order list (Picasso R12): a link, not a button, and the same target as before
  it("steps back to the order list with the shared arrow link", async () => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("heading", { name: "#38" });
    const back = screen.getByRole("link", { name: "Rendelések" });
    expect(back.getAttribute("href")).toBe("/webshop/rendelesek");
    expect(back.className).toContain("text-pilot-grey-400");
    expect(screen.queryByText(/Vissza a rendelésekhez/)).toBeNull();
  });

  it("shows every credit between the totals, so the rows add up to the total (card e62a1a64)", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      totals: {
        ...detail.totals,
        credits: [
          {
            id: "cl_p",
            kind: "loyalty",
            label: "Hűségpont",
            amount: 400,
            points: 400,
          },
          {
            id: "cl_g",
            kind: "gift_card",
            label: "Ajándékkártya",
            amount: 5000,
            points: null,
          },
        ],
        total: 15440,
      },
    });
    api.shortages.mockResolvedValue([]);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("heading", { name: "#38" });
    const labels = (await screen.findAllByTestId("order-credit-label")).map(
      (node) => node.textContent,
    );
    const amounts = screen
      .getAllByTestId("order-credit-amount")
      .map((node) => node.textContent?.replace(/\s/g, " "));
    expect(labels).toEqual(["Hűségpont (400 pont)", "Ajándékkártya"]);
    expect(amounts).toHaveLength(2);
    expect(amounts[0]).toMatch(/^−.*400/);
    expect(amounts[1]).toMatch(/^−.*5\s?000/);
  });

  it("marks the line whose ordered quantity exceeds the stock, and only that line (task os-webshop-rendeles-keszlet-jelzo)", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      lines: [
        {
          ...detail.lines[0]!,
          quantity: 2,
          stockOnHand: 1,
          exceedsStock: true,
        },
        {
          ...detail.lines[0]!,
          id: "i9",
          sku: "OK-1",
          quantity: 1,
          stockOnHand: 5,
          exceedsStock: false,
        },
      ],
    });
    api.shortages.mockResolvedValue([]);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("heading", { name: "#38" });
    const marks = await screen.findAllByTestId("line-exceeds-stock");
    expect(marks).toHaveLength(1);
    expect(marks[0]!.textContent).toContain("1 db");
  });

  it("an order without a credit shows no credit row", async () => {
    api.detail.mockResolvedValue(detail);
    api.shortages.mockResolvedValue([]);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("heading", { name: "#38" });
    expect(screen.queryAllByTestId("order-credit-label")).toHaveLength(0);
  });

  it("carries the stock shortage card under the lines, loaded for this order", async () => {
    api.detail.mockResolvedValue(detail);
    api.shortages.mockResolvedValue([]);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("heading", { name: "#38" });
    const card = await screen.findByRole("region", { name: "Készlethiány" });
    expect(
      await within(card).findByText(
        "Nincs rögzített készlethiány ezen a rendelésen.",
      ),
    ).toBeTruthy();
    expect(api.shortages).toHaveBeenCalledWith(
      "token",
      detail.id,
      expect.anything(),
    );
    expect(
      within(card).getByRole("button", { name: "Hiány felvétele" }),
    ).toBeTruthy();
  });

  it("copies the Stripe ID, and shows no button for an action not wired yet", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Stripe ID másolása" }),
    );
    expect(writeText).toHaveBeenCalledWith("pi_3QX8fJ");
    expect(
      screen.queryByRole("button", {
        name: /Csomagfeladás|Visszatérítés|Műveletek/,
      }),
    ).toBeNull();
  });

  it("a load error offers Újra; without orders.view nothing loads", async () => {
    api.detail.mockRejectedValueOnce(
      new Error("A rendelés nem található a webshopban."),
    );
    api.detail.mockResolvedValue(detail);
    const { unmount } = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    expect(
      await screen.findByText("A rendelés nem található a webshopban."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Újra" }));
    expect(await screen.findByRole("heading", { name: "#38" })).toBeTruthy();
    unmount();

    api.detail.mockReset();
    auth.session = session("SERVICE");
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(
      await screen.findByText("Nincs hozzáférésed a rendelésekhez"),
    ).toBeTruthy();
    expect(api.detail).not.toHaveBeenCalled();
  });

  /**
   * STÁTUSZ MÓDOSÍTÁSA (a prompt 9. pontja). MI PIROSÍT: a lista nem csak a
   * megengedett célokat kínálja; a kérés nem a választott céllal megy; a
   * webshop elutasítása (például a levonás hibája) bezárja a párbeszédet, és
   * a kezelő nem látja az okát; végállapotnál vagy kezelési jog nélkül gomb áll.
   */
  it("offers only the allowed next statuses and sends the chosen one", async () => {
    api.detail.mockResolvedValue(detail);
    api.changeStatus.mockResolvedValue({
      order: {
        ...detail,
        status: {
          ...detail.status,
          code: "stocking",
          label: "Készletezés alatt",
        },
        nextStatuses: [],
      },
      mail: { sent: false, reason: "no_mail_for_status" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Státusz módosítása" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
    expect(within(dialog).getByText("Visszaigazolva")).toBeTruthy();
    const select = within(dialog).getByRole("combobox", {
      name: "Következő státusz",
    });
    expect(
      Array.from(select.querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["Készletezés alatt"]);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Státusz módosítása" }),
    );
    expect(
      await screen.findByText("Készletezés alatt", {
        selector: "span.rounded-full",
      }),
    ).toBeTruthy();
    expect(api.changeStatus).toHaveBeenCalledWith(
      "token",
      "order_38",
      "stocking",
      true,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByText("Ehhez az állapothoz nem tartozik levél."),
    ).toBeTruthy();
  });

  /*
    A BOLTI ÁTVÉTEL LEZÁRÁSA SZÁMLA VAGY PÉNZ NÉLKÜL (acrobot 85698, 85963; barracuda 85961). MI PIROSÍT: ha az elsődleges gomb nem a számlát
    nyitja, vagy maga lezár; ha nyugtával is lezárható; ha a hiányzó pénz külön jelölése nélkül elküldhető;
    ha a választás nem jut el a kérésig; ha két mondat ellentmond a készletről; ha a lezárt rendelésen nem látszik, ki és hogyan zárta.
  */
  describe("closing a store pickup without its invoice or its money", () => {
    const pickup = {
      ...detail,
      invoice: null,
      shipping: { ...detail.shipping, storePickup: true, pickupPoint: null },
      status: { ...detail.status, code: "ready_for_pickup", label: "Átvehető" },
      nextStatuses: [{ status: "closed", label: "Megrendelés lezárva" }],
      pickupInvoiceMissing: { stockByInvoice: true },
    } as WebshopOrderDetail;
    const LATER = "Számla nélkül zárom, a számla később készül";
    const UNPAID = "Tudom, hogy a pénz nincs meg, így is lezárom";
    const open = async (order: WebshopOrderDetail) => {
      api.detail.mockResolvedValue(order);
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Státusz módosítása" }),
      );
      return within(screen.getByRole("dialog", { name: "Státusz módosítása" }));
    };
    type Dialog = ReturnType<typeof within>;
    const names = (dialog: Dialog) =>
      dialog
        .getAllByRole("button")
        .map((button: HTMLElement) => button.textContent);
    const choices = (dialog: Dialog) =>
      dialog
        .getAllByRole("radio")
        .map((radio: HTMLElement) => radio.closest("label")!.textContent);
    const closes = (order: object = {}) =>
      api.changeStatus.mockResolvedValue({
        order: {
          ...pickup,
          nextStatuses: [],
          status: { ...pickup.status, code: "closed" },
          ...order,
        },
        mail: { sent: false, reason: "no_mail_for_status" },
      });
    const sent = () => api.changeStatus.mock.calls[0]!.slice(2);

    it("offers the invoice first: the button closes nothing, it opens the invoice's own window", async () => {
      const dialog = await open(pickup);
      expect(dialog.getByTestId("lezaras-szamla-nelkul").textContent).toContain(
        "nincs kiállított számla. Boltban átvett rendeléshez mindig számla kell, a nyugta nem elég.",
      );
      expect(dialog.getByTestId("lezaras-keszlet").textContent).toContain(
        "akkor a készlet kétszer csökken",
      );
      expect(choices(dialog)).toEqual(["Most állítom ki a számlát", LATER]);
      expect(names(dialog)).toEqual(["Mégse", "Számla kiállítása"]);
      fireEvent.click(
        dialog.getByRole("button", { name: "Számla kiállítása" }),
      );
      expect((await invoiceDialog()).textContent).toContain(
        "valódi számla készül",
      );
      expect(
        screen.queryByRole("dialog", { name: "Státusz módosítása" }),
      ).toBeNull();
      expect(api.changeStatus).not.toHaveBeenCalled();
      expect(api.issueInvoice).not.toHaveBeenCalled();
    });

    it("the invoice can come later: said, it closes, and the order says who said it", async () => {
      closes({
        pickupClosed: {
          at: "2026-12-29T17:00:00.000Z",
          by: null,
          invoice: "later",
          receiptNumber: null,
          unpaid: null,
        },
      });
      const untracked = await open({
        ...pickup,
        pickupInvoiceMissing: { stockByInvoice: false },
      });
      expect(untracked.queryByTestId("lezaras-keszlet")).toBeNull();
      cleanup();
      const dialog = await open(pickup);
      fireEvent.click(dialog.getByRole("radio", { name: LATER }));
      expect(names(dialog)).toEqual(["Mégse", "Lezárás számla nélkül"]);
      fireEvent.click(
        dialog.getByRole("button", { name: "Lezárás számla nélkül" }),
      );
      expect(
        (await screen.findByTestId("szamla-nelkul-zarva")).textContent,
      ).toMatch(/a számla még hátravan\. Ismeretlen kezelő, /);
      expect(sent()).toEqual([
        "closed",
        true,
        undefined,
        undefined,
        { withoutInvoice: "later" },
      ]);
    });

    it("an order closed on a receipt before the decision still says so, with the receipt's number", async () => {
      api.detail.mockResolvedValue({
        ...pickup,
        nextStatuses: [],
        status: { ...pickup.status, code: "closed" },
        pickupClosed: {
          at: "2026-12-29T17:00:00.000Z",
          by: "Minta Mária",
          invoice: "receipt",
          receiptNumber: "2876/00003",
          unpaid: null,
        },
      } as WebshopOrderDetail);
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      expect(
        (await screen.findByTestId("szamla-nelkul-zarva")).textContent,
      ).toMatch(
        /^Számla nélkül zárva: a vevő nyugtát kapott \(2876\/00003\)\. Minta Mária, /,
      );
    });

    it("an invoice on its way is looked at, not issued again", async () => {
      const dialog = await open({
        ...pickup,
        invoice: { id: "inv", status: "ISSUING", number: null },
        pickupInvoiceMissing: {
          stockByInvoice: true,
          issuing: true,
        },
      });
      expect(dialog.getByTestId("lezaras-szamla-nelkul").textContent).toContain(
        "Nézd meg a számlát, mielőtt lezárod a rendelést.",
      );
      expect(choices(dialog)).toEqual(["Megnézem a számlát", LATER]);
      expect(names(dialog)).toEqual(["Mégse", "Számla megnézése"]);
    });

    it("the missing money is said by itself: no closing until it is, with an invoice or without one", async () => {
      closes({ pickupUnpaid: "transfer" });
      const dialog = await open({ ...pickup, pickupUnpaid: "transfer" });
      expect(dialog.getByTestId("lezaras-penz-nelkul").textContent).toContain(
        "Az átutalás nem érkezett meg.",
      );
      fireEvent.click(dialog.getByRole("radio", { name: LATER }));
      const button = () =>
        dialog.getByRole("button", { name: "Lezárás számla nélkül" });
      expect(button()).toBeDisabled();
      fireEvent.click(dialog.getByRole("checkbox", { name: UNPAID }));
      fireEvent.click(button());
      expect(
        (await screen.findByTestId("szamla-nelkul-zarva")).textContent,
      ).toBe(
        "Lezárva. Ennek a rendelésnek a pénze még nincs nálunk. Az átutalás nem érkezett meg.",
      );
      expect(sent()[4]).toEqual({ withoutInvoice: "later", closeUnpaid: true });

      cleanup();
      api.changeStatus.mockClear();
      const invoiced = await open({
        ...pickup,
        pickupInvoiceMissing: undefined,
        pickupUnpaid: "shared_card",
      });
      expect(invoiced.queryByTestId("lezaras-szamla-nelkul")).toBeNull();
      const plain = invoiced.getByRole("button", {
        name: "Státusz módosítása",
      });
      expect(plain).toBeDisabled();
      fireEvent.click(invoiced.getByRole("checkbox", { name: UNPAID }));
      fireEvent.click(plain);
      await waitFor(() => expect(api.changeStatus).toHaveBeenCalled());
      expect(sent()[4]).toEqual({ closeUnpaid: true });
    });

    it("a choice the server refuses is not swallowed: somebody else began the invoice meanwhile", async () => {
      const refusal =
        "Ehhez a rendeléshez nincs kiállított számla. A kiállítása folyamatban van, vagy az eredménye bizonytalan.";
      api.changeStatus.mockRejectedValue(new Error(refusal));
      const dialog = await open(pickup);
      fireEvent.click(dialog.getByRole("radio", { name: LATER }));
      fireEvent.click(
        dialog.getByRole("button", { name: "Lezárás számla nélkül" }),
      );
      expect((await dialog.findByRole("alert")).textContent).toBe(refusal);
    });

    it("asks on a stale page too, when the server stopped at one of them, and only for the closing", async () => {
      api.changeStatus.mockRejectedValue(
        new Error(
          "Ennek a rendelésnek a pénze még nincs nálunk. Az átutalás nem érkezett meg. Ehhez a rendeléshez nincs kiállított számla.",
        ),
      );
      const stale = { ...pickup, pickupInvoiceMissing: undefined };
      const dialog = await open({
        ...stale,
        nextStatuses: [
          ...stale.nextStatuses,
          { status: "closed_unsuccessfully", label: "Sikertelenül lezárt" },
        ],
      });
      expect(dialog.queryByTestId("lezaras-szamla-nelkul")).toBeNull();
      expect(dialog.queryByTestId("lezaras-penz-nelkul")).toBeNull();
      fireEvent.click(
        dialog.getByRole("button", { name: "Státusz módosítása" }),
      );
      expect(await dialog.findByTestId("lezaras-szamla-nelkul")).toBeTruthy();
      // the page does not know why the money is missing: only the server's sentence says it, not a guess beside it
      expect(dialog.getByTestId("lezaras-penz-nelkul").textContent).toBe(
        UNPAID,
      );
      expect(dialog.getByRole("alert").textContent).toContain(
        "Az átutalás nem érkezett meg.",
      );
      fireEvent.change(
        dialog.getByRole("combobox", { name: "Következő státusz" }),
        { target: { value: "closed_unsuccessfully" } },
      );
      expect(dialog.queryByTestId("lezaras-szamla-nelkul")).toBeNull();
      expect(dialog.queryByTestId("lezaras-penz-nelkul")).toBeNull();
      // nor does the refusal of the other step stay above this one
      expect(dialog.queryByRole("alert")).toBeNull();
    });
  });

  /*
    A KISZÁLLÍTÁSI KAPU FELÜLBÍRÁLÁSA (kártya 33a0d3c7). MI PIROSÍT: ha a felülbírálás a kapu mondata nélkül (más 409-nél, elavult lapnál) is
    megjelenik; ha jog nélkül megjelenik; ha indok nélkül (vagy 10 karakter alatt) elküldhető; ha az indok nem jut el a kérésig; ha az
    első, indok nélküli próbálkozás is indokot küld.
  */
  describe("shipping gate override", () => {
    const GATE =
      "A Kiszállítás előtt kell: kiállított számla és feladott csomag. Hiányzik: kiállított számla, feladott csomag. (A sorrend: számla, csomag, kiszállítás; a kártyás levonás a Kiszállításra fut.)";
    const shippingDetail = {
      ...detail,
      nextStatuses: [{ status: "out_for_delivery", label: "Kiszállítás" }],
    } as WebshopOrderDetail;
    const openDialog = async () => {
      api.detail.mockResolvedValue(shippingDetail);
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Státusz módosítása" }),
      );
      return screen.getByRole("dialog", { name: "Státusz módosítása" });
    };

    it("the gate's sentence shows the override for a user with the right; the reason is required and goes with the request", async () => {
      api.changeStatus.mockRejectedValueOnce(new Error(GATE));
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Státusz módosítása" }),
      );
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "Hiányzik: kiállított számla, feladott csomag",
      );
      // the first, plain attempt sent no reason
      expect(api.changeStatus).toHaveBeenCalledWith(
        "token",
        "order_38",
        "out_for_delivery",
        true,
      );
      const save = within(dialog).getByRole("button", {
        name: "Mentés felülbírálással",
      }) as HTMLButtonElement;
      const reason = within(dialog).getByLabelText(
        "Indoklás a felülbíráláshoz",
      );
      expect(save.disabled).toBe(true);
      fireEvent.change(reason, { target: { value: "rövid" } });
      expect(save.disabled).toBe(true);
      fireEvent.change(reason, {
        target: { value: "  A csomagot a GLS portálján adtuk fel kézzel  " },
      });
      expect(save.disabled).toBe(false);
      api.changeStatus.mockResolvedValueOnce({
        order: { ...shippingDetail, nextStatuses: [] },
        mail: { sent: false, reason: "no_mail_for_status" },
        shippingGateOverridden: true,
      });
      fireEvent.click(save);
      await waitFor(() => expect(api.changeStatus).toHaveBeenCalledTimes(2));
      expect(api.changeStatus).toHaveBeenLastCalledWith(
        "token",
        "order_38",
        "out_for_delivery",
        true,
        "A csomagot a GLS portálján adtuk fel kézzel",
      );
    });

    /*
      A SZEMÉLYES KISZÁLLÍTÁS (Luca, 2026-11-20): külön választás a Kiszállítás lépésnél, nem rejtett felülbírálás. MI PIROSÍT: ha a választás nem látszik a
      Kiszállításnál (vagy más lépésnél, vagy bolti átvételnél is látszik); ha a bejelölés nem jut el a kérésig; ha jelölés nélkül is megy; ha jog nélküli
      kezelőnek is látszik/nem látszik (nem kell hozzá jog); ha a bejelölt választás mellett a felülbírálás indok-mezője is áll; ha a visszalépés nem törli.
    */
    it("the Kiszállítás step offers the personal delivery as its own choice, for a user without the override right too", async () => {
      auth.session = session("SALES");
      const dialog = await openDialog();
      const box = within(dialog).getByRole("checkbox", {
        name: /Személyes kiszállítás: a kolléga viszi ki, csomag nélkül/,
      }) as HTMLInputElement;
      expect(box.checked).toBe(false);
      expect(dialog.textContent).toContain("Számla ilyenkor is kell");
    });

    it("a ticked personal delivery goes with the request; unticked, the plain four arguments", async () => {
      api.changeStatus.mockResolvedValue({
        order: { ...shippingDetail, nextStatuses: [] },
        mail: { sent: false, reason: "no_mail_for_status" },
        personalDelivery: true,
      });
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole("checkbox", {
          name: /Személyes kiszállítás/,
        }),
      );
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Státusz módosítása" }),
      );
      await waitFor(() => expect(api.changeStatus).toHaveBeenCalledTimes(1));
      expect(api.changeStatus).toHaveBeenLastCalledWith(
        "token",
        "order_38",
        "out_for_delivery",
        true,
        undefined,
        true,
      );
    });

    it("an unticked personal delivery sends the plain request", async () => {
      api.changeStatus.mockResolvedValue({
        order: { ...shippingDetail, nextStatuses: [] },
        mail: { sent: false, reason: "no_mail_for_status" },
      });
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Státusz módosítása" }),
      );
      await waitFor(() => expect(api.changeStatus).toHaveBeenCalledTimes(1));
      expect(api.changeStatus).toHaveBeenLastCalledWith(
        "token",
        "order_38",
        "out_for_delivery",
        true,
      );
    });

    it("the personal choice is not offered for another step or for a store pickup", async () => {
      api.detail.mockResolvedValue(detail);
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Státusz módosítása" }),
      );
      const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
      expect(
        within(dialog).queryByRole("checkbox", {
          name: /Személyes kiszállítás/,
        }),
      ).toBeNull();
      cleanup();
      api.detail.mockResolvedValue({
        ...shippingDetail,
        shipping: { ...shippingDetail.shipping, storePickup: true },
      } as WebshopOrderDetail);
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Státusz módosítása" }),
      );
      expect(
        within(
          screen.getByRole("dialog", { name: "Státusz módosítása" }),
        ).queryByRole("checkbox", { name: /Személyes kiszállítás/ }),
      ).toBeNull();
    });

    it("with the personal choice ticked the override's reason field is not shown (the choice is the reason)", async () => {
      api.changeStatus.mockRejectedValueOnce(new Error(GATE));
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Státusz módosítása" }),
      );
      await within(dialog).findByRole("alert");
      expect(
        within(dialog).getByLabelText("Indoklás a felülbíráláshoz"),
      ).toBeTruthy();
      fireEvent.click(
        within(dialog).getByRole("checkbox", { name: /Személyes kiszállítás/ }),
      );
      expect(
        within(dialog).queryByLabelText("Indoklás a felülbíráláshoz"),
      ).toBeNull();
    });

    it("a user without the right sees the gate's sentence and no way around it", async () => {
      auth.session = session("SALES");
      api.changeStatus.mockRejectedValueOnce(new Error(GATE));
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Státusz módosítása" }),
      );
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "Hiányzik",
      );
      expect(
        within(dialog).queryByLabelText("Indoklás a felülbíráláshoz"),
      ).toBeNull();
      expect(
        within(dialog).queryByRole("button", {
          name: "Mentés felülbírálással",
        }),
      ).toBeNull();
    });

    it("another conflict (a stale page) does not offer the override, even with the right", async () => {
      api.changeStatus.mockRejectedValueOnce(
        new Error(
          "A rendelés „Visszaigazolva” állapotból nem léptethető „Kiszállítás” állapotba. Frissítsd az oldalt.",
        ),
      );
      const dialog = await openDialog();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Státusz módosítása" }),
      );
      expect((await within(dialog).findByRole("alert")).textContent).toContain(
        "Frissítsd az oldalt",
      );
      expect(
        within(dialog).queryByLabelText("Indoklás a felülbíráláshoz"),
      ).toBeNull();
    });
  });

  /**
   * A STÁTUSZLEVÉL (commerce #479). MI PIROSÍT: a „Vevő értesítése” jelölő
   * kikapcsolása nem jut el a kérésig; a sor levele nem látszik; az
   * újraküldés nem hívódik, vagy kezelési jog nélkül is gomb áll.
   */
  it("an unticked „Vevő értesítése” changes the status without a mail", async () => {
    api.detail.mockResolvedValue(detail);
    api.changeStatus.mockResolvedValue({
      order: detail,
      mail: { sent: false, reason: "not_requested" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Státusz módosítása" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
    const box = within(dialog).getByRole("checkbox", {
      name: "Vevő értesítése",
    }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Státusz módosítása" }),
    );
    expect(
      await screen.findByText("A vevő nem kapott levelet (nem kérted)."),
    ).toBeTruthy();
    expect(api.changeStatus).toHaveBeenCalledWith(
      "token",
      "order_38",
      "stocking",
      false,
    );
  });

  // kártya b0720d6d. MI PIROSÍT: a hiányzó visszaigazolás nem látszik, vagy olyan teendőt mond, ami abból az állapotból nem megy
  it("says what to do about a missing confirmation, by the order's status", async () => {
    const said = async (
      code: WebshopOrderDetail["status"]["code"],
      confirmationMissing?: WebshopOrderDetail["confirmationMissing"],
    ) => {
      api.detail.mockResolvedValue({
        ...detail,
        status: { ...detail.status, code },
        confirmationMissing,
      });
      const { unmount } = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      await screen.findByRole("button", { name: "Státusz módosítása" });
      const text =
        screen.queryByTestId("nincs-visszaigazolva")?.textContent ?? null;
      unmount();
      return text;
    };
    expect(await said("confirmed")).toBeNull();
    expect(await said("pending_processing", "status")).toMatch(
      /^Több mint 24 órája nincs visszaigazolva\. A szerződés a visszaigazoló levéllel jön létre/,
    );
    expect(await said("confirmed", "letter")).toMatch(
      /Küldd újra az értesítőt/,
    );
    // a stuck letter is put back in the shop's queue: a resend would be a second one
    const stuck = await said("confirmed", "queue");
    expect(stuck).toMatch(/„Elakadt webshop levelek” között tedd újra sorba/);
    expect(stuck).not.toMatch(/újra az értesítőt/);
    expect(await said("stocking", "letter")).toMatch(
      /már nem küldhető, írj neki külön/,
    );
  });

  // card b9a62a5c. RED when: a card paid with, or one that can still pay, is not said; the two read alike; what cannot be known reads as fine
  it("says of a called-off order's sold gift card that it was paid with, or that it can still pay", async () => {
    const said = async (
      soldGiftCards?: WebshopOrderDetail["soldGiftCards"],
    ) => {
      // without a payment row too
      api.detail.mockResolvedValue({ ...detail, payment: null, soldGiftCards });
      const { unmount } = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      await screen.findByText("Fizetés");
      const notice = screen.queryByTestId("eladott-ajandekkartya");
      const text = notice?.textContent?.replace(/\s+/g, " ") ?? null;
      const link = notice?.querySelector("a")?.getAttribute("href") ?? null;
      unmount();
      return { text, link };
    };
    expect(await said()).toEqual({ text: null, link: null });
    const spent = await said({
      cards: [{ last4: "PTFP", spent: 2100, live: 0 }],
    });
    expect(spent.text).toMatch(
      /^A rendelésen eladott ajándékkártyával \(…PTFP\) már fizettek 2100 Ft összeget\.A rendelés nem él, .* belső megjegyzésbe: ez a jel itt marad\.$/,
    );
    expect(spent.link).toBeNull();
    const live = await said({
      cards: [{ last4: "PTFP", spent: 0, live: 5000 }],
    });
    expect(live.text).toBe(
      "A rendelésen eladott ajándékkártyával (…PTFP) még lehet fizetni, 5000 Ft van rajta.Az élő kártyát ki kell kapcsolni az Ajándékkártyák lapon. Ha neked nem nyílik meg, szólj annak, aki a beállításokat kezeli.",
    );
    expect(live.link).toBe("/webshop/ajandekkartyak");
    const both = await said({
      cards: [{ last4: "PTFP", spent: 2100, live: 2900 }],
      unknown: "unlisted",
    });
    expect(both.text).toMatch(
      /már fizettek 2100 Ft összeget, és még lehet fizetni, 2900 Ft van rajta\..*nem látszik mindegyik állapota\.$/,
    );
    expect((await said({ cards: [], unknown: "unreadable" })).text).toMatch(
      /most nem olvasható, hogy él-e még, vagy fizettek-e vele/,
    );
  });

  // card fbc6ccc7. RED when: a letter that did not go is not said, a queued one is asked to be sent again, or a step is named that the status no longer has
  it("says that the placement letter with the terms did not go, and what to do from here", async () => {
    const said = async (
      code: WebshopOrderDetail["status"]["code"],
      placementLetterMissing?: WebshopOrderDetail["placementLetterMissing"],
    ) => {
      api.detail.mockResolvedValue({
        ...detail,
        status: { ...detail.status, code },
        placementLetterMissing,
      });
      const { unmount } = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      await screen.findByRole("button", { name: "Státusz módosítása" });
      const text =
        screen.queryByTestId("leadaskori-level")?.textContent ?? null;
      unmount();
      return text;
    };
    expect(await said("confirmed")).toBeNull();
    const stuck = await said("confirmed", "queue");
    expect(stuck).toBe(
      "A rendelés leadásakor menő levél nem ment ki, ezért az ÁSZF és az elállási tájékoztató nincs a vevőnél. A Levélsablonok lapon, az „Elakadt webshop levelek” között tedd újra sorba.",
    );
    expect(await said("pending_processing", "letter")).toMatch(
      /Küldd újra az értesítőt az előzményeknél, mielőtt továbblépteted/,
    );
    expect(await said("stocking", "letter")).toMatch(
      /már nem küldhető újra, küldd el neki külön\.$/,
    );
    expect(await said("confirmed", "unknown")).toMatch(
      /Előbb nézd meg .* ha nincs ott, küldd el neki külön/,
    );
  });

  /*
    „RENDEZVE” (card 95d0169f). RED when: a signal has no button, or a reader has one; it can be settled without a reason; what is sent is not
    what the page showed; a refusal is not said; a settled signal goes on shouting, or vanishes without who, when and why.
  */
  it("a signal is settled by hand with a reason, and says afterwards who, when and why", async () => {
    const open: WebshopOrderDetail = {
      ...detail,
      placementLetterMissing: "letter",
      signals: [{ signal: "placement_letter", basis: "unsent" }],
    };
    api.detail.mockResolvedValue(open);
    const page = () =>
      createElement(WebshopOrderDetailPage, { id: "order_38" });
    const { unmount } = render(page());
    const row = await screen.findByTestId("jel-placement_letter");
    // which signal the button belongs to is said with it
    const start = within(row).getByRole("button", {
      name: "Rendezve",
      description: "A leadáskor menő levél nem ment ki.",
    });
    fireEvent.click(start);
    expect(row.textContent).toMatch(/kézzel elküldted a vevőnek/);
    const mark = () =>
      within(row).getByRole<HTMLButtonElement>("button", {
        name: "Rendezettnek jelölöm",
      });
    const reason = within(row).getByLabelText(
      "Hogyan rendeződött? (legalább 10 karakter)",
    );
    fireEvent.change(reason, { target: { value: "   rövid    " } });
    expect(mark().disabled).toBe(true);
    fireEvent.change(reason, { target: { value: " Kézzel elküldtem ma " } });

    api.settleSignal.mockRejectedValueOnce(
      new Error("Ez a jelzés közben megváltozott"),
    );
    fireEvent.click(mark());
    expect((await within(row).findByRole("alert")).textContent).toMatch(
      /közben megváltozott/,
    );
    expect(screen.getByTestId("leadaskori-level")).toBeTruthy();

    api.settleSignal.mockResolvedValue({
      ...open,
      signals: [
        {
          signal: "placement_letter",
          basis: "unsent",
          settled: {
            by: "Kis Anna",
            at: "2026-12-30T10:00:00.000Z",
            reason: "Kézzel elküldtem ma",
          },
        },
      ],
    });
    fireEvent.click(mark());
    const done = await screen.findByTestId("jel-rendezve-placement_letter");
    expect(done.textContent).toMatch(
      /^A leadáskor menő levél nem ment ki\. Rendezve: Kis Anna, .*2026.*: Kézzel elküldtem maRendezés visszavonása$/,
    );
    expect(screen.queryByTestId("leadaskori-level")).toBeNull();
    expect(screen.queryByRole("button", { name: "Rendezve" })).toBeNull();
    expect(api.settleSignal.mock.calls.at(-1)?.slice(1)).toEqual([
      "order_38",
      {
        signal: "placement_letter",
        basis: "unsent",
        reason: "Kézzel elküldtem ma",
      },
    ]);

    // taken back: the refusal is said, then the signal stands again with an empty form
    const undo = within(done).getByRole("button", {
      name: "Rendezés visszavonása",
      description: /^A leadáskor menő levél nem ment ki\. Rendezve: /,
    });
    api.reopenSignal.mockRejectedValueOnce(new Error("Töltsd újra a lapot"));
    fireEvent.click(undo);
    expect((await within(done).findByRole("alert")).textContent).toBe(
      "Töltsd újra a lapot",
    );
    api.reopenSignal.mockResolvedValue(open);
    fireEvent.click(undo);
    const back = await screen.findByTestId("jel-placement_letter");
    expect(api.reopenSignal.mock.calls.at(-1)?.slice(1)).toEqual([
      "order_38",
      { signal: "placement_letter", basis: "unsent" },
    ]);
    expect(screen.getByTestId("leadaskori-level")).toBeTruthy();
    expect(within(back).queryByRole("alert")).toBeNull();
    fireEvent.click(within(back).getByRole("button", { name: "Rendezve" }));
    expect(
      within(back).getByLabelText<HTMLTextAreaElement>(
        "Hogyan rendeződött? (legalább 10 karakter)",
      ).value,
    ).toBe("");
    unmount();

    auth.session = session("WAREHOUSE");
    render(page());
    const read = await screen.findByTestId("jel-placement_letter");
    expect(within(read).queryByRole("button")).toBeNull();
    cleanup();
    api.detail.mockResolvedValue({
      ...open,
      signals: [
        {
          signal: "placement_letter",
          basis: "unsent",
          settled: { by: null, at: "2026-12-30T10:00:00.000Z", reason: "ok" },
        },
      ],
    });
    render(page());
    const readSettled = await screen.findByTestId(
      "jel-rendezve-placement_letter",
    );
    expect(within(readSettled).queryByRole("button")).toBeNull();
  });

  /*
    A CARD REFUND THE BANK SENT BACK (card a8daad20). RED when: an answer is chosen beforehand, or it can be sent without one; "the customer
    has it" is offered where the money is surely here; a mixed cart is sent to Stripe; an older shop release gets a button; settled, it goes
    on asking, or says nothing of how, who and why.
  */
  describe("a card refund the bank sent back", () => {
    const refund = {
      refundId: "ref_1",
      stripeId: "re_1",
      amount: 8900,
      shared: false,
      covered: false,
    };
    const show = async (
      over: Partial<WebshopSentBackRefund>,
      role: Parameters<typeof session>[0] = "OWNER",
    ) => {
      cleanup();
      auth.session = session(role);
      api.detail.mockResolvedValue({
        ...detail,
        sentBackRefunds: [{ ...refund, ...over }],
      });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      return screen.findByLabelText("A bank által visszaküldött visszatérítés");
    };
    const text = (box: HTMLElement) => box.textContent!.replace(/\s+/g, " ");
    const openForm = (box: HTMLElement) => {
      fireEvent.click(within(box).getByRole("button", { name: "Rendezve" }));
      return within(box)
        .getAllByRole<HTMLInputElement>("radio")
        .map((radio) => [
          radio.closest("label")!.textContent!.slice(0, 12),
          radio.checked,
        ]);
    };

    it("asks how it was put right, with nothing chosen, and sends what the page showed", async () => {
      const box = await show({});
      expect(text(box)).toContain(
        "A bank visszaküldte a kártyás visszatérítést: 8900 Ft (Stripe: re_1). A pénz nálunk van, a vevő nem kapta meg.",
      );
      expect(openForm(box)).toEqual([
        ["Átutaltam a ", false],
        ["A Stripe-ban", false],
        ["A webshop ad", false],
      ]);
      const mark = within(box).getByRole<HTMLButtonElement>("button", {
        name: "Rendezettnek jelölöm",
      });
      fireEvent.change(within(box).getByLabelText("Mikor és hogyan?"), {
        target: { value: " Átutaltam 12-30-án " },
      });
      expect(mark.disabled).toBe(true);
      fireEvent.click(within(box).getByLabelText(/^Átutaltam/));
      expect(mark.disabled).toBe(false);
      fireEvent.change(within(box).getByLabelText("Mikor és hogyan?"), {
        target: { value: "   rövid    " },
      });
      expect(mark.disabled).toBe(true);
      fireEvent.change(within(box).getByLabelText("Mikor és hogyan?"), {
        target: { value: " Átutaltam 12-30-án " },
      });
      api.settleSentBackRefund.mockRejectedValueOnce(
        new Error("A rendezés rögzítése nem sikerült"),
      );
      fireEvent.click(mark);
      expect((await within(box).findByRole("alert")).textContent).toMatch(
        /nem sikerült/,
      );
      const settled = {
        how: "transferred" as const,
        by: "Kis Anna",
        at: "2026-12-30T10:00:00.000Z",
        reason: "Átutaltam 12-30-án",
      };
      api.settleSentBackRefund.mockResolvedValue({
        ...detail,
        sentBackRefunds: [{ ...refund, settled }],
      });
      fireEvent.click(mark);
      const done = await screen.findByTestId("visszakuldott-rendezve");
      expect(api.settleSentBackRefund.mock.calls.at(-1)?.slice(1)).toEqual([
        "order_38",
        {
          refundId: "ref_1",
          stripeId: "re_1",
          covered: false,
          how: "transferred",
          reason: "Átutaltam 12-30-án",
        },
      ]);
      expect(text(done)).toMatch(
        /re_1\)\. Rendezve, átutalva: Kis Anna, .*: Átutaltam 12-30-ánRendezés visszavonása$/,
      );
      expect(screen.queryByTestId("visszakuldott")).toBeNull();
      api.reopenSentBackRefund.mockResolvedValue({
        ...detail,
        sentBackRefunds: [refund],
      });
      fireEvent.click(within(done).getByRole("button"));
      const again = await screen.findByTestId("visszakuldott");
      // the same order, asked anew: the answer taken back is not there chosen, nor is one left with „Mégse”
      const unchosen = [
        ["Átutaltam a ", false],
        ["A Stripe-ban", false],
        ["A webshop ad", false],
      ];
      expect(openForm(again)).toEqual(unchosen);
      fireEvent.click(within(again).getByLabelText(/^Átutaltam/));
      fireEvent.click(within(again).getByRole("button", { name: "Mégse" }));
      expect(openForm(again)).toEqual(unchosen);
      expect(api.reopenSentBackRefund.mock.calls.at(-1)?.[2]).toEqual({
        refundId: "ref_1",
        stripeId: "re_1",
        covered: false,
      });
    });

    it("covered up: says that it is not known, and offers that the customer has it", async () => {
      const box = await show({ covered: true });
      expect(text(box)).toContain("nem látszik, megvan-e ez a pénz a vevőnek");
      expect(text(box)).not.toContain("a vevő nem kapta meg");
      expect(openForm(box)).toEqual([
        ["Megnéztem: m", false],
        ["Átutaltam a ", false],
        ["A Stripe-ban", false],
        ["A webshop ad", false],
      ]);
    });

    // RED when: the page asks for money somebody has sent already, or says that the customer has not got it; who sent it, when and why is not there
    it.each([true, false])(
      "sent once already, and it speaks again (covered: %s): says so first, and offers that the customer has it",
      async (covered) => {
        const earlier = (how: "transferred" | "in_shop" | "at_stripe") => ({
          how,
          amount: 8900,
          by: "Kiss Anna",
          at: "2026-12-30T10:00:00.000Z",
          reason: "OTP, 12-30",
        });
        const box = await show({
          covered,
          settledBefore: [earlier("transferred")],
        });
        expect(text(box)).toContain(
          "Korábban rendezve, átutalva: 8900 Ft, Kiss Anna, 2026. 12. 30. 11:00: OTP, 12-30",
        );
        expect(text(box)).toMatch(
          /Ne küldd el újra, amíg meg nem nézted a bankszámlán, hogy a korábbi átutalás visszajött-e\./,
        );
        expect(text(box)).not.toContain("a vevő nem kapta meg");
        expect(text(box)).not.toMatch(/Küldd vissza|nincs meg a vevőnek/);
        expect(openForm(box)[0]).toEqual(["Megnéztem: m", false]);

        const again = await show({
          covered,
          settledBefore: [earlier("in_shop")],
        });
        expect(text(again)).toContain(
          "Ne küldd el újra, amíg meg nem nézted a Stripe-ban",
        );

        // sent at Stripe, and that came back too: the money is to be sent, and the page says why it asks again
        const refuted = await show({
          covered,
          settledBefore: [earlier("at_stripe")],
        });
        expect(text(refuted)).toContain("a Stripe-ban visszaküldve a kártyára");
        expect(text(refuted)).toMatch(/[Kk]üldd vissza átutalással, vagy/);
        expect(openForm(refuted).length).toBe(covered ? 4 : 3);
      },
    );

    it("settled, and Stripe shows the money gone back too: the customer may have it twice", async () => {
      const settled = {
        how: "transferred" as const,
        amount: 8900,
        by: "Kiss Anna",
        at: "2026-12-30T10:00:00.000Z",
        reason: "OTP",
      };
      expect(text(await show({ settled, evenAtStripe: true }))).toContain(
        "a vevőnél kétszer lehet",
      );
      expect(text(await show({ settled }))).not.toContain("kétszer");
    });

    it("a mixed cart's money goes back by bank transfer only", async () => {
      const mixed = await show({ shared: true });
      expect(text(mixed)).toMatch(
        /Küldd vissza átutalással \(két rendelés közös fizetése/,
      );
      // nor is the other answer offered: the shop could not tell whose money it was
      expect(openForm(mixed)).toEqual([
        ["Átutaltam a ", false],
        ["A webshop ad", false],
      ]);
      expect(text(await show({}))).toMatch(
        /Küldd vissza átutalással, vagy a Stripe irányítópultján\. .*ezért az átutalás a biztosabb\./,
      );
    });

    it("no button for a reader, nor where the shop does not know the settling yet", async () => {
      const read = await show({}, "WAREHOUSE");
      expect(within(read).queryByRole("button")).toBeNull();
      const old = await show({ covered: undefined });
      expect(within(old).queryByRole("button")).toBeNull();
      expect(text(old)).toContain("Előbb nézd meg a belső megjegyzést");
      expect(text(await show({}))).not.toContain("belső megjegyzést");
    });
  });

  it("a closed pickup's settled half is silent in the invoice box, the other goes on", async () => {
    const said = async (settled: ("pickup_unpaid" | "invoice")[]) => {
      const signal = (kind: "pickup_unpaid" | "invoice") => ({
        signal: kind,
        basis: "x",
        ...(settled.includes(kind) && {
          settled: { by: null, at: "2026-12-30T10:00:00.000Z", reason: "ok" },
        }),
      });
      api.detail.mockResolvedValue({
        ...detail,
        invoice: null,
        status: { ...detail.status, code: "closed" },
        nextStatuses: [],
        pickupUnpaid: "transfer",
        pickupInvoiceMissing: { stockByInvoice: false },
        pickupClosed: {
          at: "2026-12-29T17:00:00.000Z",
          by: "Luca",
          invoice: "later",
          receiptNumber: null,
          unpaid: "transfer",
        },
        signals: [signal("pickup_unpaid"), signal("invoice")],
      });
      const { unmount } = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      await screen.findByLabelText("Kézzel rendezhető jelzések");
      const text =
        screen.queryByTestId("szamla-nelkul-zarva")?.textContent ?? null;
      unmount();
      return text;
    };
    const money = /pénze még nincs nálunk/;
    const invoice = /a számla még hátravan/;
    const both = await said([]);
    expect(both).toMatch(money);
    expect(both).toMatch(invoice);
    const paid = await said(["pickup_unpaid"]);
    expect(paid).not.toMatch(money);
    expect(paid).toMatch(invoice);
    const waived = await said(["invoice"]);
    expect(waived).toMatch(money);
    expect(waived).not.toMatch(invoice);
    expect(await said(["pickup_unpaid", "invoice"])).toBeNull();
  });

  /*
    ELŐBB A VISSZAIGAZOLÁS (kártya b0720d6d). MI PIROSÍT: a Visszaigazolva lépés értesítése kivehető; az ablak nem mondja meg, hogy a vevő
    most a visszaigazolót is megkapja, vagy lezárásnál is mondja; az elmaradt lépés oka nem látszik.
  */
  const fresh: WebshopOrderDetail = {
    ...detail,
    status: {
      ...detail.status,
      code: "pending_processing",
      label: "Feldolgozásra vár",
    },
    nextStatuses: [
      { status: "confirmed", label: "Visszaigazolva" },
      { status: "stocking", label: "Készletezés alatt" },
      {
        status: "closed_unsuccessfully",
        label: "Sikertelenül lezárt rendelés",
      },
    ],
  };
  const openStatus = async (order: WebshopOrderDetail) => {
    api.detail.mockResolvedValue(order);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Státusz módosítása" }),
    );
    const dialog = within(
      screen.getByRole("dialog", { name: "Státusz módosítása" }),
    );
    return {
      dialog,
      box: dialog.getByRole("checkbox", {
        name: "Vevő értesítése",
      }) as HTMLInputElement,
      choose: (value: string) =>
        fireEvent.change(
          dialog.getByRole("combobox", { name: "Következő státusz" }),
          { target: { value } },
        ),
      send: () =>
        fireEvent.click(
          dialog.getByRole("button", { name: "Státusz módosítása" }),
        ),
    };
  };
  const NOTE = "A vevő most megkapja a visszaigazoló levelet is.";

  it("the confirmation's letter cannot be unticked, not even by an earlier choice", async () => {
    api.changeStatus.mockResolvedValue({ order: detail, mail: { sent: true } });
    const { dialog, box, choose, send } = await openStatus(fresh);
    expect([box.checked, box.disabled]).toEqual([true, true]);
    expect(dialog.queryByText(NOTE)).toBeNull();
    choose("stocking");
    fireEvent.click(box);
    expect([box.checked, box.disabled]).toEqual([false, false]);
    choose("confirmed");
    expect([box.checked, box.disabled]).toEqual([true, true]);
    send();
    await screen.findByText("A vevő megkapta a státuszlevelet.");
    expect(api.changeStatus.mock.calls.at(-1)?.slice(2, 4)).toEqual([
      "confirmed",
      true,
    ]);
  });

  it("a new order stepped on says the confirmation goes too, a close does not; then both letters are said", async () => {
    api.changeStatus.mockResolvedValue({
      order: detail,
      mail: { sent: false, reason: "event_off" },
      confirmation: { sent: true },
    });
    const { dialog, choose, send } = await openStatus(fresh);
    choose("closed_unsuccessfully");
    expect(dialog.queryByText(NOTE)).toBeNull();
    choose("stocking");
    expect(dialog.getByText(NOTE)).toBeTruthy();
    send();
    expect(
      await screen.findByText(
        /^Visszaigazoló levél: A vevő megkapta a státuszlevelet\. A mostani állapot levele: Ez a levél a beállításokban ki van kapcsolva/,
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("lepes-elmaradt")).toBeNull();
  });

  // RED when: a letter that may be stuck for good reads as one on its way, or the page asks for a resend, which would send a second one
  it("a queued letter is not said to be on its way, and says where a stuck one is", () => {
    const text = statusMailText({ sent: false, reason: "queued" });
    expect(text).toContain("még nem ment ki");
    expect(text).toContain("„Elakadt webshop levelek”");
    expect(text).not.toContain("újraküldése");
  });

  it("a confirmed order's step does not promise the confirmation again", async () => {
    const { dialog } = await openStatus(detail);
    expect(dialog.queryByText(NOTE)).toBeNull();
  });

  it("a step left out after the confirmation is said at the top, until the next step", async () => {
    const stopped =
      "A rendelés visszaigazolva lett, de a „Készletezés alatt” lépés elmaradt. A webshop válasza: Nincs készlet";
    api.changeStatus.mockResolvedValueOnce({
      order: detail,
      mail: { sent: true },
      confirmation: { sent: true },
      stopped,
    });
    const { choose, send } = await openStatus(fresh);
    choose("stocking");
    send();
    expect((await screen.findByRole("alert")).textContent).toBe(stopped);
    expect(
      screen.getByText(
        "Visszaigazoló levél: A vevő megkapta a státuszlevelet.",
      ),
    ).toBeTruthy();
    api.changeStatus.mockResolvedValueOnce({
      order: detail,
      mail: { sent: true },
    });
    fireEvent.click(screen.getByRole("button", { name: "Státusz módosítása" }));
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Státusz módosítása" }),
      ).getByRole("button", { name: "Státusz módosítása" }),
    );
    await screen.findByText("A vevő megkapta a státuszlevelet.");
    expect(screen.queryByTestId("lepes-elmaradt")).toBeNull();
  });

  it("a collected test mail says it reached nobody; a state the page does not know shows as pending, the page does not break", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      history: [
        {
          at: "2026-12-18T12:05:00.000Z",
          text: "Rendelés létrejött · Feldolgozásra vár",
          mail: {
            status: "collected" as const,
            at: "2026-12-18T12:05:42.000Z",
            resent: 0,
          },
        },
        {
          at: "2026-12-18T12:06:00.000Z",
          text: "Feldolgozásra vár → Visszaigazolva",
          // a newer commerce than this page
          mail: {
            status: "valami-uj" as never,
            at: "2026-12-18T12:06:02.000Z",
            resent: 0,
          },
        },
      ],
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Előzmények" });
    expect(
      within(card).getByText(
        /^Értesítő a teszt-gyűjtőbe került, senkinek nem ment ki · /,
      ),
    ).toBeTruthy();
    expect(within(card).getByText(/^Értesítő küldés alatt · /)).toBeTruthy();
    expect(mailStateOf("collected").label).toContain("teszt-gyűjtőbe");
  });

  it("the history shows each row's mail, and the latest one can be resent", async () => {
    const withMail = {
      ...detail,
      history: [
        {
          at: "2026-10-05T11:21:00.000Z",
          text: "Rendelés létrejött · Feldolgozásra vár",
          mail: {
            status: "sent" as const,
            at: "2026-10-05T11:21:05.000Z",
            resent: 1,
          },
        },
        {
          at: "2026-10-05T11:40:00.000Z",
          text: "Feldolgozásra vár → Visszaigazolva",
          mail: {
            status: "failed" as const,
            at: "2026-10-05T11:40:02.000Z",
            resent: 0,
          },
        },
      ],
    };
    api.detail.mockResolvedValue(withMail);
    api.resendStatusMail.mockResolvedValue({
      order: withMail,
      mail: { sent: true },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Előzmények" });
    // the mail's own send time stands next to its state (the prompt, point 10)
    expect(
      within(card).getByText(
        /^Értesítő elküldve · .*13:21.* \(újraküldve 1×\)$/,
      ),
    ).toBeTruthy();
    expect(
      within(card).getByText(/^Értesítő nem ment ki · .*13:40/),
    ).toBeTruthy();
    fireEvent.click(
      within(card).getByRole("button", { name: "Értesítő újraküldése" }),
    );
    expect(
      await within(card).findByText("A vevő megkapta a státuszlevelet."),
    ).toBeTruthy();
    expect(api.resendStatusMail).toHaveBeenCalledWith("token", "order_38");
  });

  it("without orders.manage there is no resend button", async () => {
    auth.session = session("WAREHOUSE");
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Előzmények" });
    expect(
      within(card).queryByRole("button", { name: "Értesítő újraküldése" }),
    ).toBeNull();
  });

  it("a refusal stays in the dialog with the webshop's reason", async () => {
    api.detail.mockResolvedValue(detail);
    api.changeStatus.mockRejectedValue(
      new Error(
        "A státusz nem változott. A webshop válasza: The shared card payment cannot be captured for 21950 (authorized 17000)",
      ),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Státusz módosítása" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Státusz módosítása" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /cannot be captured/,
    );
    expect(
      screen.getByRole("dialog", { name: "Státusz módosítása" }),
    ).toBeTruthy();
  });

  it("a final status shows Végállapot, not a button; without orders.manage there is no button", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      status: {
        ...detail.status,
        code: "closed",
        label: "Megrendelés lezárva",
      },
      nextStatuses: [],
    });
    const { unmount } = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    expect(
      await screen.findByText("Végállapot", {
        selector: "header > div > span",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Státusz módosítása" }),
    ).toBeNull();
    unmount();

    auth.session = session("WAREHOUSE");
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(await screen.findByRole("heading", { name: "#38" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Státusz módosítása" }),
    ).toBeNull();
  });

  /**
   * A SZÁMLA (Rendelések, 4. PR). MI PIROSÍT: a gomb nem a rendelés
   * kiállítását hívja; a kiállított számla száma, PDF-je vagy a Számlázás
   * linkje nem látszik; a hiba elveszik; visszaigazolás előtt, vagy a
   * kiállítás joga nélkül (értékesítő) gomb áll; a kiállítás alatti számla
   * mellé új kiállítás-gomb kerül.
   */
  it("issues the invoice, then shows its number, the PDF and the Számlázás link", async () => {
    api.detail.mockResolvedValue(detail);
    api.issueInvoice.mockResolvedValue({
      order: {
        ...detail,
        invoiceNumber: "TESZT-2026-1A2B3C4D",
        invoice: {
          id: "webshop-order_38",
          status: "ISSUED",
          number: "TESZT-2026-1A2B3C4D",
        },
      },
      mail: null,
    });
    billing.pdf.mockResolvedValue(new Blob(["%PDF"]));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:pdf"),
      configurable: true,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    expect(within(card).getByText("Még nincs kiállított számla.")).toBeTruthy();
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    // MEGERŐSÍTÉS NÉLKÜL NEM ÍR (acrobot 26827): a gomb csak a dialógust nyitja
    const confirm = await invoiceDialog();
    expect(confirm.textContent).toContain("valódi számla készül");
    expect(confirm.textContent).toContain("csak sztornóval");
    // the window shows the server's summary (card 7ba97e0d, S2)
    expect(confirm.textContent).toContain(INVOICE_SUMMARY.buyerAddress);
    expect(confirm.textContent).toContain(INVOICE_SUMMARY.buyerEmail);
    expect(api.invoiceSummary).toHaveBeenCalledWith("token", "order_38");
    expect(api.issueInvoice).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Kiállítom" }));
    expect(await within(card).findByText("TESZT-2026-1A2B3C4D")).toBeTruthy();
    // "Elküldöm e-mailben" starts unchecked: today the webshop invoice is not sent by itself
    expect(api.issueInvoice).toHaveBeenCalledWith("token", "order_38", {
      ...CONFIRMED,
      send: false,
    });
    expect(
      within(card)
        .getByRole("link", { name: "Megnyitás a Számlázásban" })
        .getAttribute("href"),
    ).toBe("/penzugy/szamlazas/webshop-order_38");
    expect(
      within(card).queryByRole("button", { name: "Számla kiállítása" }),
    ).toBeNull();
    fireEvent.click(
      within(card).getByRole("button", { name: "PDF megnyitása" }),
    );
    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledWith("blob:pdf", "_blank"),
    );
    expect(billing.pdf).toHaveBeenCalledWith("token", "webshop-order_38");
    open.mockRestore();
  });

  /*
    A PAY-AT-STORE ORDER (Balázs, 2026-12-17 08:12:52 UTC): the window offers Készpénz and Bankkártya; a pick asks the server for the
    summary with it, and the issue carries the pick with the new summary's values. WHAT TURNS RED: the pick not asked of the server,
    the issue without the pick, or with the old summary's digest.
  */
  it("a pay-at-store order: the pick asks for a new summary, and the issue carries it", async () => {
    api.detail.mockResolvedValue(detail);
    api.invoiceSummary.mockImplementation(
      async (_token: string, _id: string, method?: string) => ({
        ...INVOICE_SUMMARY,
        paymentMethod: method ?? "Készpénz",
        paymentMethodChoices: ["Készpénz", "Bankkártya"],
        fingerprint: method ? "b".repeat(64) : INVOICE_SUMMARY.fingerprint,
      }),
    );
    api.issueInvoice.mockResolvedValue({ order: detail, mail: null });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    const confirm = await invoiceDialog();
    const select = await within(confirm).findByRole("combobox", {
      name: "Fizetési mód",
    });
    expect((select as HTMLSelectElement).value).toBe("Készpénz");
    fireEvent.change(select, { target: { value: "Bankkártya" } });
    await vi.waitFor(() =>
      expect(api.invoiceSummary).toHaveBeenCalledWith(
        "token",
        "order_38",
        "Bankkártya",
      ),
    );
    await vi.waitFor(() =>
      expect(
        (
          within(confirm).getByRole("combobox", {
            name: "Fizetési mód",
          }) as HTMLSelectElement
        ).value,
      ).toBe("Bankkártya"),
    );
    fireEvent.click(within(confirm).getByRole("button", { name: "Kiállítom" }));
    await vi.waitFor(() =>
      expect(api.issueInvoice).toHaveBeenCalledWith("token", "order_38", {
        ...CONFIRMED,
        fingerprint: "b".repeat(64),
        send: false,
        paymentMethod: "Bankkártya",
      }),
    );
  });

  it("a refused issue keeps the reason in the card", async () => {
    api.detail.mockResolvedValue(detail);
    api.issueInvoice.mockRejectedValue(
      new Error(
        "Az OS-partner adatai eltérnek a rendelés számlázási adataitól (cím).",
      ),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    fireEvent.click(
      within(await invoiceDialog()).getByRole("button", { name: "Kiállítom" }),
    );
    expect((await within(card).findByRole("alert")).textContent).toMatch(
      /eltérnek/,
    );
  });

  it("'Mégsem' in the confirmation issues nothing", async () => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    fireEvent.click(
      within(await invoiceDialog()).getByRole("button", { name: "Mégsem" }),
    );
    expect(screen.queryByRole("dialog", { name: ISSUE_DIALOG })).toBeNull();
    expect(api.issueInvoice).not.toHaveBeenCalled();
  });

  /*
    "ELKÜLDÖM E-MAILBEN" A WEBSHOP-SZÁMLÁN (kártya 7ba97e0d, S2; Balázs 2026-11-11 11:20). MI PIROSÍT: a bejelölés nem
    jut el a kiállításig; a cím nem az összesítőé; cím nélkül is küldene; egy elutasított összesítő mellett kiállít.
  */
  it("'Elküldöm e-mailben' checked: the issue asks to send to the summary's address", async () => {
    api.detail.mockResolvedValue(detail);
    api.issueInvoice.mockResolvedValue({ order: detail, mail: null });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    const dialog = await invoiceDialog();
    fireEvent.click(within(dialog).getByLabelText("Elküldöm e-mailben"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Kiállítom" }));
    await vi.waitFor(() => expect(api.issueInvoice).toHaveBeenCalledTimes(1));
    expect(api.issueInvoice).toHaveBeenCalledWith("token", "order_38", {
      ...CONFIRMED,
      send: true,
    });
  });

  // barracuda on #2419: an issued invoice whose letter failed shows both, and no new issue button
  it("issued, but the letter failed: the number shows, and the send's failure beside it", async () => {
    api.detail.mockResolvedValue(detail);
    api.issueInvoice.mockResolvedValue({
      order: {
        ...detail,
        invoiceNumber: "TESZT-2026-1A2B3C4D",
        invoice: {
          id: "webshop-order_38",
          status: "ISSUED",
          number: "TESZT-2026-1A2B3C4D",
        },
      },
      mail: {
        to: "emese@example.hu",
        sent: false,
        error: "A levelezés ezen a szerveren ki van kapcsolva.",
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    const dialog = await invoiceDialog();
    fireEvent.click(within(dialog).getByLabelText("Elküldöm e-mailben"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Kiállítom" }));
    expect(await within(card).findByText("TESZT-2026-1A2B3C4D")).toBeTruthy();
    expect(within(card).getByTestId("invoice-mail").textContent).toMatch(
      /elkészült, de a levél nem ment ki.*ki van kapcsolva/,
    );
    expect(
      within(card).queryByRole("button", { name: "Számla kiállítása" }),
    ).toBeNull();
  });

  it("unanswered: issued, but the letter failed: the number shows, and the send's failure beside it", async () => {
    api.detail.mockResolvedValue(detail);
    api.issueInvoice.mockResolvedValue({
      order: {
        ...detail,
        invoiceNumber: "TESZT-2026-1A2B3C4D",
        invoice: {
          id: "webshop-order_38",
          status: "ISSUED",
          number: "TESZT-2026-1A2B3C4D",
        },
      },
      mail: {
        to: "emese@example.hu",
        sent: false,
        error: "Előbb nézd meg a címzettnél.",
        unanswered: true,
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    const dialog = await invoiceDialog();
    fireEvent.click(within(dialog).getByLabelText("Elküldöm e-mailben"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Kiállítom" }));
    expect(await within(card).findByText("TESZT-2026-1A2B3C4D")).toBeTruthy();
    expect(within(card).getByTestId("invoice-mail").textContent).toMatch(
      /elkészült, de nem tudni, kiment-e a levél.*címzettnél/,
    );
    expect(
      within(card).queryByRole("button", { name: "Számla kiállítása" }),
    ).toBeNull();
  });

  it("no address: sending cannot be asked, the button says why", async () => {
    api.detail.mockResolvedValue(detail);
    api.invoiceSummary.mockResolvedValue({
      ...INVOICE_SUMMARY,
      buyerEmail: null,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    const dialog = await invoiceDialog();
    fireEvent.click(within(dialog).getByLabelText("Elküldöm e-mailben"));
    expect(within(dialog).getByRole("alert").textContent).toMatch(
      /Nincs e-mail cím/,
    );
    expect(
      (
        within(dialog).getByRole("button", {
          name: "Kiállítom",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("a summary the server refuses shows its reason, and nothing is issued", async () => {
    api.detail.mockResolvedValue(detail);
    api.invoiceSummary.mockRejectedValue(
      new Error("A rendelés OS-partnere nem található."),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Számla kiállítása" }),
    );
    const dialog = await screen.findByRole("dialog", { name: ISSUE_DIALOG });
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /nem található/,
    );
    expect(
      (
        within(dialog).getByRole("button", {
          name: "Kiállítom",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(api.issueInvoice).not.toHaveBeenCalled();
  });

  it("no button before confirmation, without billing.issue, or while issuing", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      status: { ...detail.status, code: "pending_processing" },
    });
    const first = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    let card = await screen.findByRole("region", { name: "Számla" });
    expect(
      within(card).getByText("A számla a visszaigazolás után állítható ki."),
    ).toBeTruthy();
    expect(within(card).queryByRole("button")).toBeNull();
    first.unmount();

    auth.session = salesWithoutBilling();
    api.detail.mockResolvedValue(detail);
    const second = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    card = await screen.findByRole("region", { name: "Számla" });
    expect(within(card).queryByRole("button")).toBeNull();
    second.unmount();

    auth.session = session("OWNER");
    api.detail.mockResolvedValue({
      ...detail,
      invoice: { id: "webshop-order_38", status: "ISSUING", number: null },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    card = await screen.findByRole("region", { name: "Számla" });
    expect(within(card).getByText(/ellenőrzésre vár/)).toBeTruthy();
    expect(within(card).queryByRole("button")).toBeNull();
    expect(
      within(card).getByRole("link", { name: "Megnyitás a Számlázásban" }),
    ).toBeTruthy();
  });

  /*
    THE DELIVERY NOTE (card 0a14f739 C/1). WHAT TURNS RED: a delivery note
    button before the invoice is issued; the button does not call its own
    endpoint; the issued note's number or PDF does not show; without
    billing.issue a button stands there.
  */
  it("after the invoice, issues the delivery note and opens its PDF", async () => {
    const issued: WebshopOrderDetail = {
      ...detail,
      invoiceNumber: "E-1",
      invoice: { id: "webshop-order_38", status: "ISSUED", number: "E-1" },
    };
    api.detail.mockResolvedValue(issued);
    api.issueDeliveryNote.mockResolvedValue({
      ...issued,
      deliveryNote: {
        id: "webshop-dn-order_38",
        status: "ISSUED",
        number: "TESZT-2026-5E6F7A8B",
      },
    });
    billing.pdf.mockResolvedValue(new Blob(["%PDF"]));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:pdf"),
      configurable: true,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Szállítólevél kiállítása" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Szállítólevél kiállítása",
    });
    expect(confirm.textContent).toContain("valódi szállítólevél készül");
    expect(api.issueDeliveryNote).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Szállítólevél kiállítása" }),
    );
    expect(await within(card).findByText("TESZT-2026-5E6F7A8B")).toBeTruthy();
    expect(api.issueDeliveryNote).toHaveBeenCalledWith("token", "order_38");
    expect(
      within(card).queryByRole("button", { name: "Szállítólevél kiállítása" }),
    ).toBeNull();
    fireEvent.click(
      within(card).getByRole("button", { name: "Szállítólevél PDF" }),
    );
    await vi.waitFor(() =>
      expect(billing.pdf).toHaveBeenCalledWith("token", "webshop-dn-order_38"),
    );
    open.mockRestore();
  });

  it("no delivery note button before the invoice, or without billing.issue", async () => {
    api.detail.mockResolvedValue(detail);
    const first = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    let card = await screen.findByRole("region", { name: "Számla" });
    expect(within(card).queryByText(/Szállítólevél/)).toBeNull();
    first.unmount();

    auth.session = salesWithoutBilling();
    api.detail.mockResolvedValue({
      ...detail,
      invoiceNumber: "E-1",
      invoice: { id: "webshop-order_38", status: "ISSUED", number: "E-1" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    card = await screen.findByRole("region", { name: "Számla" });
    expect(within(card).getByText("Nincs szállítólevél.")).toBeTruthy();
    expect(
      within(card).queryByRole("button", { name: "Szállítólevél kiállítása" }),
    ).toBeNull();
  });

  /**
   * A CSOMAG (Rendelések, 5. PR). MI PIROSÍT: számla előtt gomb áll; a méret
   * nem megy a kéréssel; a levél sorsa nem látszik; a csomagszám vagy a címke
   * nem jelenik meg; a teszt-csomag valódinak látszik; a bizonytalan
   * foglalásnál új „Csomag feladása” gomb áll a feloldás helyett; a szállító
   * hibája elveszik; kezelési jog nélkül gomb áll.
   */
  const invoiced: WebshopOrderDetail = {
    ...detail,
    invoiceNumber: "E-1",
    invoice: { id: "webshop-order_38", status: "ISSUED", number: "E-1" },
  };
  const withParcel = (
    parcel: Partial<NonNullable<WebshopOrderDetail["parcel"]>>,
  ) => ({
    ...invoiced,
    parcel: {
      carrier: "FOXPOST" as const,
      reference: "38",
      parcelNumber: "CLFOX0000012345",
      stub: false,
      size: "m",
      codHuf: null,
      createdAt: "2026-10-05T12:00:00.000Z",
      trackingUrl: null,
      ...parcel,
    },
  });

  /*
    THE BUTTON STANDS THERE, HELD, AND SAYS WHY (the prompt, point 6): before
    the invoice, and when the parcel would miss something (a phone, an
    address), the reason shows before anyone presses it.
  */
  it("before the invoice the parcel button is held, with the reason", async () => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(
      within(card).getByText(
        "Előbb állítsd ki a számlát, utána adható fel a csomag.",
      ),
    ).toBeTruthy();
    const button = within(card).getByRole("button", {
      name: "Csomag feladása",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Előbb állítsd ki a számlát");
  });

  it("a parcel that would miss data is held before it is pressed; the COD shows on the form", async () => {
    api.detail.mockResolvedValue({
      ...invoiced,
      dispatchPreview: {
        ready: false,
        reason:
          "A címzettből hiányzik: telefonszám. A szállító enélkül nem veszi fel a csomagot.",
        codHuf: null,
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(
      await within(card).findByText(/A címzettből hiányzik: telefonszám/),
    ).toBeTruthy();
    expect(
      (
        within(card).getByRole("button", {
          name: "Csomag feladása",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    cleanup();

    api.detail.mockResolvedValue({
      ...invoiced,
      dispatchPreview: { ready: true, reason: null, codHuf: 20840 },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const ready = await screen.findByRole("region", { name: "Szállítás" });
    expect(await within(ready).findByText(/Utánvét a csomagon/)).toBeTruthy();
    expect(within(ready).getByText("20 840 Ft")).toBeTruthy();
  });

  it("creates the Foxpost parcel without asking a size (2d34bba5), then shows its number, the mail and the label", async () => {
    api.detail.mockResolvedValue(invoiced);
    api.createParcel.mockResolvedValue({
      order: withParcel({}),
      notice: { sent: true },
    });
    api.parcelLabel.mockResolvedValue(new Blob(["%PDF"]));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:label"),
      configurable: true,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    // Foxpost sorts the parcels at its depot: there is nothing to pick here, the server sends the size
    expect(
      within(card).queryByRole("combobox", { name: "Csomagméret" }),
    ).toBeNull();
    fireEvent.click(
      within(card).getByRole("button", { name: "Csomag feladása" }),
    );
    expect(await within(card).findByText("CLFOX0000012345")).toBeTruthy();
    expect(api.createParcel).toHaveBeenCalledWith(
      "token",
      "order_38",
      undefined,
    );
    expect(within(card).getByRole("status").textContent).toMatch(
      /Feladtuk a csomagodat/,
    );
    fireEvent.click(
      within(card).getByRole("button", { name: "Címke nyomtatása" }),
    );
    await vi.waitFor(() =>
      expect(open).toHaveBeenCalledWith("blob:label", "_blank"),
    );
    expect(api.parcelLabel).toHaveBeenCalledWith("token", "order_38");
    open.mockRestore();
  });

  // card 0588e52b: an MPL parcel needs the weight and an MPL size before it goes, and the order shows MPL with its point's kind
  it("an MPL order: named MPL with its point's kind; the parcel needs an MPL size and the weight, and both go", async () => {
    const mplOrder = {
      ...invoiced,
      shipping: {
        ...invoiced.shipping,
        carrier: "MPL" as const,
        pickupPoint: {
          id: "PP-77",
          name: "MOL Teréz krt.",
          address: "1062 Budapest, Teréz krt. 51.",
          kind: null,
          type: "MPL Postapont",
        },
      },
    };
    api.detail.mockResolvedValue(mplOrder);
    api.createParcel.mockResolvedValue({
      order: withParcel({}),
      notice: { sent: false, reason: "carrier_not_supported" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(within(card).getByText("MPL · MPL Postapont")).toBeTruthy();
    const button = within(card).getByRole("button", {
      name: "Csomag feladása",
    }) as HTMLButtonElement;
    const sizes = within(card).getByRole("combobox", {
      name: "Csomagméret",
    }) as HTMLSelectElement;
    // MPL has no XL
    expect(Array.from(sizes.options).map((o) => o.value)).toEqual([
      "",
      "xs",
      "s",
      "m",
      "l",
    ]);
    expect(button.disabled).toBe(true);
    fireEvent.change(sizes, { target: { value: "m" } });
    expect(button.disabled).toBe(true);
    const weight = within(card).getByRole("textbox", {
      name: "Csomag súlya kilogrammban",
    });
    fireEvent.change(weight, { target: { value: "45" } });
    expect(button.disabled).toBe(true);
    fireEvent.change(weight, { target: { value: "2,5" } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await vi.waitFor(() =>
      expect(api.createParcel).toHaveBeenCalledWith(
        "token",
        "order_38",
        "m",
        2.5,
      ),
    );
    expect((await within(card).findByRole("status")).textContent).toMatch(
      /ezt a szállítót még nem ismeri/,
    );
  });

  it("a carrier refusal stays in the card", async () => {
    api.detail.mockResolvedValue(invoiced);
    api.createParcel.mockRejectedValue(
      new Error(
        "Érvénytelen átvételi pont. Frissítsd a pontot és próbáld újra.",
      ),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Csomag feladása" }),
    );
    expect((await within(card).findByRole("alert")).textContent).toMatch(
      /Érvénytelen átvételi pont/,
    );
  });

  it("an MPL parcel is cancelled only after the question, and then a new one can be made", async () => {
    api.detail.mockResolvedValue(
      withParcel({ carrier: "MPL", parcelNumber: "PNRB250000092" }),
    );
    api.cancelParcel.mockResolvedValue({ order: invoiced });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Csomag törlése" }),
    );
    // the other way out is GLS's and Foxpost's: an MPL parcel has the day's close
    expect(
      within(card).queryByRole("button", {
        name: "Már törölték a szállítónál",
      }),
    ).toBeNull();
    expect(api.cancelParcel).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/PNRB250000092/);
    expect(dialog.textContent).toMatch(/új levelet kap/);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Csomag törlése" }),
    );
    expect(
      await within(card).findByRole("button", { name: "Csomag feladása" }),
    ).toBeTruthy();
    expect(within(card).getByRole("status").textContent).toMatch(
      /^A csomagot töröltük\. Új csomag adható fel\.$/,
    );
    // the parcel on the page, so that one made since is not cancelled in its place (card c66f0758)
    expect(api.cancelParcel).toHaveBeenCalledWith("token", "order_38", {
      parcelNumber: "PNRB250000092",
    });
  });

  // card 16852913, acrobot 85179: RED WHEN closing the order as unsuccessful does not say that the MPL parcel is cancelled first, or
  // says it where there is nothing to cancel: a parcel the day's close took, another step. GLS and Foxpost since card c66f0758
  it.each([
    ["an MPL parcel still open", {}, "closed_unsuccessfully", true],
    ["another step", {}, "stocking", false],
    [
      "after the day's close",
      { dayClosedAt: "2026-12-28T18:58:00.000Z" },
      "closed_unsuccessfully",
      false,
    ],
    ["a GLS parcel", { carrier: "GLS" }, "closed_unsuccessfully", true],
    ["a Foxpost parcel", { carrier: "FOXPOST" }, "closed_unsuccessfully", true],
  ] as const)(
    "the unsuccessful close asks for the parcel's cancel first: %s",
    async (_name, parcel, to, said) => {
      api.detail.mockResolvedValue({
        ...withParcel({
          carrier: "MPL",
          parcelNumber: "PNRB250000092",
          ...parcel,
        }),
        nextStatuses: [
          { status: "stocking", label: "Készletezés alatt" },
          {
            status: "closed_unsuccessfully",
            label: "Sikertelenül lezárt rendelés",
          },
        ],
      });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Státusz módosítása" }),
      );
      const dialog = screen.getByRole("dialog", { name: "Státusz módosítása" });
      fireEvent.change(within(dialog).getByLabelText("Következő státusz"), {
        target: { value: to },
      });
      const words = within(dialog).queryByTestId("lezaras-elobb-a-csomag");
      if (said)
        expect(words?.textContent).toMatch(
          /\(PNRB250000092\).*előbb a csomagot töröld, és csak utána zárd le/,
        );
      else expect(words).toBeNull();
    },
  );

  it("a cancelled order's parcel can be cancelled, and no new one is promised", async () => {
    const over = { cancelled: true as const };
    api.detail.mockResolvedValue({
      ...withParcel({ carrier: "MPL", parcelNumber: "PNRB250000092" }),
      ...over,
    });
    api.cancelParcel.mockResolvedValue({
      order: { ...invoiced, ...over },
      trackingLeft: true,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Csomag törlése" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/új csomag nem adható fel/);
    expect(dialog.textContent).not.toMatch(/új levelet kap/);
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Csomag törlése" }),
    );
    // the shop could not be told either: the customer's page still has the number
    expect((await within(card).findByRole("status")).textContent).toMatch(
      /^A csomagot töröltük\. A webshop ezt nem vette át, .*még a törölt csomagszámot látja\.$/,
    );
    expect(card.textContent).toMatch(/csomag nem adható fel/);
  });

  it("a refused cancel says why, and the parcel stays", async () => {
    api.detail.mockResolvedValue(
      withParcel({ carrier: "MPL", parcelNumber: "PNRB250000092" }),
    );
    api.cancelParcel.mockRejectedValue(
      new Error("A Posta nem törölte a csomagot."),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Csomag törlése" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Csomag törlése",
      }),
    );
    expect((await within(card).findByRole("alert")).textContent).toMatch(
      /nem törölte/,
    );
    expect(within(card).queryByText(/töröltük/)).toBeNull();
    expect(within(card).getByText("PNRB250000092")).toBeTruthy();
  });

  it("no cancelling after the day's close", async () => {
    api.detail.mockResolvedValue(
      withParcel({
        carrier: "MPL",
        parcelNumber: "PNRB250000092",
        dayClosedAt: "2026-12-28T15:00:00.000Z",
      }),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(card.textContent).toMatch(/zárása lezárta.*már nem törölhető/);
    expect(
      within(card).queryByRole("button", { name: "Csomag törlése" }),
    ).toBeNull();
  });

  // RED WHEN: a delivered order offers to delete its old parcel, or an unsuccessful or called-off one does not; MPL has the day's close
  it.each([
    ["GLS", "closed", false, false],
    ["FOXPOST", "closed", false, false],
    ["GLS", "closed_unsuccessfully", false, true],
    ["FOXPOST", "closed", true, true],
    ["MPL", "closed", false, true],
  ] as const)(
    "a %s parcel of an order standing as %s (called off: %s) can be deleted: %s",
    async (carrier, code, cancelled, offered) => {
      const shown = withParcel({ carrier, parcelNumber: "5000000001" });
      api.detail.mockResolvedValue({
        ...shown,
        status: { ...shown.status, code },
        ...(cancelled ? { cancelled: true as const } : {}),
      });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      const card = await screen.findByRole("region", { name: "Szállítás" });
      within(card).getByText("5000000001");
      expect(
        !!within(card).queryByRole("button", { name: "Csomag törlése" }),
      ).toBe(offered);
      expect(
        !!within(card).queryByRole("button", {
          name: "Már törölték a szállítónál",
        }),
      ).toBe(offered && carrier !== "MPL");
    },
  );

  /*
    A GLS OR FOXPOST PARCEL (card c66f0758). RED WHEN: it cannot be cancelled from here, the question speaks of the Posta, or the parcel
    deleted on the carrier's page is closed without the colleague saying that they looked.
  */
  it.each([
    ["GLS", "Törlöd a GLS-csomagot?", /A GLS törli/],
    ["FOXPOST", "Törlöd a Foxpost-csomagot?", /A Foxpost törli/],
  ] as const)(
    "a %s parcel is cancelled with its own carrier's question",
    async (carrier, title, words) => {
      api.detail.mockResolvedValue(
        withParcel({ carrier, parcelNumber: "5000000001" }),
      );
      api.cancelParcel.mockResolvedValue({ order: invoiced });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      const card = await screen.findByRole("region", { name: "Szállítás" });
      fireEvent.click(
        within(card).getByRole("button", { name: "Csomag törlése" }),
      );
      const dialog = await screen.findByRole("dialog", { name: title });
      expect(dialog.textContent).toMatch(words);
      expect(dialog.textContent).toMatch(/Ha a csomag már elindult, nem/);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Csomag törlése" }),
      );
      expect((await within(card).findByRole("status")).textContent).toBe(
        "A csomagot töröltük. Új csomag adható fel.",
      );
      expect(api.cancelParcel).toHaveBeenCalledWith("token", "order_38", {
        parcelNumber: "5000000001",
      });
      expect(api.parcelCancelledAtCarrier).not.toHaveBeenCalled();
    },
  );

  it("a parcel deleted on the carrier's page is closed here only after the colleague says they looked", async () => {
    api.detail.mockResolvedValue(
      withParcel({ carrier: "GLS", parcelNumber: "5000000001" }),
    );
    api.parcelCancelledAtCarrier.mockResolvedValue({ order: invoiced });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    const open = () =>
      fireEvent.click(
        within(card).getByRole("button", {
          name: "Már törölték a szállítónál",
        }),
      );
    open();
    const dialog = () =>
      screen.getByRole("dialog", { name: "Már törölték a GLS-nél?" });
    const yes = () =>
      within(dialog()).getByRole("button", {
        name: "Törölve van a szállítónál",
      }) as HTMLButtonElement;
    expect(yes().disabled).toBe(true);
    const looked = () =>
      within(dialog()).getByRole("checkbox", {
        name: /Megnéztem a GLS felületén.*ott törölt/,
      });
    fireEvent.click(looked());
    expect(yes().disabled).toBe(false);
    // asked again after a step back, it is not answered in advance
    fireEvent.click(within(dialog()).getByRole("button", { name: "Mégsem" }));
    open();
    expect(yes().disabled).toBe(true);
    fireEvent.click(looked());
    fireEvent.click(yes());
    expect((await within(card).findByRole("status")).textContent).toBe(
      "A csomag itt is töröltnek számít. Új csomag adható fel.",
    );
    expect(api.parcelCancelledAtCarrier).toHaveBeenCalledWith(
      "token",
      "order_38",
      { parcelNumber: "5000000001" },
    );
    expect(api.cancelParcel).not.toHaveBeenCalled();
  });

  it("an uncertain parcel offers the release, not a new parcel", async () => {
    api.detail.mockResolvedValue(withParcel({ parcelNumber: null }));
    api.releaseParcel.mockResolvedValue(invoiced);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(within(card).getByText(/eredménye bizonytalan/)).toBeTruthy();
    expect(
      within(card).queryByRole("button", { name: "Csomag feladása" }),
    ).toBeNull();
    fireEvent.click(
      within(card).getByRole("button", { name: "Létrehozás újraengedése" }),
    );
    expect(
      await within(card).findByRole("button", { name: "Csomag feladása" }),
    ).toBeTruthy();
    expect(api.releaseParcel).toHaveBeenCalledWith("token", "order_38");
  });

  it("a stub parcel says so; without orders.manage there is no parcel button", async () => {
    auth.session = session("WAREHOUSE");
    api.detail.mockResolvedValue(
      withParcel({ parcelNumber: "STUB-FOXPOST-1", stub: true }),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(within(card).getByText("Teszt-csomag")).toBeTruthy();
    expect(
      within(card).queryByRole("button", { name: /Címke|Csomag feladása/ }),
    ).toBeNull();
  });

  /**
   * A TÉTELMŰVELETEK ÉS A SZÉTBONTÁS-KIJELÖLÉS (Rendelések, 6. PR). MI
   * PIROSÍT: a mennyiség, a csere vagy a törlés nem a választott tételre és
   * értékkel megy; a webshop elutasítása elveszik; tiltott állapotban ikon áll,
   * vagy nem látszik, miért tiltott; a „Szétbontás” kijelölés nélkül is áll,
   * vagy nem a kijelölt tételeket mutatja; kezelési jog nélkül művelet áll.
   */
  const twoLines: WebshopOrderDetail = {
    ...detail,
    lines: [
      ...detail.lines,
      {
        id: "i2",
        title: "Coral Food",
        variantTitle: "100 ml",
        sku: "CF-100",
        quantity: 2,
        unitPrice: 3000,
        total: 6000,
      },
    ],
  };

  // Stage photo 2026-11-03, 1440 px: the line total "10 500 Ft" broke after "10 500". The amount
  // columns and the SKU never wrap, the product title (the first cell) takes the remaining width.
  it("keeps the SKU, quantity, unit price and total on one line, and lets the title wrap", async () => {
    api.detail.mockResolvedValue(twoLines);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    const row = items.querySelector("tbody tr") as HTMLElement;
    const cells = [...row.querySelectorAll("td")];
    expect(cells[0]!.className).not.toContain("whitespace-nowrap");
    for (const cell of cells.slice(1, 5))
      expect(cell.className).toContain("whitespace-nowrap");
    const headers = [...items.querySelectorAll("thead th")].slice(2, 5);
    expect(headers.map((th) => th.textContent)).toEqual([
      "Menny.",
      "Egységár",
      "Összesen",
    ]);
    for (const th of headers)
      expect(th.className).toContain("whitespace-nowrap");
  });

  it("a quantity goes to the chosen line with the new value", async () => {
    api.detail.mockResolvedValue(twoLines);
    api.editLine.mockResolvedValue(twoLines);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getAllByRole("button", {
        name: "Mennyiség módosítása",
      })[1]!,
    );
    const dialog = screen.getByRole("dialog", { name: "Mennyiség módosítása" });
    fireEvent.change(within(dialog).getByLabelText("Új mennyiség"), {
      target: { value: "1" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    await vi.waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Mennyiség módosítása" }),
      ).toBeNull(),
    );
    expect(api.editLine).toHaveBeenCalledWith("token", "order_38", "i2", {
      kind: "quantity",
      quantity: 1,
    });
  });

  it("a removal asks first; the webshop's refusal stays in the dialog", async () => {
    api.detail.mockResolvedValue(twoLines);
    api.editLine.mockRejectedValue(
      new Error(
        "A tétel nem változott. A webshop válasza: A szerkesztés után a rendelés többe kerül",
      ),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getAllByRole("button", { name: "Tétel törlése" })[0]!,
    );
    const dialog = screen.getByRole("dialog", { name: "Tétel törlése" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Törlés" }));
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /többe kerül/,
    );
    expect(api.editLine).toHaveBeenCalledWith("token", "order_38", "i1", {
      kind: "remove",
    });
  });

  it("a replacement searches, takes the picked variant and the quantity", async () => {
    api.detail.mockResolvedValue(twoLines);
    api.replacementVariants.mockResolvedValue([
      { variantId: "v1", title: "Reef Salt Pro 25 kg", sku: "RSP-25" },
    ]);
    api.editLine.mockResolvedValue(twoLines);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getAllByRole("button", { name: "Termék cseréje" })[0]!,
    );
    const dialog = screen.getByRole("dialog", { name: "Termék cseréje" });
    fireEvent.change(within(dialog).getByLabelText("Termék keresése"), {
      target: { value: "reef" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keresés" }));
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: /Reef Salt Pro 25 kg/ }),
    );
    fireEvent.change(within(dialog).getByLabelText("Mennyiség"), {
      target: { value: "2" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Csere" }));
    await vi.waitFor(() =>
      expect(api.editLine).toHaveBeenCalledWith("token", "order_38", "i1", {
        kind: "replace",
        variantId: "v1",
        quantity: 2,
      }),
    );
    expect(api.replacementVariants).toHaveBeenCalledWith(
      "token",
      "order_38",
      "reef",
    );
  });

  /*
    ONE MORE LINE AND A PRICE SET BY HAND (card 551c792e). WHAT TURNS IT RED: the new total is not said before saving, or is wrong; a sum above
    the card hold does not say that a payment link is needed; the coupon's or the shipping fee's fate is not said; a product without a known
    price goes at 0; the order's version does not travel; an order whose money is in still offers a dearer line.
  */
  const openAdd = async (order: WebshopOrderDetail, price: number | null) => {
    api.detail.mockResolvedValue(order);
    api.replacementVariants.mockResolvedValue([
      { variantId: "v1", title: "Filter Wool", sku: "FW", price },
    ]);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getByRole("button", { name: "Tétel hozzáadása" }),
    );
    const dialog = within(
      screen.getByRole("dialog", { name: "Tétel hozzáadása" }),
    );
    fireEvent.change(dialog.getByLabelText("Termék keresése"), {
      target: { value: "wool" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Keresés" }));
    fireEvent.click(await dialog.findByRole("radio", { name: /Filter Wool/ }));
    return dialog;
  };
  const plain = (text: string | null | undefined) =>
    (text ?? "").replace(/\s+/g, " ");
  const held = { ...twoLines, version: 4 };

  it("adds a line at the shop's price or another one, and says the new total first", async () => {
    api.addLine.mockResolvedValue(held);
    const dialog = await openAdd(held, 990);
    fireEvent.change(dialog.getByLabelText("Mennyiség"), {
      target: { value: "2" },
    });
    const sum = () => plain(dialog.getByRole("status").textContent);
    expect(sum()).toContain("Új végösszeg: 22 820 Ft (most 20 840 Ft)");
    expect(sum()).toContain("A szállítási díj nem változik.");
    expect(sum()).toMatch(
      /A kártyán 20 840 Ft van zárolva. A 1 ?980 Ft különbözetre fizetési linket/,
    );
    expect(dialog.queryByText(/kuponja/)).toBeNull();
    fireEvent.change(dialog.getByLabelText("Egységár"), {
      target: { value: "900" },
    });
    expect(sum()).toContain("Új végösszeg: 22 640 Ft");
    fireEvent.click(dialog.getByRole("button", { name: "Hozzáadás" }));
    await vi.waitFor(() =>
      expect(api.addLine).toHaveBeenCalledWith("token", "order_38", {
        variantId: "v1",
        quantity: 2,
        unitPrice: 900,
        version: 4,
      }),
    );
  });

  it("a line named by hand: its name, the rate and what the shop cannot know; a repeat is the same request", async () => {
    api.addCustomLine.mockRejectedValueOnce(new Error("Nem tudjuk."));
    const dialog = await openAdd(
      {
        ...held,
        customLineVatRate: 27,
        totals: { ...held.totals, discount: 1000 },
      },
      990,
    );
    fireEvent.click(dialog.getByRole("button", { name: "Egyedi tétel" }));
    expect(dialog.queryByLabelText("Termék keresése")).toBeNull();
    expect(dialog.getByText(/ÁFA: 27%/).textContent).toMatch(
      /Készletet nem érint.*nehéz, fagyasztott vagy élő áru/,
    );
    expect(dialog.getByText(/kuponja erre a tételre nem/)).toBeTruthy();
    const save = () =>
      dialog.getByRole<HTMLButtonElement>("button", { name: "Hozzáadás" });
    // the picked product's price does not stay behind
    fireEvent.change(dialog.getByLabelText("Megnevezés"), {
      target: { value: " Egyedi üvegvágás " },
    });
    expect(save().disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText("Egységár"), {
      target: { value: "2500" },
    });
    expect(plain(dialog.getByRole("status").textContent)).toContain(
      "Új végösszeg: 23 340 Ft",
    );
    fireEvent.change(dialog.getByLabelText("Megnevezés"), {
      target: { value: "  " },
    });
    expect(save().disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText("Megnevezés"), {
      target: { value: " Egyedi üvegvágás " },
    });
    fireEvent.click(save());
    expect(await dialog.findByText("Nem tudjuk.")).toBeTruthy();
    api.addCustomLine.mockResolvedValue({
      ...held,
      lines: [
        ...held.lines,
        {
          ...held.lines[0]!,
          id: "i9",
          title: "Egyedi üvegvágás",
          sku: null,
          custom: true as const,
        },
      ],
    });
    fireEvent.click(save());
    await vi.waitFor(() => expect(api.addCustomLine).toHaveBeenCalledTimes(2));
    const [first, second] = api.addCustomLine.mock.calls;
    expect(first).toEqual([
      "token",
      "order_38",
      {
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        title: "Egyedi üvegvágás",
        quantity: 1,
        unitPrice: 2500,
        expectedTotal: 20840,
      },
    ]);
    expect(second).toEqual(first);
    // the line's own cell, not the window's switch of the same name
    expect(
      await screen.findByRole("cell", { name: "Egyedi tétel" }),
    ).toBeTruthy();
  });

  it("a product whose price the OS does not know waits for one; the coupon is said not to reach the new line", async () => {
    const dialog = await openAdd(
      {
        ...held,
        totals: { ...held.totals, discount: 1000 },
        payment: {
          ...held.payment!,
          method: "Utánvét",
          stripePaymentIntentId: null,
        },
      },
      null,
    );
    const save = () =>
      dialog.getByRole<HTMLButtonElement>("button", { name: "Hozzáadás" });
    expect(dialog.getByText(/bolti árát az OS nem ismeri/)).toBeTruthy();
    expect(dialog.queryByRole("status")).toBeNull();
    for (const value of ["", "0", "-5", "10.5", "2000001"]) {
      fireEvent.change(dialog.getByLabelText("Egységár"), {
        target: { value },
      });
      expect(save().disabled, value).toBe(true);
    }
    fireEvent.change(dialog.getByLabelText("Egységár"), {
      target: { value: "500" },
    });
    expect(save().disabled).toBe(false);
    expect(
      dialog.getByText(/kuponja erre a tételre nem vonatkozik/),
    ).toBeTruthy();
    // nothing is held for an order paid on receipt
    expect(dialog.queryByText(/van zárolva/)).toBeNull();
  });

  it("sets a line's price; a discounted line's new total is only an estimate", async () => {
    api.detail.mockResolvedValue({
      ...held,
      lines: [
        { ...held.lines[0]!, unitPrice: 18900, quantity: 1, total: 17010 },
      ],
    });
    api.editLine.mockResolvedValue(held);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getByRole("button", { name: "Egységár módosítása" }),
    );
    const dialog = within(
      screen.getByRole("dialog", { name: "Egységár módosítása" }),
    );
    const save = () =>
      dialog.getByRole<HTMLButtonElement>("button", { name: "Mentés" });
    // the same price is no change
    expect(save().disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText("Új egységár"), {
      target: { value: "17900" },
    });
    const sum = plain(dialog.getByRole("status").textContent);
    expect(sum).toContain("Új végösszeg: kb. 19 940 Ft (most 20 840 Ft)");
    expect(sum).toContain("a pontos összeg mentés után látszik");
    expect(sum).not.toContain("van zárolva");
    fireEvent.click(save());
    await vi.waitFor(() =>
      expect(api.editLine).toHaveBeenCalledWith("token", "order_38", "i1", {
        kind: "price",
        unitPrice: 17900,
        version: 4,
      }),
    );
  });

  const openPrice = async (detail: WebshopOrderDetail) => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    const open = (name: string, title = name) => {
      fireEvent.click(within(items).getAllByRole("button", { name })[0]!);
      return within(screen.getByRole("dialog", { name: title }));
    };
    return { items, open };
  };

  it("a transfer paid in full: no line to add, and the price, the quantity and the removal say why they stay", async () => {
    const limits = {
      max: 20840,
      over: "Ennél több nem lehet.",
      min: 20840,
      under: "A számla nem állítható ki.",
    };
    const { items, open } = await openPrice({
      ...held,
      lineTotalLimits: limits,
    });
    expect(
      within(items).getByRole<HTMLButtonElement>("button", {
        name: "Tétel hozzáadása",
      }).disabled,
    ).toBe(true);
    expect(within(items).getByText(limits.over)).toBeTruthy();
    const price = open("Egységár módosítása");
    for (const [value, reason] of [
      ["18901", limits.over],
      ["18899", limits.under],
    ] as const) {
      fireEvent.change(price.getByLabelText("Új egységár"), {
        target: { value },
      });
      expect(price.getByText(reason)).toBeTruthy();
      expect(price.queryByRole("status")).toBeNull();
      expect(
        price.getByRole<HTMLButtonElement>("button", { name: "Mentés" })
          .disabled,
      ).toBe(true);
    }
    fireEvent.click(price.getByRole("button", { name: "Mégse" }));
    const quantity = open("Mennyiség módosítása");
    fireEvent.change(quantity.getByLabelText("Új mennyiség"), {
      target: { value: "2" },
    });
    expect(quantity.getByText(limits.over)).toBeTruthy();
    expect(
      quantity.getByRole<HTMLButtonElement>("button", { name: "Mentés" })
        .disabled,
    ).toBe(true);
    fireEvent.click(quantity.getByRole("button", { name: "Mégse" }));
    const remove = open("Tétel törlése");
    expect(remove.getByText(limits.under)).toBeTruthy();
    fireEvent.click(remove.getByRole("button", { name: "Mégse" }));
    // a swap's sum is not known before it is done: the window says what to look at
    const swap = open("Termék cseréje");
    expect(swap.getByText(/pontosan a beérkezett összegről/)).toBeTruthy();
    fireEvent.click(swap.getByRole("button", { name: "Mégse" }));
    const again = open("Tétel törlése");
    expect(
      again.getByRole<HTMLButtonElement>("button", { name: "Törlés" }).disabled,
    ).toBe(true);
    cleanup();
    const other = await openPrice({
      ...held,
      lineTotalLimits: { max: 20840, over: limits.over, paid: 20840 },
    });
    expect(
      other.open("Termék cseréje").queryByText(/pontosan a beérkezett/),
    ).toBeNull();
    cleanup();
    // settled by its invoice alone: no price can follow the swap, so none is offered
    const settled = await openPrice({
      ...held,
      lineTotalLimits: { ...limits, max: null },
    });
    const last = settled.open("Termék cseréje");
    expect(last.getByText(/Csak pontosan ugyanannyiba kerülő/)).toBeTruthy();
    expect(last.queryByText(/egységárát igazítsd/)).toBeNull();
  });

  // a swap is not refused for its sum (acrobot 89548): the window says what to do about money that already came in
  describe("a swap on money that has come in", () => {
    const over = "Ennél több nem lehet.";
    const full = {
      max: 20840,
      over,
      min: 20840,
      under: "A számla nem állítható ki.",
    };
    const swapTo = async (
      price: number | null,
      lineTotalLimits: WebshopOrderDetail["lineTotalLimits"],
    ) => {
      api.replacementVariants.mockResolvedValue([
        { variantId: "v9", title: "Másik só", sku: "MS-1", price },
      ]);
      const { open } = await openPrice({ ...held, lineTotalLimits });
      const swap = open("Termék cseréje");
      fireEvent.change(swap.getByLabelText("Termék keresése"), {
        target: { value: "só" },
      });
      fireEvent.click(swap.getByRole("button", { name: "Keresés" }));
      fireEvent.click(await swap.findByRole("radio", { name: /Másik só/ }));
      return swap;
    };
    const said = (swap: Awaited<ReturnType<typeof swapTo>>) =>
      plain(swap.queryByRole("status")?.textContent);
    const ADJUST = "igazítsd a tétel egységárát úgy, hogy a végösszeg";

    it("a dearer product: the difference, and that the invoice needs the unit price set to what came in", async () => {
      const text = said(await swapTo(19900, full));
      expect(text).toContain("Az új végösszeg 21 840 Ft (most 20 840 Ft).");
      expect(text).toMatch(
        /A 1 ?000 Ft különbözetet a vevőnek még be kellene fizetnie/,
      );
      expect(text).toMatch(/csak a beérkezett 20 ?840 Ft összegről/);
      expect(text).toContain(ADJUST);
    });

    it("a cheaper product: what would go back, and the same way out", async () => {
      const text = said(await swapTo(17900, full));
      expect(text).toMatch(
        /1 ?000 Ft visszajárna a vevőnek, de számla így sem készül/,
      );
      expect(text).toContain(ADJUST);
    });

    it("the same price says nothing", async () => {
      expect(said(await swapTo(18900, full))).toBe("");
    });

    it("an unknown price: the invoice and the unit price are still said", async () => {
      const text = said(await swapTo(null, full));
      expect(text).toContain("árát itt nem látom");
      expect(text).toContain("igazítsd hozzá a tétel egységárát");
    });

    it("a settled invoice: the difference cannot be put right here, and that stays on the screen", async () => {
      const text = said(await swapTo(19900, { ...full, max: null }));
      expect(text).toContain("be kellene fizetnie");
      expect(text).toContain("az eltérés itt utólag nem javítható");
      expect(text).not.toContain(ADJUST);
    });

    it("an advance: what is still to be paid, and back only below the advance", async () => {
      const advance = { max: null, over, paid: 10000 };
      expect(said(await swapTo(17900, advance))).toMatch(
        /a még fizetendő rész 9 ?840 Ft lesz\./,
      );
    });

    it("the card's money is taken: a dearer product asks for no money, it says the total cannot grow", async () => {
      const text = said(await swapTo(19900, { max: 20840, over, paid: 20840 }));
      expect(text).toContain(over);
      expect(text).not.toContain("fizetnie");
    });

    it("the card's money is taken: a cheaper product, the difference goes back", async () => {
      const text = said(await swapTo(17900, { max: 20840, over, paid: 20840 }));
      expect(text).toMatch(/1 ?000 Ft visszajár a vevőnek, vissza kell adni/);
      expect(text).not.toContain("Számla");
    });

    it("a card partly given back, a cheaper product still above what was kept: it does not say both to pay and to give back", async () => {
      expect(said(await swapTo(17900, { max: 19000, over, paid: 19000 }))).toBe(
        "",
      );
    });

    it("paid by credits: a dearer product says there is nothing to collect the rest with", async () => {
      expect(said(await swapTo(19900, { max: null, over }))).toContain(over);
    });

    it("nothing has come in: nothing to say", async () => {
      expect(said(await swapTo(19900, undefined))).toBe("");
    });
  });

  it("a captured card: what goes back to the customer is said, and the old price may come back", async () => {
    const limits = { max: 20840, over: "Ennél több nem lehet.", paid: 20840 };
    const { open } = await openPrice({ ...held, lineTotalLimits: limits });
    const price = open("Egységár módosítása");
    fireEvent.change(price.getByLabelText("Új egységár"), {
      target: { value: "17900" },
    });
    expect(plain(price.getByRole("status").textContent)).toMatch(
      /Befizetve: 20 840 Ft\. Ebből 1 ?000 Ft visszajár a vevőnek/,
    );
    cleanup();
    const again = await openPrice({
      ...held,
      totals: { ...held.totals, total: 19840 },
      lines: [
        { ...held.lines[0]!, unitPrice: 17900, quantity: 1, total: 17900 },
      ],
      lineTotalLimits: limits,
    });
    const back = again.open("Egységár módosítása");
    for (const [value, disabled] of [
      ["18900", false],
      ["18901", true],
    ] as const) {
      fireEvent.change(back.getByLabelText("Új egységár"), {
        target: { value },
      });
      expect(
        back.getByRole<HTMLButtonElement>("button", { name: "Mentés" })
          .disabled,
        value,
      ).toBe(disabled);
    }
    // at the full sum nothing goes back, and nothing is said about it
    expect(back.queryByText(/visszajár/)).toBeNull();
  });

  it("where the total can only go down, the window says it cannot be raised again", async () => {
    const { open } = await openPrice({
      ...held,
      lineTotalLimits: { max: null, over: "Nem nőhet." },
    });
    const remove = open("Tétel törlése");
    expect(remove.getByText(/már nem lehet visszaemelni/)).toBeTruthy();
  });

  it("a difference already paid by a link is not asked for again", async () => {
    const { open } = await openPrice({
      ...held,
      totals: { ...held.totals, total: 22840 },
      cardPayment: {
        state: "paid",
        holdExpiresAt: null,
        holdWarning: null,
        link: null,
        paidAt: "2026-10-06T08:00:00.000Z",
        due: null,
        canRelease: false,
        canSendLink: false,
      },
    });
    const price = open("Egységár módosítása");
    const sum = (value: string) => {
      fireEvent.change(price.getByLabelText("Új egységár"), {
        target: { value },
      });
      return plain(price.getByRole("status").textContent);
    };
    expect(sum("18400")).not.toContain("fizetési linket");
    expect(sum("19400")).toMatch(
      /20 840 Ft van zárolva, és 2 ?000 Ft már ki van fizetve\. A 500 Ft különbözetre/,
    );
  });

  it("a gift card's line has no price to set, and nothing can be added beside it", async () => {
    api.detail.mockResolvedValue({
      ...held,
      lines: [{ ...held.lines[0]!, giftCard: true }],
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    expect(
      within(items).queryByRole("button", { name: "Egységár módosítása" }),
    ).toBeNull();
    expect(within(items).getByText(/Ajándékkártyás rendeléshez/)).toBeTruthy();
  });

  it("when the lines cannot change, the icons go and the reason shows; selecting still works", async () => {
    api.detail.mockResolvedValue({
      ...twoLines,
      lineEdit: {
        allowed: false,
        reason:
          "A számla már ki van állítva: a tétel csak a számla sztornója után módosítható.",
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    expect(within(items).getByText(/sztornója után/)).toBeTruthy();
    expect(
      within(items).queryByRole("button", {
        name: /Mennyiség|cseréje|törlése|Egységár|hozzáadása/,
      }),
    ).toBeNull();
    expect(within(items).getAllByRole("checkbox")).toHaveLength(2);
  });

  it("Szétbontás appears only with a selection, and shows the selected lines", async () => {
    api.detail.mockResolvedValue(twoLines);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    expect(
      within(items).queryByRole("button", { name: "Szétbontás" }),
    ).toBeNull();
    const box = within(items).getByRole("checkbox", {
      name: "Coral Food kijelölése",
    });
    fireEvent.click(box);
    fireEvent.click(within(items).getByRole("button", { name: "Szétbontás" }));
    const dialog = screen.getByRole("dialog", { name: "Szétbontás" });
    const list = within(dialog).getByRole("list", { name: "Kijelölt tételek" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(
      (
        within(list).getByRole("spinbutton", {
          name: "Coral Food: bontandó mennyiség",
        }) as HTMLInputElement
      ).value,
    ).toBe("2");
    fireEvent.click(within(dialog).getByRole("button", { name: "Mégse" }));
    fireEvent.click(box);
    expect(
      within(items).queryByRole("button", { name: "Szétbontás" }),
    ).toBeNull();
  });

  /*
    THE SPLIT (card 0a14f739 C/3). WHAT TURNS RED: the chosen quantity or the
    request id does not go out; a retry gets a new request id (a lost answer
    would split twice); the whole order or an out-of-range quantity can be
    sent; the new order is not named and linked; the webshop's refusal is
    lost; a held split still offers the button; the page does not show
    which order it was split from or into.
  */
  it("sends the chosen quantity with one request id, then names and links the new order", async () => {
    api.detail.mockResolvedValue(twoLines);
    api.split
      .mockRejectedValueOnce(new Error("A webshop nem érhető el (HTTP 503)."))
      .mockResolvedValueOnce({
        order: twoLines,
        created: {
          id: "order_39",
          displayId: 39,
          total: 3000,
          awaitingPayment: true,
        },
      });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getByRole("checkbox", { name: "Coral Food kijelölése" }),
    );
    fireEvent.click(within(items).getByRole("button", { name: "Szétbontás" }));
    const dialog = screen.getByRole("dialog", { name: "Szétbontás" });
    fireEvent.change(
      within(dialog).getByRole("spinbutton", {
        name: "Coral Food: bontandó mennyiség",
      }),
      { target: { value: "1" } },
    );
    const submit = within(dialog).getByRole("button", { name: "Szétbontás" });
    fireEvent.click(submit);
    expect((await within(dialog).findByRole("alert")).textContent).toMatch(
      /HTTP 503/,
    );
    fireEvent.click(submit);
    const link = await within(dialog).findByRole("link", {
      name: "Az új rendelés megnyitása",
    });
    expect(link.getAttribute("href")).toBe("/webshop/rendelesek/order_39");
    expect(within(dialog).getByText(/#39/)).toBeTruthy();
    expect(within(dialog).getByText(/fizetésre vár/).textContent).toMatch(
      /adatlapjáról küldd, amikor kiszállítható/,
    );
    expect(api.split).toHaveBeenCalledTimes(2);
    const [first, second] = api.split.mock.calls;
    expect(first?.[2]).toEqual({
      lines: [{ itemId: "i2", quantity: 1 }],
      requestId: expect.any(String),
    });
    expect(second?.[2]).toEqual(first?.[2]);
  });

  it("the whole order or an out-of-range quantity cannot be sent", async () => {
    api.detail.mockResolvedValue(twoLines);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    for (const name of [
      "Reef Salt Pro 20 kg kijelölése",
      "Coral Food kijelölése",
    ])
      fireEvent.click(within(items).getByRole("checkbox", { name }));
    fireEvent.click(within(items).getByRole("button", { name: "Szétbontás" }));
    const dialog = screen.getByRole("dialog", { name: "Szétbontás" });
    const submit = within(dialog).getByRole("button", { name: "Szétbontás" });
    expect(within(dialog).getByText(/nem bontás/)).toBeTruthy();
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    const coral = within(dialog).getByRole("spinbutton", {
      name: "Coral Food: bontandó mennyiség",
    });
    fireEvent.change(coral, { target: { value: "3" } });
    expect(
      within(dialog).getByText(
        "Coral Food: 1 és 2 közötti mennyiség bontható.",
      ),
    ).toBeTruthy();
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(coral, { target: { value: "1" } });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
  });

  it("a held split names why and offers no button; the page shows the split's two ends", async () => {
    api.detail.mockResolvedValue({
      ...twoLines,
      splitEdit: {
        allowed: false,
        reason:
          "A számla már ki van állítva: a tétel csak a számla sztornója után módosítható.",
      },
      split: {
        from: { id: "order_30", displayId: 30 },
        into: [
          { id: "order_39", displayId: 39 },
          { id: "order_40", displayId: null },
        ],
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(
      (await screen.findByRole("link", { name: "#30" })).getAttribute("href"),
    ).toBe("/webshop/rendelesek/order_30");
    expect(screen.getByRole("link", { name: "#39" }).getAttribute("href")).toBe(
      "/webshop/rendelesek/order_39",
    );
    expect(
      screen
        .getByRole("link", { name: "kapcsolt rendelés" })
        .getAttribute("href"),
    ).toBe("/webshop/rendelesek/order_40");
    const items = screen.getByRole("region", { name: "Tételek" });
    fireEvent.click(
      within(items).getByRole("checkbox", { name: "Coral Food kijelölése" }),
    );
    fireEvent.click(within(items).getByRole("button", { name: "Szétbontás" }));
    const dialog = screen.getByRole("dialog", { name: "Szétbontás" });
    expect(within(dialog).getByText(/számla sztornója után/)).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Szétbontás" }),
    ).toBeNull();
  });

  /*
    FÉLBEMARADT SZÉTBONTÁS (acrobot 26807, commerce #504). MI PIROSÍT: ha nem
    látszik, hogy a tétel már kikerült innen; ha a befejezés a kijelölést
    vagy egy új azonosítót küldene a rekordé helyett; ha a gomb tartott
    bontásnál is megjelenne.
  */
  it("a split left half done is shown with its lines, and 'Szétbontás befejezése' sends its record", async () => {
    const unfinished = {
      requestId: "req-half",
      lines: [{ itemId: "item_gone", title: "Hanna HI780-25", quantity: 1 }],
    };
    api.detail.mockResolvedValue({
      ...twoLines,
      split: { from: null, into: [], unfinished },
    });
    api.split.mockResolvedValue({
      order: {
        ...twoLines,
        split: { from: null, into: [{ id: "order_53", displayId: 53 }] },
      },
      created: {
        id: "order_53",
        displayId: 53,
        total: 10500,
        awaitingPayment: true,
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const notice = await screen.findByTestId("unfinished-split");
    expect(notice.textContent).toContain("Félbemaradt szétbontás");
    expect(notice.textContent).toContain("Hanna HI780-25 (1 db)");
    fireEvent.click(
      within(notice).getByRole("button", { name: "Szétbontás befejezése" }),
    );
    await waitFor(() => expect(api.split).toHaveBeenCalledTimes(1));
    expect(api.split.mock.calls[0]!.slice(1)).toEqual([
      "order_38",
      { requestId: "req-half", lines: [{ itemId: "item_gone", quantity: 1 }] },
    ]);
    await waitFor(() =>
      expect(screen.queryByTestId("unfinished-split")).toBeNull(),
    );
  });

  it("a half split on an order that may not be edited is shown, but offers no button", async () => {
    api.detail.mockResolvedValue({
      ...twoLines,
      splitEdit: { allowed: false, reason: "A számla már ki van állítva." },
      split: {
        from: null,
        into: [],
        unfinished: {
          requestId: "req-half",
          lines: [
            { itemId: "item_gone", title: "Hanna HI780-25", quantity: 1 },
          ],
        },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const notice = await screen.findByTestId("unfinished-split");
    expect(within(notice).queryByRole("button")).toBeNull();
  });

  it("without orders.manage there is no selection and no line action", async () => {
    auth.session = session("WAREHOUSE");
    api.detail.mockResolvedValue(twoLines);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const items = await screen.findByRole("region", { name: "Tételek" });
    expect(within(items).queryByRole("checkbox")).toBeNull();
    expect(
      within(items).queryByRole("button", {
        name: /Mennyiség|cseréje|törlése|Egységár|hozzáadása/,
      }),
    ).toBeNull();
  });

  /**
   * A LEJÁRÓ KÁRTYÁS ZÁROLÁS (Balázs döntése, 2026-10-05). MI PIROSÍT: az 5.
   * naptól nincs jelzés; a „Csúszik a szállítás” nem a jelölő szerint értesít,
   * vagy kérdés nélkül old fel; a link nem a rendelés mostani összegét mondja;
   * a link adatai nem látszanak; kezelési jog nélkül gomb áll.
   */
  const card = (
    over: Partial<NonNullable<WebshopOrderDetail["cardPayment"]>>,
  ): WebshopOrderDetail => ({
    ...detail,
    cardPayment: {
      state: "hold",
      holdExpiresAt: "2026-10-07T10:00:00.000Z",
      holdWarning: "soon",
      link: null,
      paidAt: null,
      due: null,
      canRelease: true,
      canSendLink: false,
      ...over,
    },
  });

  // card d31a66a3 (nautilus 63452): the label comes from the payment state and the link, not from the card state alone
  it.each([
    ["REFUNDED", null, "Visszatérítve"],
    ["PARTIALLY_REFUNDED", null, "Részben visszatérítve"],
    ["CAPTURED", null, "Kártyáról levonva"],
    [
      "CAPTURED",
      {
        sentAt: "2026-10-05T10:00:00.000Z",
        expiresAt: "2026-10-08T10:00:00.000Z",
        remindedAt: null,
        amount: 9500,
        url: "https://pay.example/x",
      },
      "Linken fizetve",
    ],
  ] as const)(
    "a paid card order (payment %s) reads %j as its card payment",
    async (paymentState, link, label) => {
      api.detail.mockResolvedValue({
        ...card({
          state: "paid",
          holdExpiresAt: null,
          holdWarning: null,
          paidAt: "2026-11-26T16:33:31.690Z",
          link,
          canRelease: false,
        }),
        payment: { ...detail.payment!, state: paymentState },
      });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      const field = (await screen.findByText("Kártyás fizetés")).parentElement!;
      expect(field.textContent).toContain(label);
      expect(field.textContent).not.toContain(
        label === "Linken fizetve" ? "Kártyáról" : "Linken fizetve",
      );
    },
  );

  it("a closed-unsuccessfully order with a captured card amount nobody refunded says so, with the amount (card 527ba41e)", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: {
        amount: 40700,
        creditLines: 1,
        at: "2026-11-24T20:11:59.000Z",
        shopCancelled: false,
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const notice = await screen.findByTestId("manual-refund-notice");
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toMatch(/Kézi visszatérítés kell/);
    expect(notice.textContent).toMatch(/40\s?700/);
    expect(notice.textContent).toMatch(/nem térítette vissza/);
  });

  const OPEN_REFUND = {
    amount: 40700,
    creditLines: 1,
    at: "2026-11-24T20:11:59.000Z",
    settled: null,
    shopCancelled: false,
  };

  /*
    KÉT HELYZET, KÉT SZÖVEG (kártya de520d71). MI PIROSÍT: lemondott (vagy ismeretlen állapotú) rendelésnél a kezelőt a webshop adminjába
    küldi; vegyes kosárnál a Stripe irányítópultját ajánlja; a korábban már jelzett vagy a bank által visszaküldött eset nincs kimondva.
  */
  const noticeText = async (
    manualRefund: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) => {
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      // the base fixture is a mixed cart's order; these read a plain one unless a test says otherwise
      relatedOrder: null,
      ...extra,
      manualRefund: {
        amount: 40700,
        creditLines: 0,
        at: null,
        ...manualRefund,
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const notice = await screen.findByTestId("manual-refund-notice");
    const text = notice.textContent ?? "";
    cleanup();
    return text;
  };

  it("a canceled order is not sent to the shop's admin; an unknown state gets the same way without the claim", async () => {
    const canceled = await noticeText({ shopCancelled: true });
    expect(canceled).toContain("le van mondva a webshopban");
    expect(canceled).toContain(
      "Térítsd vissza a Stripe irányítópultján vagy átutalással",
    );
    expect(canceled).not.toContain("adminjában");
    expect(canceled).not.toContain("sikertelen lezáráskor");

    const unknown = await noticeText({});
    expect(unknown).toContain(
      "Térítsd vissza a Stripe irányítópultján vagy átutalással",
    );
    expect(unknown).not.toContain("le van mondva");
    expect(unknown).not.toContain("adminjában");
  });

  it("a mixed cart's order is told to transfer, not to refund at Stripe", async () => {
    const mixed = {
      relatedOrder: { id: "order_39", displayId: 39, role: "pickup" },
    };
    const canceled = await noticeText({ shopCancelled: true }, mixed);
    expect(canceled).toContain("Térítsd vissza átutalással");
    expect(canceled).not.toContain("Stripe irányítópultján vagy");
    const open = await noticeText({ shopCancelled: false }, mixed);
    expect(open).toContain("a Stripe irányítópultján ne téríts vissza");
    expect(open).not.toContain("Ha a Stripe irányítópultján térítetted vissza");
  });

  it("says the bank sent a refund back, and that it was flagged before", async () => {
    const text = await noticeText({
      shopCancelled: true,
      refundReturned: true,
      notedBefore: true,
    });
    expect(text).toContain("A visszatérítést a bank visszaküldte");
    expect(text).toContain(
      "Ezt korábban már jeleztük: előbb nézd meg, nem ment-e vissza azóta átutalással. Ha visszament, elég rögzítened a „Visszatérítve” gombbal.",
    );
    expect(text.indexOf("Ezt korábban már jeleztük")).toBeLessThan(
      text.indexOf("Térítsd vissza"),
    );
    expect(await noticeText({ shopCancelled: true })).not.toContain(
      "korábban már jeleztük",
    );
    // a returned refund of an order that is not canceled: not the admin again
    const open = await noticeText({
      shopCancelled: false,
      refundReturned: true,
    });
    expect(open).toContain(
      "Térítsd vissza a Stripe irányítópultján vagy átutalással",
    );
    expect(open).not.toContain("adminjában");
    expect(open).not.toContain("sikertelen lezáráskor");
  });

  it("the Visszatérítve button asks first, sends the optional note, and the notice turns into who and when (card abf3f8f4)", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: OPEN_REFUND,
    });
    api.settleManualRefund.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: {
        ...OPEN_REFUND,
        settled: {
          by: "Kiss Anna",
          at: "2026-11-25T09:50:00.000Z",
          note: "Stripe irányítópult, re_123",
        },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByTestId("manual-refund-notice");
    fireEvent.click(screen.getByRole("button", { name: "Visszatérítve" }));
    // asked first: nothing is sent yet
    expect(api.settleManualRefund).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Biztosan elvégezted a kártyás visszatérítést/),
    ).toBeTruthy();
    fireEvent.change(screen.getByTestId("manual-refund-note"), {
      target: { value: "Stripe irányítópult, re_123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rögzítem" }));
    const settled = await screen.findByTestId("manual-refund-settled");
    expect(api.settleManualRefund).toHaveBeenCalledTimes(1);
    // only the note travels: the WHO is the server's
    expect(api.settleManualRefund.mock.calls[0]!.slice(2)).toEqual([
      "Stripe irányítópult, re_123",
    ]);
    expect(settled.textContent).toMatch(/Kézi visszatérítés rendezve/);
    expect(settled.textContent).toMatch(/Kiss Anna/);
    expect(settled.textContent).toMatch(/Stripe irányítópult, re_123/);
    expect(settled.textContent).toMatch(/nyoma megmarad/);
    expect(screen.queryByTestId("manual-refund-notice")).toBeNull();
    expect(screen.queryByRole("button", { name: "Visszatérítve" })).toBeNull();
  });

  it("Mégse closes the question and sends nothing", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: OPEN_REFUND,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByTestId("manual-refund-notice");
    fireEvent.click(screen.getByRole("button", { name: "Visszatérítve" }));
    fireEvent.click(screen.getByRole("button", { name: "Mégse" }));
    expect(screen.queryByRole("button", { name: "Rögzítem" })).toBeNull();
    expect(screen.getByRole("button", { name: "Visszatérítve" })).toBeTruthy();
    expect(api.settleManualRefund).not.toHaveBeenCalled();
  });

  it("a refused settlement shows the shop's sentence and the notice stays", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: OPEN_REFUND,
    });
    api.settleManualRefund.mockRejectedValue(
      new Error("A webshop szerint a rögzített összeg már vissza van térítve."),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByTestId("manual-refund-notice");
    fireEvent.click(screen.getByRole("button", { name: "Visszatérítve" }));
    fireEvent.click(screen.getByRole("button", { name: "Rögzítem" }));
    const failure = await screen.findByTestId("manual-refund-failure");
    expect(failure.textContent).toMatch(/már vissza van térítve/);
    expect(screen.getByTestId("manual-refund-notice")).toBeTruthy();
    expect(screen.queryByTestId("manual-refund-settled")).toBeNull();
  });

  it("without the right to manage orders the notice shows but there is no button", async () => {
    auth.session = session("OWNER");
    auth.session = {
      ...auth.session,
      user: { ...auth.session.user, role: "WAREHOUSE" },
    } as never;
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: OPEN_REFUND,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByTestId("manual-refund-notice");
    expect(screen.queryByRole("button", { name: "Visszatérítve" })).toBeNull();
  });

  it("an already settled order shows who and when, and no button", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      cardPayment: null,
      manualRefund: {
        ...OPEN_REFUND,
        settled: { by: "Első", at: "2026-11-25T09:00:00.000Z", note: null },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const settled = await screen.findByTestId("manual-refund-settled");
    expect(settled.textContent).toMatch(/Első/);
    expect(settled.textContent).not.toMatch(/\(\)/);
    expect(screen.queryByRole("button", { name: "Visszatérítve" })).toBeNull();
    expect(screen.queryByTestId("manual-refund-notice")).toBeNull();
  });

  it("an order with nothing to refund by hand shows no such notice", async () => {
    api.detail.mockResolvedValue({ ...detail, manualRefund: null });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("region", { name: "Fizetés" });
    expect(screen.queryByTestId("manual-refund-notice")).toBeNull();
  });

  /*
    ÁTÁLLÍTÁS ELŐRE UTALÁSRA (kártya d31a66a3). MI PIROSÍT: a gomb a megerősítés nélkül ír; a megerősítés nem mondja meg, mi lesz
    a mostani fizetéssel (utánvétnél a díj); a válasz után nem a friss adatlap és nem a díjbekérő lépés látszik; ha most nem
    állítható át, nem derül ki, miért.
  */
  it("Átállítás előre utalásra asks first, says what happens to cash on delivery, switches, and the proforma follows", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      payment: { ...detail.payment!, method: "Utánvét" },
      transferSwitch: { allowed: true, reason: null },
    });
    api.switchToTransfer.mockResolvedValue({
      order: {
        ...detail,
        bankTransfer: true,
        transferSwitch: {
          allowed: false,
          reason: "A rendelés már előre utalásos.",
        },
      },
      switched: true,
      from: "COD",
      removedCodFee: true,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pay = await screen.findByRole("region", { name: "Fizetés" });
    fireEvent.click(
      within(pay).getByRole("button", { name: "Átállítás előre utalásra" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Átállítás előre utalásra",
    });
    expect(
      within(dialog).getByText(/utánvét kezelési díja lekerül/),
    ).toBeTruthy();
    expect(api.switchToTransfer).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Átállítás" }));
    await waitFor(() =>
      expect(api.switchToTransfer).toHaveBeenCalledWith("token", "order_38"),
    );
    expect(
      (
        await screen.findAllByText(
          /Átállítva előre utalásra, az utánvét-díj lekerült/,
        )
      ).length,
    ).toBeGreaterThan(0);
    expect(within(pay).queryByTestId("transfer-switch")).toBeNull();
  });

  it("when the switch is not possible, the reason stands in place of the button", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      transferSwitch: {
        allowed: false,
        reason: "A rendelésen már van számla.",
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pay = await screen.findByRole("region", { name: "Fizetés" });
    expect(
      within(pay).getByTestId("transfer-switch-reason").textContent,
    ).toMatch(/már van számla/);
    expect(
      within(pay).queryByRole("button", { name: "Átállítás előre utalásra" }),
    ).toBeNull();
  });

  it("warns from the 5th day, and Csúszik a szállítás asks first, then releases with the notify choice", async () => {
    api.detail.mockResolvedValue(card({}));
    api.releaseHold.mockResolvedValue({
      order: card({
        state: "awaiting_payment",
        holdWarning: null,
        holdExpiresAt: null,
        canRelease: false,
        canSendLink: true,
      }),
      mail: { sent: false, reason: "not_requested" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pay = await screen.findByRole("region", { name: "Fizetés" });
    expect(within(pay).getByRole("alert").textContent).toMatch(
      /2 napon belül lejár/,
    );
    fireEvent.click(
      within(pay).getByRole("button", { name: "Csúszik a szállítás" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Csúszik a szállítás" });
    expect(within(dialog).getByText(/kártyáját nem terheljük/)).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Vevő értesítése" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Zárolás feloldása" }),
    );
    expect(await within(pay).findByText("Fizetésre vár")).toBeTruthy();
    expect(api.releaseHold).toHaveBeenCalledWith("token", "order_38", false);
    expect(within(pay).getByRole("status").textContent).toMatch(/nem kérted/);
  });

  it("the payment link names the order's current total, sends, and shows the link", async () => {
    // egy tétel kiesett: a végösszeg (18 500) kisebb, mint a zárolt összeg (20 840)
    api.detail.mockResolvedValue({
      ...card({
        state: "awaiting_payment",
        holdWarning: null,
        holdExpiresAt: null,
        canRelease: false,
        canSendLink: true,
      }),
      totals: { ...detail.totals, total: 18500 },
    });
    api.sendPaymentLink.mockResolvedValue({
      order: card({
        state: "link_sent",
        holdWarning: null,
        holdExpiresAt: null,
        canRelease: false,
        canSendLink: true,
        link: {
          sentAt: "2026-10-09T08:00:00.000Z",
          expiresAt: "2026-10-12T08:00:00.000Z",
          remindedAt: null,
          amount: 20840,
          url: "https://shop.example/fizetes/tok",
        },
      }),
      mail: { sent: true },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pay = await screen.findByRole("region", { name: "Fizetés" });
    fireEvent.click(
      within(pay).getByRole("button", { name: "Fizetési link küldése" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Fizetési link küldése",
    });
    expect(
      within(dialog).getByText(/mostani végösszegére szól: 18 500 Ft/),
    ).toBeTruthy();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Link küldése" }),
    );
    expect(
      await within(pay).findByText("https://shop.example/fizetes/tok"),
    ).toBeTruthy();
    expect(api.sendPaymentLink).toHaveBeenCalledWith("token", "order_38", true);
  });

  it("an added line over the hold: the link is for the difference, and says the hold stays", async () => {
    api.detail.mockResolvedValue(
      card({
        state: "awaiting_payment",
        holdWarning: null,
        canRelease: false,
        canSendLink: true,
        due: { amount: 3500, reason: "difference" },
      }),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pay = await screen.findByRole("region", { name: "Fizetés" });
    expect(within(pay).getByText("Különbözet, fizetendő")).toBeTruthy();
    fireEvent.click(
      within(pay).getByRole("button", { name: "Fizetési link küldése" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Fizetési link küldése",
    });
    expect(
      within(dialog).getByText(
        /különbözetére szól: 3500 Ft\. A kártyás zárolás megmarad/,
      ),
    ).toBeTruthy();
  });

  it("without orders.manage the state shows, the buttons do not", async () => {
    auth.session = session("WAREHOUSE");
    api.detail.mockResolvedValue(card({}));
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pay = await screen.findByRole("region", { name: "Fizetés" });
    expect(within(pay).getByText("Kártyás fizetés")).toBeTruthy();
    expect(within(pay).getByRole("alert").textContent).toMatch(
      /2 napon belül lejár/,
    );
    expect(
      within(pay).queryByRole("button", { name: /Csúszik|Fizetési link/ }),
    ).toBeNull();
  });

  /**
   * AZ ADATLAP CERUZÁI (Figma 494:386; acrobot 26502). MI PIROSÍT: a
   * számlázási cím ceruzája nem a számlázási címet szerkeszti, vagy nem a
   * meglévő adatokkal nyílik; a tiltott szerkesztés ceruzája kattintható, vagy
   * nem mondja meg, miért tiltott; a „Vevő adatlapja” nem az OS-partnerre
   * visz; a belső megjegyzés nem menthető; kezelési jog nélkül ceruza áll.
   */
  it("the billing pencil opens the address as it is, and saves the edited one", async () => {
    api.detail.mockResolvedValue(detail);
    api.updateAddress.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Számlázási cím szerkesztése",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Számlázási cím" });
    expect(
      (within(dialog).getByLabelText("Utca, házszám") as HTMLInputElement)
        .value,
    ).toBe("Fehérvári út 24.");
    fireEvent.change(within(dialog).getByLabelText("Adószám"), {
      target: { value: "12345678-2-41" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    await vi.waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Számlázási cím" }),
      ).toBeNull(),
    );
    expect(api.updateAddress).toHaveBeenCalledWith("token", "order_38", {
      ...detail.billingAddress!.fields,
      kind: "billing",
      taxNumber: "12345678-2-41",
    });
  });

  it("a held address's pencil is disabled and says why", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      addressEdit: {
        billing: {
          allowed: false,
          reason:
            "A számla már ki van állítva ezzel a címmel: a cím csak a számla sztornója után változhat.",
        },
        shipping: { allowed: true, reason: null },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pencil = (await screen.findByRole("button", {
      name: "Számlázási cím szerkesztése",
    })) as HTMLButtonElement;
    expect(pencil.disabled).toBe(true);
    expect(pencil.title).toMatch(/sztornója után/);
  });

  it("Vevő adatlapja goes to the OS partner; the internal note saves", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      osCustomer: {
        id: "cust_1",
        customerNumber: "VEVO-0042",
        displayName: "Nagy Emese",
      },
    });
    api.saveInternalNote.mockResolvedValue({
      ...detail,
      internalNote: {
        text: "Első rendelése.",
        updatedAt: "2026-10-05T19:00:00.000Z",
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(
      (
        await screen.findByRole("link", { name: "Vevő adatlapja" })
      ).getAttribute("href"),
    ).toBe("/vevok?search=VEVO-0042");
    fireEvent.click(
      screen.getByRole("button", { name: "Belső megjegyzés szerkesztése" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Belső megjegyzés" });
    fireEvent.change(within(dialog).getByLabelText("Belső megjegyzés"), {
      target: { value: "Első rendelése." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Mentés" }));
    expect(await screen.findByText("Első rendelése.")).toBeTruthy();
    expect(api.saveInternalNote).toHaveBeenCalledWith(
      "token",
      "order_38",
      "Első rendelése.",
    );
  });

  it("a FOXPOST order shows the official logo as its carrier", async () => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(
      within(card).getByRole("img", { name: "FOXPOST" }).getAttribute("src"),
    ).toBe("/images/foxpost-packeta-group.png");
  });

  it("a Foxpost point's type shows under the shipping, in the customer's words", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      shipping: {
        ...detail.shipping,
        pickupPoint: { ...detail.shipping.pickupPoint!, type: "Packeta Z-BOX" },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", {
      name: "Számlázási és szállítási adatok",
    });
    expect(within(card).getByText("Packeta Z-BOX")).toBeTruthy();
  });

  it("a GLS ParcelShop order names the kind of its point (GLS prompt, point 11)", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      shipping: {
        method: "GLS csomagpont",
        storePickup: false,
        carrier: "GLS",
        pickupPoint: {
          id: "2351-CSOMAGPONT",
          name: "Mammut",
          address: null,
          kind: "parcel-shop",
          type: null,
        },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", {
      name: "Számlázási és szállítási adatok",
    });
    expect(within(card).getByText("GLS ParcelShop")).toBeTruthy();
  });

  /*
    THE GLS LOGO ON THE SHIPPING CARD (commerce #489's files): by the parcel's
    kind, so the counter does not hand a locker parcel over as a point.
  */
  for (const [point, src, alt] of [
    [null, "/images/gls.png", "GLS"],
    [
      {
        id: "L1",
        name: "GLS Automata Allee",
        address: null,
        kind: "parcel-locker",
      },
      "/images/gls-automata.png",
      "GLS Automata",
    ],
    [
      { id: "S1", name: "Mammut", address: null, kind: "parcel-shop" },
      "/images/gls-csomagpont.png",
      "GLS Csomagpont",
    ],
  ] as const)
    it(`the shipping card shows the ${alt} logo`, async () => {
      api.detail.mockResolvedValue({
        ...detail,
        shipping: {
          method: point ? "GLS csomagpont" : "GLS házhozszállítás",
          storePickup: false,
          carrier: "GLS",
          pickupPoint: point,
        },
      });
      render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
      const card = await screen.findByRole("region", { name: "Szállítás" });
      expect(within(card).getByAltText(alt).getAttribute("src")).toBe(src);
    });

  /*
    THE POINT AND THE NOTES (commerce #494, #493). WHAT TURNS RED: the point
    pencil is missing or ignores its reason; the dialog saves without a
    choice, offers an out-of-order locker, or does not send the chosen point;
    a note is sent under the other note's name, or the 50-character courier
    note can be saved longer.
  */
  /*
    THE SHIPPING METHOD CHANGE (card 0a14f739 C/2). WHAT TURNS RED: the
    methods do not show their new fee; a point method can be saved without a
    point, or its points are asked from the order's own method; the method
    and the point do not go together; the difference and the link's fate do
    not show; a held change still opens; a store pickup order gets a pencil.
  */
  it("a point method searches its own points, and the method and point go together", async () => {
    api.detail.mockResolvedValue(detail);
    api.shippingOptions.mockResolvedValue({
      currentOptionId: "so_fox",
      options: [
        {
          id: "so_fox",
          name: "Foxpost automata",
          amount: 990,
          carrier: "FOXPOST",
          needsPoint: true,
          heavy: false,
        },
        {
          id: "so_gls_point",
          name: "GLS csomagpont",
          amount: 1490,
          carrier: "GLS",
          needsPoint: true,
          heavy: false,
        },
      ],
    });
    api.shippingOptionPoints.mockResolvedValue({
      carrier: "GLS",
      currentPointId: null,
      count: 1,
      points: [
        {
          id: "S1",
          name: "GLS Mammut",
          address: "1024 Budapest, Lövőház u. 2-6.",
          kind: "parcel-shop",
          variant: null,
          outOfOrder: false,
        },
      ],
    });
    api.changeShippingMethod.mockResolvedValue({
      order: detail,
      change: {
        changed: true,
        previousTotal: 20840,
        total: 21340,
        difference: 500,
        link: { sent: true },
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Szállítási mód cseréje" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Szállítási mód cseréje",
    });
    const save = within(dialog).getByRole("button", {
      name: "Mentés",
    }) as HTMLButtonElement;
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: /GLS csomagpont/ }),
    );
    expect(within(dialog).getByText(/1490 Ft|1 490 Ft/)).toBeTruthy();
    expect(within(dialog).getByText(/500 Ft összeggel nő/)).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Csomagpont keresése"), {
      target: { value: "mammut" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keresés" }));
    await waitFor(() =>
      expect(api.shippingOptionPoints).toHaveBeenCalledWith(
        "token",
        "order_38",
        "so_gls_point",
        "mammut",
      ),
    );
    expect(api.pickupPoints).not.toHaveBeenCalled();
    fireEvent.click(
      await within(dialog).findByRole("radio", { name: /GLS Mammut/ }),
    );
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.changeShippingMethod).toHaveBeenCalledWith(
        "token",
        "order_38",
        { optionId: "so_gls_point", pointId: "S1" },
      ),
    );
    expect((await screen.findByRole("status")).textContent).toMatch(
      /500 Ft összeggel nőtt. A vevő fizetési linket kapott/,
    );
  });

  it("a held change names why; a store pickup order has no method pencil", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      methodEdit: {
        allowed: false,
        reason:
          "A csomag már fel van adva: a mód csak a csomag lemondása után cserélhető.",
      },
    });
    const first = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    const pencil = (await screen.findByRole("button", {
      name: "Szállítási mód cseréje",
    })) as HTMLButtonElement;
    expect(pencil.disabled).toBe(true);
    expect(pencil.title).toMatch(/csomag lemondása után/);
    first.unmount();

    api.detail.mockResolvedValue({
      ...detail,
      shipping: { ...detail.shipping, storePickup: true, pickupPoint: null },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    await screen.findByRole("region", { name: "Tételek" });
    expect(
      screen.queryByRole("button", { name: "Szállítási mód cseréje" }),
    ).toBeNull();
  });

  it("the method change sentence: fall, rise without a card, and a link that did not go", () => {
    expect(
      methodChangeText({
        changed: true,
        previousTotal: 2000,
        total: 1500,
        difference: -500,
        link: null,
      }),
    ).toMatch(/500 Ft összeggel csökkent. Új fizetés nem kell/);
    expect(
      methodChangeText({
        changed: true,
        previousTotal: 1500,
        total: 2000,
        difference: 500,
        link: { sent: false, reason: "failed" },
      }),
    ).toMatch(/nem ment ki: a Fizetési link küldése gombbal/);
    expect(
      methodChangeText({
        changed: false,
        previousTotal: 1500,
        total: 1500,
        difference: 0,
        link: null,
      }),
    ).toBe("A szállítási mód nem változott.");
  });

  it("the point pencil searches the order's own list and sends the chosen point", async () => {
    api.detail.mockResolvedValue(detail);
    api.pickupPoints.mockResolvedValue({
      carrier: "FOXPOST",
      currentPointId: "hu1",
      count: 2,
      points: [
        {
          id: "hu1",
          name: "FOXPOST Allee",
          address: "1117 Budapest, Október 23. u. 8.",
          kind: null,
          variant: "FOXPOST A-BOX",
          outOfOrder: false,
        },
        {
          id: "hu2",
          name: "FOXPOST Etele",
          address: "1119 Budapest, Etele út 68.",
          kind: null,
          variant: "FOXPOST Z-BOX",
          outOfOrder: false,
        },
      ],
    });
    api.changePoint.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Csomagpont cseréje" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Csomagpont cseréje" });
    const save = within(dialog).getByRole("button", {
      name: "Mentés",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Csomagpont keresése"), {
      target: { value: "etele" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keresés" }));
    await waitFor(() =>
      expect(api.pickupPoints).toHaveBeenCalledWith(
        "token",
        "order_38",
        "etele",
      ),
    );
    const etele = await within(dialog).findByRole("radio", {
      name: /FOXPOST Etele/,
    });
    // a Z-BOX a vevő szavaival, ahogy a kirakat írja (commerce #498)
    expect(etele.closest("label")?.textContent).toContain("Packeta Z-BOX");
    expect(etele.closest("label")?.textContent).not.toContain("FOXPOST Z-BOX");
    fireEvent.click(etele);
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.changePoint).toHaveBeenCalledWith("token", "order_38", "hu2"),
    );
  });

  it("a held point names why, and an out-of-order locker cannot be chosen", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      pointEdit: {
        allowed: false,
        reason: "A csomag már fel van adva erre a pontra.",
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const pencil = (await screen.findByRole("button", {
      name: "Csomagpont cseréje",
    })) as HTMLButtonElement;
    expect(pencil.disabled).toBe(true);
    expect(pencil.title).toBe("A csomag már fel van adva erre a pontra.");
    cleanup();

    api.detail.mockResolvedValue(detail);
    api.pickupPoints.mockResolvedValue({
      carrier: "GLS",
      currentPointId: null,
      count: 1,
      points: [
        {
          id: "L1",
          name: "GLS Automata",
          address: "1024 Budapest",
          kind: "parcel-locker",
          variant: null,
          outOfOrder: true,
        },
      ],
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Csomagpont cseréje" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Csomagpont cseréje" });
    fireEvent.change(within(dialog).getByLabelText("Csomagpont keresése"), {
      target: { value: "a" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Keresés" }));
    const radio = (await within(dialog).findByRole("radio", {
      name: /GLS Automata/,
    })) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(within(dialog).getByText(/üzemen kívül/)).toBeTruthy();
  });

  it("each note goes under its own name; the courier note stops at 50", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      notes: { customer: "Délután otthon vagyok.", carrier: null },
    });
    api.saveNotes.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(await screen.findByText("Délután otthon vagyok.")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", {
        name: "A szállítónak szóló üzenet szerkesztése",
      }),
    );
    const dialog = screen.getByRole("dialog", { name: "Szállítónak" });
    const box = within(dialog).getByLabelText("Szállítónak");
    const save = within(dialog).getByRole("button", {
      name: "Mentés",
    }) as HTMLButtonElement;
    fireEvent.change(box, { target: { value: "x".repeat(51) } });
    expect(save.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "Csengess kétszer" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.saveNotes).toHaveBeenCalledWith("token", "order_38", {
        carrierNote: "Csengess kétszer",
      }),
    );
  });

  it("the customer's earlier failed orders and other open order show on the page too", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      customer: {
        ...detail.customer,
        unsuccessfulOrderCount: 2,
        hasOtherOpenOrder: true,
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(
      await screen.findByText(/2 korábbi sikertelen\s+rendelés/),
    ).toBeTruthy();
    expect(screen.getByText(/van másik nyitott rendelése/)).toBeTruthy();
  });

  /*
    THE PARCEL'S TRACKING (the prompt, point 7). WHAT TURNS RED: the carrier's
    last state does not show; refresh does not ask again; a carrier error
    hides instead of saying so; a link appears without a configured address.
  */
  it("a parcel shows the carrier's last state, refreshes, and links out only when configured", async () => {
    api.detail.mockResolvedValue(withParcel({}));
    api.parcelTracking.mockResolvedValue({
      events: [
        {
          status: "HDINTRANSIT",
          text: "Úton a címzetthez",
          at: "2026-10-06T08:00:00.000Z",
        },
        {
          status: "CREATE",
          text: "Létrehozva",
          at: "2026-10-05T10:00:00.000Z",
        },
      ],
      checkedAt: "2026-10-06T09:00:00.000Z",
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Szállítás" });
    expect(await within(card).findByText("Úton a címzetthez")).toBeTruthy();
    expect(within(card).queryByText("Létrehozva")).toBeNull();
    expect(
      within(card).queryByRole("link", { name: "Követés a szállító oldalán" }),
    ).toBeNull();
    fireEvent.click(
      within(card).getByRole("button", { name: "Csomagkövetés frissítése" }),
    );
    await waitFor(() => expect(api.parcelTracking).toHaveBeenCalledTimes(2));
    cleanup();

    api.detail.mockResolvedValue(
      withParcel({ trackingUrl: "https://track.example/?code=CLFOX1" }),
    );
    api.parcelTracking.mockRejectedValue(
      new Error("A szállító most nem érhető el."),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const linked = await screen.findByRole("region", { name: "Szállítás" });
    expect(
      await within(linked).findByText("A szállító most nem érhető el."),
    ).toBeTruthy();
    expect(
      within(linked)
        .getByRole("link", { name: "Követés a szállító oldalán" })
        .getAttribute("href"),
    ).toBe("https://track.example/?code=CLFOX1");
  });

  it("without orders.manage there are no pencils", async () => {
    auth.session = session("WAREHOUSE");
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(await screen.findByRole("heading", { name: "#38" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /szerkesztése/ })).toBeNull();
  });
});

/*
  A DÍJBEKÉRŐ (kártya bb3a6bd5). MI PIROSÍT: nem előre utalásos rendelésen is
  áll; a gomb megerősítés nélkül küld, vagy nem a díjbekérő végpontját hívja;
  a kiküldött díjbekérő gombja nem újraküldés, vagy az újraküldés új
  díjbekérőt ígér; a lejárt nem „Lejárt díjbekérő”; a kiállítás alatti mellé
  gomb kerül; a számlázási jogok nélkül gomb áll; a hiba elveszik.
*/
describe("the proforma on the Fizetés card", () => {
  const transfer: WebshopOrderDetail = {
    ...detail,
    bankTransfer: true,
    payment: {
      ...detail.payment!,
      method: "Előre utalás",
      state: "AWAITING",
      authorized: 0,
      stripePaymentIntentId: null,
    },
    cardPayment: null,
  };
  const issued = (
    over: Partial<NonNullable<WebshopOrderDetail["proforma"]>> = {},
  ): WebshopOrderDetail => ({
    ...transfer,
    proforma: {
      id: "doc_p1",
      status: "ISSUED",
      number: "TESZT-D-1",
      dueDate: "2026-10-14",
      emailStatus: "SENT",
      expired: false,
      grossAmount: "20840.0000",
      ...over,
    },
  });
  const card = () => screen.findByRole("region", { name: "Fizetés" });

  it("is not there for another payment method", async () => {
    api.detail.mockResolvedValue(detail);
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(within(payment).queryByText(/díjbekérő/i)).toBeNull();
    expect(within(payment).queryByText("Utalásra vár")).toBeNull();
  });

  it("waits for the transfer; the first send goes through the confirmation window, then issues and sends", async () => {
    api.detail.mockResolvedValue(transfer);
    api.sendProforma.mockResolvedValue(issued());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(within(payment).getByText("Utalásra vár")).toBeTruthy();
    expect(within(payment).getByText("Még nincs díjbekérő.")).toBeTruthy();
    fireEvent.click(
      within(payment).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Díjbekérő kiküldése",
    });
    await within(confirm).findByText(PROFORMA_SUMMARY.buyerName);
    expect(api.proformaSummary).toHaveBeenCalledWith("token", "order_38");
    expect(confirm.textContent).toContain("valódi díjbekérő készül");
    expect(confirm.textContent).toContain("8 napos");
    // where it goes: the order's e-mail, as the send will; the send is the point, so it is checked and fixed
    expect(confirm.textContent).toContain("rendeles@example.hu");
    const sendBox = within(confirm).getByLabelText("Elküldöm e-mailben");
    expect(sendBox).toBeChecked();
    expect(sendBox).toBeDisabled();
    expect(api.sendProforma).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    expect(await within(payment).findByText("TESZT-D-1")).toBeTruthy();
    // the amount the window showed goes back with the send, and the issue checks it (barracuda on #2837)
    expect(api.sendProforma).toHaveBeenCalledWith(
      "token",
      "order_38",
      PROFORMA_CONFIRMED,
      { grossAmount: PROFORMA_SUMMARY.grossAmount },
      { requestId: expect.any(String), mode: "SEND" },
    );
    expect(within(payment).getByText("2026-10-14")).toBeTruthy();
    expect(within(payment).getByText("Kiküldve")).toBeTruthy();
    expect(
      within(payment)
        .getByRole("link", { name: "Megnyitás a Számlázásban" })
        .getAttribute("href"),
    ).toBe("/penzugy/szamlazas/doc_p1");
  });

  /*
    THE ADVANCE PROFORMA (card d31a66a3, 2a). WHAT TURNS IT RED: the window is opened for the whole order although an advance was
    typed; the send does not carry the advance and the amount the window showed; the window or the issued proforma does not say
    it asks for an advance.
  */
  it("an advance: the typed forints go to the window, the window says the amount, and the send carries both back", async () => {
    api.detail.mockResolvedValue(transfer);
    api.proformaSummary.mockResolvedValue({
      ...PROFORMA_SUMMARY,
      grossAmount: "10000.0000",
      advance: true,
    });
    api.sendProforma.mockResolvedValue(issued({ grossAmount: "10000.0000" }));
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    fireEvent.change(within(payment).getByLabelText("A díjbekérő összege"), {
      target: { value: "AMOUNT" },
    });
    fireEvent.change(within(payment).getByTestId("proforma-advance-value"), {
      target: { value: "10000" },
    });
    fireEvent.click(
      within(payment).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Díjbekérő kiküldése",
    });
    await within(confirm).findByText(PROFORMA_SUMMARY.buyerName);
    expect(api.proformaSummary).toHaveBeenCalledWith("token", "order_38", {
      amount: "10000",
    });
    expect(confirm.textContent).toMatch(/Összege: 10\s000\sFt \(előleg\)/);
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    expect(await within(payment).findByText("TESZT-D-1")).toBeTruthy();
    expect(api.sendProforma).toHaveBeenCalledWith(
      "token",
      "order_38",
      PROFORMA_CONFIRMED,
      { advance: { amount: "10000" }, grossAmount: "10000.0000" },
      { requestId: expect.any(String), mode: "SEND" },
    );
    expect(within(payment).getByTestId("proforma-amount").textContent).toMatch(
      /\(előleg\)$/,
    );
  });

  it("the whole order's proforma is no advance, and the choice is gone once it is issued", async () => {
    api.detail.mockResolvedValue({
      ...issued({ grossAmount: String(detail.totals.total) }),
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(
      within(payment).getByTestId("proforma-amount").textContent,
    ).not.toContain("előleg");
    expect(within(payment).queryByLabelText("A díjbekérő összege")).toBeNull();
  });

  it("once sent, the button resends the same one; an expired one is marked and can be resent", async () => {
    api.detail.mockResolvedValue(issued({ expired: true }));
    api.sendProforma.mockResolvedValue(issued({ expired: true }));
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(within(payment).getByText("Lejárt díjbekérő")).toBeTruthy();
    expect(within(payment).queryByText("Utalásra vár")).toBeNull();
    expect(
      within(payment).queryByRole("button", { name: "Díjbekérő kiküldése" }),
    ).toBeNull();
    fireEvent.click(
      within(payment).getByRole("button", { name: "Díjbekérő újraküldése" }),
    );
    const confirm = screen.getByRole("dialog", {
      name: "Díjbekérő újraküldése",
    });
    expect(confirm.textContent).toContain("Új díjbekérő nem készül");
    // a resend makes no document: no window, no summary
    expect(api.proformaSummary).not.toHaveBeenCalled();
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Díjbekérő újraküldése" }),
    );
    await vi.waitFor(() =>
      expect(api.sendProforma).toHaveBeenCalledWith(
        "token",
        "order_38",
        undefined,
        undefined,
        { requestId: expect.any(String), mode: "RESEND" },
      ),
    );
  });

  it("an unanswered send is not shown as not gone: the card says it is not known", async () => {
    api.detail.mockResolvedValue(
      issued({ emailStatus: "FAILED", emailUnanswered: true }),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(payment.textContent).toContain("Nem tudni, kiment-e");
    expect(payment.textContent).toContain("kérdezd meg a címzettet");
    expect(payment.textContent).not.toContain("Nem ment ki");
  });

  /*
    A RETRY THAT GOT NO ANSWER (card abe56bac): the card reads FAILED before and after, so the mode does not change. WHAT TURNS RED:
    the meant next press carrying the same key, which the server only answers, so no letter goes.
  */
  it("after an unanswered retry the next press is a new request", async () => {
    api.detail.mockResolvedValue(issued({ emailStatus: "FAILED" }));
    api.sendProforma
      .mockRejectedValueOnce(
        new ApiError(
          "Előbb nézd meg a címzettnél.",
          503,
          "MAIL_OUTCOME_UNKNOWN",
        ),
      )
      .mockResolvedValue(issued());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    const press = async () => {
      fireEvent.click(
        await within(payment).findByRole("button", {
          name: "Díjbekérő újraküldése",
        }),
      );
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Díjbekérő újraküldése",
        }),
      );
    };
    await press();
    await within(payment).findByText("Előbb nézd meg a címzettnél.");
    await press();
    await vi.waitFor(() => expect(api.sendProforma).toHaveBeenCalledTimes(2));
    const [one, two] = api.sendProforma.mock.calls.map(
      (call) => call[4] as { requestId: string; mode: string },
    );
    expect(two!.requestId).not.toBe(one!.requestId);
  });

  /*
    A LOST ANSWER (card 67fea282): the press after it carries the same key, so the letter goes once. WHAT TURNS RED: a new key on every
    press (two letters), or a key kept after a success (the next, meant resend would be swallowed).
  */
  it("the press after a lost answer carries the same key; after a success the next one is a new send", async () => {
    api.detail.mockResolvedValue(issued());
    api.sendProforma
      .mockRejectedValueOnce(new Error("A szerver nem érhető el."))
      .mockResolvedValue(issued());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    const resend = async (times: number) => {
      fireEvent.click(
        within(payment).getByRole("button", {
          name: "Díjbekérő újraküldése",
        }),
      );
      fireEvent.click(
        within(screen.getByRole("dialog")).getByRole("button", {
          name: "Díjbekérő újraküldése",
        }),
      );
      await vi.waitFor(() =>
        expect(api.sendProforma).toHaveBeenCalledTimes(times),
      );
      await vi.waitFor(() =>
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
      );
    };
    await resend(1);
    await resend(2);
    await resend(3);
    const keys = api.sendProforma.mock.calls.map(
      (call) => (call[4] as { requestId: string }).requestId,
    );
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  /*
    AFTER A FAILED PRESS THE ORDER IS READ AGAIN (card 67fea282, barracuda on #3675): the server may have issued the proforma and failed
    the letter. WHAT TURNS RED: the card still saying there is none, or the next press repeating the old request instead of retrying.
  */
  it("reads the order again after a failed send, so the next press is the retry the card now offers", async () => {
    api.detail
      .mockResolvedValueOnce(transfer)
      .mockResolvedValue(issued({ emailStatus: "FAILED" }));
    api.sendProforma
      .mockRejectedValueOnce(new Error("A levél kiküldése nem sikerült."))
      .mockResolvedValue(issued());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    fireEvent.click(
      within(payment).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    const first = await screen.findByRole("dialog", {
      name: "Díjbekérő kiküldése",
    });
    await within(first).findByText(PROFORMA_SUMMARY.buyerName);
    fireEvent.click(
      within(first).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    fireEvent.click(
      await within(payment).findByRole("button", {
        name: "Díjbekérő újraküldése",
      }),
    );
    expect(within(payment).getByRole("alert").textContent).toMatch(
      /kiküldése nem sikerült/,
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Díjbekérő újraküldése",
      }),
    );
    await vi.waitFor(() => expect(api.sendProforma).toHaveBeenCalledTimes(2));
    const [one, two] = api.sendProforma.mock.calls.map(
      (call) => call[4] as { requestId: string; mode: string },
    );
    expect([one!.mode, two!.mode]).toEqual(["SEND", "RETRY"]);
    expect(two!.requestId).not.toBe(one!.requestId);
  });

  it("no button while issuing, while sending, without the billing rights, or on a failed order", async () => {
    for (const [order, who] of [
      [issued({ status: "ISSUING", number: null, emailStatus: null }), "OWNER"],
      [issued({ emailStatus: "SENDING" }), "OWNER"],
      [transfer, "NO_BILLING"],
      [
        {
          ...transfer,
          status: { ...transfer.status, code: "closed_unsuccessfully" },
        },
        "OWNER",
      ],
    ] as const) {
      auth.session =
        who === "NO_BILLING" ? salesWithoutBilling() : session(who);
      api.detail.mockResolvedValue(order);
      const view = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      const payment = await card();
      const button = within(payment).queryByRole("button", {
        name: /Díjbekérő/,
      });
      expect(button === null || (button as HTMLButtonElement).disabled).toBe(
        true,
      );
      view.unmount();
    }
  });

  /*
    MEGJÖTT A PÉNZ (bb3a6bd5). MI PIROSÍT: a kifizetett rendelésen „Utalásra
    vár”, „Lejárt díjbekérő” vagy küldő gomb áll; a kézi rögzítés hivatkozás
    nélkül vagy nem a megadott nappal megy; jog vagy kiállított díjbekérő
    nélkül is van gomb.
  */
  const paid = (
    over: Partial<NonNullable<WebshopOrderDetail["transferReceipt"]>> = {},
  ): WebshopOrderDetail => ({
    ...issued({ expired: false }),
    transferReceipt: {
      source: "MANUAL",
      receivedOn: "2026-10-06",
      reference: "OTP 0013",
      amount: "20840.0000",
      currency: "HUF",
      recordedBy: "Teszt Elek",
      advance: false,
      ...over,
    },
  });

  it("a paid order says Kifizetve, with the day, the reference and who, and offers nothing to send", async () => {
    api.detail.mockResolvedValue(paid());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(within(payment).getByText("Kifizetve")).toBeTruthy();
    expect(within(payment).queryByText("Utalásra vár")).toBeNull();
    expect(within(payment).queryByText("Lejárt díjbekérő")).toBeNull();
    expect(within(payment).getByText("2026-10-06")).toBeTruthy();
    expect(within(payment).getByText("OTP 0013")).toBeTruthy();
    expect(within(payment).getByText("Teszt Elek")).toBeTruthy();
    expect(
      within(payment).queryByRole("button", { name: /Díjbekérő|Utalás/ }),
    ).toBeNull();
  });

  // an advance arrived, the balance not yet (card d31a66a3, 2b): the order is not "Kifizetve"
  it("an advance received says Előleg beérkezett, not Kifizetve", async () => {
    const advance = paid({ amount: "8000.0000" });
    api.detail.mockResolvedValue({
      ...advance,
      payment: { ...advance.payment!, state: "PARTIALLY_CAPTURED" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(within(payment).getByText("Előleg beérkezett")).toBeTruthy();
    expect(within(payment).queryByText("Kifizetve")).toBeNull();
  });

  /*
    AZ ELŐLEG UTÁNI HÁTRALÉK (kártya d31a66a3, S3). MI PIROSÍT: előleg után nem látszik a várt hátralék vagy a gomb; a gomb a beérkezés
    után is áll; az ablak nem a hátralék összegét mondja, vagy az előleg napja előtti napot is menti; a mentés nem a hátralék
    végpontjára megy; a rögzített hátralék adatai nem látszanak.
  */
  const advanceIn = (): WebshopOrderDetail => {
    const order = paid({
      amount: "8000.0000",
      advance: true,
      receivedOn: "2026-10-06",
    });
    return {
      ...order,
      payment: { ...order.payment!, state: "PARTIALLY_CAPTURED" },
      balanceDue: "12840.0000",
    };
  };

  it("after an advance: the expected balance, and Hátralék beérkezett records it at the balance endpoint", async () => {
    api.detail.mockResolvedValue(advanceIn());
    api.recordBalanceReceived.mockResolvedValue({
      ...advanceIn(),
      balanceDue: null,
      balanceReceipt: {
        source: "MANUAL",
        receivedOn: "2026-10-09",
        reference: "OTP hátralék 21",
        amount: "12840.0000",
        currency: "HUF",
        recordedBy: "Teszt Elek",
      },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(within(payment).getByTestId("balance-due").textContent).toMatch(
      /12\s?840/,
    );
    fireEvent.click(
      within(payment).getByRole("button", { name: "Hátralék beérkezett" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Hátralék beérkezett" });
    expect(dialog.textContent).toMatch(/12\s?840.*hátralékkal/);
    fireEvent.change(within(dialog).getByLabelText("Banki hivatkozás"), {
      target: { value: " OTP hátralék 21 " },
    });
    const save = within(dialog).getByRole("button", { name: "Mentés" });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    expect(await within(payment).findByText("OTP hátralék 21")).toBeTruthy();
    expect(api.recordBalanceReceived).toHaveBeenCalledWith(
      "token",
      "order_38",
      expect.objectContaining({ reference: "OTP hátralék 21" }),
    );
    expect(api.recordTransferReceived).not.toHaveBeenCalled();
    expect(
      within(payment).queryByRole("button", { name: "Hátralék beérkezett" }),
    ).toBeNull();
  });

  it("no balance button before an advance, after a whole-order transfer, or once the balance is in", async () => {
    for (const order of [
      issued(),
      paid(),
      {
        ...advanceIn(),
        balanceDue: null,
        balanceReceipt: {
          source: "BANK_PAIRING" as const,
          receivedOn: "2026-10-09",
          reference: "x",
          amount: "12840.0000",
          currency: "HUF",
          recordedBy: null,
        },
      },
    ]) {
      api.detail.mockResolvedValue(order);
      const view = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      const payment = await card();
      expect(
        within(payment).queryByRole("button", { name: "Hátralék beérkezett" }),
      ).toBeNull();
      view.unmount();
    }
  });

  it("a bank pairing is named as such", async () => {
    api.detail.mockResolvedValue(
      paid({ source: "BANK_PAIRING", recordedBy: null }),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    expect(within(await card()).getByText("Banki párosítás")).toBeTruthy();
  });

  it("records a transfer by hand: today by default, a reference required, then Kifizetve", async () => {
    api.detail.mockResolvedValue(issued());
    api.recordTransferReceived.mockResolvedValue(paid());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    fireEvent.click(
      within(payment).getByRole("button", { name: "Utalás beérkezett" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Utalás beérkezett" });
    expect(dialog.textContent).toMatch(/20\s?840/);
    const day = within(dialog).getByRole("textbox", {
      name: "A jóváírás napja",
    }) as HTMLInputElement;
    expect(day.value).toMatch(/^\d{4}\. \d{2}\. \d{2}\.$/);
    const save = within(dialog).getByRole("button", { name: "Mentés" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Banki hivatkozás"), {
      target: { value: "  OTP 0013 " },
    });
    fireEvent.click(save);
    expect(await within(payment).findByText("Kifizetve")).toBeTruthy();
    expect(api.recordTransferReceived).toHaveBeenCalledWith(
      "token",
      "order_38",
      {
        // The field shows the Hungarian form; the API gets the ISO day.
        receivedOn: day.value.replace(
          /^(\d{4})\. (\d{2})\. (\d{2})\.$/,
          "$1-$2-$3",
        ),
        reference: "OTP 0013",
      },
    );
  });

  /*
    A WEBSHOP OLDALA (commerce #509). MI PIROSÍT: a gomb akkor is áll, ha a
    webshop már kifizetettnek látja; nem a lezárás végpontját hívja; a hiba
    elveszik.
  */
  it("paid in the OS but awaiting in the shop offers Webshop fizetés lezárása", async () => {
    const awaiting = paid();
    api.detail.mockResolvedValue(awaiting);
    api.syncTransferToShop.mockResolvedValue({
      ...awaiting,
      payment: { ...awaiting.payment!, state: "CAPTURED" },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    expect(payment.textContent).toContain("még fizetésre vár");
    fireEvent.click(
      within(payment).getByRole("button", { name: "Webshop fizetés lezárása" }),
    );
    await vi.waitFor(() =>
      expect(
        within(payment).queryByRole("button", {
          name: "Webshop fizetés lezárása",
        }),
      ).toBeNull(),
    );
    expect(api.syncTransferToShop).toHaveBeenCalledWith("token", "order_38");
  });

  it("no shop button once the shop has the payment; a refusal stays on the card", async () => {
    const captured = paid();
    api.detail.mockResolvedValue({
      ...captured,
      payment: { ...captured.payment!, state: "CAPTURED" },
    });
    const first = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    expect(
      within(await card()).queryByRole("button", {
        name: "Webshop fizetés lezárása",
      }),
    ).toBeNull();
    first.unmount();

    api.detail.mockResolvedValue(paid());
    api.syncTransferToShop.mockRejectedValue(
      new Error("A webshop fizetése nem zárult le: Az összeg eltér"),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    fireEvent.click(
      within(payment).getByRole("button", { name: "Webshop fizetés lezárása" }),
    );
    expect((await within(payment).findByRole("alert")).textContent).toMatch(
      /Az összeg eltér/,
    );
  });

  /*
    A BEÉRKEZETT UTALÁS RÖGZÍTÉSE FIZETÉS, NEM KIÁLLÍTÁS: a SALES 2026-10-08 óta
    kiállíthat (billing.issue), de ezt a gombot nem kapja (finance.manage).
  */
  it("no Utalás beérkezett before the proforma is issued, or without the finance write right", async () => {
    for (const [order, role] of [
      [transfer, "OWNER"],
      [issued(), "SALES"],
    ] as const) {
      auth.session = session(role);
      api.detail.mockResolvedValue(order);
      const view = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      expect(
        within(await card()).queryByRole("button", {
          name: "Utalás beérkezett",
        }),
      ).toBeNull();
      view.unmount();
    }
  });

  /*
    A SZÁMLÁZZ.HU SZÁMLÁJA (bb3a6bd5). MI PIROSÍT: előre utalásnál az OS
    kiállítás-gombot ad; a bejött számla nem látszik, nem a külső bizonylatra
    visz, vagy a gyenge kötés nincs jelölve; a számla szerinti kifizetés nem
    „Kifizetve”.
  */
  const external = (
    over: Partial<NonNullable<WebshopOrderDetail["externalInvoice"]>> = {},
  ): WebshopOrderDetail => ({
    ...issued(),
    externalInvoice: {
      id: "ext_1",
      number: "E-ACR-2026-77",
      link: "ORDER_NUMBER",
      paid: true,
      paidOn: "2026-10-07",
      ...over,
    },
  });

  /*
    AZ OS ÁLLÍTJA KI, A BEÉRKEZÉS UTÁN (d31a66a3, S1; az Autokassza ki van kapcsolva). MI PIROSÍT: beérkezés nélkül vagy előleg-
    beérkezésre kiállítás-gombot ad, vagy nem mondja meg, mire vár; a beérkezett teljes utalás után nincs gomb.
  */
  it("before the transfer is in, the Számla card offers no invoice and says what it waits for", async () => {
    api.detail.mockResolvedValue(issued());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const invoiceCard = await screen.findByRole("region", { name: "Számla" });
    expect(invoiceCard.textContent).toContain(
      "az utalás beérkezése után állítható ki",
    );
    expect(within(invoiceCard).queryByRole("button")).toBeNull();
  });

  // a pro forma went out, then a gift card covered everything: the card must not go on waiting for a transfer (card 50df4bfe)
  it("a prepaid order with nothing left to pay offers the invoice, not the wait", async () => {
    api.detail.mockResolvedValue({
      ...issued(),
      totals: { ...issued().totals, total: 0 },
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const invoiceCard = await screen.findByRole("region", { name: "Számla" });
    expect(invoiceCard.textContent).not.toContain(
      "az utalás beérkezése után állítható ki",
    );
    expect(
      within(invoiceCard).getByRole("button", { name: "Számla kiállítása" }),
    ).toBeTruthy();
  });

  it("an advance transfer gets no whole-order invoice button", async () => {
    api.detail.mockResolvedValue(paid({ advance: true }));
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const invoiceCard = await screen.findByRole("region", { name: "Számla" });
    expect(invoiceCard.textContent).toContain("Előleg érkezett");
    expect(
      within(invoiceCard).queryByRole("button", { name: "Számla kiállítása" }),
    ).toBeNull();
  });

  /*
    AZ ELŐLEGSZÁMLA (d31a66a3, S2). MI PIROSÍT: az előleg-beérkezés után nincs Előlegszámla gomb; a gomb ablak nélkül állít ki, vagy
    a számla útját hívja; a kiállított előlegszámla száma nem látszik; teljes utalásnál is megjelenik.
  */
  it("an advance transfer offers the advance invoice through the window, and shows it issued", async () => {
    const before = paid({ advance: true });
    api.detail.mockResolvedValue(before);
    api.issueAdvanceInvoice.mockResolvedValue({
      order: {
        ...before,
        advanceInvoice: {
          id: "advance-proforma_38",
          status: "ISSUED",
          number: "E-ACR-2026-80",
        },
      },
      mail: null,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Előlegszámla kiállítása" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Biztos, hogy kiállítod az előlegszámlát?",
    });
    expect(confirm.textContent).toContain("valódi előlegszámla készül");
    // the window shows the advance's own summary before it can be confirmed
    await vi.waitFor(() =>
      expect(confirm.textContent).toContain(INVOICE_SUMMARY.buyerAddress),
    );
    expect(api.advanceInvoiceSummary).toHaveBeenCalledWith("token", "order_38");
    expect(api.issueAdvanceInvoice).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Kiállítom" }));
    expect(await within(card).findByText("E-ACR-2026-80")).toBeTruthy();
    expect(api.issueAdvanceInvoice).toHaveBeenCalledWith("token", "order_38", {
      ...CONFIRMED,
      send: false,
    });
    expect(api.issueInvoice).not.toHaveBeenCalled();
    expect(api.invoiceSummary).not.toHaveBeenCalled();
  });

  /*
    A VÉGSZÁMLA A HÁTRALÉKRA (d31a66a3, S4). MI PIROSÍT: a kiállított előlegszámla és a beérkezett hátralék után nincs Végszámla gomb;
    hátralék vagy kiállított előlegszámla nélkül is van; a gomb ablak nélkül állít ki, vagy a számla vagy az előlegszámla útját hívja.
  */
  const withBalance = (): WebshopOrderDetail => ({
    ...paid({ advance: true, amount: "8000.0000" }),
    advanceInvoice: {
      id: "advance-proforma_38",
      status: "ISSUED",
      number: "E-ACR-2026-80",
    },
    balanceReceipt: {
      source: "MANUAL",
      receivedOn: "2026-10-09",
      reference: "OTP hátralék 21",
      amount: "12840.0000",
      currency: "HUF",
      recordedBy: "Teszt Elek",
    },
  });

  it("the balance in and the advance invoice issued: the final invoice through its own window", async () => {
    api.detail.mockResolvedValue(withBalance());
    api.issueFinalInvoice.mockResolvedValue({
      order: {
        ...withBalance(),
        finalInvoice: { id: "final-1", status: "ISSUED", number: "V-1" },
        invoice: { id: "final-1", status: "ISSUED", number: "V-1" },
      },
      mail: null,
    });
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    fireEvent.click(
      within(card).getByRole("button", { name: "Végszámla kiállítása" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Biztos, hogy kiállítod a végszámlát?",
    });
    expect(confirm.textContent).toContain("az előlegszámlát levonva");
    await vi.waitFor(() =>
      expect(confirm.textContent).toContain(INVOICE_SUMMARY.buyerAddress),
    );
    expect(api.finalInvoiceSummary).toHaveBeenCalledWith("token", "order_38");
    fireEvent.click(within(confirm).getByRole("button", { name: "Kiállítom" }));
    expect(await within(card).findByText("V-1")).toBeTruthy();
    expect(api.issueFinalInvoice).toHaveBeenCalledWith("token", "order_38", {
      ...CONFIRMED,
      send: false,
    });
    expect(api.issueAdvanceInvoice).not.toHaveBeenCalled();
    expect(api.issueInvoice).not.toHaveBeenCalled();
  });

  it("no final invoice button before the balance or before the advance invoice is issued", async () => {
    for (const order of [
      { ...withBalance(), balanceReceipt: null },
      {
        ...withBalance(),
        advanceInvoice: {
          id: "advance-proforma_38",
          status: "DRAFT" as const,
          number: null,
        },
      },
    ]) {
      api.detail.mockResolvedValue(order);
      const view = render(
        createElement(WebshopOrderDetailPage, { id: "order_38" }),
      );
      const card = await screen.findByRole("region", { name: "Számla" });
      expect(
        within(card).queryByRole("button", { name: "Végszámla kiállítása" }),
      ).toBeNull();
      view.unmount();
    }
  });

  it("a whole transfer has no advance invoice button", async () => {
    api.detail.mockResolvedValue(paid());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const card = await screen.findByRole("region", { name: "Számla" });
    expect(
      within(card).queryByRole("button", { name: "Előlegszámla kiállítása" }),
    ).toBeNull();
  });

  it("the whole transfer in, the Számla card offers the invoice", async () => {
    api.detail.mockResolvedValue(paid());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const invoiceCard = await screen.findByRole("region", { name: "Számla" });
    expect(
      within(invoiceCard).getByRole("button", { name: "Számla kiállítása" }),
    ).toBeTruthy();
    expect(invoiceCard.textContent).not.toContain("beérkezése után");
  });

  it("the Számlázz.hu invoice shows with its link, and paid by it says Kifizetve", async () => {
    api.detail.mockResolvedValue(external());
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const invoiceCard = await screen.findByRole("region", { name: "Számla" });
    expect(within(invoiceCard).getByText("E-ACR-2026-77")).toBeTruthy();
    expect(
      within(invoiceCard)
        .getByRole("link", { name: "Megnyitás a Számlázásban" })
        .getAttribute("href"),
    ).toBe("/penzugy/szamlazas/kulso/ext_1");
    expect(invoiceCard.textContent).not.toContain("nézd meg");
    const payment = await card();
    expect(within(payment).getByText("Kifizetve")).toBeTruthy();
    expect(payment.textContent).toContain(
      "A Számlázz.hu számlája szerint kifizetve (2026-10-07)",
    );
    expect(
      within(payment).queryByRole("button", { name: /Díjbekérő|Utalás/ }),
    ).toBeNull();
  });

  it("a weak link by buyer and amount says to check it; an unpaid invoice is not Kifizetve", async () => {
    api.detail.mockResolvedValue(
      external({ link: "BUYER_AMOUNT", paid: false, paidOn: null }),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const invoiceCard = await screen.findByRole("region", { name: "Számla" });
    expect(invoiceCard.textContent).toContain(
      "Csak a vevő és az összeg egyezik",
    );
    expect(within(await card()).queryByText("Kifizetve")).toBeNull();
  });

  it("a refused send keeps the reason on the card", async () => {
    api.detail.mockResolvedValue(transfer);
    api.sendProforma.mockRejectedValue(
      new Error(
        "A rendelésen nincs e-mail cím, ezért a díjbekérő nem küldhető ki.",
      ),
    );
    render(createElement(WebshopOrderDetailPage, { id: "order_38" }));
    const payment = await card();
    fireEvent.click(
      within(payment).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    const confirm = await screen.findByRole("dialog", {
      name: "Díjbekérő kiküldése",
    });
    await within(confirm).findByText(PROFORMA_SUMMARY.buyerName);
    fireEvent.click(
      within(confirm).getByRole("button", { name: "Díjbekérő kiküldése" }),
    );
    expect((await within(payment).findByRole("alert")).textContent).toMatch(
      /nincs e-mail cím/,
    );
  });
});

/*
  A LEMONDOTT ÉS A SIKERTELEN VÉG (kártya cc4a8ccb). MI PIROSÍT: a sikertelen vég zöld pipát kap vagy „kész”-t mond; a
  webshopban lemondott rendelés léptethető, számlázható vagy feladható marad.
*/
describe("a cancelled order", () => {
  const open = {
    ...detail,
    invoiceNumber: "E-1",
    status: {
      ...detail.status,
      code: "stocking" as const,
      label: "Készletezés alatt",
    },
  };
  const cancelled = {
    ...open,
    cancelled: true as const,
    status: { ...open.status, label: "Lemondva", changedAt: null },
    steps: [
      { ...detail.steps[0]! },
      {
        key: "closed",
        label: "Lemondva",
        detail: "Végállapot",
        state: "done" as const,
        unsuccessful: true as const,
      },
    ],
  };
  const show = async (order: object) => {
    api.detail.mockResolvedValue(order);
    const view = render(
      createElement(WebshopOrderDetailPage, { id: "order_38" }),
    );
    await screen.findByRole("heading", { name: "#38" });
    return view;
  };

  it("the end step has no tick and says the end, the done step keeps both", async () => {
    await show(cancelled);
    const steps = screen.getByRole("list", { name: "Feldolgozási lépések" });
    const end = within(steps).getByRole("listitem", {
      name: "2. Lemondva: végállapot",
    });
    expect(end.textContent).toContain("✕");
    expect(end.textContent).not.toContain("✓");
    const confirm = within(steps).getByRole("listitem", {
      name: "1. Visszaigazolás: kész",
    });
    expect(confirm.textContent).toContain("✓");
  });

  it("the header says Lemondva and Végállapot, with no status button even if a step came along", async () => {
    await show(cancelled);
    expect(
      screen.getByText("Lemondva", { selector: "span.rounded-full" }),
    ).toBeTruthy();
    expect(
      screen.getByText("Végállapot", { selector: "header > div > span" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Státusz módosítása" }),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("ebben a státuszban");
  });

  // the storno of an invoice issued before the cancel is reached through the billing editor's link
  it("keeps the way to an already issued invoice", async () => {
    await show({
      ...cancelled,
      invoice: { id: "webshop-order_38", status: "ISSUED", number: "E-1" },
    });
    const card = screen.getByRole("region", { name: "Számla" });
    expect(
      within(card)
        .getByRole("link", { name: "Megnyitás a Számlázásban" })
        .getAttribute("href"),
    ).toBe("/penzugy/szamlazas/webshop-order_38");
  });

  // RED when: an invoiced order closed as unsuccessful still offers a delivery note the server refuses
  it("offers no delivery note on an invoiced order closed as unsuccessful or canceled", async () => {
    const issued = {
      invoiceNumber: "E-1",
      invoice: {
        id: "webshop-order_38",
        status: "ISSUED" as const,
        number: "E-1",
      },
    };
    const name = { name: "Szállítólevél kiállítása" };
    const view = await show({ ...open, ...issued });
    expect(screen.getByRole("button", name)).toBeTruthy();
    view.unmount();
    for (const order of [
      {
        ...open,
        status: { ...open.status, code: "closed_unsuccessfully" },
      },
      cancelled,
    ]) {
      const gone = await show({ ...order, ...issued });
      expect(screen.queryByRole("button", name)).toBeNull();
      gone.unmount();
    }
  });

  it("records the sent back transfer: amount from the shop, day in the dialog", async () => {
    api.recordTransferRefund.mockResolvedValue({
      ...cancelled,
      transferRefund: {
        amount: 5000,
        sent: { refundedOn: "2026-10-05", by: "Kiss Anna", at: "x" },
        available: true,
      },
    });
    await show({
      ...cancelled,
      transferRefund: { available: true, amount: 5000, sent: null },
    });
    fireEvent.click(screen.getByRole("button", { name: "Visszautaltuk" }));
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    const done = (await screen.findByText(/^Visszautaltuk: /)).textContent!;
    // the day as given, with no clock time it never had
    expect(done).toContain("2026. 10. 05. · Kiss Anna");
    expect(done).not.toMatch(/\d{1,2}:\d{2}/);
    expect(api.recordTransferRefund.mock.calls[0]?.[2]).toMatchObject({
      amount: 5000,
    });
    expect(screen.queryByRole("button", { name: "Visszautaltuk" })).toBeNull();
  });

  it("says so instead of the button while the shop does not know the record", async () => {
    await show({ ...cancelled, transferRefund: { available: false } });
    expect(screen.getByText(/a webshop még nem ismeri/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Visszautaltuk" })).toBeNull();
  });

  // RED when: under „Visszautaltuk” the refused switch still says the money has to be sent back by hand
  it("says nothing about switching to transfer once a transfer came in", async () => {
    const refused = {
      ...cancelled,
      transferSwitch: { allowed: false, reason: "A rendelés le van mondva." },
    };
    const view = await show(refused);
    expect(screen.getByTestId("transfer-switch-reason")).toBeTruthy();
    view.unmount();
    await show({
      ...refused,
      transferRefund: { available: true as const, amount: 5000, sent: null },
    });
    expect(screen.queryByTestId("transfer-switch-reason")).toBeNull();
  });

  // RED when: the box says the money was refunded (the shop's own booking on cancel) while nobody has sent it yet
  it("says nothing was refunded until the transfer is recorded as sent", async () => {
    const paid = {
      ...cancelled,
      payment: {
        ...cancelled.payment!,
        state: "REFUNDED" as const,
        refunded: 5000,
      },
    };
    const sent = { refundedOn: "2026-10-05", by: "Kiss Anna", at: "x" };
    for (const transferRefund of [
      { available: true as const, amount: 5000, sent: null },
      { available: false as const },
    ]) {
      const view = await show({ ...paid, transferRefund });
      expect(screen.queryByText("Visszatérítve")).toBeNull();
      view.unmount();
    }
    await show({
      ...paid,
      transferRefund: { available: true as const, amount: 5000, sent },
    });
    // the badge and the field
    expect(screen.getAllByText("Visszatérítve")).toHaveLength(2);
  });

  it("offers no parcel and does not ask for an invoice first", async () => {
    const view = await show({ ...open, parcel: null, invoiceNumber: null });
    expect(
      screen.getByRole("button", { name: "Csomag feladása" }),
    ).toBeTruthy();
    view.unmount();
    await show({ ...cancelled, parcel: null, invoiceNumber: null });
    expect(
      screen.queryByRole("button", { name: "Csomag feladása" }),
    ).toBeNull();
    expect(
      screen.getByText("A rendelés nem teljesül, csomag nem adható fel."),
    ).toBeTruthy();
  });

  it("an order paid on receipt says so, with no held and no due amount (40b2df5e)", async () => {
    for (const [method, authorized] of [
      ["Fizetés átvételkor", 9600],
      ["Utánvét", 0],
    ] as const) {
      const payment = {
        method,
        state: "ON_RECEIPT" as const,
        authorized,
        toCapture: 9600,
        captured: 0,
        refunded: 0,
        stripePaymentIntentId: null,
      };
      const view = await show({ ...open, payment });
      expect(screen.getByText("Átvételkor fizet")).toBeTruthy();
      expect(screen.getByText("Átvételkor fizetendő")).toBeTruthy();
      expect(document.body.textContent).not.toMatch(
        /Zárolva|Zárolt|Levonand|Levonásra/,
      );
      view.unmount();
      const over = await show({ ...cancelled, payment });
      expect(screen.queryByText("Átvételkor fizetendő")).toBeNull();
      over.unmount();
      // handed over and paid: the shop never books a cash on delivery, so the state stays, the amount would ask for it again
      const closed = await show({
        ...open,
        payment,
        status: { ...open.status, code: "closed", label: "Lezárt rendelés" },
      });
      expect(screen.queryByText("Átvételkor fizetendő")).toBeNull();
      closed.unmount();
    }
  });

  it("shows no amount to capture and offers no shortage; the open order has both", async () => {
    const payment = {
      method: "Stripe",
      state: "AWAITING" as const,
      authorized: 0,
      toCapture: 9600,
      captured: 0,
      refunded: 0,
      stripePaymentIntentId: null,
    };
    const view = await show({ ...open, payment });
    expect(screen.getByText("Levonandó")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Hiány felvétele" }),
    ).toBeTruthy();
    view.unmount();
    await show({ ...cancelled, payment });
    expect(screen.queryByText("Levonandó")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Hiány felvétele" }),
    ).toBeNull();
  });

  it("offers no mail resend and no receipt button, and says to send money back by hand", async () => {
    const proforma = {
      id: "p-38",
      status: "ISSUED" as const,
      number: "D-ACR-38",
      dueDate: "2026-10-14",
      emailStatus: "SENT" as const,
      grossAmount: "18900.0000",
      expired: false,
    };
    const money = { invoiceNumber: null, bankTransfer: true, proforma };
    const view = await show({ ...open, ...money });
    expect(
      screen.getByRole("button", { name: "Értesítő újraküldése" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Utalás beérkezett" }),
    ).toBeTruthy();
    view.unmount();
    await show({ ...cancelled, ...money });
    expect(
      screen.queryByRole("button", { name: "Értesítő újraküldése" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /beérkezett/ })).toBeNull();
    expect(document.body.textContent).toContain(
      "Ha már érkezett rá pénz, azt kézzel kell visszautalni.",
    );
  });

  it("offers no proforma; the open transfer order offers one", async () => {
    const transfer = { ...open, invoiceNumber: null, bankTransfer: true };
    const view = await show(transfer);
    expect(
      screen.getByRole("button", { name: "Díjbekérő kiküldése" }),
    ).toBeTruthy();
    view.unmount();
    await show({ ...cancelled, invoiceNumber: null, bankTransfer: true });
    expect(screen.queryByRole("button", { name: /Díjbekérő/ })).toBeNull();
  });

  it("offers neither a parcel nor an invoice; the open order offers both", async () => {
    const view = await show(open);
    expect(
      screen.getByRole("button", { name: "Csomag feladása" }),
    ).toBeTruthy();
    view.unmount();

    const gone = await show(cancelled);
    expect(
      screen.queryByRole("button", { name: "Csomag feladása" }),
    ).toBeNull();
    gone.unmount();

    const unbilled = await show({ ...open, invoiceNumber: null });
    expect(
      screen.getByRole("button", { name: "Számla kiállítása" }),
    ).toBeTruthy();
    unbilled.unmount();

    await show({ ...cancelled, invoiceNumber: null });
    const card = screen.getByRole("region", { name: "Számla" });
    expect(
      within(card).queryByRole("button", { name: "Számla kiállítása" }),
    ).toBeNull();
    expect(card.textContent).toContain(
      "Erre a rendelésre nem állítunk ki számlát.",
    );
  });
});

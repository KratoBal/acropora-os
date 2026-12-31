import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  IncomingDocumentReview,
  Session,
  UserRole,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import {
  BillingIncomingReviewPage,
  incomingReviewHref,
} from "./billing-incoming-review-page";

/**
 * A POSTAFIÓKOS SZÁMLA ELLENŐRZŐ LAPJA (kártya e4c3b0fb). Kitalált szállító
 * és számok.
 *
 * MI PIROSÍT: ha a mező forrása nem látszana; ha a figyelmeztetés elveszne;
 * ha a jóváhagyás nem a SZERKESZTETT értékeket küldené, vagy az üres mezőt
 * üres szövegként küldené `null` helyett; ha a szerver magyar hibaüzenete
 * elnyelődne; ha jóváhagyási jog nélkül is lenne gomb; ha a jóváhagyott lap
 * még szerkeszthető lenne.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  incomingReview: vi.fn(),
  saveIncomingReview: vi.fn(),
  approveIncomingReview: vi.fn(),
  closeIncomingReviewAsCopy: vi.fn(),
  incomingPdf: vi.fn(),
}));
vi.mock("@/lib/api/billing-documents", () => ({ billingDocumentsApi: api }));

const role = vi.hoisted(() => ({ value: "OWNER" as UserRole }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "U",
        role: role.value,
        customerId: null,
        supplierId: null,
      },
    } satisfies Session,
  }),
}));

const review = (
  over: Partial<IncomingDocumentReview> = {},
): IncomingDocumentReview => ({
  item: {
    id: "mailbox:mail-1",
    origin: "MAILBOX",
    review: "TO_REVIEW",
    documentNumber: "KIT-2026-0042",
    kindCode: "SZ",
    kindLabel: "Számla",
    invoiceFormat: null,
    cancelled: false,
    supplierName: "Kitalált Előfizetés Inc.",
    supplierTaxNumber: null,
    issueDate: "2026-10-03",
    fulfillmentDate: null,
    dueDate: null,
    paymentMethod: null,
    currency: "EUR",
    exchangeRate: null,
    netAmount: null,
    vatAmount: null,
    grossAmount: "81.30",
    paymentState: "PAID",
    paidAmount: "81.30",
    lastPaymentDate: "2026-10-05",
    paymentSource: "BANK_PAIRING",
    paymentConflict: false,
    bankMatch: {
      state: "PAIRED",
      reason: null,
      debits: [{ bookingDate: "2026-10-05", amount: "81.30", currency: "EUR" }],
    },
    notBookable: false,
    paperOriginal: false,
    paperOriginalMarkedHere: false,
    hasPdf: false,
  },
  state: "TO_REVIEW",
  values: {
    supplierName: "Kitalált Előfizetés Inc.",
    supplierTaxNumber: null,
    supplierEuTaxNumber: null,
    documentNumber: "KIT-2026-0042",
    issueDate: "2026-10-03",
    fulfillmentDate: null,
    dueDate: "2026-10-17",
    currency: "EUR",
    netAmount: "81.30",
    vatAmount: null,
    grossAmount: "81.30",
  },
  sources: {
    supplierName: "PAIRING",
    documentNumber: "TEXT",
    issueDate: "TEXT",
    dueDate: "TEXT",
    currency: "TEXT",
    netAmount: "TEXT",
    grossAmount: "TEXT",
  },
  warnings: ["A bruttó (81.30 EUR) eltér a banki terheléstől (82.00 EUR)."],
  hasText: true,
  readAt: null,
  ...over,
});

beforeEach(() => {
  role.value = "OWNER";
  api.incomingReview.mockReset().mockResolvedValue(review());
  api.saveIncomingReview.mockReset();
  api.approveIncomingReview.mockReset();
  api.incomingPdf.mockReset();
});

describe("the review page", () => {
  it("the href encodes the mailbox id", () => {
    expect(incomingReviewHref("mailbox:mail-1")).toBe(
      "/penzugy/szamlazas/bejovo/ellenorzes/mailbox%3Amail-1",
    );
  });

  it("shows each field with its source, and the warnings", async () => {
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    expect(await screen.findByLabelText("Nettó")).toHaveValue("81.30");
    expect(screen.getByText("Ellenőrizendő")).toBeInTheDocument();
    expect(screen.getAllByText("PDF szövegéből").length).toBeGreaterThan(0);
    expect(screen.getByText("Banki párosításból")).toBeInTheDocument();
    expect(screen.getAllByText("nincs adat").length).toBeGreaterThan(0);
    expect(screen.getByText(/eltér a banki terheléstől/)).toBeInTheDocument();
    expect(api.incomingReview).toHaveBeenCalledWith(
      "token-1",
      "mailbox:mail-1",
      expect.anything(),
    );
  });

  it("approves the EDITED values, an emptied field as null", async () => {
    api.approveIncomingReview.mockResolvedValue(review({ state: "VERIFIED" }));
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.change(await screen.findByLabelText("ÁFA"), {
      target: { value: "0" },
    });
    fireEvent.change(screen.getByLabelText("Fizetési határidő"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Jóváhagyás" }));
    await waitFor(() => expect(api.approveIncomingReview).toHaveBeenCalled());
    const [, id, values] = api.approveIncomingReview.mock.calls[0]!;
    expect(id).toBe("mailbox:mail-1");
    expect(values).toMatchObject({
      vatAmount: "0",
      dueDate: null,
      netAmount: "81.30",
      supplierTaxNumber: null,
    });
    expect(await screen.findByText(/Jóváhagyva/)).toBeInTheDocument();
    // a jóváhagyott lap nem szerkeszthető, és nincs több gomb
    expect(screen.getByLabelText("ÁFA")).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("button", { name: "Jóváhagyás" }),
    ).not.toBeInTheDocument();
  });

  it("shows the server's reason when approval is refused", async () => {
    api.approveIncomingReview.mockRejectedValue(
      new Error("Hiányzó mező: ÁFA."),
    );
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    expect(await screen.findByText("Hiányzó mező: ÁFA.")).toBeInTheDocument();
  });

  /*
    MÁR BENT LEHET (kártya e0424f64). MI PIROSÍT: ha a kérdés hibaüzenetként jelenne meg, válasz nélkül; ha a megerősítés nem a jelzést
    küldené, vagy a sima jóváhagyás is küldené; ha egy átírt mező után a régi kérdésre adott válasz menne el.
  */
  it("asks when the invoice may be in already, and the answer sends the confirmation", async () => {
    api.approveIncomingReview
      .mockRejectedValueOnce(
        new ApiError("Már van bent egy ilyen.", 409, "possible_duplicate"),
      )
      .mockResolvedValue(review({ state: "VERIFIED" }));
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Bent van már ez a számla\?.*Már van bent egy ilyen\./,
    );
    expect(api.approveIncomingReview.mock.calls[0]![2]).not.toHaveProperty(
      "confirmedNotDuplicate",
    );
    expect(screen.queryByRole("button", { name: "Jóváhagyás" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Két külön számla, jóváhagyom" }),
    );
    expect(await screen.findByText(/Jóváhagyva/)).toBeInTheDocument();
    expect(api.approveIncomingReview.mock.calls[1]![2]).toMatchObject({
      documentNumber: "KIT-2026-0042",
      confirmedNotDuplicate: true,
    });
  });

  it("an edited field takes the question back: the next approval asks again", async () => {
    api.approveIncomingReview.mockRejectedValue(
      new ApiError("Már van bent egy ilyen.", 409, "possible_duplicate"),
    );
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    await screen.findByText("Bent van már ez a számla?");
    fireEvent.change(screen.getByLabelText("Bruttó"), {
      target: { value: "82" },
    });
    expect(screen.queryByText("Bent van már ez a számla?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Jóváhagyás" }));
    await waitFor(() =>
      expect(api.approveIncomingReview).toHaveBeenCalledTimes(2),
    );
    expect(api.approveIncomingReview.mock.calls[1]![2]).not.toHaveProperty(
      "confirmedNotDuplicate",
    );
  });

  /*
    UGYANAZ, LEZÁROM (kártya 92b141d0). MI PIROSÍT: ha a lezárás jóváhagyást is küldene; ha a lap utána még szerkeszthető maradna, vagy nem
    vinne a bent lévő számlához; ha a szerver mondata elveszne; ha a beszerzésből jött sor is lezárható volna.
  */
  it("the same invoice: closes the row, and leads to the one that is in", async () => {
    api.approveIncomingReview
      .mockReset()
      .mockRejectedValue(
        new ApiError("Már van bent egy ilyen.", 409, "possible_duplicate"),
      );
    api.closeIncomingReviewAsCopy
      .mockReset()
      .mockRejectedValueOnce(new ApiError("Közben más döntött.", 409))
      .mockResolvedValue({
        invoiceId: "ibd-7",
        documentNumber: "KIT-2026-0042",
        supplierName: "Kitalált Előfizetés Inc.",
      });
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    const close = { name: "Ugyanaz a számla, lezárom" };
    expect((await screen.findByRole("alert")).textContent).toContain(
      "A hozzá párosított banki terhelés a bent lévő számlához kerül; ha nem köthető hozzá, a Hiányzó számlák között lesz.",
    );
    fireEvent.click(await screen.findByRole("button", close));
    expect(await screen.findByText("Közben más döntött.")).toBeInTheDocument();
    expect(screen.queryByText("Bent van már ez a számla?")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Jóváhagyás" }));
    fireEvent.click(await screen.findByRole("button", close));
    expect(await screen.findByText("Lezárva másolatként")).toBeInTheDocument();
    expect(api.closeIncomingReviewAsCopy.mock.calls).toEqual([
      ["token-1", "mailbox:mail-1"],
      ["token-1", "mailbox:mail-1"],
    ]);
    expect(api.approveIncomingReview).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("link", { name: "A bent lévő számla megnyitása" }),
    ).toHaveAttribute("href", "/penzugy/szamlazas/bejovo/ibd-7");
    expect(screen.queryByLabelText("Bruttó")).toBeNull();
    expect(screen.queryByRole("button", { name: "Jóváhagyás" })).toBeNull();
  });

  // MI PIROSÍT: ha a biztos másolatnál is két válasz állna: a jóváhagyást a szerver megerősítve sem engedi, a gomb zsákutca volna
  it("the same supplier too: closing is the only answer", async () => {
    api.approveIncomingReview
      .mockReset()
      .mockRejectedValue(
        new ApiError("Lezárhatod másolatként.", 409, "same_invoice"),
      );
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /^Ez a számla már bent van\s*Lezárhatod másolatként\.\s*Lezáráskor a bent lévő számla marad/,
    );
    expect(
      screen.getByRole("button", { name: "Ugyanaz a számla, lezárom" }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Két külön számla, jóváhagyom" }),
    ).toBeNull();
  });

  it("a row from purchasing has no closing answer", async () => {
    const purchase = review();
    api.incomingReview.mockResolvedValue({
      ...purchase,
      item: { ...purchase.item, origin: "PURCHASE" },
    });
    api.approveIncomingReview
      .mockReset()
      .mockRejectedValue(
        new ApiError("Már van bent egy ilyen.", 409, "possible_duplicate"),
      );
    render(<BillingIncomingReviewPage itemId="purchase:pi-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Ha ugyanaz, ne hagyd jóvá még egyszer\. A beszerzésből jött sor itt nem zárható le\./,
    );
    expect(
      screen.queryByRole("button", { name: "Ugyanaz a számla, lezárom" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Két külön számla, jóváhagyom" }),
    ).toBeInTheDocument();
  });

  it("another 409 stays an error, without an answer to give", async () => {
    api.approveIncomingReview.mockRejectedValue(
      new ApiError("Már jóvá van hagyva.", 409),
    );
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Jóváhagyás" }));
    expect(await screen.findByText("Már jóvá van hagyva.")).toBeInTheDocument();
    expect(screen.queryByText("Bent van már ez a számla?")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Jóváhagyás" }),
    ).toBeInTheDocument();
  });

  it("saves without approving", async () => {
    api.saveIncomingReview.mockResolvedValue(review());
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Mentés jóváhagyás nélkül" }),
    );
    await waitFor(() => expect(api.saveIncomingReview).toHaveBeenCalled());
    expect(api.approveIncomingReview).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/továbbra is ellenőrizendő/),
    ).toBeInTheDocument();
  });

  it("without the finance write right the page is read only", async () => {
    role.value = "VIEWER";
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    expect(await screen.findByLabelText("Nettó")).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("button", { name: "Jóváhagyás" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/finance\.manage/)).toBeInTheDocument();
  });

  /**
   * A SALES KIÁLLÍTHAT KIMENŐ SZÁMLÁT (billing.create, 2026-10-08), de a
   * bejövő számla rögzítése nem része annak a döntésnek: ez a lap neki is
   * csak olvasható.
   */
  it("sales may issue outgoing invoices, but this page stays read only for them", async () => {
    role.value = "SALES";
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    expect(await screen.findByLabelText("Nettó")).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("button", { name: "Jóváhagyás" }),
    ).not.toBeInTheDocument();
  });

  it("a missing PDF is said, not swallowed", async () => {
    api.incomingPdf.mockRejectedValue(
      new Error("A számla megvan, de PDF nem érkezett hozzá."),
    );
    render(<BillingIncomingReviewPage itemId="mailbox:mail-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "PDF megnyitása" }),
    );
    expect(
      await screen.findByText("A számla megvan, de PDF nem érkezett hozzá."),
    ).toBeInTheDocument();
  });
});

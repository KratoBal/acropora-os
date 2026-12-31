import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  IncomingDocumentDetail,
  Session,
  UserRole,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { BillingIncomingDocumentPage } from "./billing-incoming-document-page";

/**
 * A BEJÖVŐ SZÁMLA ADATLAPJA (B szelet, a #1367 adatlap-végpontján), csak
 * olvasásra.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/penzugy/szamlazas/bejovo/in-1",
  useSearchParams: () => new URLSearchParams(),
}));

const api = vi.hoisted(() => ({
  incomingDetail: vi.fn(),
  incomingPdf: vi.fn(),
  attachIncomingPdf: vi.fn(),
  setIncomingNotBookable: vi.fn(),
  setIncomingPaperOriginal: vi.fn(),
  incomingCopyPdf: vi.fn(),
  reopenIncomingCopy: vi.fn(),
  correctIncomingNumber: vi.fn(),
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

const detail = (
  overrides: Partial<IncomingDocumentDetail> = {},
): IncomingDocumentDetail => ({
  id: "in-1",
  origin: "SZAMLAZZ",
  review: null,
  documentNumber: "E-KBOSS-2026-1234",
  kindCode: "SZ",
  kindLabel: "Számla",
  invoiceFormat: "ELECTRONIC",
  cancelled: false,
  supplierName: "KBOSS.hu Kft.",
  supplierTaxNumber: "13421739-2-41",
  issueDate: "2026-09-28",
  fulfillmentDate: "2026-09-28",
  dueDate: "2026-10-06",
  paymentMethod: "Átutalás",
  currency: "HUF",
  exchangeRate: null,
  netAmount: "10000",
  vatAmount: "2700",
  grossAmount: "12700",
  paymentState: "PAID",
  paidAmount: "12700",
  lastPaymentDate: "2026-09-30",
  paymentSource: "SZAMLAZZ",
  paymentConflict: false,
  bankMatch: {
    state: "PAIRED",
    reason: null,
    debits: [{ bookingDate: "2026-09-30", amount: "12700", currency: "HUF" }],
  },
  notBookable: false,
  paperOriginal: false,
  paperOriginalMarkedHere: false,
  hasPdf: true,
  exchangeBank: null,
  supplier: {
    name: "KBOSS.hu Kft.",
    address: "1031 Budapest Záhony utca 7.",
    taxNumber: "13421739-2-41",
    euTaxNumber: null,
    bankAccount: "11111111-22222222",
  },
  buyer: { name: "Acropora Kft.", taxNumber: "23916229-2-42" },
  lines: [
    {
      name: "Számlázz.hu előfizetés",
      quantity: "1",
      unit: "db",
      unitNet: "10000",
      vatRate: "27",
      netAmount: "10000",
      vatAmount: "2700",
      grossAmount: "12700",
    },
  ],
  vatSummary: [
    {
      vatRate: "27",
      netAmount: "10000",
      vatAmount: "2700",
      grossAmount: "12700",
    },
  ],
  paymentsKnown: true,
  payments: [
    { date: "2026-09-30", title: "átutalás", amount: "12700", note: null },
  ],
  note: null,
  orderNumber: null,
  referencedInvoiceNumber: null,
  referencedProformaNumber: null,
  versionCount: 2,
  receivedAt: "2026-10-01T08:00:00.000Z",
  relatedDocuments: [],
  ...overrides,
});

beforeEach(() => {
  api.incomingDetail.mockReset().mockResolvedValue(detail());
  api.incomingPdf.mockReset().mockResolvedValue(new Blob(["%PDF-1.4"]));
  api.setIncomingNotBookable.mockReset();
  api.setIncomingPaperOriginal.mockReset();
  api.correctIncomingNumber.mockReset();
  api.reopenIncomingCopy.mockReset();
  role.value = "OWNER";
});

// MI PIROSÍT: ha a PDF-gomb ott is megjelenne, ahol nem jött PDF; ha a
// hiányzó kifizetés-adat „Nincs fizetve” lenne; ha a „nem párosítandó” oka
// nem látszana; ha a vissza-link a kimenő listára vinne.
describe("BillingIncomingDocumentPage", () => {
  it("shows the supplier, the payments, the paired debit and opens the real PDF", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    URL.createObjectURL = vi.fn(() => "blob:pdf");
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(
      await screen.findByRole("heading", { name: "E-KBOSS-2026-1234" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Bankszámla: 11111111-22222222"),
    ).toBeInTheDocument();
    expect(screen.getByText("Terhelés 2026. 09. 30.")).toBeInTheDocument();
    expect(screen.getByText("a legutóbbi a 2 közül")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Bejövő számlák" }),
    ).toHaveAttribute("href", "/penzugy/szamlazas?nezet=bejovo");
    fireEvent.click(screen.getByRole("button", { name: "PDF megnyitása" }));
    await waitFor(() =>
      expect(open).toHaveBeenCalledWith("blob:pdf", "_blank"),
    );
    expect(api.incomingPdf).toHaveBeenCalledWith("token-1", "in-1");
    open.mockRestore();
  });

  // MI PIROSÍT (e4c3b0fb): ha a jóváhagyott postafiókos számla a Számlázz.hu
  // továbbításának vagy papírszámlának látszana
  it("an approved mailbox invoice says it came from the mailbox, not from Számlázz.hu", async () => {
    api.incomingDetail.mockResolvedValue(
      detail({
        origin: "MAILBOX",
        review: "VERIFIED",
        invoiceFormat: "PAPER",
        paymentsKnown: false,
        payments: [],
        paymentSource: "BANK_PAIRING",
      }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(
      await screen.findByRole("heading", { name: "Postafiók" }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Papír alapú/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/Postafiókból/).length).toBeGreaterThan(0);
    expect(
      screen.queryByText(/Ahogy a Számlázz\.hu továbbította/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/a fizetés a banki párosításból ismert/),
    ).toBeInTheDocument();
  });

  it("without a PDF there is no button; without payment data it says so; not to pair says why", async () => {
    api.incomingDetail.mockResolvedValue(
      detail({
        hasPdf: false,
        paymentsKnown: false,
        payments: [],
        paymentState: "UNKNOWN",
        paidAmount: "0",
        bankMatch: { state: "NOT_TO_PAIR", reason: "NOT_COMPANY", debits: [] },
      }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(
      await screen.findByText("Ehhez a számlához nem érkezett"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "PDF megnyitása" })).toBeNull();
    expect(
      screen.getByText(/nem küldött kifizetési adatot/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nincs fizetve")).toBeNull();
    expect(screen.getByText("A számla nem a cégre szól.")).toBeInTheDocument();
  });

  it("without a PDF, finance can attach one; the page then offers it (acrobot 34672)", async () => {
    api.incomingDetail.mockResolvedValue(detail({ hasPdf: false }));
    api.attachIncomingPdf
      .mockReset()
      .mockResolvedValue(detail({ hasPdf: true }));
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    const input = await screen.findByLabelText("PDF csatolása");
    const file = new File(["%PDF-1.4"], "kompress.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() =>
      expect(api.attachIncomingPdf).toHaveBeenCalledWith(
        "token-1",
        "in-1",
        file,
        false,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "PDF megnyitása" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("PDF csatolása")).toBeNull();
  });

  /*
    A MÁS SZÁMÚ PDF MEGERŐSÍTÉST KÉR (kártya c6e8632f, FCSM 224565SZC26: az októberi számla PDF-je a novemberi sorra). MI PIROSIT: ha az
    eltérés hibaként jelenik meg megerősítés nélkül (a jó, de különös PDF-et nem lehet csatolni); ha a megerősítés nélkül második kérés
    megy; ha a megerősítés nem a `confirmNumberCheck` jelzéssel megy újra; ha a „Mégsem" hibát mutat vagy csatol.
  */
  const MISMATCH = () =>
    new ApiError(
      "A PDF-ben a(z) 203609SZC26 számla száma áll, nem a sor száma (224565SZC26). Biztosan ehhez a számlához csatolod?",
      409,
      "PDF_NUMBER_MISMATCH",
    );

  it("a PDF carrying another number asks first; confirming sends it again with the confirmation", async () => {
    api.incomingDetail.mockResolvedValue(detail({ hasPdf: false }));
    api.attachIncomingPdf
      .mockReset()
      .mockRejectedValueOnce(MISMATCH())
      .mockResolvedValue(detail({ hasPdf: true }));
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    const file = new File(["%PDF-1.4"], "szamla_203609SZC26.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(await screen.findByLabelText("PDF csatolása"), {
      target: { files: [file] },
    });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/203609SZC26 számla száma áll/);
    expect(dialog).toHaveTextContent(/224565SZC26/);
    // a kérdés alatt még nincs csatolás: egy kísérlet ment ki, hiba nem látszik
    expect(api.attachIncomingPdf).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    const attach = within(dialog).getByRole("button", {
      name: "Mégis csatolom",
    });
    // nem romboló megerősítés: akcentus színű gomb, nem piros (acrobot 63809)
    expect(attach.className).not.toMatch(/rose/);
    fireEvent.click(attach);
    await waitFor(() =>
      expect(api.attachIncomingPdf).toHaveBeenLastCalledWith(
        "token-1",
        "in-1",
        file,
        true,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "PDF megnyitása" }),
    ).toBeInTheDocument();
  });

  // acrobot, a #3078 review után (2026-11-30): a nem kiolvasható számú PDF is rákérdez, más szöveggel; a megerősítés ugyanúgy a jelzéssel megy
  it("a PDF whose number could not be read asks too, with its own title; confirming sends it again with the confirmation", async () => {
    api.incomingDetail.mockResolvedValue(detail({ hasPdf: false }));
    api.attachIncomingPdf
      .mockReset()
      .mockRejectedValueOnce(
        new ApiError(
          "A PDF számlaszámát nem tudtuk kiolvasni, biztosan ehhez a számlához csatolod? (A sor száma: 224565SZC26.)",
          409,
          "PDF_NUMBER_UNVERIFIED",
        ),
      )
      .mockResolvedValue(detail({ hasPdf: true }));
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    const file = new File(["%PDF-1.4"], "szkennelt.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(await screen.findByLabelText("PDF csatolása"), {
      target: { files: [file] },
    });
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("A PDF száma nem ellenőrizhető");
    expect(dialog).toHaveTextContent(/nem tudtuk kiolvasni/);
    expect(screen.queryByRole("alert")).toBeNull();
    const attach = within(dialog).getByRole("button", {
      name: "Mégis csatolom",
    });
    // nem romboló megerősítés: akcentus színű gomb, nem piros (acrobot 63809)
    expect(attach.className).not.toMatch(/rose/);
    fireEvent.click(attach);
    await waitFor(() =>
      expect(api.attachIncomingPdf).toHaveBeenLastCalledWith(
        "token-1",
        "in-1",
        file,
        true,
      ),
    );
  });

  it("cancelling the question attaches nothing and shows no error", async () => {
    api.incomingDetail.mockResolvedValue(detail({ hasPdf: false }));
    api.attachIncomingPdf.mockReset().mockRejectedValue(MISMATCH());
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    const file = new File(["%PDF-1.4"], "szamla_203609SZC26.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(await screen.findByLabelText("PDF csatolása"), {
      target: { files: [file] },
    });
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Mégsem" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.attachIncomingPdf).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/203609SZC26 számla száma áll/)).toBeNull();
    expect(screen.getByLabelText("PDF csatolása")).toBeInTheDocument();
  });

  // „Nem könyvelendő” (Balázs, 2026-10-26)
  // MI PIROSÍT: ha a másolat látszatra eltűnne (nem volna honnan visszavonni); ha a visszavonás más dokumentumra szólna, vagy a hiba elveszne; ha
  // pénzügyi írási jog nélkül is lenne gomb; ha másolat nélkül is állna a szakasz.
  it("a copy closed at the review stands on the page, and can be taken back", async () => {
    const closedCopies = [
      {
        id: "doc-copy",
        fileName: "szamla-masodszor.pdf",
        sender: "szamla@example.invalid",
        receivedAt: "2026-09-19T08:00:00.000Z",
        closedAt: "2026-09-30T08:00:00.000Z",
        closedBy: "Kitalált Könyvelő",
      },
    ];
    api.incomingDetail.mockResolvedValue(detail({ closedCopies }));
    api.reopenIncomingCopy
      .mockRejectedValueOnce(new Error("Ez a másolat már nincs lezárva."))
      .mockResolvedValue(detail());
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    const list = await screen.findByRole("list", { name: "Lezárt másolatok" });
    expect(list).toHaveTextContent(
      /szamla-masodszor\.pdf.*szamla@example\.invalid · érkezett 2026\. ?09\. ?19\.? · lezárva 2026\. ?09\. ?30\.?, Kitalált Könyvelő/,
    );
    api.incomingCopyPdf
      .mockRejectedValueOnce(new Error("A PDF nem olvasható."))
      .mockResolvedValue(new Blob(["%PDF-"]));
    const open = { name: "Másolat megnyitása" };
    fireEvent.click(within(list).getByRole("button", open));
    expect(await screen.findByText("A PDF nem olvasható.")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", open));
    await waitFor(() =>
      expect(screen.queryByText("A PDF nem olvasható.")).toBeNull(),
    );
    expect(api.incomingCopyPdf).toHaveBeenLastCalledWith(
      "token-1",
      "in-1",
      "doc-copy",
    );
    const button = { name: "Lezárás visszavonása" };
    fireEvent.click(within(list).getByRole("button", button));
    expect(
      await screen.findByText("Ez a másolat már nincs lezárva."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", button));
    await waitFor(() =>
      expect(screen.queryByText("Lezárt másolatok")).toBeNull(),
    );
    expect(api.reopenIncomingCopy).toHaveBeenLastCalledWith(
      "token-1",
      "in-1",
      "doc-copy",
    );
  });

  it("without the finance right the closed copy is only read", async () => {
    role.value = "VIEWER";
    api.incomingDetail.mockResolvedValue(
      detail({
        closedCopies: [
          {
            id: "doc-copy",
            fileName: "szamla-masodszor.pdf",
            sender: null,
            receivedAt: null,
            closedAt: null,
            closedBy: null,
          },
        ],
      }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(await screen.findByText("szamla-masodszor.pdf")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Másolat megnyitása" }),
    ).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Lezárás visszavonása" }),
    ).toBeNull();
  });

  it("Nem könyvelendő asks first (naming the paired debits), sends nothing until confirmed, then shows the pill instead of the payment", async () => {
    api.setIncomingNotBookable.mockResolvedValue(
      detail({
        notBookable: true,
        bankMatch: { state: "NOT_TO_PAIR", reason: "NOT_BOOKABLE", debits: [] },
      }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Nem könyvelendő" }),
    );
    const group = screen.getByRole("group", {
      name: "Nem könyvelendő megerősítése",
    });
    expect(group).toHaveTextContent(/1 banki terhelés újra hiányzóként/);
    expect(api.setIncomingNotBookable).not.toHaveBeenCalled();
    fireEvent.click(within(group).getByRole("button", { name: "Megerősítem" }));
    await waitFor(() =>
      expect(api.setIncomingNotBookable).toHaveBeenCalledWith(
        "token-1",
        "in-1",
        true,
      ),
    );
    expect(await screen.findByTestId("not-bookable-pill")).toHaveTextContent(
      "Nem könyvelendő",
    );
    expect(
      screen.getByRole("button", { name: "Mégis könyvelendő" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Fizetve")).toBeNull();
    expect(
      screen.queryByRole("group", { name: "Nem könyvelendő megerősítése" }),
    ).toBeNull();
  });

  it("Mégsem sends nothing, and an error from the server is shown", async () => {
    api.setIncomingNotBookable.mockRejectedValue(
      new Error("Nincs jogosultság."),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Nem könyvelendő" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    expect(api.setIncomingNotBookable).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("group", { name: "Nem könyvelendő megerősítése" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Nem könyvelendő" }));
    fireEvent.click(screen.getByRole("button", { name: "Megerősítem" }));
    expect(await screen.findByText("Nincs jogosultság.")).toBeInTheDocument();
    expect(screen.queryByTestId("not-bookable-pill")).toBeNull();
  });

  it("a marked invoice can be taken back with one click", async () => {
    api.incomingDetail.mockResolvedValue(
      detail({
        notBookable: true,
        bankMatch: { state: "NOT_TO_PAIR", reason: "NOT_BOOKABLE", debits: [] },
      }),
    );
    api.setIncomingNotBookable.mockResolvedValue(detail());
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(
      await screen.findByText(/Nem könyvelendő: kézzel jelölt/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mégis könyvelendő" }));
    await waitFor(() =>
      expect(api.setIncomingNotBookable).toHaveBeenCalledWith(
        "token-1",
        "in-1",
        false,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "Nem könyvelendő" }),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("not-bookable-pill")).toBeNull();
  });

  // „Papíron megvan” a soron (Balázs, 2026-11-02)
  it("Papíron megvan marks the row with one click and shows the pill; Mégsem papíron takes it back", async () => {
    api.setIncomingPaperOriginal
      .mockResolvedValueOnce(
        detail({ paperOriginal: true, paperOriginalMarkedHere: true }),
      )
      .mockResolvedValueOnce(detail());
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(screen.queryByTestId("paper-original-pill")).toBeNull();
    fireEvent.click(
      await screen.findByRole("button", { name: "Papíron megvan" }),
    );
    await waitFor(() =>
      expect(api.setIncomingPaperOriginal).toHaveBeenCalledWith(
        "token-1",
        "in-1",
        true,
      ),
    );
    expect(await screen.findByTestId("paper-original-pill")).toHaveTextContent(
      "Papíron megvan",
    );
    fireEvent.click(screen.getByRole("button", { name: "Mégsem papíron" }));
    await waitFor(() =>
      expect(api.setIncomingPaperOriginal).toHaveBeenLastCalledWith(
        "token-1",
        "in-1",
        false,
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("paper-original-pill")).toBeNull(),
    );
  });

  it("a mark that stands on the paired debit shows the pill but offers no button here", async () => {
    api.incomingDetail.mockResolvedValue(
      detail({ paperOriginal: true, paperOriginalMarkedHere: false }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    expect(
      await screen.findByTestId("paper-original-pill"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Papíron megvan" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mégsem papíron" })).toBeNull();
  });

  // acrobot 49617 (niceshops: a R…1578 számla a R…0667 számával jóváhagyva). MI PIROSÍT: ha a gomb a Számlázz.hu-s
  // vagy a még nem jóváhagyott postafiókos soron is megjelenne; ha a form nem a sor saját értékével indulna; ha a
  // mentés nem a megadott számot és keltet küldené; ha a szerver 409-e nem látszana, vagy a form bezárulna rá.
  it("an approved mailbox row offers Számlaszám javítása, prefilled, and sends the corrected number and date", async () => {
    api.incomingDetail.mockResolvedValue(
      detail({
        origin: "MAILBOX",
        documentNumber: "R49010000026240667",
        issueDate: "2026-11-11",
      }),
    );
    api.correctIncomingNumber.mockResolvedValue(
      detail({
        origin: "MAILBOX",
        documentNumber: "R49010000026241578",
        issueDate: "2026-11-06",
      }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Számlaszám javítása" }),
    );
    const group = screen.getByRole("group", { name: "Számlaszám javítása" });
    const number = within(group).getByLabelText("Számlaszám");
    const date = within(group).getByLabelText("Kelte");
    expect(number).toHaveValue("R49010000026240667");
    // the date field shows the Hungarian form of the ISO value
    expect(date).toHaveValue("2026. 11. 11.");
    fireEvent.change(number, { target: { value: " R49010000026241578 " } });
    fireEvent.change(date, { target: { value: "2026-11-06" } });
    expect(api.correctIncomingNumber).not.toHaveBeenCalled();
    fireEvent.click(
      within(group).getByRole("button", { name: "Javítás mentése" }),
    );
    await waitFor(() =>
      expect(api.correctIncomingNumber).toHaveBeenCalledWith(
        "token-1",
        "in-1",
        { documentNumber: "R49010000026241578", issueDate: "2026-11-06" },
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("group", { name: "Számlaszám javítása" }),
      ).toBeNull(),
    );
    expect(screen.getAllByText("R49010000026241578").length).toBeGreaterThan(0);
  });

  it("a taken number shows the server's message and keeps the form open", async () => {
    api.incomingDetail.mockResolvedValue(detail({ origin: "MAILBOX" }));
    api.correctIncomingNumber.mockRejectedValue(
      new Error("Ez a számlaszám ennél a szállítónál már egy másik soré."),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Számlaszám javítása" }),
    );
    const group = screen.getByRole("group", { name: "Számlaszám javítása" });
    fireEvent.click(
      within(group).getByRole("button", { name: "Javítás mentése" }),
    );
    expect(
      await within(group).findByText(/már egy másik soré/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("group", { name: "Számlaszám javítása" }),
    ).toBeInTheDocument();
  });

  it("no number correction on a Számlázz.hu row or on a not yet approved mailbox row", async () => {
    const { unmount } = render(
      <BillingIncomingDocumentPage documentId="in-1" />,
    );
    await screen.findByText("E-KBOSS-2026-1234");
    expect(
      screen.queryByRole("button", { name: "Számlaszám javítása" }),
    ).toBeNull();
    unmount();
    api.incomingDetail.mockResolvedValue(detail({ origin: "MAILBOX" }));
    render(<BillingIncomingDocumentPage documentId="mailbox:doc-1" />);
    await screen.findByText("E-KBOSS-2026-1234");
    expect(
      screen.queryByRole("button", { name: "Számlaszám javítása" }),
    ).toBeNull();
  });

  it("a mailbox-only row has no table row to mark: no button", async () => {
    render(<BillingIncomingDocumentPage documentId="mailbox:doc-1" />);
    await screen.findByText("E-KBOSS-2026-1234");
    expect(
      screen.queryByRole("button", { name: "Nem könyvelendő" }),
    ).toBeNull();
  });

  it("a mailbox-only row has no feed row to attach to: no attach input", async () => {
    api.incomingDetail.mockResolvedValue(detail({ hasPdf: false }));
    render(<BillingIncomingDocumentPage documentId="mailbox:doc-1" />);
    expect(
      await screen.findByText("Ehhez a számlához nem érkezett"),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("PDF csatolása")).toBeNull();
  });

  /**
   * acrobot 35579: a díjbekérő és a számla egy várható beérkezésen áll (Várható
   * beérkezések, rendelésszám). MI PIROSÍT: ha a kapcsolódó díjbekérő nem látszik
   * az adatlapon; ha a fajtája, a rendelésszáma vagy az állapota nem magyarul
   * látszik; ha kapcsolat nélkül is megjelenne egy üres szakasz.
   */
  it("lists the documents on the same expected arrival: the pro forma next to the invoice", async () => {
    api.incomingDetail.mockResolvedValue(
      detail({
        relatedDocuments: [
          {
            id: "doc-proforma",
            kind: "PROFORMA",
            fileName: "Commande CM9876.pdf",
            invoiceNumber: null,
            orderReference: "13858",
            receivedAt: "2026-09-02T09:00:00.000Z",
            status: "READ",
          },
          {
            id: "doc-old",
            kind: "INVOICE",
            fileName: "RE67900-v1.pdf",
            invoiceNumber: "RE67900",
            orderReference: "13858",
            receivedAt: "2026-09-20T09:00:00.000Z",
            status: "SUPERSEDED",
          },
        ],
      }),
    );
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    const list = await screen.findByRole("list", {
      name: "Kapcsolódó bizonylatok",
    });
    const [proforma, old] = within(list).getAllByRole("listitem");
    expect(proforma).toHaveTextContent("Díjbekérő");
    expect(proforma).toHaveTextContent("Commande CM9876.pdf");
    expect(proforma).toHaveTextContent("rendelés 13858");
    expect(proforma).toHaveTextContent("Beolvasva");
    expect(old).toHaveTextContent("Számla · RE67900");
    expect(old).toHaveTextContent("Javított változat váltotta");
  });

  it("shows no related-documents section when there is none", async () => {
    render(<BillingIncomingDocumentPage documentId="in-1" />);
    await screen.findByRole("heading", { name: "E-KBOSS-2026-1234" });
    expect(screen.queryByText("Kapcsolódó bizonylatok")).toBeNull();
  });
});

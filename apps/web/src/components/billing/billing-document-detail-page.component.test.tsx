import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { BillingDocumentDetail, Session, UserRole } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { answered } from "@/test/answered";
import { ApiError } from "@/lib/api/client";
import { BillingDocumentDetailPage } from "./billing-document-detail-page";

/**
 * EGY BIZONYLAT RÉSZLETEI (Balázs briefje, 2026-09-30, 9-21. és 31. pont).
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/penzugy/szamlazas/doc-1",
  useSearchParams: () => new URLSearchParams(),
}));

// A részletek oldala CSAK ezeket hívhatja: a kiállításhoz vagy a vázlat
// mentéséhez nincs tagja a duplának, tehát egy ilyen hívás itt dobna. A
// `final` az előleg „Végszámla készítése” gombja (#1672), vázlatot készít.
const api = vi.hoisted(() => ({
  detail: vi.fn(),
  pdf: vi.fn(),
  email: vi.fn(),
  emailDraft: vi.fn(),
  final: vi.fn(),
  advance: vi.fn(),
  copy: vi.fn(),
  storno: vi.fn(),
  stornoPdf: vi.fn(),
  issuingCheck: vi.fn(),
  issuingResolve: vi.fn(),
  // the stuck payment marks' list (#2168): read only; the resolution has its own test
  pendingPaymentMarks: vi.fn(),
  setOwnPaperOriginal: vi.fn(),
}));
vi.mock("@/lib/api/billing-documents", () => ({ billingDocumentsApi: api }));
/*
  A LEVÉLKÉPEK KLIENSE: a drawer nyitásakor a képtár töltődik (acrobot 25433).
  Alapból üres lista, hogy a régi állítások ne menjenek a hálózatra.
*/
const kepApi = vi.hoisted(() => ({
  list: vi.fn(),
  upload: vi.fn(),
  content: vi.fn(),
}));
vi.mock("@/lib/api/mail-images", () => ({ mailImagesApi: kepApi }));

const auth = vi.hoisted(() => ({ role: "OWNER" as UserRole }));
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
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    } satisfies Session,
  }),
}));

function detail(
  overrides: Partial<BillingDocumentDetail> = {},
): BillingDocumentDetail {
  return {
    id: "doc-1",
    status: "ISSUED",
    emailStatus: "SENT",
    documentNumber: "AC-2026-001248",
    documentType: "INVOICE",
    invoiceFormat: "ELECTRONIC",
    customerSource: "ISSUED_SNAPSHOT",
    customer: {
      id: "cust-1",
      name: "Fővárosi Állat- és Növénykert",
      address: "1146 Budapest, Állatkerti krt. 6-12.",
      taxNumber: "12345678-2-42",
      euTaxNumber: null,
      contactName: null,
      email: "szamlazas@partner.hu",
      internalCode: "V-1",
    },
    issueDate: "2026-09-30",
    fulfillmentDate: "2026-09-30",
    dueDate: "2026-10-08",
    paymentMethod: "Átutalás",
    currency: "HUF",
    language: "hu",
    reference: "PROJ-0268",
    note: null,
    sourceType: "PROJECT",
    sourceId: "PROJ-0268",
    lines: [
      {
        id: "l1",
        kind: "ITEM",
        parentLineId: null,
        productId: null,
        description: "Karbantartási munkadíj",
        quantity: "1.000000",
        unit: "db",
        unitNet: "280000.0000",
        vatRatePercent: "27.00",
        discountPercent: null,
        netAmount: "280000.0000",
        vatAmount: "75600.0000",
        grossAmount: "355600.0000",
        comment: "Szeptember havi átalány",
      },
      {
        id: "l2",
        kind: "ITEM",
        parentLineId: null,
        productId: null,
        description: "Tropic Marin Pro-Reef 25 kg",
        quantity: "2.000000",
        unit: "db",
        unitNet: "30000.0000",
        vatRatePercent: "5.00",
        discountPercent: "10.00",
        netAmount: "60000.0000",
        vatAmount: "3000.0000",
        grossAmount: "63000.0000",
        comment: null,
      },
      {
        id: "l3",
        kind: "DISCOUNT",
        parentLineId: "l2",
        productId: null,
        description: "Kedvezmény (10%)",
        quantity: "1.000000",
        unit: null,
        unitNet: "-6000.0000",
        vatRatePercent: "5.00",
        discountPercent: "10.00",
        netAmount: "-6000.0000",
        vatAmount: "-300.0000",
        grossAmount: "-6300.0000",
        comment: null,
      },
    ],
    totals: {
      netAmount: "334000",
      vatAmount: "78300",
      grossAmount: "412300",
      byVatRate: [
        {
          vatRatePercent: "5.00",
          netAmount: "54000",
          vatAmount: "2700",
          grossAmount: "56700",
        },
        {
          vatRatePercent: "27.00",
          netAmount: "280000",
          vatAmount: "75600",
          grossAmount: "355600",
        },
      ],
    },
    szamlazz: {
      documentNumber: "AC-2026-001248",
      issueState: "ISSUED",
      externalId: "doc-1",
      issueAttemptCount: 1,
      lastError: null,
      documentUrl: null,
    },
    pdf: { available: true },
    delivery: {
      status: "SENT",
      lastAttempt: {
        recipients: { to: ["szamlazas@partner.hu"], cc: [], bcc: [] },
        outcome: "SENT",
        at: "2026-09-30T12:32:00.000Z",
        error: null,
      },
      canResend: true,
    },
    createdAt: "2026-09-30T10:00:00.000Z",
    updatedAt: "2026-09-30T12:32:00.000Z",
    ...overrides,
  } as BillingDocumentDetail;
}

const openSpy = vi.fn();
const printSpy = vi.fn();

beforeEach(() => {
  kepApi.list.mockReset().mockResolvedValue([]);
  kepApi.upload.mockReset();
  kepApi.content.mockReset();
  auth.role = "OWNER";
  navigation.push.mockReset();
  api.email.mockReset();
  api.emailDraft.mockReset().mockResolvedValue({
    source: "default",
    subject: "Acropora – {{document_number}}",
    body: "Kedves {{customer_name}}! {{document_number}}",
    variables: [],
  });
  api.detail.mockReset().mockResolvedValue(detail());
  api.pendingPaymentMarks.mockReset().mockResolvedValue([]);
  api.final.mockReset();
  api.advance.mockReset();
  api.copy.mockReset();
  api.storno.mockReset();
  api.stornoPdf
    .mockReset()
    .mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  api.pdf
    .mockReset()
    .mockResolvedValue(new Blob(["%PDF"], { type: "application/pdf" }));
  openSpy.mockReset().mockReturnValue({
    addEventListener: (_event: string, listener: () => void) => listener(),
    print: printSpy,
  });
  printSpy.mockReset();
  vi.stubGlobal("open", openSpy);
  URL.createObjectURL = vi.fn(() => "blob:pdf");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

/**
 * „TOVÁBBIAK” (acrobot 40796): a ritkább műveletek (Másolás, Papíron megvan, Sztornó) egy második sorban nyílnak le.
 * Egy NEGATÍV állítás („nincs Sztornó”) előtt is le kell nyitni, különben csukott menü mellett, rossz okból igaz.
 */
async function openMore() {
  await screen.findByRole("heading", { level: 1 });
  const more = screen.queryByRole("button", { name: "Továbbiak" });
  if (more && more.getAttribute("aria-expanded") !== "true")
    fireEvent.click(more);
}

const actions = () =>
  screen.getByRole("group", { name: "Bizonylat műveletei" });

describe("BillingDocumentDetailPage", () => {
  it("the header: type and format, the number, customer and source, the two statuses apart", async () => {
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByRole("heading", { level: 1, name: "AC-2026-001248" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Számla · E-számla")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Fővárosi Állat- és Növénykert · Forrás: Projekt · PROJ-0268",
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Kiállítva").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Elküldve").length).toBeGreaterThan(0);
  });

  it("the customer card says it shows the snapshot from issuing", async () => {
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(
        "A bizonylaton szereplő vevőadatok, a kiállítás pillanatában.",
      ),
    ).toBeInTheDocument();
  });

  /*
    A PILLANATKÉP HIÁNYA NEM LEHET CSENDES (brief 15. pont). MI PIROSÍT: ha
    egy kiállított bizonylatnál a partner mai adata úgy állna ott, mintha az
    lenne a számlán.
  */
  it("an issued document without a snapshot says the data is today's, not the invoice's", async () => {
    api.detail.mockResolvedValue(detail({ customerSource: undefined }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(
        /a partner mai adatai látszanak, a bizonylaton más állhat/,
      ),
    ).toBeInTheDocument();
  });

  it("lines with their comments, the discount as its own line, totals with every VAT rate", async () => {
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("Megjegyzés: Szeptember havi átalány"),
    ).toBeInTheDocument();
    expect(screen.getByText("Kedvezmény (10%)")).toBeInTheDocument();
    expect(screen.getByText("ÁFA (5%)")).toBeInTheDocument();
    expect(screen.getByText("ÁFA (27%)")).toBeInTheDocument();
    expect(screen.getByText("Bruttó").nextSibling).toHaveTextContent(
      /412\s300\sFt/,
    );
  });

  // T1.5 (acrobot 41593): a line's net unit price and gross keep their stored fillér (the
  // Számlázz.hu rule rounds per line, so a line can carry it); the totals stay whole forint.
  it("a line's unit price and gross keep their fillér; a whole one stays whole", async () => {
    const base = detail();
    api.detail.mockResolvedValue(
      detail({
        lines: [
          { ...base.lines[0]!, unitNet: "787.4000", grossAmount: "999.9000" },
          ...base.lines.slice(1),
        ],
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("Megjegyzés: Szeptember havi átalány"),
    ).toBeInTheDocument();
    expect(screen.getByText(/787,40\sFt/)).toBeInTheDocument();
    expect(screen.getByText(/999,90\sFt/)).toBeInTheDocument();
    expect(screen.queryByText(/^787\sFt/)).toBeNull();
  });

  /*
    A NYOMTATÁS A HIVATALOS PDF (brief 12. pont). MI PIROSÍT: ha a lap DOM-ját
    nyomtatná (window.print), vagy a PDF nélkül nyitna ablakot.
  */
  it("print opens the stored official PDF, not the page", async () => {
    const pagePrint = vi.fn();
    vi.stubGlobal("print", pagePrint);
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    fireEvent.click(
      await within(
        await screen.findByRole("group", { name: "Bizonylat műveletei" }),
      ).findByRole("button", { name: "Nyomtatás" }),
    );
    await waitFor(() => expect(printSpy).toHaveBeenCalled());
    expect(api.pdf).toHaveBeenCalledWith("token-1", "doc-1");
    expect(openSpy).toHaveBeenCalledWith("blob:pdf", "_blank");
    expect(pagePrint).not.toHaveBeenCalled();
  });

  it("a draft: no official PDF, so print and download are disabled, and the editor is one click away", async () => {
    api.detail.mockResolvedValue(
      detail({
        status: "DRAFT",
        documentNumber: null,
        pdf: { available: false },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1, name: "Piszkozat" });
    expect(
      within(actions()).getByRole("button", { name: "Nyomtatás" }),
    ).toBeDisabled();
    expect(
      within(actions()).getByRole("button", { name: "PDF letöltése" }),
    ).toBeDisabled();
    fireEvent.click(
      screen.getByRole("button", { name: "Szerkesztés folytatása" }),
    );
    expect(navigation.push).toHaveBeenCalledWith(
      "/penzugy/szamlazas/doc-1/szerkesztes",
    );
  });

  it("an issued document whose PDF is missing keeps the two buttons disabled, and cannot be sent", async () => {
    const issued = detail();
    api.detail.mockResolvedValue(
      detail({
        pdf: { available: false },
        delivery: { ...issued.delivery!, canResend: false },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1, name: "AC-2026-001248" });
    expect(
      within(actions()).getByRole("button", { name: "PDF letöltése" }),
    ).toBeDisabled();
    // A SZERVER MONDJA MEG, hogy küldhető-e (`delivery.canResend`): a gomb
    // ezt követi, és kimondja, mi hiányzik.
    const resend = within(actions()).getByRole("button", {
      name: "E-mail újraküldése",
    });
    expect(resend).toBeDisabled();
    expect(resend).toHaveAttribute(
      "title",
      "A kiküldéshez a hivatalos PDF kell, és az még nincs meg.",
    );
  });

  it("a delivery note has no e-mail: no resend button, no sending card", async () => {
    api.detail.mockResolvedValue(
      detail({ documentType: "DELIVERY_NOTE", invoiceFormat: null }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1 });
    expect(
      within(actions()).queryByRole("button", { name: /E-mail|Kiküldés/ }),
    ).toBeNull();
    expect(screen.queryByText("Kiküldés")).toBeNull();
  });

  /*
    AZ ÚJRAKÜLDÉS SOHA NEM ÁLLÍT KI (brief 14. pont), és egy dupla kattintás egy
    kézbesítés. MI PIROSÍT: ha a hiba utáni újrapróbálás új azonosítóval menne
    (a szerver kétszer küldene), vagy ha a mód nem a "hiba utáni" lenne.
  */
  /*
    AN UNANSWERED SEND is stored as FAILED, but the letter may have arrived. WHAT TURNS RED: the page saying after a reload that it
    did not go.
  */
  it("an unanswered send: the page says it is not known, not that the letter did not go", async () => {
    api.detail.mockResolvedValue(
      detail({
        emailStatus: "FAILED",
        delivery: {
          status: "FAILED",
          lastAttempt: {
            recipients: { to: ["szamlazas@partner.hu"], cc: [], bcc: [] },
            outcome: "INDETERMINATE",
            at: "2026-09-30T12:32:00.000Z",
            error: "Nem jött válasz a levélküldőtől.",
          },
          canResend: true,
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByText("Nem jött válasz a levélküldőtől.");
    expect(screen.getByRole("alert").textContent).toContain(
      "kérdezd meg a címzettet",
    );
    expect(screen.queryByText("A levél nem ment ki")).not.toBeInTheDocument();
    expect(screen.queryByText("Sikertelen kiküldés")).not.toBeInTheDocument();
    // the header badge and the sending card
    expect(screen.getAllByText("Nem tudni, kiment-e")).toHaveLength(2);
  });

  /*
    AFTER "WE DO NOT KNOW" the colleague asks the recipient and presses again (card abe56bac). WHAT TURNS RED: the same request id,
    which the server only answers, so nothing is sent and the page looks done; or the first press's mode on a row that is now FAILED.
  */
  it("after an unanswered send the next press is a new request, with the mode the document now needs", async () => {
    api.detail.mockResolvedValueOnce(detail()).mockResolvedValue(
      detail({
        emailStatus: "FAILED",
        delivery: {
          status: "FAILED",
          lastAttempt: {
            recipients: { to: ["szamlazas@partner.hu"], cc: [], bcc: [] },
            outcome: "INDETERMINATE",
            at: "2026-09-30T12:32:00.000Z",
            error: null,
          },
          canResend: true,
        },
      }),
    );
    api.email
      .mockRejectedValueOnce(
        new ApiError(
          "Előbb nézd meg a címzettnél.",
          503,
          "MAIL_OUTCOME_UNKNOWN",
        ),
      )
      .mockResolvedValue(detail());
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByText("A levél újraküldése nem állít ki új számlát.");
    fireEvent.click(
      within(actions()).getByRole("button", { name: "E-mail újraküldése" }),
    );
    const drawer = await screen.findByRole("dialog");
    await answered(api.emailDraft);
    fireEvent.click(
      within(drawer).getByRole("button", { name: "E-mail újraküldése" }),
    );
    await within(drawer).findByText("Előbb nézd meg a címzettnél.");
    fireEvent.click(
      await within(drawer).findByRole("button", {
        name: "Kiküldés újrapróbálása",
      }),
    );
    await waitFor(() => expect(api.email).toHaveBeenCalledTimes(2));
    const [first, second] = api.email.mock.calls.map((call) => call[2]);
    expect([first.mode, second.mode]).toEqual(["RESEND", "RETRY"]);
    expect(second.requestId).not.toBe(first.requestId);
  });

  it("a failed e-mail: the warning, a retry with the same request id, and only the e-mail endpoint", async () => {
    api.detail.mockResolvedValue(
      detail({
        emailStatus: "FAILED",
        delivery: {
          status: "FAILED",
          lastAttempt: {
            recipients: { to: ["szamlazas@partner.hu"], cc: [], bcc: [] },
            outcome: "FAILED",
            at: "2026-09-30T12:32:00.000Z",
            error: "A címzett postafiókja megtelt.",
          },
          canResend: true,
        },
      }),
    );
    api.email
      .mockRejectedValueOnce(new Error("Átmeneti hiba"))
      .mockResolvedValueOnce(detail());
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("A címzett postafiókja megtelt."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("A levél újraküldése nem állít ki új számlát."),
    ).toBeInTheDocument();

    fireEvent.click(
      within(actions()).getByRole("button", { name: "Kiküldés újrapróbálása" }),
    );
    const drawer = await screen.findByRole("dialog");
    const submit = within(drawer).getByRole("button", {
      name: "Kiküldés újrapróbálása",
    });
    // the drawer opens before its template does: the letter is sent with the template, so wait for it
    await answered(api.emailDraft);
    fireEvent.click(submit);
    expect(
      await within(drawer).findByText("Átmeneti hiba"),
    ).toBeInTheDocument();
    fireEvent.click(submit);
    await waitFor(() => expect(api.email).toHaveBeenCalledTimes(2));

    const [first, second] = api.email.mock.calls.map((call) => call[2]);
    expect(first.mode).toBe("RETRY");
    expect(first.to).toEqual(["szamlazas@partner.hu"]);
    expect(second.requestId).toBe(first.requestId);
    // A FIÓK A LEVELEZÉS OLDAL SABLONJÁVAL NYÍLT (nautilus #1293)
    expect(api.emailDraft).toHaveBeenCalledWith("token-1", "doc-1");
    expect(first.subject).toBe("Acropora – {{document_number}}");
    expect(first.body).toBe("Kedves {{customer_name}}! {{document_number}}");
    // SZÖVEGES SABLONBÓL IS FORMÁZOTT LEVÉL MEGY (nautilus #1301): a változók
    // atomként, a szöveg mellé a HTML
    expect(first.bodyHtml).toContain(
      '<span data-variable="document_number">{{document_number}}</span>',
    );

    // A SIKER UTÁNI KÖVETKEZŐ KÜLDÉS ÚJ KÉRÉS: új azonosító, különben a szerver
    // a régi kézbesítést adná vissza, és nem küldene.
    api.email.mockResolvedValueOnce(detail());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(
      within(actions()).getByRole("button", { name: "E-mail újraküldése" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "E-mail újraküldése",
      }),
    );
    await waitFor(() => expect(api.email).toHaveBeenCalledTimes(3));
    expect(api.email.mock.calls[2]![2].requestId).not.toBe(first.requestId);
  });

  /*
    A {document_link} A SZÁMLÁZZ.HU VEVŐI FIÓKJA (nautilus #1288): az előnézet a
    részletek `szamlazz.documentUrl`-jével tölti. MI PIROSÍT: ha a változó
    jelölve maradna, holott a cím megvan.
  */
  it("the preview fills {document_link} from the document's Számlázz.hu link", async () => {
    const issued = detail();
    api.detail.mockResolvedValue({
      ...issued,
      szamlazz: {
        ...issued.szamlazz!,
        documentUrl: "https://www.szamlazz.hu/szamla/?page=vevoifiok&id=abc",
      },
    });
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    fireEvent.click(
      within(
        await screen.findByRole("group", { name: "Bizonylat műveletei" }),
      ).getByRole("button", {
        name: "E-mail újraküldése",
      }),
    );
    const drawer = await screen.findByRole("dialog");
    fireEvent.click(
      within(drawer).getByRole("button", {
        name: "{{document_link}} beszúrása",
      }),
    );
    fireEvent.click(
      within(drawer).getByRole("button", { name: "Levél előnézete" }),
    );
    const srcdoc =
      within(drawer).getByTitle("Levél előnézete").getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain(
      "https://www.szamlazz.hu/szamla/?page=vevoifiok&amp;id=abc",
    );
    // a teljes {{…}} jelölő helyettesül, nem csak a belseje
    expect(srcdoc).not.toMatch(/\{https:/);
  });

  it("a formatted Levelezés template goes out as that HTML", async () => {
    api.emailDraft.mockResolvedValue({
      source: "stored",
      subject: "Acropora – {{document_number}}",
      body: "Kedves {{customer_name}}! Formázott levél.",
      bodyHtml:
        '<p>Kedves <span data-variable="customer_name">{{customer_name}}</span>! <strong>Formázott</strong> levél.</p>',
      variables: [],
    });
    api.email.mockResolvedValue(detail());
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    fireEvent.click(
      within(
        await screen.findByRole("group", { name: "Bizonylat műveletei" }),
      ).getByRole("button", { name: "E-mail újraküldése" }),
    );
    const drawer = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(
        within(drawer).getByLabelText("Levél tartalma").innerHTML,
      ).toContain("<strong>Formázott</strong>"),
    );
    fireEvent.click(
      within(drawer).getByRole("button", { name: "E-mail újraküldése" }),
    );
    await waitFor(() => expect(api.email).toHaveBeenCalledTimes(1));
    const [, , input] = api.email.mock.calls[0]!;
    expect(input.bodyHtml).toContain("<strong>Formázott</strong>");
    expect(input.body).toContain("Formázott levél.");
    expect(input.body).not.toContain("<strong>");
  });

  it("resend is not offered to a role without billing.resend", async () => {
    auth.role = "VIEWER";
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1 });
    const resend = within(actions()).getByRole("button", {
      name: "E-mail újraküldése",
    });
    expect(resend).toBeDisabled();
    expect(resend).toHaveAttribute(
      "title",
      "Nincs jogosultságod e-mailt küldeni.",
    );
  });

  /*
    A LEVÉL KÉPEI A DRAWERBEN (acrobot 25433): olvasni számlaküldési joggal is
    lehet, feltölteni csak beállítás-kezelési joggal. MI PIROSÍT: ha a
    számlázó (MANAGER) nem látná a sablon képét; ha feltölthetne; ha a
    beállítás-kezelő (OWNER) nem; ha a képtár a drawer nyitása előtt töltődne;
    ha az előnézet üres képet mutatna.
  */
  const LOGO = {
    id: "logo1",
    fileName: "logo.png",
    contentType: "image/png",
    sizeBytes: 4,
    width: 800,
    height: 200,
    createdAt: "2026-09-28T08:00:00Z",
  };
  const PNG = new Blob([new Uint8Array([137, 80, 78, 71])], {
    type: "image/png",
  });
  const kepesLevel = async () => {
    kepApi.list.mockResolvedValue([LOGO]);
    kepApi.content.mockResolvedValue(PNG);
    api.emailDraft.mockResolvedValue({
      source: "stored",
      subject: "Acropora – {{document_number}}",
      body: "Kedves {{customer_name}}!",
      bodyHtml:
        '<p><img src="acropora-image:logo1" alt="Logó" width="200"></p><p>Kedves vevő!</p>',
      variables: [],
    });
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    const gomb = within(
      await screen.findByRole("group", { name: "Bizonylat műveletei" }),
    ).getByRole("button", { name: "E-mail újraküldése" });
    expect(kepApi.list).not.toHaveBeenCalled();
    fireEvent.click(gomb);
    return screen.findByRole("dialog");
  };

  it("the billing role sees the template image and picks from the library, without upload", async () => {
    auth.role = "MANAGER";
    const drawer = await kepesLevel();
    await waitFor(() =>
      expect(
        drawer.querySelector<HTMLImageElement>(
          'img[data-src="acropora-image:logo1"]',
        )?.src,
      ).toMatch(/^data:image\/png/),
    );
    fireEvent.click(
      within(drawer).getByRole("button", { name: "Kép beszúrása" }),
    );
    const picker = within(drawer).getByRole("dialog", {
      name: "Kép beszúrása",
    });
    expect(within(picker).queryByLabelText("Kép feltöltése")).toBeNull();
    expect(
      within(picker).getByText(/A már feltöltött képek közül választhatsz/),
    ).toBeInTheDocument();
  });

  it("the settings role can upload a new image from the drawer", async () => {
    const drawer = await kepesLevel();
    await waitFor(() => expect(kepApi.list).toHaveBeenCalled());
    fireEvent.click(
      within(drawer).getByRole("button", { name: "Kép beszúrása" }),
    );
    expect(
      within(
        within(drawer).getByRole("dialog", { name: "Kép beszúrása" }),
      ).getByLabelText("Kép feltöltése"),
    ).toBeInTheDocument();
  });

  it("the preview shows the image from the library", async () => {
    auth.role = "MANAGER";
    const drawer = await kepesLevel();
    await waitFor(() =>
      expect(kepApi.content).toHaveBeenCalledWith("token-1", "logo1"),
    );
    await waitFor(() =>
      expect(
        drawer.querySelector<HTMLImageElement>(
          'img[data-src="acropora-image:logo1"]',
        )?.src,
      ).toMatch(/^data:/),
    );
    fireEvent.click(
      within(drawer).getByRole("button", { name: "Levél előnézete" }),
    );
    const srcdoc =
      within(drawer).getByTitle("Levél előnézete").getAttribute("srcdoc") ?? "";
    expect(srcdoc).toMatch(/<img[^>]*src="data:image\/png/);
    expect(srcdoc).not.toContain("acropora-image:");
  });
});

/*
  A VÉGSZÁMLA AZ ELŐLEGRŐL (számlázási brief, 3. pont, #1672). MI PIROSÍT: a
  kiállított előlegen nincs „Végszámla készítése”, vagy nem a vázlat
  szerkesztőjére visz; egy meglévő végszámla mellett újat kínál; sztornózott
  előlegen is kínálja; jog nélkül is kínálja; a végszámlán nem látszik, mit
  von le a Számlázz.hu.
*/
/**
 * „PAPÍRON MEGVAN” A SAJÁT KIÁLLÍTOTT SZÁMLÁN (Balázs, 2026-11-03). MI PIROSÍT: a gomb nem a saját számla
 * végpontját hívja; a válasz után a lap nem mutatja a jelölést; vázlaton is van gomb; a `finance.manage`
 * nélküli szerep is lát gombot.
 */
/**
 * A KÖZÖS FEJLÉC (acrobot 40796, a stage-képek után). MI PIROSÍT: a ritkább műveletek a fő sorban állnak (az árva gomb
 * oka); a „Továbbiak” nem mondja meg, hogy nyitva van-e; a fő sorból kiesik a nyomtatás, a letöltés vagy a kiküldés.
 */
describe("the shared header", () => {
  it("the main row holds print, download and send; the rarer actions open under Továbbiak", async () => {
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    const more = await screen.findByRole("button", { name: "Továbbiak" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    // a csukott sor is a DOM-ban áll, rejtve: az aria-controls élő azonosítóra mutat (barracuda, #2020)
    const controlled = document.getElementById(
      more.getAttribute("aria-controls") ?? "",
    );
    expect(controlled).not.toBeNull();
    expect(controlled).toHaveAttribute("hidden");
    // a csoport a gombsor valódi doboza, nem egy display:contents burkoló (a régebbi böngészők elejtik a nevét)
    expect(actions()).not.toHaveClass("contents");
    expect(actions()).toContainElement(more);
    expect(
      within(actions()).getByRole("button", { name: "Nyomtatás" }),
    ).toBeInTheDocument();
    expect(
      within(actions()).getByRole("button", { name: "PDF letöltése" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Másolás új vázlatba" }),
    ).toBeNull();
    expect(
      screen.queryByRole("group", { name: "További műveletek" }),
    ).toBeNull();
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    const row = screen.getByRole("group", { name: "További műveletek" });
    expect(
      within(row).getByRole("button", { name: "Másolás új vázlatba" }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "Sztornó" }),
    ).toBeInTheDocument();
    expect(
      within(row).getByRole("button", { name: "Papíron megvan" }),
    ).toBeInTheDocument();
    fireEvent.click(more);
    expect(
      screen.queryByRole("group", { name: "További műveletek" }),
    ).toBeNull();
  });
});

describe("paper original", () => {
  it("an issued invoice is marked and unmarked with one button", async () => {
    api.setOwnPaperOriginal
      .mockReset()
      .mockResolvedValueOnce(detail({ paperOriginal: true }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(
      await screen.findByRole("button", { name: "Papíron megvan" }),
    );
    expect(
      await screen.findByTestId("paper-original-pill"),
    ).toBeInTheDocument();
    expect(api.setOwnPaperOriginal).toHaveBeenCalledWith(
      "token-1",
      "doc-1",
      true,
    );
    api.setOwnPaperOriginal.mockResolvedValueOnce(
      detail({ paperOriginal: false }),
    );
    await openMore();
    fireEvent.click(screen.getByRole("button", { name: "Mégsem papíron" }));
    await waitFor(() =>
      expect(screen.queryByTestId("paper-original-pill")).toBeNull(),
    );
    expect(api.setOwnPaperOriginal).toHaveBeenLastCalledWith(
      "token-1",
      "doc-1",
      false,
    );
  });

  it("no button on a draft, and none without finance.manage", async () => {
    api.detail.mockResolvedValue(detail({ status: "DRAFT" }));
    const { unmount } = render(
      <BillingDocumentDetailPage documentId="doc-1" />,
    );
    await screen.findByRole("heading", { level: 1 });
    await openMore();
    expect(screen.queryByRole("button", { name: /papíron/i })).toBeNull();
    unmount();

    auth.role = "SALES";
    api.detail.mockResolvedValue(detail({ paperOriginal: true }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByTestId("paper-original-pill"),
    ).toBeInTheDocument();
    await openMore();
    expect(screen.queryByRole("button", { name: /papíron/i })).toBeNull();
  });
});

/*
  A SZTORNÓ A RÉSZLETEKEN (számlázási brief, 1. pont). MI PIROSÍT: ha a gomb
  rossz bizonylaton, jog nélkül vagy egy már sztornózott számlán jelenik meg;
  ha a megerősítés nem a brief szövege, vagy a Mégsem is küld; ha a szerver
  oka (409) elvész; ha a sztornó állapotai (kész, Számlázz.hu-n sztornózott,
  ellenőrzésre vár, elutasított) összemosódnak; ha a sztornó PDF-je helyett a
  számláé jön.
*/
describe("storno", () => {
  const done = {
    source: "OS" as const,
    state: "ISSUED" as const,
    stornoNumber: "AC-2026-001249",
    issueDate: "2026-10-12",
    error: null,
    pdfAvailable: true,
  };
  const question = "Biztos, hogy sztornózod a(z) AC-2026-001248 számlát?";

  // the goods came off by the sale (card 159ffef1). WHAT TURNS IT RED: the dialog promises goods back that never return
  it("a till sale's invoice: the dialog says the stock does not change, and the header names the sale", async () => {
    api.detail.mockResolvedValue(
      detail({
        sourceType: "POS_TRANSACTION",
        sourceId: "sale-1",
        reference: "POS-20261223-1",
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(await screen.findByRole("button", { name: "Sztornó" }));
    const dialog = screen.getByRole("dialog", { name: question });
    expect(
      within(dialog).getByText(/A készlet nem változik/),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/visszakerül/)).toBeNull();
    expect(
      screen.getByText(/Forrás: Pénztári eladás · POS-20261223-1/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/sale-1/)).toBeNull();
  });

  it("an issued invoice: the button, the brief's dialog, then the storno shown", async () => {
    api.storno.mockResolvedValue(detail({ cancellation: done }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(await screen.findByRole("button", { name: "Sztornó" }));
    const dialog = screen.getByRole("dialog", { name: question });
    expect(within(dialog).getByText(question)).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Mégsem" }),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sztornózom" }));
    expect(
      await screen.findByText("Sztornózva: AC-2026-001249"),
    ).toBeInTheDocument();
    expect(api.storno).toHaveBeenCalledWith("token-1", "doc-1");
    expect(
      screen.getByText("A sztornó bizonylat kelte: 2026. 10. 12."),
    ).toBeInTheDocument();
    await openMore();
    expect(screen.queryByRole("button", { name: "Sztornó" })).toBeNull();
  });

  it("Mégsem closes the dialog and sends nothing", async () => {
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(await screen.findByRole("button", { name: "Sztornó" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: question })).getByRole(
        "button",
        { name: "Mégsem" },
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.storno).not.toHaveBeenCalled();
  });

  it("the server's refusal is shown as it said it", async () => {
    api.storno.mockRejectedValue(
      new Error(
        "Erre az előlegszámlára a(z) E-VEG-1 végszámla hivatkozik: előbb a végszámlát sztornózd.",
      ),
    );
    api.detail.mockResolvedValue(
      detail({ documentType: "ADVANCE_INVOICE", finalInvoice: null }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(await screen.findByRole("button", { name: "Sztornó" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: question })).getByRole(
        "button",
        { name: "Sztornózom" },
      ),
    );
    expect(
      await screen.findByText(/előbb a végszámlát sztornózd/),
    ).toBeInTheDocument();
    await openMore();
    expect(screen.getByRole("button", { name: "Sztornó" })).toBeEnabled();
  });

  it("no billing.issue, no button", async () => {
    auth.role = "VIEWER" as UserRole;
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1, name: "AC-2026-001248" });
    await openMore();
    expect(screen.queryByRole("button", { name: "Sztornó" })).toBeNull();
  });

  it.each([
    ["a proforma", { documentType: "PROFORMA" as const }],
    ["a draft", { status: "DRAFT" as const }],
    ["an already stornoed invoice", { cancellation: done }],
    [
      "a storno waiting for checking",
      {
        cancellation: {
          ...done,
          state: "ISSUING" as const,
          stornoNumber: null,
          pdfAvailable: false,
        },
      },
    ],
  ])("%s offers no storno", async (_name, over) => {
    api.detail.mockResolvedValue(detail(over));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1 });
    await openMore();
    expect(screen.queryByRole("button", { name: "Sztornó" })).toBeNull();
  });

  it("a storno waiting for checking says so", async () => {
    api.detail.mockResolvedValue(
      detail({
        cancellation: {
          ...done,
          state: "ISSUING",
          stornoNumber: null,
          pdfAvailable: false,
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("A sztornó ellenőrzésre vár"),
    ).toBeInTheDocument();
  });

  it("a refused storno shows the error, and may be tried again", async () => {
    api.detail.mockResolvedValue(
      detail({
        cancellation: {
          ...done,
          state: "ISSUE_FAILED",
          stornoNumber: null,
          pdfAvailable: false,
          error: "A Számlázz.hu elutasította: a számla már sztornózva van.",
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(
        "A Számlázz.hu elutasította: a számla már sztornózva van.",
      ),
    ).toBeInTheDocument();
    await openMore();
    expect(screen.getByRole("button", { name: "Sztornó" })).toBeEnabled();
  });

  it("a retried storno refused again: the fresh error stands alone, not two red bars", async () => {
    api.detail.mockResolvedValue(
      detail({
        cancellation: {
          ...done,
          state: "ISSUE_FAILED",
          stornoNumber: null,
          pdfAvailable: false,
          error: "A Számlázz.hu elutasította a sztornót (57): régi ok",
        },
      }),
    );
    api.storno.mockRejectedValue(
      new Error("A Számlázz.hu elutasította a sztornót (57): friss ok"),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(await screen.findByRole("button", { name: "Sztornó" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: question })).getByRole(
        "button",
        { name: "Sztornózom" },
      ),
    );
    expect(await screen.findByText(/friss ok/)).toBeInTheDocument();
    expect(screen.queryByText(/régi ok/)).toBeNull();
    expect(screen.getAllByText("A sztornó nem sikerült")).toHaveLength(1);
  });

  it("stornoed on Számlázz.hu: the fact, and no PDF offered", async () => {
    api.detail.mockResolvedValue(
      detail({
        cancellation: {
          source: "SZAMLAZZ",
          state: "ISSUED",
          stornoNumber: null,
          issueDate: null,
          error: null,
          pdfAvailable: false,
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("Sztornózva a Számlázz.hu-n"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Sztornó PDF letöltése" }),
    ).toBeNull();
    await openMore();
    expect(screen.queryByRole("button", { name: "Sztornó" })).toBeNull();
  });

  it("the storno PDF is the storno's, not the invoice's", async () => {
    api.detail.mockResolvedValue(detail({ cancellation: done }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sztornó megtekintése" }),
    );
    await waitFor(() =>
      expect(api.stornoPdf).toHaveBeenCalledWith("token-1", "doc-1"),
    );
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith("blob:pdf", "_blank"),
    );
    expect(api.pdf).not.toHaveBeenCalled();
  });

  it("without a stored storno PDF the two buttons are disabled", async () => {
    api.detail.mockResolvedValue(
      detail({ cancellation: { ...done, pdfAvailable: false } }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByRole("button", { name: "Sztornó megtekintése" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Sztornó PDF letöltése" }),
    ).toBeDisabled();
  });
});

describe("the final invoice from an advance", () => {
  const advance = (over: Partial<BillingDocumentDetail> = {}) =>
    detail({
      documentType: "ADVANCE_INVOICE",
      documentNumber: "E-ELO-1",
      finalInvoice: null,
      ...over,
    });

  it("an issued advance offers it, and the draft opens in the editor", async () => {
    api.detail.mockResolvedValue(advance());
    api.final.mockResolvedValue(detail({ id: "doc-1-vegszamla" }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Végszámla készítése" }),
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/penzugy/szamlazas/doc-1-vegszamla/szerkesztes",
      ),
    );
    expect(api.final).toHaveBeenCalledWith("token-1", "doc-1");
  });

  it("with a final invoice already there, it opens that one instead", async () => {
    api.detail.mockResolvedValue(
      advance({
        finalInvoice: { id: "fin-1", number: "E-VEG-1", status: "ISSUED" },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByRole("link", { name: "Végszámla megnyitása" }),
    ).toHaveAttribute("href", "/penzugy/szamlazas/fin-1");
    expect(
      screen.queryByRole("button", { name: "Végszámla készítése" }),
    ).toBeNull();
  });

  it("a stornoed advance says why, and offers nothing", async () => {
    api.detail.mockResolvedValue(
      advance({
        cancellation: {
          source: "OS",
          state: "ISSUED",
          stornoNumber: "E-ST-1",
          issueDate: "2026-10-12",
          error: null,
          pdfAvailable: true,
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(
        /sztornózták, ezért nem készülhet belőle végszámla/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Végszámla készítése" }),
    ).toBeNull();
  });

  it("no billing.create, no button", async () => {
    auth.role = "VIEWER" as UserRole;
    api.detail.mockResolvedValue(advance());
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1, name: "E-ELO-1" });
    expect(
      screen.queryByRole("button", { name: "Végszámla készítése" }),
    ).toBeNull();
  });

  it("the final invoice names the advance its deduction line takes off", async () => {
    api.detail.mockResolvedValue(
      detail({
        documentType: "FINAL_INVOICE",
        deductedAdvance: {
          id: "adv-1",
          number: "E-ELO-1",
          grossAmount: "38100.0000",
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByRole("link", { name: "E-ELO-1" }),
    ).toHaveAttribute("href", "/penzugy/szamlazas/adv-1");
    expect(screen.getByText(/bruttó 38\s100/)).toBeInTheDocument();
  });

  /*
    A LEVONÓ SOR A RÉSZLETEKEN (2026-12-16, acrobot 75060). MI PIROSÍT: a levonó sor nem az utolsó tételsor, vagy az összesítő nem a
    fizetendőt mutatja kiemelve.
  */
  it("the final invoice shows its deduction line as the last line and the payable in the summary", async () => {
    api.detail.mockResolvedValue(
      detail({
        documentType: "FINAL_INVOICE",
        advanceDeduction: {
          lines: [
            {
              description: "Előleg levonása (E-ELO-1, 27% ÁFA)",
              vatRatePercent: "27",
              netAmount: "-1000",
              vatAmount: "-270",
              grossAmount: "-1270",
            },
          ],
          payable: { netAmount: "2000", vatAmount: "540", grossAmount: "2540" },
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    const row = await screen.findByTestId("billing-advance-deduction-line");
    expect(row).toHaveTextContent("Előleg levonása (E-ELO-1, 27% ÁFA)");
    expect(row.parentElement!.lastElementChild).toBe(row);
    expect(screen.getByText("Előleg levonása (27%)")).toBeInTheDocument();
    expect(screen.getByText("Fizetendő").parentElement!).toHaveTextContent(
      /2\s?540 Ft/,
    );
  });
});

/*
  AZ ELŐLEG A DÍJBEKÉRŐRŐL (számlázási brief, 2. pont, #1670). MI PIROSÍT: a
  kiállított díjbekérőn nincs „Előlegszámla készítése”, vagy nem a vázlat
  szerkesztőjére visz; meglévő előleg mellett újat kínál; az Autokassza
  figyelmeztetése hiányzik a gomb mellől; vázlat díjbekérőn is kínálja.
*/
/*
  A FIZETETTSÉG A LAPON (acrobot 75381; Balázs: az előleg lapja is legyen Fizetve): a kiállított bizonylat a lista feed-ikréből kapja.
  MI PIROSÍT: a fizetett bizonylat lapja nem mondja, hogy Fizetve (és mikor); a feed nélküli bizonylat nem mondja, hogy a Számlázz.hu
  adata még nem jött meg; egy vázlat lapján fizetés-sor áll.
*/
describe("the payment on the document's page", () => {
  it("an issued document says Fizetve with its day, one without feed data says it has not come, a draft says nothing", async () => {
    api.detail.mockResolvedValue(
      detail({
        documentType: "ADVANCE_INVOICE",
        payment: {
          paymentState: "PAID",
          paidAmount: "933000",
          lastPaymentDate: "2026-12-16",
          paymentSource: "SZAMLAZZ",
        },
      }),
    );
    const { unmount } = render(
      <BillingDocumentDetailPage documentId="doc-1" />,
    );
    expect(await screen.findByText("Fizetve")).toBeInTheDocument();
    expect(screen.getByText("2026. 12. 16.")).toBeInTheDocument();
    unmount();

    api.detail.mockResolvedValue(detail({ payment: null }));
    const second = render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(/a Számlázz.hu adata még nem érkezett meg/),
    ).toBeInTheDocument();
    second.unmount();

    api.detail.mockResolvedValue(
      detail({ status: "DRAFT", documentNumber: null }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByText(/még nincs hivatalos száma/);
    expect(screen.queryByText("Fizetés")).toBeNull();
  });
});

describe("the advance from a proforma", () => {
  const proforma = (over: Partial<BillingDocumentDetail> = {}) =>
    detail({
      documentType: "PROFORMA",
      invoiceFormat: null,
      documentNumber: "D-2026-7",
      advance: null,
      ...over,
    });

  it("an issued proforma offers it with the Autokassza warning, and the draft opens in the editor", async () => {
    api.detail.mockResolvedValue(proforma());
    api.advance.mockResolvedValue(detail({ id: "doc-1-eloleg" }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(/Autokasszája kiállíthatott belőle bizonylatot/),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Előlegszámla készítése" }),
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/penzugy/szamlazas/doc-1-eloleg/szerkesztes",
      ),
    );
    expect(api.advance).toHaveBeenCalledWith("token-1", "doc-1");
  });

  it("with an advance already there, it opens that one (its draft in the editor)", async () => {
    api.detail.mockResolvedValue(
      proforma({ advance: { id: "adv-1", number: null, status: "DRAFT" } }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByRole("link", { name: "Előlegszámla megnyitása" }),
    ).toHaveAttribute("href", "/penzugy/szamlazas/adv-1/szerkesztes");
    expect(
      screen.queryByRole("button", { name: "Előlegszámla készítése" }),
    ).toBeNull();
  });

  /*
    AZ AUTOMATIKUS ELŐLEG A DÍJBEKÉRŐ LAPJÁN (kártya ac1ac9b8). MI PIROSÍT: a kiállított automatikus előlegnél nem mondja, hogy
    automatikusan készült; a ki nem ment levél oka hiányzik; egy elbukott kísérlet oka nem látszik, vagy a kézi gomb eltűnik mellőle.
  */
  it("the automatic advance: says it was issued automatically, a mail that did not go out, and a failed attempt keeps the button", async () => {
    api.detail.mockResolvedValue(
      proforma({
        advance: { id: "adv-1", number: "E-ELO-1", status: "ISSUED" },
        autoAdvance: {
          state: "ISSUED",
          error: null,
          at: "2026-12-16T12:00:00.000Z",
        },
      }),
    );
    const { unmount } = render(
      <BillingDocumentDetailPage documentId="doc-1" />,
    );
    expect(
      await screen.findByText(/Automatikusan kiállítva a fizetés után/),
    ).toBeInTheDocument();
    unmount();

    api.detail.mockResolvedValue(
      proforma({
        advance: { id: "adv-1", number: "E-ELO-1", status: "ISSUED" },
        autoAdvance: {
          state: "ISSUED",
          error:
            "Az előlegszámla kiállítva, de a vevőnek nincs e-mail címe: a levél nem ment ki.",
          at: "2026-12-16T12:00:00.000Z",
        },
      }),
    );
    const second = render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(/a vevőnek nincs e-mail címe/),
    ).toBeInTheDocument();
    second.unmount();

    api.detail.mockResolvedValue(
      proforma({
        autoAdvance: {
          state: "FAILED",
          error:
            "A Számlázz.hu-ban már van számla erre a díjbekérőre (E-AK-1).",
          at: "2026-12-16T12:00:00.000Z",
        },
      }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText(
        /Az automatikus előlegszámla nem készült el .*E-AK-1.* Kézzel elkészítheted/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Előlegszámla készítése" }),
    ).toBeInTheDocument();
  });

  it("a proforma not yet issued offers nothing", async () => {
    api.detail.mockResolvedValue(
      proforma({ status: "DRAFT", documentNumber: null }),
    );
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByText(/még nincs hivatalos száma/);
    expect(
      screen.queryByRole("button", { name: "Előlegszámla készítése" }),
    ).toBeNull();
  });

  it("shows the chain of related documents from the server, and nothing for a lone document", async () => {
    api.detail.mockResolvedValue(
      detail({
        relatedDocuments: [
          {
            id: "p9",
            documentType: "PROFORMA",
            number: "D-9",
            status: "ISSUED",
            issueDate: "2026-09-20",
            grossAmount: "355600.0000",
            currency: "HUF",
            current: false,
            openable: true,
            cancelsId: null,
          },
          {
            id: "doc-1",
            documentType: "INVOICE",
            number: "AC-2026-001248",
            status: "ISSUED",
            issueDate: "2026-09-30",
            grossAmount: "355600.0000",
            currency: "HUF",
            current: true,
            openable: true,
            cancelsId: null,
          },
        ],
      }),
    );
    const { unmount } = render(
      <BillingDocumentDetailPage documentId="doc-1" />,
    );
    await screen.findByRole("heading", { level: 1, name: "AC-2026-001248" });
    expect(
      screen.getByRole("link", { name: "Díjbekérő · D-9" }),
    ).toBeInTheDocument();
    unmount();

    api.detail.mockResolvedValue(detail({ relatedDocuments: [] }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("heading", { level: 1, name: "AC-2026-001248" });
    expect(
      screen.queryByRole("list", { name: "Kapcsolódó bizonylatok" }),
    ).toBeNull();
  });
});

/*
  A MÁSOLÁS ÚJ VÁZLATBA (os-szamla-masolas). MI PIROSÍT: ha a gomb vázlaton,
  végszámlán vagy a másolhatatlan típuson is megjelenik; ha nem a MÁSOLAT
  vázlatának szerkesztőjére visz (hanem az eredetire); ha a hiba elnyelődik.
*/
describe("copying an issued document into a new draft", () => {
  it("the page leads back to the outgoing invoices list (Luca)", async () => {
    api.detail.mockResolvedValue(detail());
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByRole("link", { name: "Számlák" }),
    ).toHaveAttribute("href", "/penzugy/szamlazas");
  });

  it("an issued invoice offers it, and the new draft opens in the editor", async () => {
    api.detail.mockResolvedValue(detail());
    api.copy.mockResolvedValue(detail({ id: "doc-copy", status: "DRAFT" }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(
      await screen.findByRole("button", { name: "Másolás új vázlatba" }),
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/penzugy/szamlazas/doc-copy/szerkesztes",
      ),
    );
    expect(api.copy).toHaveBeenCalledWith("token-1", "doc-1");
  });

  it("is not offered on a draft or on a final invoice", async () => {
    api.detail.mockResolvedValue(
      detail({ status: "DRAFT", documentNumber: null }),
    );
    const first = render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByText(/még nincs hivatalos száma/);
    await openMore();
    expect(
      screen.queryByRole("button", { name: "Másolás új vázlatba" }),
    ).toBeNull();
    first.unmount();

    api.detail.mockResolvedValue(detail({ documentType: "FINAL_INVOICE" }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("button", { name: "PDF letöltése" });
    await openMore();
    expect(
      screen.queryByRole("button", { name: "Másolás új vázlatba" }),
    ).toBeNull();
  });

  it("says why when the copy fails, and stays on the page", async () => {
    api.detail.mockResolvedValue(detail());
    api.copy.mockRejectedValue(new Error("A bizonylatnak nincs partnere."));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await openMore();
    fireEvent.click(
      await screen.findByRole("button", { name: "Másolás új vázlatba" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A bizonylatnak nincs partnere.",
    );
    expect(navigation.push).not.toHaveBeenCalled();
  });
});

describe("a document waiting for checking (ISSUING)", () => {
  it("offers the check to the finance right and says what it does", async () => {
    api.detail.mockResolvedValue(detail({ status: "ISSUING" }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("A kiállítás ellenőrzésre vár"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Kiállítás ellenőrzése" }),
    ).toBeEnabled();
    expect(api.issuingCheck).not.toHaveBeenCalled();
  });

  it("without the finance right it only says it waits", async () => {
    auth.role = "SALES" as UserRole;
    api.detail.mockResolvedValue(detail({ status: "ISSUING" }));
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    expect(
      await screen.findByText("A kiállítás ellenőrzésre vár"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Kiállítás ellenőrzése" }),
    ).toBeNull();
  });

  it("an issued document shows no such panel", async () => {
    api.detail.mockResolvedValue(detail());
    render(<BillingDocumentDetailPage documentId="doc-1" />);
    await screen.findByRole("button", { name: "PDF letöltése" });
    expect(screen.queryByText("A kiállítás ellenőrzésre vár")).toBeNull();
  });
});

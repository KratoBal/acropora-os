import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  CUSTOMER_LIST_PAGE_SIZE,
  type BillingDocumentDetail,
  type Session,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { BillingDocumentEditor } from "./billing-document-editor";
import { BILLING_LIST_PATH } from "./billing-document-table";
import {
  readPosInvoiceHandoff,
  writePosInvoiceHandoff,
} from "./pos-invoice-handoff";
import {
  readContractInvoiceHandoff,
  writeContractInvoiceHandoff,
} from "./contract-invoice-handoff";

/**
 * A SZÁMLÁZÁSI SZERKESZTŐ (Számlázás v0.1, brief 35. pont UI QA): a típus
 * szerint változó cím, összesítő, gomb és mezők; a típusváltás nem töröl; a
 * tételmegjegyzés megmarad; a mentés a szerver szerződését küldi; a
 * véglegesítő gombok tiltottak, amíg a kiállítás nincs bekötve.
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  usePathname: () => "/penzugy/szamlazas/uj",
  useSearchParams: () => new URLSearchParams(),
}));

const api = vi.hoisted(() => ({
  posSale: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  detail: vi.fn(),
  issue: vi.fn(),
  issueSummary: vi.fn(),
  preview: vi.fn(),
  email: vi.fn(),
  pdf: vi.fn(),
  emailDraft: vi.fn(),
  templateDraft: vi.fn(),
  storno: vi.fn(),
  stornoPdf: vi.fn(),
  deleteDraft: vi.fn(),
  refreshFinalLines: vi.fn(),
}));
vi.mock("@/lib/api/billing-documents", () => ({ billingDocumentsApi: api }));

/* the server's issue summary (card 7ba97e0d): what the confirmation window shows */
const SUMMARY = {
  buyerName: "Kitalált Vevő Kft.",
  buyerAddress: "1011 Budapest, Fő utca 1.",
  buyerTaxNumber: "12345678-2-42",
  buyerEuTaxNumber: null,
  issueDate: "2026-11-11",
  fulfillmentDate: "2026-11-05",
  dueDate: "2026-11-19",
  paymentMethod: "Átutalás",
  showsPaymentFields: true,
  dueDateFollowsIssueDate: false,
  fingerprint: "f".repeat(64),
};
const CONFIRMED = {
  issueDate: SUMMARY.issueDate,
  fulfillmentDate: SUMMARY.fulfillmentDate,
  dueDate: SUMMARY.dueDate,
  fingerprint: SUMMARY.fingerprint,
};
/** The confirmation window, once the summary is in (its buttons wait for it). */
async function readyDialog() {
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText(SUMMARY.buyerName);
  return within(dialog);
}
/* a drawer nyitásakor a képtár töltődik; itt üres, hálózat nélkül */
vi.mock("@/lib/api/mail-images", () => ({
  mailImagesApi: {
    list: vi.fn().mockResolvedValue([]),
    upload: vi.fn(),
    content: vi.fn(),
  },
}));

const customers = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn() }));
vi.mock("@/lib/api/customers", () => ({ customersApi: customers }));
const products = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn() }));
vi.mock("@/lib/api/products", () => ({ productApi: products }));

const session: Session = {
  id: "s",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "u",
    email: "u@acropora.local",
    displayName: "U",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));

function detailFrom(body: Record<string, unknown>, id: string) {
  return {
    id,
    status: "DRAFT",
    emailStatus: "PENDING",
    documentNumber: null,
    documentType: body.documentType,
    invoiceFormat: body.invoiceFormat,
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
    fulfillmentDate: body.fulfillmentDate,
    dueDate: body.dueDate,
    paymentMethod: body.paymentMethod,
    currency: body.currency,
    language: body.language,
    reference: body.reference,
    note: body.note,
    sourceType: "MANUAL",
    sourceId: null,
    // A szerver a beküldött sorokat adja vissza, saját azonosítóval.
    lines: (body.lines as Record<string, unknown>[]).map((line, index) => ({
      ...line,
      id: `line-${index + 1}`,
      kind: "ITEM",
      parentLineId: null,
      netAmount: "0.0000",
      vatAmount: "0.0000",
      grossAmount: "0.0000",
    })),
    totals: {
      netAmount: "0.0000",
      vatAmount: "0.0000",
      grossAmount: "0.0000",
      byVatRate: [],
    },
    createdAt: "2026-09-30T10:00:00.000Z",
    updatedAt: "2026-09-30T10:05:00.000Z",
  } as unknown as BillingDocumentDetail;
}

beforeEach(() => {
  products.list.mockReset().mockResolvedValue({ items: [] });
  products.detail.mockReset();
  navigation.replace.mockReset();
  api.create
    .mockReset()
    .mockImplementation(async (_token, body) => detailFrom(body, body.id));
  api.update
    .mockReset()
    .mockImplementation(async (_token, id, body) => detailFrom(body, id));
  api.issue.mockReset();
  api.issueSummary.mockReset().mockResolvedValue(SUMMARY);
  api.preview.mockReset();
  api.email.mockReset();
  api.pdf.mockReset();
  api.storno.mockReset();
  api.stornoPdf.mockReset();
  // A LEVELEZÉS OLDAL SABLONJA (nautilus #1293): ez megy ki, amíg a levélhez
  // senki nem nyúlt.
  api.emailDraft.mockReset();
  api.templateDraft.mockReset().mockResolvedValue({
    source: "stored",
    subject: "Sablon – {{document_number}}",
    body: "Kedves {{customer_name}}! A(z) {{document_number}} számla csatolva.",
    variables: [],
  });
  customers.list.mockReset().mockResolvedValue({
    items: [
      {
        id: "cust-1",
        customerNumber: "V-1",
        displayName: "Állatkert",
        companyName: "Fővárosi Állat- és Növénykert",
        address: "1146 Budapest, Állatkerti krt. 6-12.",
      },
    ],
  });
  customers.detail.mockReset().mockResolvedValue({
    id: "cust-1",
    customerNumber: "V-1",
    displayName: "Állatkert",
    companyName: "Fővárosi Állat- és Növénykert",
    email: "szamlazas@partner.hu",
    taxNumber: "12345678-2-42",
    address: "1146 Budapest, Állatkerti krt. 6-12.",
  });
});

const radio = (name: string) => screen.getByRole("radio", { name });
const summary = () =>
  screen.getByRole("heading", { name: /összesen$/ }).closest("section")!;

async function pickPartner() {
  fireEvent.change(screen.getByLabelText("Partner keresése"), {
    target: { value: "Állat" },
  });
  fireEvent.click(
    await screen.findByRole("button", { name: /Fővárosi Állat/ }),
  );
  await screen.findByText(/Adószám: 12345678-2-42/);
}

function addLine(description: string, quantity: string, unitNet: string) {
  fireEvent.click(screen.getByRole("button", { name: "Egyedi tétel" }));
  const index = screen.getAllByLabelText(/tétel megnevezése$/).length;
  fireEvent.change(screen.getByLabelText(`${index}. tétel megnevezése`), {
    target: { value: description },
  });
  fireEvent.change(screen.getByLabelText(`${description} mennyisége`), {
    target: { value: quantity },
  });
  fireEvent.change(screen.getByLabelText(`${description} nettó egységára`), {
    target: { value: unitNet },
  });
}

/*
  AZ ELMENTETLEN VÁLTOZÁS ŐRE (acrobot 62936, barracuda #3034): a szerkesztőnek nincs automatikus mentése, a belső hivatkozásos kilépés eddig jelzés
  nélkül elvitte a beírt tételeket. MI PIROSÍT: ha egy üres, érintetlen szerkesztő kérdez; ha a beírt tétel után a kilépés nem kérdez; ha a mentés
  után is kérdez (a tárolt vázlat a mostani tartalom); ha a megerősítés nem visz el a kért címre.
*/
describe("BillingDocumentEditor unsaved changes", () => {
  const LEAVE = "Kilépsz a mentetlen változtatásokkal?";
  function renderWithLink() {
    navigation.push.mockReset();
    render(
      <>
        <BillingDocumentEditor />
        <a
          href="/penzugy/szamlazas"
          onClick={(event) => event.preventDefault()}
        >
          Kilépő link
        </a>
      </>,
    );
  }

  it("an untouched editor lets the user leave without a question", () => {
    renderWithLink();
    fireEvent.click(screen.getByRole("link", { name: "Kilépő link" }));
    expect(screen.queryByText(LEAVE)).toBeNull();
  });

  it("after a line is typed, leaving asks, and the confirmation goes where the link pointed", async () => {
    renderWithLink();
    addLine("Munkadíj", "1", "280000");
    fireEvent.click(screen.getByRole("link", { name: "Kilépő link" }));
    expect(await screen.findByText(LEAVE)).toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Kilépés mentés nélkül" }),
    );
    expect(navigation.push).toHaveBeenCalledWith("/penzugy/szamlazas");
  });

  // a kiállítás megerősítése előbb elmenti a vázlatot, és csak az időbélyegét írja az állapotba: az sem szerkesztés
  it("after the issue confirmation saved the draft, leaving does not ask", async () => {
    renderWithLink();
    fireEvent.click(radio("Papír alapú"));
    await pickPartner();
    addLine("Munkadíj", "1", "280000");
    fireEvent.click(screen.getByRole("button", { name: "Számla kiállítása" }));
    await waitFor(() => expect(api.issueSummary).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole("link", { name: "Kilépő link" }));
    expect(
      screen.queryByText("Kilépsz a mentetlen változtatásokkal?"),
    ).toBeNull();
  });

  it("after the draft is saved, leaving does not ask", async () => {
    renderWithLink();
    addLine("Munkadíj", "1", "280000");
    await pickPartner();
    fireEvent.click(
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    await screen.findByText(/Mentve/);
    // az állapotcsere utáni hatás is lefut, mielőtt kattintunk (különben a negatív állítás üres lenne)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.click(screen.getByRole("link", { name: "Kilépő link" }));
    expect(screen.queryByText(LEAVE)).toBeNull();
  });
});

describe("BillingDocumentEditor", () => {
  it("steps back to the invoice list with the shared arrow link", () => {
    render(<BillingDocumentEditor />);
    const back = screen.getByRole("link", { name: "Számlák" });
    expect(back.getAttribute("href")).toBe("/penzugy/szamlazas");
  });

  it("defaults: Számla, E-számla, the invoice title, summary and disabled issue button", () => {
    render(<BillingDocumentEditor />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Új számla" }),
    ).toBeInTheDocument();
    expect(radio("Számla")).toBeChecked();
    expect(radio("E-számla")).toBeChecked();
    expect(within(summary()).getByText("Számla összesen")).toBeInTheDocument();
    const issue = screen.getByRole("button", { name: "Kiállítás és kiküldés" });
    expect(issue).toBeDisabled();
  });

  /*
    A TÍPUSVÁLTÁS ÜRES VEVŐVEL (éles hiba, Balázs 2026-12-16 08:37 UTC): az új számlán, partner és tétel nélkül, Átutalás,
    HUF, E-számla mellett a Díjbekérőre váltás az egész lapot összeomlasztotta. A típus a kiküldési levél változóit
    cseréli, a levél szerkesztője ettől újra létrejön, és a régi, megsemmisített példányt olvasta (`packages/ui`
    rich-text-editor). MI PIROSÍT: ha bármelyik új bizonylaton választható váltás (oda és vissza) dob, vagy a lap nem a választott típus címét mutatja.
  */
  it.each([
    ["Díjbekérő", "Új díjbekérő"],
    ["Előlegszámla", "Új előlegszámla"],
    ["Szállítólevél", "Új szállítólevél"],
  ])(
    "switching an empty new invoice to %s and back keeps the page (no customer, no line)",
    (tipus, cim) => {
      render(<BillingDocumentEditor />);
      expect(radio("E-számla")).toBeChecked();
      fireEvent.click(radio(tipus));
      expect(
        screen.getByRole("heading", { level: 1, name: cim }),
      ).toBeInTheDocument();
      fireEvent.click(radio("Számla"));
      expect(
        screen.getByRole("heading", { level: 1, name: "Új számla" }),
      ).toBeInTheDocument();
    },
  );

  /*
    A TÍPUS VÁLTÁSA (brief 23-26., 35. pont). MI PIROSÍT: ha a cím, az
    összesítő vagy a gomb nem követi a típust; ha a szállítólevélen maradna
    formátum- vagy fizetési mező; ha a visszaváltás elvesztené a kitöltött
    értéket vagy a tételmegjegyzést.
  */
  it("a delivery note: its own title, summary and button, no format or payment fields, nothing lost on the way back", () => {
    render(<BillingDocumentEditor />);
    addLine("Munkadíj", "1", "280000");
    fireEvent.change(screen.getByLabelText("Munkadíj megjegyzése"), {
      target: { value: "Szeptember havi átalány" },
    });
    fireEvent.change(screen.getByLabelText("Fizetési mód"), {
      target: { value: "Készpénz" },
    });

    fireEvent.click(radio("Szállítólevél"));
    expect(
      screen.getByRole("heading", { level: 1, name: "Új szállítólevél" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "E-számla" })).toBeNull();
    // A csoport maga sem áll ott üresen: helyette a magyarázó mondat.
    expect(screen.queryByRole("group", { name: /Formátum/ })).toBeNull();
    expect(
      screen.getByText("A szállítólevél formátuma nem választható."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Fizetési mód")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "fizetési határidő, fizetési mód",
    );
    expect(
      within(summary()).getByText("Szállítólevél összesen"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Szállítólevél kiállítása" }),
    ).toBeDisabled();
    expect(screen.queryByText("Kiküldési e-mail")).toBeNull();

    fireEvent.click(radio("Számla"));
    expect(
      (screen.getByLabelText("Fizetési mód") as HTMLSelectElement).value,
    ).toBe("Készpénz");
    expect(
      (screen.getByLabelText("Munkadíj megjegyzése") as HTMLInputElement).value,
    ).toBe("Szeptember havi átalány");
  });

  /*
    AZ UTÁNVÉT (Luca kérése, 2026-10-14). MI PIROSÍT: ha a választóban nincs
    „Utánvét”, vagy a vázlat nem ezzel a szöveggel megy a szerverre (a
    Számlázz.hu ezt írja ki, és a kifizetettség ebből tudja, hogy a pénz később jön).
  */
  it("WEB-INVOICE-COD: cash on delivery can be chosen and is saved as Utánvét", async () => {
    render(<BillingDocumentEditor />);
    addLine("Munkadíj", "1", "280000");
    await pickPartner();
    const method = screen.getByLabelText("Fizetési mód") as HTMLSelectElement;
    expect(Array.from(method.options).map((option) => option.value)).toContain(
      "Utánvét",
    );
    fireEvent.change(method, { target: { value: "Utánvét" } });
    fireEvent.click(
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const [, created] = api.create.mock.calls[0]!;
    expect(created.paymentMethod, "WEB-INVOICE-COD").toBe("Utánvét");
  });

  it("paper: the plain issue button, and the e-mail is optional", () => {
    render(<BillingDocumentEditor />);
    fireEvent.click(radio("Papír alapú"));
    expect(
      screen.getByRole("button", { name: "Számla kiállítása" }),
    ).toBeDisabled();
    expect(
      screen.getByText("Nem kötelező; kiállítás után is elküldhető."),
    ).toBeInTheDocument();
  });

  it("counts the lines live, with the discount as its own negative line", () => {
    render(<BillingDocumentEditor />);
    addLine("Munkadíj", "2", "30000");
    fireEvent.change(screen.getByLabelText("Munkadíj kedvezménye (%)"), {
      target: { value: "10" },
    });
    expect(
      screen.getByText(/Kedvezmény \(10%\), külön negatív sorként/),
    ).toBeInTheDocument();
    const totals = within(summary());
    // 60 000 - 6 000 = 54 000 nettó, 27% ÁFA = 14 580, bruttó 68 580
    expect(totals.getByText("Bruttó").nextSibling).toHaveTextContent(
      /68\s580\sFt/,
    );
  });

  /*
    A PÉNZTÁR KOSARA (kártya cdc2771b): az Új számla a kosár tételsoraival
    nyílik, a vevő üres marad (azt a kezelő választja). MI PIROSÍT: ha a sorok
    nem töltődnek be, ha a termék, a változat, a kulcs vagy a bruttó elveszne,
    vagy ha a vevő magától kitöltődne.
  */
  /*
    KÁRTYA ff52b935 (barracuda, #1729): ahol a böngésző a webhely-adatot tiltja,
    a tár olvasása dob. MI PIROSÍT: a kosár-kulccsal nyitott szerkesztő elszáll,
    vagy az első mentés (a vázlat már létrejött a szerveren) "nem sikerült"
    hibát mutat és nem vált útra, mert a kulcs törlése dobott.
  */
  it("with site data blocked, a cart key opens the editor and the first save is not reported as failed", async () => {
    const blocked = vi
      .spyOn(window, "sessionStorage", "get")
      .mockImplementation(() => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      });
    try {
      render(<BillingDocumentEditor posHandoffKey="cart-key" />);
      await pickPartner();
      addLine("Munkadíj", "1", "280000");
      fireEvent.click(
        screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
      );
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(navigation.replace).toHaveBeenCalledTimes(1));
      expect(screen.queryByText(/insecure/)).toBeNull();
      expect(screen.queryByText(/A vázlat mentése nem sikerült/)).toBeNull();
    } finally {
      blocked.mockRestore();
    }
  });

  it("prefills the lines from the POS cart, leaving the customer to pick", async () => {
    window.sessionStorage.clear();
    products.detail.mockResolvedValue({
      variants: [
        { id: "variant-1", sku: "RS-RM500", name: null, isActive: true },
      ],
    });
    const key = writePosInvoiceHandoff(
      () => window.sessionStorage,
      [
        {
          productId: "product-1",
          variantId: "variant-1",
          sku: "RS-RM500",
          productName: "Red Sea ReefMat 500",
          unit: "db",
          quantity: 2,
          vatRatePercent: "27",
          lineGross: 35856,
        },
      ],
    );
    render(<BillingDocumentEditor posHandoffKey={key!} />);

    expect(
      await screen.findByDisplayValue("Red Sea ReefMat 500"),
    ).toBeInTheDocument();
    expect(screen.getByText(/RS-RM500 · termék/)).toBeInTheDocument();
    expect(within(summary()).getByText("Bruttó").nextSibling).toHaveTextContent(
      /35\s856\sFt/,
    );
    const save = () =>
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ });
    expect(save()).toBeDisabled();

    await pickPartner();
    fireEvent.click(save());
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const [, created] = api.create.mock.calls[0]!;
    expect(created.customerId).toBe("cust-1");
    expect(created.lines).toEqual([
      expect.objectContaining({
        productId: "product-1",
        variantId: "variant-1",
        description: "Red Sea ReefMat 500",
        quantity: "2",
        unit: "db",
        vatRatePercent: "27",
        discountPercent: null,
      }),
    ]);
    // az első mentés után a kosár nem nyílik újra (barracuda, #1642)
    expect(readPosInvoiceHandoff(() => window.sessionStorage, key!)).toBeNull();
  });

  /*
    THE INVOICE OF A RECORDED TILL SALE (card 159ffef1). WHAT TURNS IT RED: the draft goes out as MANUAL or without the sale's id (its
    issue would take the goods off the stock a second time), also when the sale did not load; the lines are not at the paid price; the
    sale's customer, day, payment or number is missing; another document type can be chosen; the page does not say the stock is done.
  */
  const posSale = {
    saleId: "sale-1",
    orderNumber: "POS-20261223-1",
    customerId: "cust-1",
    soldOn: "2026-12-20",
    paymentMethod: "CARD",
    lines: [
      {
        productId: "product-1",
        variantId: "variant-1",
        sku: "RS-RM500",
        description: "Red Sea ReefMat 500",
        quantity: "2",
        unit: "db",
        vatRatePercent: "27",
        lineGross: "35856",
      },
      {
        productId: null,
        variantId: null,
        sku: "KÉZI",
        description: "Tömlő",
        quantity: "1.5",
        unit: "m",
        vatRatePercent: "27",
        lineGross: "738",
      },
    ],
    loyaltyLines: [],
    invoice: null,
    draft: null,
    refusal: null,
  };

  it("WEB-INVOICE-FROM-SALE: a till sale fills the invoice at the paid price and stays its source", async () => {
    products.detail.mockResolvedValue({
      variants: [
        { id: "variant-1", sku: "RS-RM500", name: null, isActive: true },
      ],
    });
    // a sale long past: eight days after it is never the day this test runs on
    api.posSale.mockResolvedValue({ ...posSale, soldOn: "2020-01-10" });
    const now = new Date();
    const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
      .toISOString()
      .slice(0, 10);
    render(<BillingDocumentEditor posSaleId="sale-1" />);
    await screen.findByText(/Adószám: 12345678-2-42/);
    expect(api.posSale.mock.calls[0]?.[1]).toBe("sale-1");
    expect(within(summary()).getByText("Bruttó").nextSibling).toHaveTextContent(
      /36\s594\sFt/,
    );
    expect(
      screen.getByText(/A készletet az eladás már levonta/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Díjbekérő" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const [, created] = api.create.mock.calls[0]!;
    expect(created).toMatchObject({
      documentType: "INVOICE",
      sourceType: "POS_TRANSACTION",
      sourceId: "sale-1",
      reference: "POS-20261223-1",
      customerId: "cust-1",
      fulfillmentDate: "2020-01-10",
      paymentMethod: "Bankkártya",
      lines: [
        { productId: "product-1", variantId: "variant-1", quantity: "2" },
        { productId: null, description: "Tömlő", quantity: "1.5" },
      ],
    });
    // paid at the counter: due today, not eight days after the sale
    expect(created.dueDate).toBe(today);
  });

  it("WEB-INVOICE-FROM-SALE: the points it was paid with are on the invoice as a negative line, and the sum is the money", async () => {
    products.detail.mockResolvedValue({
      variants: [
        { id: "variant-1", sku: "RS-RM500", name: null, isActive: true },
      ],
    });
    api.posSale.mockResolvedValue({
      ...posSale,
      loyaltyLines: [
        {
          description: "Hűségpont kedvezmény (6594 pont)",
          unit: "db",
          unitNet: "-5192.13",
          vatRatePercent: "27",
        },
      ],
    });
    render(<BillingDocumentEditor posSaleId="sale-1" />);
    await screen.findByText(/Adószám: 12345678-2-42/);
    expect(within(summary()).getByText("Bruttó").nextSibling).toHaveTextContent(
      /30\s000\sFt/,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]![1].lines[2]).toMatchObject({
      productId: null,
      description: "Hűségpont kedvezmény (6594 pont)",
      quantity: "1",
      unit: "db",
      unitNet: "-5192.13",
      vatRatePercent: "27",
    });
  });

  it("WEB-INVOICE-FROM-SALE: a refused or unreadable sale says why, leaves no lines and stays a till sale's draft", async () => {
    api.posSale.mockResolvedValueOnce({
      ...posSale,
      refusal: "A(z) POS-20261223-1 eladásról már van számla (E-7).",
    });
    const refused = render(<BillingDocumentEditor posSaleId="sale-1" />);
    expect(
      await screen.findByText(/már van számla \(E-7\)/),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Red Sea ReefMat 500")).toBeNull();
    refused.unmount();

    api.posSale.mockRejectedValueOnce(new Error("Nincs kapcsolat."));
    render(<BillingDocumentEditor posSaleId="sale-1" />);
    expect(await screen.findByText("Nincs kapcsolat.")).toBeInTheDocument();
    await pickPartner();
    addLine("Só", "1", "1000");
    fireEvent.click(
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]![1]).toMatchObject({
      sourceType: "POS_TRANSACTION",
      sourceId: "sale-1",
      reference: null,
    });
  });

  /*
    A BESZERZÉSI SZERZŐDÉS SZÁMLÁJA (hétfői lista M4). MI PIROSÍT: ha a vevő
    nem töltődik be magától; ha a szerződés száma nem lesz hivatkozás; ha a
    tétel nem nettóval, a szerződés egységével nyílik; ha a csomag az első
    mentés után újra megnyílna.
  */
  it("WEB-INVOICE-FROM-CONTRACT: the purchase contract fills the customer, the reference and the lines", async () => {
    window.sessionStorage.clear();
    const key = writeContractInvoiceHandoff(() => window.sessionStorage, {
      contractId: "contract-2",
      customerId: "cust-1",
      contractNumber: "SZ2026/0000020",
      lines: [
        {
          description: "Tengeri só, 25 kg",
          quantity: "4.000000",
          unit: "zsák",
          unitNet: "18000.0000",
          vatRatePercent: "27.00",
        },
      ],
    });
    render(<BillingDocumentEditor contractHandoffKey={key!} />);
    await screen.findByText(/Adószám: 12345678-2-42/);
    expect(screen.getByDisplayValue("SZ2026/0000020")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const [, created] = api.create.mock.calls[0]!;
    expect(
      [
        customers.detail.mock.calls[0]?.[1],
        created.customerId,
        created.reference,
        [created.sourceType, created.sourceId],
        created.lines,
        readContractInvoiceHandoff(() => window.sessionStorage, key!),
      ],
      "WEB-INVOICE-FROM-CONTRACT",
    ).toEqual([
      "cust-1",
      "cust-1",
      "SZ2026/0000020",
      ["CONTRACT", "contract-2"],
      [
        expect.objectContaining({
          productId: null,
          description: "Tengeri só, 25 kg",
          quantity: "4",
          unit: "zsák",
          unitNet: "18000",
          vatRatePercent: "27",
        }),
      ],
      null,
    ]);
  });

  /*
    KEREKÍTÉS (barracuda, #1642): a pénztár a forintra kerekített sorokat adja
    át (5127 és 738, gombja 5 865 Ft-ot írt). A szerkesztő bruttó végösszege
    ugyanez, és egyik sor sem jelez eltérést a beírt bruttótól.
  */
  it("the POS total and the invoice total agree, with no line flagged", async () => {
    window.sessionStorage.clear();
    products.detail.mockResolvedValue({ variants: [] });
    const line = {
      unit: "db",
      vatRatePercent: "27",
    };
    const key = writePosInvoiceHandoff(
      () => window.sessionStorage,
      [
        {
          ...line,
          productId: "product-a",
          variantId: "variant-a",
          sku: "AF-1",
          productName: "Aqua Forest Pro",
          quantity: 3,
          lineGross: 5127,
        },
        {
          ...line,
          productId: "product-b",
          variantId: "variant-b",
          sku: "CM-1",
          productName: "Coral Mix",
          quantity: 1,
          lineGross: 738,
        },
      ],
    );
    render(<BillingDocumentEditor posHandoffKey={key!} />);

    expect(await screen.findByDisplayValue("Coral Mix")).toBeInTheDocument();
    expect(within(summary()).getByText("Bruttó").nextSibling).toHaveTextContent(
      /^5\s?865\sFt$/,
    );
    expect(screen.queryByText(/A beírt bruttó/)).not.toBeInTheDocument();
  });

  it("ignores an unknown POS key and opens empty", () => {
    window.sessionStorage.clear();
    render(<BillingDocumentEditor posHandoffKey="missing" />);
    expect(screen.queryAllByLabelText(/tétel megnevezése$/)).toHaveLength(0);
  });

  /*
    A MENTÉS A SZERZŐDÉST KÜLDI. MI PIROSÍT: ha a létrehozás nem a kliens
    azonosítójával menne, ha összeg kerülne a törzsbe, ha a második mentés
    megint létrehozna, vagy az ütközés-őr nélkül menne.
  */
  it("saves: create with the client id and no amounts, then update with the timestamp", async () => {
    render(<BillingDocumentEditor />);
    const save = () =>
      screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ });
    expect(save()).toBeDisabled();

    await pickPartner();
    addLine("Munkadíj", "1", "280000");
    fireEvent.click(save());
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    const [, created] = api.create.mock.calls[0]!;
    expect(created).toMatchObject({
      documentType: "INVOICE",
      invoiceFormat: "ELECTRONIC",
      customerId: "cust-1",
    });
    expect(typeof created.id).toBe("string");
    expect(JSON.stringify(created)).not.toMatch(/Amount|total/i);
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(
        `/penzugy/szamlazas/${created.id}/szerkesztes`,
      ),
    );

    fireEvent.click(save());
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const [, id, updated] = api.update.mock.calls[0]!;
    expect(id).toBe(created.id);
    expect(updated.expectedUpdatedAt).toBe("2026-09-30T10:05:00.000Z");
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  it("the e-mail drawer: variables go into the letter, the preview fills what is known, 'Kész' keeps the letter", async () => {
    render(<BillingDocumentEditor />);
    await pickPartner();
    fireEvent.click(
      screen.getByRole("button", { name: "E-mail szerkesztése" }),
    );
    const drawer = await screen.findByRole("dialog");
    expect(
      within(drawer).getByRole("heading", { name: "E-számla kiküldése" }),
    ).toBeInTheDocument();
    // SZÉLESEBB ÉS BELSŐ MARGÓVAL (Balázs a stage-en, 2026-09-30): a törzs a
    // fejléc px-6-ját kapja, a szöveg nem ér a panel széléhez.
    expect(drawer.className).toMatch(/max-w-\[640px\]/);
    expect(
      within(drawer).getByLabelText("Címzett").closest(".px-6"),
    ).not.toBeNull();
    expect(
      (within(drawer).getByLabelText("Címzett") as HTMLInputElement).value,
    ).toBe("szamlazas@partner.hu");

    // A TÖRZS FORMÁZOTT SZERKESZTŐ (nautilus #1301): a TipTap példányt a
    // saját parancsával állítjuk, ugyanúgy, mint a Levelezés oldal tesztjei.
    const editor = (
      within(drawer).getByLabelText("Levél tartalma") as HTMLElement & {
        editor: {
          getHTML(): string;
          commands: {
            setContent(html: string, o?: { emitUpdate?: boolean }): boolean;
            focus(position: "end"): boolean;
          };
        };
      }
    ).editor;
    await act(async () => {
      editor.commands.setContent("<p>Szia,</p>", { emitUpdate: true });
      editor.commands.focus("end");
    });
    fireEvent.click(
      within(drawer).getByRole("button", {
        name: "{{customer_name}} beszúrása",
      }),
    );
    // A VÁLTOZÓ ATOMKÉNT A LEVÉLBE KERÜL, a korábbi szöveg előtte marad.
    await waitFor(() =>
      expect(editor.getHTML()).toContain(
        'Szia,<span data-variable="customer_name">{{customer_name}}</span>',
      ),
    );
    fireEvent.click(
      within(drawer).getByRole("button", { name: "Levél előnézete" }),
    );
    const frame = within(drawer).getByTitle("Levél előnézete");
    expect(frame.getAttribute("sandbox")).toBe("");
    // az érték az atom helyére kerül, a korábbi szöveg előtte
    expect(frame.getAttribute("srcdoc")).toMatch(
      /<p>Szia,<span[^>]*>Fővárosi Állat- és Növénykert<\/span><\/p>/,
    );
    // A FIÓK CSAK A LEVELET ÁLLÍTJA BE (Balázs, 2026-10-06): „Kész” bezárja,
    // és a levél megmarad, amikor újra megnyitják
    expect(
      within(drawer).getByText(
        "A levelet a „Kiállítás és kiküldés” gomb küldi el.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole("button", { name: "Kész" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "E-mail szerkesztése" }),
    );
    const reopened = await screen.findByRole("dialog");
    // a fiók az előnézetnél nyílik újra: a megőrzött levél ott látszik
    expect(
      within(reopened).getByTitle("Levél előnézete").getAttribute("srcdoc"),
    ).toMatch(/<p>Szia,<span[^>]*>Fővárosi Állat- és Növénykert<\/span><\/p>/);
  });

  /*
    AZ ELŐNÉZET KIÁLLÍTÁS ELŐTT (os-szamla-elonezet). MI PIROSÍT: ha a gomb
    kiállítást indítana vagy megerősítést kérne; ha a mentés nélkül (a régi
    vázlatból) kérne előnézetet; ha a PDF nem a megnyitott lapra kerülne; ha
    egy hiba után nyitva maradna az üres lap, vagy a hiba nem látszana; ha
    hiányos adattal nyomható lenne.
  */
  describe("invoice preview", () => {
    const tab = { location: { href: "" }, close: vi.fn() };
    beforeEach(() => {
      tab.location.href = "";
      tab.close.mockReset();
      vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
      URL.createObjectURL = vi.fn(() => "blob:elonezet");
    });
    afterEach(() => vi.restoreAllMocks());

    async function readyDraft() {
      render(<BillingDocumentEditor />);
      fireEvent.click(radio("Papír alapú"));
      await pickPartner();
      addLine("Munkadíj", "1", "280000");
    }

    it("is disabled until the data is complete, and says why", () => {
      render(<BillingDocumentEditor />);
      // az élő előnézetnek nem biztos, hogy van MINTA felirata: a gomb mellett áll, hogy nem számla
      expect(
        screen.getByText(/nem számla, számot nem kap, és nem tárolódik/),
      ).toBeInTheDocument();
      const button = screen.getByRole("button", { name: "Előnézet" });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute(
        "title",
        "Előnézet előtt töltsd ki a hiányzó adatokat.",
      );
    });

    /*
      ELŐNÉZET, UTÁNA AZONNAL KIÁLLÍTÁS (éles kapu, barracuda 3.8, 2026-12-16; a teszt OS-en reprodukálva): az előnézet mentése még
      úton volt, amikor a kiállítás a saját mentését elindította, ugyanazzal a régi időbélyeggel, és a szerver a másodikat 409-cel
      elutasította. MI PIROSÍT: a két mentés egyszerre fut, vagy a második nem az elsőtől kapott időbélyeget viszi; a megerősítő
      ablak "időközben más is mentette" hibával áll meg.
    */
    it("a preview and an immediate issue save one after the other, the second with the first's timestamp", async () => {
      // a szerver: minden mentés új időbélyeget ad, egy régire 409-cel felel; az előnézet mentése késik
      let serverAt = "";
      let tick = 0;
      let releaseFirst: () => void = () => undefined;
      api.create.mockImplementation(async (_token, body) => {
        serverAt = `2026-12-16T11:00:0${tick++}.000Z`;
        return { ...detailFrom(body, body.id), updatedAt: serverAt };
      });
      api.update.mockImplementation(async (_token, id, body) => {
        if (tick === 1)
          await new Promise<void>((resolve) => (releaseFirst = resolve));
        if (body.expectedUpdatedAt !== serverAt)
          throw new Error(
            "A bizonylatot időközben más is mentette. Töltsd újra, és nézd meg, mi változott.",
          );
        serverAt = `2026-12-16T11:00:0${tick++}.000Z`;
        return { ...detailFrom(body, id), updatedAt: serverAt };
      });
      api.preview.mockResolvedValue(new Blob(["%PDF"]));
      await readyDraft();
      fireEvent.click(screen.getByRole("button", { name: "Vázlat mentése" }));
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      await screen.findByText(/^Mentve/);
      fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
      await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      releaseFirst();
      const dialog = await readyDialog();
      expect(api.update).toHaveBeenCalledTimes(2);
      expect(api.update.mock.calls[1]![2].expectedUpdatedAt).toBe(
        "2026-12-16T11:00:01.000Z",
      );
      expect(
        dialog.queryByText(/időközben más is mentette/),
      ).not.toBeInTheDocument();
    });

    it("saves the draft, asks the server for the preview of the saved id and opens it in the tab, without issuing", async () => {
      api.preview.mockResolvedValue(new Blob(["%PDF"]));
      await readyDraft();
      fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
      await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1));
      const [, created] = api.create.mock.calls[0]!;
      expect(api.preview).toHaveBeenCalledWith("token-1", created.id);
      expect(api.create.mock.invocationCallOrder[0]!).toBeLessThan(
        api.preview.mock.invocationCallOrder[0]!,
      );
      await waitFor(() => expect(tab.location.href).toBe("blob:elonezet"));
      // nem kiállítás: se megerősítés, se hívás, a bizonylat vázlat marad
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(api.issue).not.toHaveBeenCalled();
      expect(screen.queryByText(/^Kiállítva:/)).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      ).toBeEnabled();
    });

    it("shows the server's sentence under the preview's OWN title (the save succeeded) and closes the empty tab when the preview fails", async () => {
      api.preview.mockRejectedValue(
        new Error("Az előnézet ezen a szerveren nincs bekapcsolva."),
      );
      await readyDraft();
      fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Az előnézet nem készült el");
      expect(alert).toHaveTextContent(
        "Az előnézet ezen a szerveren nincs bekapcsolva.",
      );
      // the draft WAS saved: the box must not say that the save failed
      expect(alert).not.toHaveTextContent("A mentés nem sikerült");
      expect(api.create).toHaveBeenCalledTimes(1);
      expect(tab.close).toHaveBeenCalledTimes(1);
      expect(tab.location.href).toBe("");
    });

    it("the preview's error goes away with the next save, and a failed save keeps the save's title", async () => {
      api.preview.mockRejectedValue(
        new Error("A partnernek nincs számlázási címe."),
      );
      await readyDraft();
      fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
      expect(
        await screen.findByText("Az előnézet nem készült el"),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /Vázlat mentése/ }));
      await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.queryByText("Az előnézet nem készült el")).toBeNull(),
      );
    });

    it("asks for no preview when the save fails, and the box says the SAVE failed", async () => {
      api.create.mockRejectedValue(new Error("Az adatbázis nem érhető el."));
      await readyDraft();
      fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("A mentés nem sikerült");
      expect(alert).toHaveTextContent("Az adatbázis nem érhető el.");
      expect(alert).not.toHaveTextContent("Az előnézet nem készült el");
      expect(api.preview).not.toHaveBeenCalled();
      expect(tab.close).toHaveBeenCalledTimes(1);
    });
  });

  /*
    A KIÁLLÍTÁS (#1279). MI PIROSÍT: ha a gomb megerősítés nélkül állítana ki,
    ha a kiállítás a mentés nélkül (a régi időbélyeggel) menne, ha az e-számla
    a kiküldés nélkül kiállíthatóvá válna, vagy ha egy elutasítás után a vázlat
    csak olvashatóvá válna.
  */
  describe("issuing", () => {
    async function readyPaperInvoice() {
      render(<BillingDocumentEditor />);
      fireEvent.click(radio("Papír alapú"));
      await pickPartner();
      addLine("Munkadíj", "1", "280000");
    }

    it("a paper invoice: confirm, then save and issue with the fresh timestamp, then read-only with the number", async () => {
      api.issue.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        documentNumber: "AC-2026-000001",
      }));
      await readyPaperInvoice();
      const button = screen.getByRole("button", { name: "Számla kiállítása" });
      expect(button).toBeEnabled();
      fireEvent.click(button);
      expect(api.issue).not.toHaveBeenCalled();
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText(SUMMARY.buyerName);
      // Balázs kérdése, betű szerint (hétfői lista M1)
      expect(dialog).toHaveTextContent("Biztos, hogy kiállítod a számlát?");
      expect(dialog).toHaveTextContent("valódi számla készül a Számlázz.hu-n");
      expect(
        within(dialog).getByRole("button", { name: "Mégsem" }),
      ).toBeEnabled();

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Kiállítom" }),
      );
      await waitFor(() => expect(api.issue).toHaveBeenCalledTimes(1));
      const [, created] = api.create.mock.calls[0]!;
      expect(api.issue).toHaveBeenCalledWith(
        "token-1",
        created.id,
        "2026-09-30T10:05:00.000Z",
        CONFIRMED,
      );
      expect(
        await screen.findByText("Kiállítva: AC-2026-000001"),
      ).toBeInTheDocument();
      expect(screen.getByText("Csak olvasható")).toBeInTheDocument();
      // A PAPÍR SZÁMLA LEVELE NEM KÖTELEZŐ: a kiállítás nem küld magától.
      expect(api.email).not.toHaveBeenCalled();
    });

    /*
      A MEGERŐSÍTŐ ABLAK (kártya 7ba97e0d, Balázs 2026-11-11 11:12-11:20). MI PIROSÍT: ha az ablak nem a szerver
      összesítőjét mutatja; ha a javított dátumok nem a kiállításba mennek; ha kártyás fizetésnél a határidő
      külön állítható; ha a bejelölt „Elküldöm e-mailben” nem az ablakban álló címre küld, vagy a jelöletlen küld;
      ha az e-számla kiküldése kikapcsolható; ha egy elutasított összesítő mellett kiállítható.
    */
    const issuedPaperInvoice = () =>
      api.issue.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "NOT_REQUIRED",
        documentNumber: "AC-2026-000009",
      }));

    it("the window shows the server's summary, and the edited dates go into the issue", async () => {
      issuedPaperInvoice();
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const dialog = await readyDialog();
      for (const text of [
        SUMMARY.buyerAddress,
        SUMMARY.buyerTaxNumber,
        SUMMARY.paymentMethod,
      ])
        expect(screen.getByRole("dialog")).toHaveTextContent(text);
      expect(api.issueSummary).toHaveBeenCalledWith(
        "token-1",
        api.create.mock.calls[0]![1].id,
      );
      fireEvent.change(dialog.getByLabelText("Számla kelte"), {
        target: { value: "2026-11-10" },
      });
      fireEvent.change(dialog.getByLabelText("Teljesítés ideje"), {
        target: { value: "2026-11-03" },
      });
      fireEvent.change(dialog.getByLabelText("Fizetési határidő"), {
        target: { value: "2026-11-25" },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Kiállítom" }));
      await waitFor(() => expect(api.issue).toHaveBeenCalledTimes(1));
      expect(api.issue.mock.calls[0]![3]).toEqual({
        issueDate: "2026-11-10",
        fulfillmentDate: "2026-11-03",
        dueDate: "2026-11-25",
        fingerprint: SUMMARY.fingerprint,
      });
    });

    it("a date the rule refuses keeps the button off and says why", async () => {
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const dialog = await readyDialog();
      fireEvent.change(dialog.getByLabelText("Fizetési határidő"), {
        target: { value: "2026-11-01" },
      });
      expect(dialog.getByRole("alert")).toHaveTextContent(
        "A fizetési határidő nem lehet korábbi a számla kelténél.",
      );
      expect(dialog.getByRole("button", { name: "Kiállítom" })).toBeDisabled();
    });

    it("a card payment: the due date follows the issue date and cannot be set apart", async () => {
      issuedPaperInvoice();
      api.issueSummary.mockResolvedValue({
        ...SUMMARY,
        paymentMethod: "Bankkártya",
        dueDateFollowsIssueDate: true,
      });
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const dialog = await readyDialog();
      expect(dialog.getByLabelText("Fizetési határidő")).toBeDisabled();
      fireEvent.change(dialog.getByLabelText("Számla kelte"), {
        target: { value: "2026-11-09" },
      });
      // the locked field shows the issue date (in the field's display form)
      expect(
        (dialog.getByLabelText("Fizetési határidő") as HTMLInputElement).value,
      ).toBe("2026. 11. 09.");
      fireEvent.click(dialog.getByRole("button", { name: "Kiállítom" }));
      await waitFor(() => expect(api.issue).toHaveBeenCalledTimes(1));
      expect(api.issue.mock.calls[0]![3].dueDate).toBe("2026-11-09");
    });

    it('"Elküldöm e-mailben" checked: the issued invoice goes to the address the window shows; unchecked: it does not', async () => {
      issuedPaperInvoice();
      api.email.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "SENT",
        documentNumber: "AC-2026-000009",
      }));
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const dialog = await readyDialog();
      expect(screen.getByRole("dialog")).toHaveTextContent(
        "szamlazas@partner.hu",
      );
      const send = dialog.getByLabelText(
        "Elküldöm e-mailben",
      ) as HTMLInputElement;
      expect([send.checked, send.disabled]).toEqual([false, false]);
      fireEvent.click(send);
      fireEvent.click(dialog.getByRole("button", { name: "Kiállítom" }));
      await waitFor(() => expect(api.email).toHaveBeenCalledTimes(1));
      expect(api.email.mock.calls[0]![2]).toMatchObject({
        mode: "SEND",
        to: ["szamlazas@partner.hu"],
      });
    });

    it("an e-invoice: the sending is part of the issue and cannot be unchecked", async () => {
      await readyEInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Kiállítás és kiküldés" }),
      );
      const dialog = await readyDialog();
      const send = dialog.getByLabelText(
        "Elküldöm e-mailben",
      ) as HTMLInputElement;
      expect([send.checked, send.disabled]).toEqual([true, true]);
    });

    it("a summary the server refuses shows its reason, and nothing is issued", async () => {
      api.issueSummary.mockRejectedValue(
        new Error(
          "A partner számlázási címe hiányos (hiányzik: irányítószám).",
        ),
      );
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const dialog = within(await screen.findByRole("dialog"));
      expect(await dialog.findByRole("alert")).toHaveTextContent(
        "A partner számlázási címe hiányos",
      );
      expect(dialog.getByRole("button", { name: "Kiállítom" })).toBeDisabled();
      expect(api.issue).not.toHaveBeenCalled();
    });

    /*
      A VEVO ADATA HIANYZIK (Luca, 2026-11-12, kartya 7dd76d60). MI PIROSIT: ha a szerver elutasitasa mellett nincs link a
      vevo adatlapjara; ha a link nem a KIVALASZTOTT vevore mutat; ha egy rendben betoltott osszefoglalo mellett is ott
      marad; ha a link ugyanabban a lapban nyilik meg (a vazlat elvesznel).
    */
    it("a refused summary links the chosen customer's page in a new tab, and a good one shows no link", async () => {
      api.issueSummary.mockRejectedValueOnce(
        new Error(
          "A partner számlázási címe hiányos (hiányzik: irányítószám).",
        ),
      );
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const dialog = within(await screen.findByRole("dialog"));
      await dialog.findByRole("alert");
      const link = dialog.getByRole("link", { name: "A vevő adatlapja" });
      expect(link).toHaveAttribute("href", "/vevok/cust-1");
      expect(link).toHaveAttribute("target", "_blank");
      expect(api.issue).not.toHaveBeenCalled();

      fireEvent.click(dialog.getByRole("button", { name: "Mégsem" }));
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      const ready = within(await screen.findByRole("dialog"));
      await ready.findByText(SUMMARY.buyerName);
      expect(
        ready.queryByRole("link", { name: "A vevő adatlapja" }),
      ).toBeNull();
    });

    /*
      AZ E-SZÁMLA: KIÁLLÍTÁS ÉS KIKÜLDÉS EGY LÉPÉSBEN (acrobot 25291). MI
      PIROSÍT: ha a kiküldés a kiállítás előtt menne, vagy nem a szerkesztett
      levéllel; ha a küldés hibája a kiállítást is hibának mutatná (az már
      megtörtént, és nem vonható vissza); ha címzett nélkül is indítható lenne.
    */
    async function readyEInvoice() {
      api.issue.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "PENDING",
        documentNumber: "AC-2026-000002",
      }));
      render(<BillingDocumentEditor />);
      await pickPartner();
      addLine("Munkadíj", "1", "280000");
    }
    const confirmIssueAndSend = async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Kiállítás és kiküldés" }),
      );
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByText(SUMMARY.buyerName);
      // a címzett a kérdésben áll: aki megerősít, látja, hová megy a számla
      expect(dialog).toHaveTextContent(
        "Biztos, hogy kiállítod és kiküldöd a számlát a(z) szamlazas@partner.hu címre?",
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Elküldöm" }));
    };

    it("an e-invoice: issued first, then the edited letter goes out", async () => {
      api.email.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "SENT",
        documentNumber: "AC-2026-000002",
      }));
      await readyEInvoice();
      await confirmIssueAndSend();
      await waitFor(() => expect(api.email).toHaveBeenCalledTimes(1));
      expect(api.issue.mock.invocationCallOrder[0]!).toBeLessThan(
        api.email.mock.invocationCallOrder[0]!,
      );
      const [, id, input] = api.email.mock.calls[0]!;
      expect(id).toBe(api.create.mock.calls[0]![1].id);
      expect(input).toMatchObject({
        mode: "SEND",
        to: ["szamlazas@partner.hu"],
        cc: [],
        bcc: [],
      });
      expect(input.requestId).toMatch(/^[0-9a-f-]{36}$/);
      // AZ ÉRINTETLEN LEVÉL A LEVELEZÉS OLDAL SABLONJA, nem a fiók helyi
      // alapszövege (nautilus #1293)
      expect(api.templateDraft).toHaveBeenCalledWith("token-1");
      expect(input.subject).toBe("Sablon – {{document_number}}");
      expect(input.body).toBe(
        "Kedves {{customer_name}}! A(z) {{document_number}} számla csatolva.",
      );
      expect(
        await screen.findByText(
          "Az értesítő levél elment: szamlazas@partner.hu.",
        ),
      ).toBeInTheDocument();
      expect(screen.getByText("Kiállítva: AC-2026-000002")).toBeInTheDocument();
    });

    /*
      BALÁZS A STAGE-EN (acrobot 25337): a Levelezés oldalon átírt sablon az
      ÚJ, még nem mentett számla fiókjában nem jelent meg. MI PIROSÍT: ha a
      fiók mentés nélkül nem kérné le a sablont, vagy a beégetett alapszöveget
      mutatná helyette.
    */
    it("a new, unsaved invoice opens its letter from the Levelezés template", async () => {
      render(<BillingDocumentEditor />);
      await pickPartner();
      fireEvent.click(
        screen.getByRole("button", { name: "E-mail szerkesztése" }),
      );
      const drawer = await screen.findByRole("dialog");
      await waitFor(() =>
        expect(
          within(drawer).getByLabelText("Levél tartalma").textContent,
        ).toContain("A(z) {{document_number}} számla csatolva."),
      );
      expect(
        (within(drawer).getByLabelText("Tárgy") as HTMLInputElement).value,
      ).toBe("Sablon – {{document_number}}");
      expect(api.create).not.toHaveBeenCalled();
    });

    it("a letter edited in the drawer goes out as edited, not the template", async () => {
      api.email.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "SENT",
        documentNumber: "AC-2026-000002",
      }));
      await readyEInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "E-mail szerkesztése" }),
      );
      const drawer = await screen.findByRole("dialog");
      fireEvent.change(within(drawer).getByLabelText("Tárgy"), {
        target: { value: "Saját tárgy" },
      });
      fireEvent.click(within(drawer).getByRole("button", { name: "Mégse" }));
      await confirmIssueAndSend();
      await waitFor(() => expect(api.email).toHaveBeenCalledTimes(1));
      expect(api.email.mock.calls[0]![2].subject).toBe("Saját tárgy");
      // a sablont a fiók megnyitása kérte le egyszer; a kiállítás nem kéri
      // újra, és nem írja felül a kézzel szerkesztett levelet
      expect(api.templateDraft).toHaveBeenCalledTimes(1);
    });

    it("if the template cannot be loaded, no letter goes out, and it says so", async () => {
      api.templateDraft.mockRejectedValue(new Error("A sablon nem érhető el."));
      await readyEInvoice();
      await confirmIssueAndSend();
      const warning = await screen.findByText(
        "A bizonylat kiállítva, de a levél nem ment ki",
      );
      expect(warning.closest("[role=alert]")).toHaveTextContent(
        "A sablon nem érhető el.",
      );
      expect(api.email).not.toHaveBeenCalled();
    });

    /*
      AZ ELVESZETT VÁLASZ NEM SIKERTELEN KÜLDÉS (card b0090b95): the letter may have gone out. WHAT TURNS RED: a screen that says the
      letter did not go when nobody knows, so the person sends a second one from the document page.
    */
    /*
      THE SERVER'S OWN ANSWERS: the status alone does not tell (503 is both "switched off" and "no answer from the mail service"), the
      code does. WHAT TURNS RED: a letter that surely did not go shown as unknown, or an unanswered one sent to the document page, which
      shows it as failed with a retry button.
    */
    it.each([
      ["the mail service refused it", 502],
      ["sending is switched off", 503],
    ])("the server says the letter did not go (%s)", async (_name, status) => {
      api.email.mockRejectedValue(
        new ApiError(
          "A levél kiküldése nem sikerült.",
          status,
          "MAIL_NOT_SENT",
        ),
      );
      await readyEInvoice();
      await confirmIssueAndSend();
      await screen.findByText("A bizonylat kiállítva, de a levél nem ment ki");
      expect(
        screen.queryByText(
          "A bizonylat kiállítva, de nem tudni, kiment-e a levél",
        ),
      ).not.toBeInTheDocument();
    });

    it("the server says it does not know: its sentence, and no advice to look at the document page", async () => {
      api.email.mockRejectedValue(
        new ApiError(
          "Előbb nézd meg a címzettnél, hogy megkapta-e.",
          503,
          "MAIL_OUTCOME_UNKNOWN",
        ),
      );
      await readyEInvoice();
      await confirmIssueAndSend();
      const warning = await screen.findByText(
        "A bizonylat kiállítva, de nem tudni, kiment-e a levél",
      );
      const box = warning.closest("[role=alert]") as HTMLElement;
      expect(box).toHaveTextContent("Előbb nézd meg a címzettnél");
      expect(box).not.toHaveTextContent("a bizonylat lapján");
      expect(within(box).queryByRole("link")).not.toBeInTheDocument();
    });

    it.each([
      ["a broken connection", 0],
      ["a proxy in the way of the answer", 502],
    ])(
      "issued and the answer to the letter is lost (%s): says it is not known, and where to look",
      async (_name, status) => {
        api.email.mockRejectedValue(
          new ApiError("A szerver nem érhető el.", status),
        );
        await readyEInvoice();
        await confirmIssueAndSend();
        const warning = await screen.findByText(
          "A bizonylat kiállítva, de nem tudni, kiment-e a levél",
        );
        const box = warning.closest("[role=alert]")!;
        expect(box).toHaveTextContent("A szerver nem érhető el.");
        expect(box).toHaveTextContent(
          "Mielőtt újra küldöd, a bizonylat lapján nézd meg, hogy elküldöttként áll-e.",
        );
        expect(
          screen.queryByText("A bizonylat kiállítva, de a levél nem ment ki"),
        ).not.toBeInTheDocument();
        expect(
          screen.getByRole("link", { name: "Megnézem a bizonylat lapján" }),
        ).toHaveAttribute(
          "href",
          `/penzugy/szamlazas/${api.create.mock.calls[0]![1].id}`,
        );
      },
    );

    it("issued but the letter failed: says both, and points to the details for the retry", async () => {
      api.email.mockRejectedValue(
        new ApiError("A levélküldés ki van kapcsolva.", 503, "MAIL_NOT_SENT"),
      );
      await readyEInvoice();
      await confirmIssueAndSend();
      const warning = await screen.findByText(
        "A bizonylat kiállítva, de a levél nem ment ki",
      );
      const box = warning.closest("[role=alert]")!;
      expect(box).toHaveTextContent("A levélküldés ki van kapcsolva.");
      expect(box).toHaveTextContent("A kiállítás ettől érvényes");
      expect(
        within(box as HTMLElement).getByRole("link", {
          name: "Részletek és újrapróbálás",
        }),
      ).toHaveAttribute(
        "href",
        `/penzugy/szamlazas/${api.create.mock.calls[0]![1].id}`,
      );
      expect(screen.getByText("Kiállítva: AC-2026-000002")).toBeInTheDocument();
      expect(screen.getByText("Csak olvasható")).toBeInTheDocument();
    });

    /*
      A KÁRTYA 7976970f (barracuda #1659): az új számla kiállítása az `/uj`
      útról a `/{id}/szerkesztes` útra vált, és a szerkesztő ott újra
      felépül. A `navigation.replace` itt alapból üres, ezért az újraépülést
      ez a segéd játssza le. MI PIROSÍT: ha a kiküldés eredménye a régi
      példányban marad, az új példány nem mutat sem "Kiküldve", sem "nem ment
      ki" sávot.
    */
    const remountOnReplace = () => {
      let view: ReturnType<typeof render> | undefined;
      navigation.replace.mockImplementation((path: string) => {
        const id = path.split("/")[3]!;
        api.detail.mockResolvedValue({
          ...detailFrom(api.create.mock.calls[0]![1], id),
          status: "ISSUED",
          emailStatus: "SENT",
          documentNumber: "AC-2026-000002",
        });
        view?.unmount();
        view = render(<BillingDocumentEditor documentId={id} />);
      });
      return (first: ReturnType<typeof render>) => {
        view = first;
      };
    };

    it("a new invoice navigates after issuing: the new editor still shows that the letter went out", async () => {
      window.sessionStorage.clear();
      api.email.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "SENT",
        documentNumber: "AC-2026-000002",
      }));
      const adopt = remountOnReplace();
      api.issue.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        emailStatus: "PENDING",
        documentNumber: "AC-2026-000002",
      }));
      adopt(render(<BillingDocumentEditor />));
      await pickPartner();
      addLine("Munkadíj", "1", "280000");
      await confirmIssueAndSend();
      await waitFor(() => expect(navigation.replace).toHaveBeenCalledTimes(1));
      // az útváltás a küldés UTÁN jön, különben az eredmény a régi példányban ragad
      expect(api.email.mock.invocationCallOrder[0]!).toBeLessThan(
        navigation.replace.mock.invocationCallOrder[0]!,
      );
      expect(
        await screen.findByText(
          "Az értesítő levél elment: szamlazas@partner.hu.",
        ),
      ).toBeInTheDocument();
      // egyszer olvasható: egy későbbi megnyitás nem mutatja újra
      expect(
        window.sessionStorage.getItem(
          `billing-send-result.${api.create.mock.calls[0]![1].id}`,
        ),
      ).toBeNull();
    });

    it.each([
      ["refused", 409, "A bizonylat kiállítva, de a levél nem ment ki"],
      // the code, not the status, carries it over the navigation
      [
        "unanswered",
        503,
        "A bizonylat kiállítva, de nem tudni, kiment-e a levél",
      ],
      ["lost", 0, "A bizonylat kiállítva, de nem tudni, kiment-e a levél"],
    ])(
      "a new invoice navigates after issuing: the new editor still shows that the letter's answer was %s",
      async (_name, status, title) => {
        window.sessionStorage.clear();
        api.email.mockRejectedValue(
          new ApiError(
            "A levélküldés ki van kapcsolva.",
            status,
            status === 503 ? "MAIL_OUTCOME_UNKNOWN" : undefined,
          ),
        );
        const adopt = remountOnReplace();
        api.issue.mockImplementation(async (_token, id) => ({
          ...detailFrom(api.create.mock.calls[0]![1], id),
          status: "ISSUED",
          emailStatus: "PENDING",
          documentNumber: "AC-2026-000002",
        }));
        adopt(render(<BillingDocumentEditor />));
        await pickPartner();
        addLine("Munkadíj", "1", "280000");
        await confirmIssueAndSend();
        await waitFor(() =>
          expect(navigation.replace).toHaveBeenCalledTimes(1),
        );
        const warning = await screen.findByText(title);
        expect(warning.closest("[role=alert]")).toHaveTextContent(
          "A levélküldés ki van kapcsolva.",
        );
      },
    );

    /*
      BARRACUDA, #1729: ahol a böngésző a webhely-adatot tiltja, maga a
      `window.sessionStorage` olvasása dob. MI PIROSÍT: ha a tár elérése a
      `try` előtt (argumentumként) történik, (a) minden meglévő bizonylat
      szerkesztője betöltési hibára fut, (b) a kiállított új számla
      "A kiállítás nem sikerült" üzenetet kap, és nem vált útra.
    */
    const blockSiteData = () =>
      vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      });

    it("with site data blocked, an existing document still loads", async () => {
      const blocked = blockSiteData();
      try {
        api.detail.mockReset().mockResolvedValue(
          detailFrom(
            {
              documentType: "INVOICE",
              invoiceFormat: "PAPER",
              currency: "HUF",
              language: "hu",
              lines: [],
            },
            "draft-blocked",
          ),
        );
        render(<BillingDocumentEditor documentId="draft-blocked" />);
        await waitFor(() =>
          expect(api.detail).toHaveBeenCalledWith(
            "token-1",
            "draft-blocked",
            expect.anything(),
          ),
        );
        // a betöltés nem esik hibára (a hiba-sáv szövege a betöltési hiba)
        await waitFor(() =>
          expect(screen.queryByText(/nem tölthető be/)).toBeNull(),
        );
        // a név több helyen áll az oldalon: elég, hogy a betöltött adat megjelent
        expect(
          (await screen.findAllByText("Fővárosi Állat- és Növénykert")).length,
        ).toBeGreaterThan(0);
      } finally {
        blocked.mockRestore();
      }
    });

    it("with site data blocked, a new invoice is still issued and navigates without an issue error", async () => {
      const blocked = blockSiteData();
      try {
        api.email.mockImplementation(async (_token, id) => ({
          ...detailFrom(api.create.mock.calls[0]![1], id),
          status: "ISSUED",
          emailStatus: "SENT",
          documentNumber: "AC-2026-000002",
        }));
        api.issue.mockImplementation(async (_token, id) => ({
          ...detailFrom(api.create.mock.calls[0]![1], id),
          status: "ISSUED",
          emailStatus: "PENDING",
          documentNumber: "AC-2026-000002",
        }));
        render(<BillingDocumentEditor />);
        await pickPartner();
        addLine("Munkadíj", "1", "280000");
        await confirmIssueAndSend();
        await waitFor(() =>
          expect(navigation.replace).toHaveBeenCalledTimes(1),
        );
        expect(screen.queryByText(/A kiállítás nem sikerült/)).toBeNull();
      } finally {
        blocked.mockRestore();
      }
    });

    it("an e-invoice without a recipient cannot be issued, and says why", async () => {
      customers.detail.mockResolvedValue({
        id: "cust-1",
        customerNumber: "V-1",
        displayName: "Állatkert",
        companyName: "Fővárosi Állat- és Növénykert",
        email: null,
        taxNumber: "12345678-2-42",
        address: "1146 Budapest, Állatkerti krt. 6-12.",
      });
      render(<BillingDocumentEditor />);
      await pickPartner();
      addLine("Munkadíj", "1", "280000");
      expect(
        screen.getByRole("button", { name: "Kiállítás és kiküldés" }),
      ).toBeDisabled();
      expect(
        screen.getByText(/Add meg a kiküldési e-mail címzettjét/),
      ).toBeInTheDocument();
    });

    it("a refused issue (the switch is off) shows the reason and the draft stays editable", async () => {
      api.issue.mockRejectedValue(
        new Error("A valódi kiállítás ki van kapcsolva."),
      );
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      fireEvent.click(
        (await readyDialog()).getByRole("button", {
          name: "Kiállítom",
        }),
      );
      expect(
        await screen.findByText("A valódi kiállítás ki van kapcsolva."),
      ).toBeInTheDocument();
      expect(screen.queryByText("Csak olvasható")).toBeNull();
    });

    /*
      A MENTÉS IDŐBÉLYEGE A KIÁLLÍTÁS UTÁN (Luca díjbekérője, 2026-11-16). MI PIROSÍT: ha a kiállítás előtti mentés új időbélyegét
      az állapot nem kapja meg (egy elbukott kiállítás után a "Vázlat mentése" és az előnézet a régit küldi, a szerver
      "időközben más is mentette" ütközést ad; új bizonylatnál az újrapróba újra LÉTREHOZNA ugyanazzal az azonosítóval); ha az
      elbukott kiállítási kísérlet után az aktuális időbélyeget nem olvassuk vissza.
    */
    it("after a refused issue the next save updates the draft with the timestamp of the save that the issue made", async () => {
      api.create.mockImplementation(async (_token, body) => ({
        ...detailFrom(body, body.id),
        updatedAt: "2026-09-30T10:06:00.000Z",
      }));
      api.issue.mockRejectedValue(new Error("A kiállítás elutasítva."));
      // the read back after the refusal fails: the save's own timestamp stays
      api.detail.mockReset().mockRejectedValue(new Error("nem olvasható"));
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      fireEvent.click(
        (await readyDialog()).getByRole("button", { name: "Kiállítom" }),
      );
      expect(
        await screen.findByText("A kiállítás elutasítva."),
      ).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Vázlat mentése" }));
      await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
      // the document exists since the issue's own save: no second create
      expect(api.create).toHaveBeenCalledTimes(1);
      expect(api.update.mock.calls[0]![2].expectedUpdatedAt).toBe(
        "2026-09-30T10:06:00.000Z",
      );
    });

    it("after a refused issue the document is read back whole: the next save sends the server's content with its timestamp", async () => {
      api.create.mockImplementation(async (_token, body) => ({
        ...detailFrom(body, body.id),
        updatedAt: "2026-09-30T10:06:00.000Z",
      }));
      api.issue.mockRejectedValue(new Error("A kiállítás elutasítva."));
      await readyPaperInvoice();
      // somebody else saved the document while the issue attempt ran: another note and due date, a newer timestamp
      api.detail.mockReset().mockImplementationOnce(async (_token, id) => ({
        ...detailFrom(
          { ...api.create.mock.calls[0]![1], note: "Más megjegyzés" },
          id,
        ),
        dueDate: "2026-12-24",
        status: "ISSUE_FAILED",
        updatedAt: "2026-09-30T10:09:00.000Z",
      }));
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      fireEvent.click(
        (await readyDialog()).getByRole("button", { name: "Kiállítom" }),
      );
      expect(
        await screen.findByText("A kiállítás elutasítva."),
      ).toBeInTheDocument();
      await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(1));
      expect(api.detail.mock.calls[0]![1]).toBe(
        api.create.mock.calls[0]![1].id,
      );

      fireEvent.click(screen.getByRole("button", { name: "Vázlat mentése" }));
      await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
      const sent = api.update.mock.calls[0]![2];
      // the server's content with the server's timestamp, not the old local content with a newer timestamp
      expect(sent.expectedUpdatedAt).toBe("2026-09-30T10:09:00.000Z");
      expect(sent.note).toBe("Más megjegyzés");
      expect(sent.dueDate).toBe("2026-12-24");
    });

    /*
      A SZÁMLAKÉP ÉS A PDF A „KIÁLLÍTVA” SÁVBAN (hétfői lista M2, Luca kérése).
      MI PIROSÍT: ha a sávban nincs a két gomb; ha nem a hivatalos PDF-et kérik
      le (a kiállított bizonylat azonosítójával); ha a még meg nem lévő PDF-re
      kattintható; ha egy újratöltött kiállított bizonylatnál a sáv eltűnik.
    */
    const issuedPaper = (pdfAvailable: boolean) =>
      api.issue.mockImplementation(async (_token, id) => ({
        ...detailFrom(api.create.mock.calls[0]![1], id),
        status: "ISSUED",
        documentNumber: "AC-2026-000003",
        pdf: { available: pdfAvailable },
      }));
    const issuePaper = async () => {
      await readyPaperInvoice();
      fireEvent.click(
        screen.getByRole("button", { name: "Számla kiállítása" }),
      );
      fireEvent.click(
        (await readyDialog()).getByRole("button", {
          name: "Kiállítom",
        }),
      );
      return within(
        await screen.findByRole("group", {
          name: "A kiállított bizonylat PDF-je",
        }),
      );
    };

    it("the issued bar leads back to the outgoing invoices list", async () => {
      issuedPaper(true);
      await issuePaper();
      expect(
        await screen.findByRole("link", { name: "Vissza a számlákhoz" }),
      ).toHaveAttribute("href", "/penzugy/szamlazas");
    });

    it("a draft offers no such link (it is the issued bar's)", () => {
      render(<BillingDocumentEditor />);
      expect(
        screen.queryByRole("link", { name: "Vissza a számlákhoz" }),
      ).toBeNull();
    });

    it("the issued bar opens the invoice image and downloads the official PDF", async () => {
      issuedPaper(true);
      api.pdf.mockResolvedValue(
        new Blob(["%PDF"], { type: "application/pdf" }),
      );
      URL.createObjectURL = vi.fn(() => "blob:szamla");
      URL.revokeObjectURL = vi.fn();
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const click = vi
        .spyOn(HTMLAnchorElement.prototype, "click")
        .mockImplementation(() => {});
      const bar = await issuePaper();
      const id = api.create.mock.calls[0]![1].id;

      fireEvent.click(
        bar.getByRole("button", { name: "Számlakép megtekintése" }),
      );
      await waitFor(() =>
        expect(open).toHaveBeenCalledWith("blob:szamla", "_blank"),
      );
      fireEvent.click(bar.getByRole("button", { name: "PDF letöltése" }));
      await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
      expect(
        [
          api.pdf.mock.calls,
          (click.mock.contexts[0] as HTMLAnchorElement).download,
        ],
        "WEB-ISSUED-PDF",
      ).toEqual([
        [
          ["token-1", id],
          ["token-1", id],
        ],
        "AC-2026-000003.pdf",
      ]);
      open.mockRestore();
      click.mockRestore();
    });

    it("an issued invoice whose PDF is not stored yet: both buttons off, with the reason", async () => {
      issuedPaper(false);
      const bar = await issuePaper();
      const buttons = ["Számlakép megtekintése", "PDF letöltése"].map((name) =>
        bar.getByRole("button", { name }),
      );
      expect(
        buttons.map((button) => [
          (button as HTMLButtonElement).disabled,
          button.getAttribute("title"),
        ]),
        "WEB-ISSUED-PDF-MISSING",
      ).toEqual([
        [true, expect.stringMatching(/még nem érhető el/)],
        [true, expect.stringMatching(/még nem érhető el/)],
      ]);
      expect(api.pdf).not.toHaveBeenCalled();
    });

    it("an issued invoice opened in the editor (after the route switch) keeps the bar", async () => {
      api.detail.mockReset().mockResolvedValue({
        ...detailFrom(
          {
            documentType: "INVOICE",
            invoiceFormat: "PAPER",
            currency: "HUF",
            language: "hu",
            lines: [],
          },
          "doc-issued",
        ),
        status: "ISSUED",
        documentNumber: "AC-2026-000004",
        pdf: { available: true },
      });
      render(<BillingDocumentEditor documentId="doc-issued" />);
      expect(
        await screen.findByText("Kiállítva: AC-2026-000004"),
        "WEB-ISSUED-RELOAD",
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "PDF letöltése" }),
      ).toBeEnabled();
    });

    /*
      A SZTORNÓ A „KIÁLLÍTVA” SÁVBAN (számlázási brief, 1. pont). MI PIROSÍT:
      ha a gomb hiányzik a kiállított számla sávjából; ha a megerősítés nem a
      brief szövege; ha a kérés nem erre a bizonylatra megy; ha a sztornó után
      a gomb megmarad, vagy egy már sztornózott számlán felkínálja.
    */
    const issuedInvoice = (over: Partial<BillingDocumentDetail> = {}) => ({
      ...detailFrom(
        {
          documentType: "INVOICE",
          invoiceFormat: "PAPER",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "doc-issued",
      ),
      status: "ISSUED" as const,
      documentNumber: "AC-2026-000004",
      pdf: { available: true },
      ...over,
    });
    const stornoDone = {
      source: "OS" as const,
      state: "ISSUED" as const,
      stornoNumber: "AC-2026-000005",
      issueDate: "2026-10-12",
      error: null,
      pdfAvailable: true,
    };

    it("the issued bar offers the storno, and after it says so", async () => {
      api.detail.mockReset().mockResolvedValue(issuedInvoice());
      api.storno.mockResolvedValue(issuedInvoice({ cancellation: stornoDone }));
      render(<BillingDocumentEditor documentId="doc-issued" />);
      fireEvent.click(await screen.findByRole("button", { name: "Sztornó" }));
      const dialog = screen.getByRole("dialog", {
        name: "Biztos, hogy sztornózod a(z) AC-2026-000004 számlát?",
      });
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Sztornózom" }),
      );
      expect(
        await screen.findByText("Sztornózva: AC-2026-000005"),
      ).toBeInTheDocument();
      expect(api.storno).toHaveBeenCalledWith("token-1", "doc-issued");
      expect(screen.queryByRole("button", { name: "Sztornó" })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("an already stornoed invoice shows it, and offers no second storno", async () => {
      api.detail
        .mockReset()
        .mockResolvedValue(issuedInvoice({ cancellation: stornoDone }));
      render(<BillingDocumentEditor documentId="doc-issued" />);
      expect(
        await screen.findByText("Sztornózva: AC-2026-000005"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Sztornó" })).toBeNull();
    });
  });

  /*
    BRUTTÓ IS BEÍRHATÓ (Balázs a stage-en, 2026-09-30 17:04 UTC). MI PIROSÍT:
    ha a nettó egységár nem a Számlázz.hu szabályával számolódik vissza; ha a
    mentés a bruttót küldené a nettó helyett; ha egy pontosan ki nem jövő
    bruttó csendben másra változna; ha a mennyiség szerkesztése után a régi
    beírt bruttó ragadna a mezőben.
  */
  describe("gross input", () => {
    const grossOf = (description: string) =>
      screen.getByLabelText(`${description} bruttó egységára`);
    const netOf = (description: string) =>
      screen.getByLabelText(
        `${description} nettó egységára`,
      ) as HTMLInputElement;

    it("the net unit price comes back from the gross, and the draft saves the net", async () => {
      render(<BillingDocumentEditor />);
      await pickPartner();
      addLine("Munkadíj", "1", "");
      fireEvent.change(grossOf("Munkadíj"), { target: { value: "12700" } });
      expect(netOf("Munkadíj").value).toBe("10000");
      expect(screen.queryByText(/pontosan nem jön ki/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Vázlat mentése" }));
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      const [, created] = api.create.mock.calls[0]!;
      expect(created.lines[0]).toMatchObject({ unitNet: "10000" });
      expect(JSON.stringify(created)).not.toMatch(/gross/i);
    });

    /*
      A KEREKÍTÉS ÁRA PÉNZNEMENKÉNT (a tesztfiók mérése, 2026-12-16, CR-2026-5 és -6; barracuda, #3542): forintban a Számlázz.hu a SOR
      bruttóját kerekíti egészre. MI PIROSÍT: forintban az 1 db-os (10 000) vagy a 6 db-os (1 866 000) sorra jelez; a 100 db-os sorra,
      ahol a számlán 1 000 001 áll 1 000 000 helyett, nem jelez, vagy nem a sor összegét mondja; euróban nem jelzi egy darab 10 000,01-ét.
    */
    it("a gross the rule cannot reach exactly: in forint the LINE is compared (1 and 6 pcs silent, 100 pcs speaks), in euro one unit", () => {
      render(<BillingDocumentEditor />);
      addLine("Munkadíj", "1", "");
      fireEvent.change(grossOf("Munkadíj"), { target: { value: "10000" } });
      expect(netOf("Munkadíj").value).toBe("7874.02");
      expect(screen.queryByText(/pontosan nem jön ki/)).toBeNull();
      addLine("Szivattyú", "6", "");
      fireEvent.change(grossOf("Szivattyú"), { target: { value: "311000" } });
      expect(netOf("Szivattyú").value).toBe("244881.89");
      expect(screen.queryByText(/pontosan nem jön ki/)).toBeNull();
      fireEvent.change(screen.getByLabelText("Munkadíj mennyisége"), {
        target: { value: "100" },
      });
      expect(
        screen.getByText(/pontosan nem jön ki/).closest("[role=status]"),
      ).toHaveTextContent(/a sor bruttója 1\s000\s001 Ft lesz/);
      fireEvent.change(screen.getByLabelText("Munkadíj mennyisége"), {
        target: { value: "1" },
      });
      expect(screen.queryByText(/pontosan nem jön ki/)).toBeNull();
      fireEvent.change(screen.getByLabelText("Pénznem"), {
        target: { value: "EUR" },
      });
      fireEvent.change(grossOf("Munkadíj"), { target: { value: "10000" } });
      expect(
        screen.getByText(/pontosan nem jön ki/).closest("[role=status]"),
      ).toHaveTextContent(/egy darab bruttója 10\s000,01/);
    });

    /*
      A BRUTTÓ EGY DARABÉ (Balázs 2026-12-16 10:49 UTC, acrobot 75140: a 6 db sorba a darabárat írta, az OS sor-összesnek vette és
      6-tal visszaosztotta, 40813,6483 lett a nettó egységár). MI PIROSÍT: a beírt bruttót a sor összesének veszi; a nettó egységár
      nem két tizedes; a sor összesen nem a mennyiség szorzata, vagy nem látszik a mező alatt; a mennyiség átírása a beírt egységárat
      elengedi vagy a nettót átszámolja.
    */
    it("the gross is ONE unit's: 6 pcs at 311 000 gives 244 881,89 net and a line total of 1 866 000", () => {
      render(<BillingDocumentEditor />);
      addLine("Munkadíj", "6", "");
      fireEvent.change(grossOf("Munkadíj"), { target: { value: "311000" } });
      expect(netOf("Munkadíj").value).toBe("244881.89");
      expect(screen.queryByText(/pontosan nem jön ki/)).toBeNull();
      expect(screen.getByTestId("billing-line-total")).toHaveTextContent(
        /Sor összesen:\s*1\s866\s000\sFt/,
      );
      // the quantity multiplies the line total; the typed unit price and the net stay
      fireEvent.change(screen.getByLabelText("Munkadíj mennyisége"), {
        target: { value: "2" },
      });
      expect(netOf("Munkadíj").value).toBe("244881.89");
      expect((grossOf("Munkadíj") as HTMLInputElement).value).toBe("311000");
      expect(screen.getByTestId("billing-line-total")).toHaveTextContent(
        /Sor összesen:\s*622\s000\sFt/,
      );
    });

    it("editing the net unit price lets go of the typed gross, which then shows one unit's gross", () => {
      render(<BillingDocumentEditor />);
      addLine("Munkadíj", "2", "");
      fireEvent.change(grossOf("Munkadíj"), { target: { value: "12700" } });
      fireEvent.change(netOf("Munkadíj"), { target: { value: "20000" } });
      expect((grossOf("Munkadíj") as HTMLInputElement).value).toBe("25400");
    });
  });

  /*
    A TERMÉK ÁRA A TÉTELBE (Balázs a stage-en, 2026-09-30; a szabály acrobot
    25248-ban). MI PIROSÍT: ha a választás után az egységár üres maradna ott,
    ahol a terméknek van ára; ha egy ACROPORA-gazdájú termék a befagyott tükör
    árát kapná; ha ár nélkül nulla kerülne a mezőbe, vagy nem derülne ki, miért
    üres; ha a késve érkező ár felülírná, amit közben kézzel beírtak.
  */
  describe("a picked product's price", () => {
    const listed = {
      id: "prod-1",
      name: "Tengeri só",
      primarySku: "SALT-1",
    };
    const detailOf = (overrides: Record<string, unknown>) => ({
      ...listed,
      catalogAuthority: "UNAS",
      variants: [
        {
          sku: "SALT-1",
          isActive: true,
          vatRate: "18.00",
          sellingGrossPrice: null,
          sellingPriceCurrency: null,
        },
      ],
      unasMirror: {
        currency: "HUF",
        netPrice: "1000.0000",
        grossPrice: "1180.0000",
        vatRate: "18.00",
        saleNetPrice: "800.0000",
      },
      ...overrides,
    });
    async function pickProduct() {
      products.list.mockResolvedValue({ items: [listed] });
      fireEvent.click(
        screen.getByRole("button", { name: "Termék hozzáadása" }),
      );
      fireEvent.change(screen.getByLabelText("Termék keresése"), {
        target: { value: "Tengeri" },
      });
      fireEvent.click(
        await screen.findByRole("button", { name: /Tengeri só/ }),
      );
    }
    const net = () =>
      screen.getByLabelText("Tengeri só nettó egységára") as HTMLInputElement;
    const rate = () =>
      screen.getByLabelText("Tengeri só ÁFA-kulcsa") as HTMLInputElement;

    it("a UNAS product brings the mirror's net list price and its VAT rate, and stays editable", async () => {
      products.detail.mockResolvedValue(detailOf({}));
      render(<BillingDocumentEditor />);
      await pickProduct();
      await waitFor(() => expect(net().value).toBe("1000"));
      expect(rate().value).toBe("18");
      expect(products.detail).toHaveBeenCalledWith("token-1", "prod-1");
      fireEvent.change(net(), { target: { value: "950" } });
      expect(net().value).toBe("950");
    });

    it("a product we own brings our gross price, back-calculated to the net", async () => {
      products.detail.mockResolvedValue(
        detailOf({
          catalogAuthority: "ACROPORA",
          variants: [
            {
              sku: "SALT-1",
              isActive: true,
              vatRate: "27.00",
              sellingGrossPrice: "1524.0000",
              sellingPriceCurrency: "HUF",
            },
          ],
        }),
      );
      render(<BillingDocumentEditor />);
      await pickProduct();
      await waitFor(() => expect(net().value).toBe("1200"));
      expect(rate().value).toBe("27");
    });

    it("no price: the unit price stays empty, not zero, and the line says why", async () => {
      products.detail.mockResolvedValue(
        detailOf({ unasMirror: { currency: "HUF", netPrice: null } }),
      );
      render(<BillingDocumentEditor />);
      await pickProduct();
      expect(
        await screen.findByText(
          /Az egységár nem töltődött ki: A terméknek nincs nettó ára/,
        ),
      ).toBeInTheDocument();
      expect(net().value).toBe("");
      fireEvent.change(net(), { target: { value: "500" } });
      expect(screen.queryByText(/Az egységár nem töltődött ki/)).toBeNull();
    });

    /*
      A VÁLTOZAT (kártya 705768fc). MI PIROSÍT: ha a több változatú termék
      sora nem kérdezné meg, melyik változat; ha az inaktív is választható
      lenne; ha a választás nem menne el a mentéssel; ha az egyváltozatú
      termék is választót kapna.
    */
    it("several active variants: the line asks which one, and the draft carries it", async () => {
      const variant = (
        id: string,
        sku: string,
        name: string | null,
        isActive = true,
      ) => ({
        id,
        sku,
        name,
        isActive,
        vatRate: "18.00",
        sellingGrossPrice: null,
        sellingPriceCurrency: null,
      });
      products.detail.mockResolvedValue(
        detailOf({
          variants: [
            variant("v-a", "SALT-1", "1 kg"),
            variant("v-b", "SALT-5", "5 kg"),
            variant("v-c", "SALT-OLD", null, false),
          ],
        }),
      );
      render(<BillingDocumentEditor />);
      await pickPartner();
      await pickProduct();
      const select = (await screen.findByLabelText(
        "Tengeri só változata",
      )) as HTMLSelectElement;
      expect([...select.options].map((o) => o.textContent)).toEqual([
        "Válassz változatot",
        "SALT-1 · 1 kg",
        "SALT-5 · 5 kg",
      ]);
      expect(
        screen.getByText("Változat nélkül a készlet nem csökken."),
      ).toBeInTheDocument();
      fireEvent.change(select, { target: { value: "v-b" } });
      expect(
        screen.queryByText("Változat nélkül a készlet nem csökken."),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: /Vázlat mentése|Mentés…/ }),
      );
      await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
      const [, created] = api.create.mock.calls[0]!;
      expect(created.lines[0]).toMatchObject({
        productId: "prod-1",
        variantId: "v-b",
      });
    });

    it("a reopened draft loads its product line's variants and shows the saved choice", async () => {
      products.detail.mockResolvedValue(
        detailOf({
          variants: [
            { id: "v-a", sku: "SALT-1", name: "1 kg", isActive: true },
            { id: "v-b", sku: "SALT-5", name: "5 kg", isActive: true },
          ],
        }),
      );
      api.detail.mockReset().mockResolvedValue(
        detailFrom(
          {
            documentType: "INVOICE",
            invoiceFormat: "PAPER",
            currency: "HUF",
            language: "hu",
            lines: [
              {
                productId: "prod-1",
                variantId: "v-b",
                description: "Tengeri só",
                quantity: "1.000000",
                unit: "db",
                unitNet: "1000.0000",
                vatRatePercent: "18.00",
                discountPercent: null,
                comment: null,
              },
            ],
          },
          "draft-9",
        ),
      );
      render(<BillingDocumentEditor documentId="draft-9" />);
      const select = (await screen.findByLabelText(
        "Tengeri só változata",
      )) as HTMLSelectElement;
      expect(select.value).toBe("v-b");
      expect(products.detail).toHaveBeenCalledWith("token-1", "prod-1");
    });

    it("one active variant: nothing to choose", async () => {
      products.detail.mockResolvedValue(detailOf({}));
      render(<BillingDocumentEditor />);
      await pickProduct();
      await waitFor(() => expect(net().value).toBe("1000"));
      expect(screen.queryByLabelText("Tengeri só változata")).toBeNull();
    });

    it("a price that arrives after a hand-typed one does not overwrite it", async () => {
      let resolve!: (value: unknown) => void;
      products.detail.mockReturnValue(
        new Promise((done) => {
          resolve = done;
        }),
      );
      render(<BillingDocumentEditor />);
      await pickProduct();
      fireEvent.change(net(), { target: { value: "777" } });
      await act(async () => {
        resolve(detailOf({}));
      });
      expect(net().value).toBe("777");
    });
  });

  /*
    A STAGE-VISSZAJELZÉS (Balázs, 2026-09-30 17:04 UTC): "a partnerekbol nem
    talal senkit". A választó 8 sort kért, a szerver 10 alatt 400-zal utasít
    el, és a választó ezt "Nincs találat."-nak mutatta. MI PIROSÍT: ha a kérés
    a szerver alsó határa alatti lapméretet kér; ha egy elutasított keresés
    megint üres listának látszik.
  */
  /*
    A VEVŐ FIZETÉSI NAPJAI (Balázs, 2026-10-06 08:27 UTC). MI PIROSÍT: a
    30 napos vevő választása után a határidő a nyolc napos alapértéken marad;
    egy kézzel átírt határidőt egy későbbi vevőválasztás felülír.
  */
  describe("the customer's payment days", () => {
    const plusDays = (day: string, days: number) => {
      const date = new Date(`${day}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };
    // A date field shows the Hungarian form; the tests below compare ISO days.
    const value = (label: string) =>
      (screen.getByLabelText(label) as HTMLInputElement).value.replace(
        /^(\d{4})\. (\d{2})\. (\d{2})\.$/,
        "$1-$2-$3",
      );

    it("picking a 30-day customer moves the due date to 30 days after fulfillment", async () => {
      customers.detail.mockResolvedValue({
        id: "cust-1",
        customerNumber: "V-1",
        displayName: "Állatkert",
        companyName: "Fővárosi Állat- és Növénykert",
        email: "szamlazas@partner.hu",
        taxNumber: "12345678-2-42",
        address: "1146 Budapest, Állatkerti krt. 6-12.",
        paymentDueDays: 30,
      });
      render(<BillingDocumentEditor />);
      await pickPartner();
      expect(value("Fizetési határidő")).toBe(
        plusDays(value("Teljesítés dátuma"), 30),
      );
    });

    /*
      KÁRTYA 7be4a85b, mérve 2026-10-06 élesen: az Állatkert két vevő-soron
      áll, a választott sor napjai üresek, a Partnerek oldalon 30 nap áll.
      MI PIROSÍT: ha a szerkesztő ilyenkor a 8 napos alapértéket adja, vagy
      nem mondja ki, honnan jött a 30 nap.
    */
    it("a customer row without days takes the matching partner's days, and says so", async () => {
      customers.detail.mockResolvedValue({
        id: "cust-2",
        customerNumber: "VEVO-1",
        displayName: "Fővárosi Állat- és Növénykert",
        companyName: "Fővárosi Állat- és Növénykert",
        email: "szamlazas@partner.hu",
        taxNumber: "12345678-2-42",
        address: "1146 Budapest, Állatkerti krt. 6-12.",
        paymentDueDays: null,
        partnerTerms: {
          paymentDueDays: 30,
          partnerName: "Fővárosi Állat- és Növénykert",
        },
      });
      render(<BillingDocumentEditor />);
      await pickPartner();
      expect(value("Fizetési határidő")).toBe(
        plusDays(value("Teljesítés dátuma"), 30),
      );
      expect(
        screen.getByText(
          /30 nap, a\(z\) Fővárosi Állat- és Növénykert partner beállításából/,
        ),
      ).toBeTruthy();
    });

    it("a due date typed by hand stays when the customer is picked", async () => {
      customers.detail.mockResolvedValue({
        id: "cust-1",
        customerNumber: "V-1",
        displayName: "Állatkert",
        companyName: "Fővárosi Állat- és Növénykert",
        email: "szamlazas@partner.hu",
        taxNumber: "12345678-2-42",
        address: "1146 Budapest, Állatkerti krt. 6-12.",
        paymentDueDays: 30,
      });
      render(<BillingDocumentEditor />);
      fireEvent.change(screen.getByLabelText("Fizetési határidő"), {
        target: { value: "2030-01-15" },
      });
      await pickPartner();
      expect(value("Fizetési határidő")).toBe("2030-01-15");
    });
  });

  describe("the partner picker", () => {
    it("asks for a page size the server accepts", async () => {
      render(<BillingDocumentEditor />);
      await pickPartner();
      const [, query] = customers.list.mock.calls[0]!;
      expect((query as URLSearchParams).get("pageSize")).toBe(
        String(CUSTOMER_LIST_PAGE_SIZE.min),
      );
    });

    it("offers the partners' customer mirrors too, marked and with their tax number (card aaf4f09d)", async () => {
      // Balázs, 2026-11-04 14:23 UTC: the zoo's old UNAS row could not take the tax number
      customers.list.mockResolvedValue({
        items: [
          {
            id: "cust-old",
            customerNumber: "VEVO-AE9D",
            displayName: "Fővárosi Állat- és Növénykert",
            address: "1146 Budapest, Állatkerti krt. 6-12.",
          },
          {
            id: "cust-mirror",
            customerNumber: "PARTNER-D7E3",
            displayName: "Fővárosi Állat- és Növénykert",
            companyName: "Fővárosi Állat- és Növénykert",
            taxNumber: "15490658-2-42",
            partnerMirror: true,
            address: "1146 Budapest, Állatkerti krt. 6-12.",
          },
        ],
      });
      render(<BillingDocumentEditor />);
      fireEvent.change(screen.getByLabelText("Partner keresése"), {
        target: { value: "Főv" },
      });
      const mirror = await screen.findByRole("button", {
        name: /PARTNER-D7E3/,
      });
      expect(mirror).toHaveTextContent("Partner");
      expect(mirror).toHaveTextContent("adószám 15490658-2-42");
      const old = screen.getByRole("button", { name: /VEVO-AE9D/ });
      expect(old).not.toHaveTextContent("Partner");
      const [, query] = customers.list.mock.calls[0]!;
      expect((query as URLSearchParams).get("includePartnerMirrors")).toBe(
        "true",
      );
    });

    it("a refused search says so, not 'Nincs találat'", async () => {
      customers.list.mockRejectedValue(
        new Error("pageSize must not be less than 10"),
      );
      render(<BillingDocumentEditor />);
      fireEvent.change(screen.getByLabelText("Partner keresése"), {
        target: { value: "Főv" },
      });
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "A partnerek keresése nem sikerült: pageSize must not be less than 10",
      );
      expect(screen.queryByText("Nincs találat.")).toBeNull();
    });
  });

  /*
    A VÉGSZÁMLA-VÁZLAT (számlázási brief, 3. pont, #1672). MI PIROSÍT: a
    kezelő nem látja, hogy a tételek a teljes ellenérték, és melyik előleget
    vonja le egy levonó sor (és mi a fizetendő); vagy egy rendes számlán is ezt látja.
  */
  it("a final invoice's draft says the items are the full price, which advance its deduction line takes off, and what is left to pay", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...detailFrom(
        {
          documentType: "FINAL_INVOICE",
          invoiceFormat: "ELECTRONIC",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "fin-1",
      ),
      deductedAdvance: {
        id: "adv-1",
        number: "E-ELO-1",
        grossAmount: "38100.0000",
      },
    });
    render(<BillingDocumentEditor documentId="fin-1" />);
    expect(
      await screen.findByText(
        /A tételek a TELJES ellenérték.*E-ELO-1 előleget \(bruttó 38\s100.*\) kiállításkor egy levonó sor vonja le.*a fizetendő a tételek összege mínusz az előleg/,
      ),
    ).toBeInTheDocument();
  });

  /*
    A LEVONÓ SOR ÉS A FIZETENDŐ A VÁZLATON (2026-12-16; Balázs 09:20 UTC: az ajánlat tételei, az utolsó sor a levonás; acrobot 75060).
    MI PIROSÍT: a levonó sor nem látszik a tételek alatt, szerkeszthető, vagy az összesítő a teljes bruttót mutatja fizetendőnek.
  */
  it("a final invoice's draft shows the deduction line as the last line of the items, read-only, and the summary's payable", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...detailFrom(
        {
          documentType: "FINAL_INVOICE",
          invoiceFormat: "ELECTRONIC",
          currency: "HUF",
          language: "hu",
          lines: [
            {
              description: "Akvárium rendszer",
              quantity: "1",
              unit: "db",
              unitNet: "3000",
              vatRatePercent: "27",
              comment: null,
            },
          ],
        },
        "fin-1",
      ),
      deductedAdvance: {
        id: "adv-1",
        number: "E-ELO-1",
        grossAmount: "1270.0000",
      },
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
    });
    render(<BillingDocumentEditor documentId="fin-1" />);
    const row = await screen.findByTestId("billing-advance-deduction-line");
    expect(row).toHaveTextContent("Előleg levonása (E-ELO-1, 27% ÁFA)");
    expect(within(row).queryByRole("textbox")).toBeNull();
    // the last line of the items' table, not a box under it (acrobot 75111)
    const table = row.closest("table")!;
    expect(table).toBeTruthy();
    const rows = table.querySelectorAll("tr");
    expect(rows[rows.length - 1]).toBe(row);
    expect(within(table).getByDisplayValue("Akvárium rendszer")).toBeTruthy();
    const totals = within(summary());
    // the same summary as the details: no items' net and VAT next to the payable
    expect(totals.queryByText("Nettó")).toBeNull();
    expect(totals.getByText("Tételek bruttó")).toBeInTheDocument();
    expect(totals.getByText("Előleg levonása (27%)")).toBeInTheDocument();
    const payable = totals.getByText("Fizetendő").parentElement!;
    expect(payable).toHaveTextContent(/2\s?540 Ft/);
  });

  /*
    AZ ÜRESEN INDULT VÉGSZÁMLA-VÁZLAT MAGYARÁZATA (kártya 02fc4b7f, barracuda #2639). MI PIROSÍT: ha a kezelő nem látja, MIÉRT üres a vázlat és
    mi kerüljön rá; ha a "TELJES ellenérték" mondat ilyenkor is áll (ellentmondana a magyarázatnak); ha magyarázat nélküli végszámlán megjelenne
    a sáv; ha a sáv a számlán nyomtatott megjegyzés mezőbe kerülne.
  */
  it("a final draft that started empty for several advance milestones shows the band, and not the 'full price' sentence", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...detailFrom(
        {
          documentType: "FINAL_INVOICE",
          invoiceFormat: "ELECTRONIC",
          currency: "HUF",
          language: "hu",
          lines: [],
          note: null,
        },
        "fin-2",
      ),
      deductedAdvance: {
        id: "adv-1",
        number: "E-ELO-1",
        grossAmount: "38100.0000",
      },
      finalInvoiceNotice: {
        code: "MULTIPLE_ADVANCES",
        message:
          "Az ajánlatnak több előleg-mérföldköve van díjbekérővel. A végszámlára csak a még nem kiszámlázott rész kerüljön.",
      },
    });
    render(<BillingDocumentEditor documentId="fin-2" />);
    expect(
      await screen.findByText("Több előleg-mérföldkő az ajánlaton"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/csak a még nem kiszámlázott rész kerüljön/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/A tételek a TELJES ellenérték/)).toBeNull();
    expect(screen.getByText(/E-ELO-1 előleget/)).toBeInTheDocument();
    // a magyarázat a felület sávja, NEM a számlán nyomtatott megjegyzés
    expect(screen.queryByDisplayValue(/több előleg-mérföldkö/)).toBeNull();
  });

  // 2026-12-15 (árajánlat S2): a final draft made before the quote was amended. WHAT TURNS THIS RED: the page not saying the lines are old,
  // or a refresh that is not offered, not sent with the loaded state, or whose answer does not replace the page.
  it("a final draft older than the quote's amendment says so, and the refresh rebuilds it from the quote", async () => {
    const stale = {
      ...detailFrom(
        {
          documentType: "FINAL_INVOICE",
          invoiceFormat: "ELECTRONIC",
          currency: "HUF",
          language: "hu",
          lines: [],
          note: null,
        },
        "fin-4",
      ),
      deductedAdvance: { id: "adv-1", number: "E-ELO-1", grossAmount: null },
      finalInvoiceNotice: {
        code: "QUOTE_AMENDED",
        message:
          "A(z) AJ-2026-0015 ajánlatot a vázlat óta módosították (most v3). A tételeket frissítsd az ajánlatból.",
      },
    };
    api.detail.mockReset().mockResolvedValue(stale);
    api.refreshFinalLines.mockReset().mockResolvedValue({
      ...stale,
      updatedAt: "2026-12-15T15:00:00.000Z",
      finalInvoiceNotice: null,
    });
    render(<BillingDocumentEditor documentId="fin-4" />);
    expect(
      await screen.findByText("Az ajánlat a vázlat óta módosult"),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Tételek frissítése az ajánlatból" }),
    );
    await waitFor(() =>
      expect(api.refreshFinalLines).toHaveBeenCalledWith(
        "token-1",
        "fin-4",
        stale.updatedAt,
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText("Az ajánlat a vázlat óta módosult")).toBeNull(),
    );
  });

  it("a final draft without the notice keeps the 'full price' sentence and shows no band", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...detailFrom(
        {
          documentType: "FINAL_INVOICE",
          invoiceFormat: "ELECTRONIC",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "fin-3",
      ),
      deductedAdvance: { id: "adv-1", number: "E-ELO-1", grossAmount: null },
      finalInvoiceNotice: null,
    });
    render(<BillingDocumentEditor documentId="fin-3" />);
    expect(
      await screen.findByText(/A tételek a TELJES ellenérték/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Több előleg-mérföldkő az ajánlaton")).toBeNull();
  });

  it("an invoice's draft carries no final-invoice note", async () => {
    api.detail.mockReset().mockResolvedValue(
      detailFrom(
        {
          documentType: "INVOICE",
          invoiceFormat: "PAPER",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "inv-1",
      ),
    );
    render(<BillingDocumentEditor documentId="inv-1" />);
    await screen.findByRole("heading", { level: 1, name: "Új számla" });
    expect(screen.queryByText(/A tételek a TELJES ellenérték/)).toBeNull();
  });

  /*
    AZ AUTOKASSZA AZ ELŐLEG-VÁZLATON (számlázási brief, 2. pont). MI PIROSÍT:
    egy kifizetett díjbekérőből készült előlegnél nincs figyelmeztetés; egy
    nem kifizetettnél (vagy ismeretlennél) mégis van.
  */
  it("an advance from a paid proforma warns before the issue; an unpaid or unknown one does not", async () => {
    const advanceDraft = (paid: boolean | null) => ({
      ...detailFrom(
        {
          documentType: "ADVANCE_INVOICE",
          invoiceFormat: "ELECTRONIC",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "adv-1",
      ),
      proforma: { id: "pro-1", number: "D-2026-7", paid },
    });
    api.detail.mockReset().mockResolvedValue(advanceDraft(true));
    const { unmount } = render(<BillingDocumentEditor documentId="adv-1" />);
    expect(
      await screen.findByText(/D-2026-7 kifizetett.*Autokasszája/),
    ).toBeInTheDocument();
    unmount();
    for (const paid of [false, null]) {
      api.detail.mockReset().mockResolvedValue(advanceDraft(paid));
      const view = render(<BillingDocumentEditor documentId="adv-1" />);
      await screen.findByRole("heading", { level: 1, name: "Új előlegszámla" });
      expect(screen.queryByText(/Autokasszája/)).toBeNull();
      view.unmount();
    }
  });
  /*
    A VÁZLAT TÖRLÉSE A SZERKESZTŐBEN (kártya 6a75f15c, Balázs kérdése). MI PIROSÍT: ha a gomb egy betöltött vázlaton hiányzik; ha egy
    kiállított bizonylaton is megjelenne; ha a megerősítés után a kérés nem a betöltött azonosítóval és időbélyeggel menne; ha siker után
    nem a bizonylatlistára lépne a lap.
  */
  it("a loaded draft can be deleted: the confirmed request carries its id and timestamp, then the list opens", async () => {
    api.detail.mockReset().mockResolvedValue(
      detailFrom(
        {
          documentType: "INVOICE",
          invoiceFormat: "PAPER",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "draft-del",
      ),
    );
    api.deleteDraft.mockReset().mockResolvedValue({ deleted: true });
    navigation.replace.mockReset();
    render(<BillingDocumentEditor documentId="draft-del" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Vázlat törlése" }),
    );
    expect(api.deleteDraft).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", {
      name: "Biztos, hogy törlöd ezt a vázlatot?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Törlöm" }));
    await waitFor(() => expect(api.deleteDraft).toHaveBeenCalledTimes(1));
    expect(api.deleteDraft).toHaveBeenCalledWith(
      "token-1",
      "draft-del",
      "2026-09-30T10:05:00.000Z",
    );
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith(BILLING_LIST_PATH),
    );
  });

  it("an issued document is never offered the delete button", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...detailFrom(
        {
          documentType: "INVOICE",
          invoiceFormat: "PAPER",
          currency: "HUF",
          language: "hu",
          lines: [],
        },
        "doc-issued-del",
      ),
      status: "ISSUED",
      documentNumber: "AC-2026-000009",
      pdf: { available: true },
    });
    render(<BillingDocumentEditor documentId="doc-issued-del" />);
    await screen.findByText("Kiállítva: AC-2026-000009");
    expect(screen.queryByRole("button", { name: "Vázlat törlése" })).toBeNull();
  });

  // Picasso 3.21: three orange (warning-coloured) boxes carried plain information on the new invoice; orange is for something to act on
  it("the plain information boxes on the new invoice are not the warning colour", async () => {
    render(<BillingDocumentEditor />);
    const selector = await screen.findByRole("region", {
      name: "Számlázz.hu bizonylat",
    });
    expect(selector.className).not.toContain("accent-warm");
    const lines = screen.getByText("A sorösszegek automatikusan számolódnak");
    expect(
      lines.closest("div[class]")?.parentElement?.innerHTML ?? "",
    ).not.toContain("accent-warm");
    const note = screen.getByText(/A bizonylat számát a Számlázz\.hu adja/);
    expect(note.className).not.toContain("accent-warm");
  });
});

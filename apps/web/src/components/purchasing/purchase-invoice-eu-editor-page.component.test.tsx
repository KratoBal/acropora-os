import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  NavIncomingInvoiceDetail,
  Session,
  SupplierInvoiceImportResult,
  SupplierSummary,
} from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { answered } from "@/test/answered";
import {
  lineState,
  PurchaseInvoiceEuEditorPage,
  submitSummary,
} from "./purchase-invoice-eu-editor-page";

const navigation = vi.hoisted(() => ({
  params: new URLSearchParams("navInvoiceId=nav-invoice-1"),
  push: vi.fn(),
}));

const navApi = vi.hoisted(() => ({
  detail: vi.fn(),
}));

const purchasingApiMock = vi.hoisted(() => ({
  create: vi.fn(),
  importSupplierInvoice: vi.fn(),
  productConflicts: vi.fn(),
  suggestLine: vi.fn(),
  getExchangeRate: vi.fn(),
  searchProducts: vi.fn(),
  listProjects: vi.fn(),
  createProject: vi.fn(),
  attachScan: vi.fn(),
}));

const productApiMock = vi.hoisted(() => ({
  categoryOptions: vi.fn(),
  brandOptions: vi.fn(),
}));

const suppliersApiMock = vi.hoisted(() => ({
  create: vi.fn(),
  search: vi.fn(),
  detail: vi.fn(),
}));

const arrivalsApi = vi.hoisted(() => ({
  detail: vi.fn(),
}));

const viesApi = vi.hoisted(() => ({
  check: vi.fn(),
}));

const auth = vi.hoisted(() => ({
  session: null as Session | null,
}));

// a lap a Direction F óta `PilotThemeRoot` alatt áll (Inter, `next/font/local`)
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  useSearchParams: () => navigation.params,
}));

vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: auth.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("@/lib/api/nav-incoming-invoices", () => ({
  navIncomingInvoicesApi: navApi,
}));

vi.mock("@/lib/api/expected-arrivals", () => ({
  expectedArrivalsApi: arrivalsApi,
}));

vi.mock("@/lib/api/purchasing", () => ({
  purchasingApi: purchasingApiMock,
}));

vi.mock("@/lib/api/products", () => ({
  productApi: productApiMock,
}));

vi.mock("@/lib/api/suppliers", () => ({
  suppliersApi: suppliersApiMock,
}));

vi.mock("@/lib/api/vies-vat", () => ({
  viesVatApi: viesApi,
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

const navDetail: NavIncomingInvoiceDetail = {
  id: "nav-invoice-1",
  navInvoiceNumber: "INV-2026-1",
  supplierTaxNumber: "12345678-2-42",
  supplierName: "Teszt Beszállító Kft.",
  invoiceIssueDate: "2026-07-30T00:00:00.000Z",
  paymentDate: "2026-08-07T00:00:00.000Z",
  currency: "HUF",
  invoiceNetAmount: "10000",
  invoiceVatAmount: "2700",
  insDate: "2026-07-30T00:00:00.000Z",
  invoiceOperation: "CREATE",
  status: "DATA_FETCHED",
  suggestedVatRatePercent: "27",
  lines: [
    {
      lineNumber: 1,
      description: "Teszt termék",
      quantity: "1",
      unit: "db",
      unitPrice: "10000",
      lineNetAmount: "10000",
      vatRatePercent: "27",
      isCharge: false,
    },
  ],
};

const supplier: SupplierSummary = {
  id: "supplier-1",
  code: "SUP-0001",
  name: "Teszt Beszállító Kft.",
  isSupplier: true,
  isService: false,
  taxNumber: "12345678-2-42",
  country: "HU",
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const euSupplier: SupplierSummary = {
  ...supplier,
  id: "supplier-eu-1",
  code: "SUP-EU-0001",
  name: "Német Beszállító GmbH",
  taxNumber: "DE123456789",
  country: "DE",
};

beforeEach(() => {
  auth.session = ownerSession;
  navigation.params = new URLSearchParams("navInvoiceId=nav-invoice-1");
  navigation.push.mockReset();
  navApi.detail.mockReset().mockResolvedValue(navDetail);
  purchasingApiMock.create.mockReset().mockResolvedValue({
    detail: { id: "purchase-invoice-1", documentNumber: "BEV-0001" },
    successCount: 1,
    failedCount: 0,
    unasQueuedCount: 1,
    localProductCreatedCount: 0,
    projectReservationCount: 0,
    supplierCodesLearned: 0,
    supplierCodeConflicts: [],
  });
  purchasingApiMock.getExchangeRate.mockReset().mockResolvedValue({
    currency: "EUR",
    quotedDate: new Date().toISOString().slice(0, 10),
    rate: "398.5",
  });
  purchasingApiMock.searchProducts.mockReset().mockResolvedValue([]);
  purchasingApiMock.listProjects.mockReset().mockResolvedValue([]);
  purchasingApiMock.createProject.mockReset();
  productApiMock.categoryOptions
    .mockReset()
    .mockResolvedValue([{ id: "category-1", label: "Technika / Szivattyúk" }]);
  productApiMock.brandOptions
    .mockReset()
    .mockResolvedValue([{ id: "brand-dupla", label: "Dupla Marin" }]);
  purchasingApiMock.productConflicts
    .mockReset()
    .mockResolvedValue({ byEan: null, bySupplierSku: null });
  purchasingApiMock.suggestLine.mockReset().mockResolvedValue({
    enabled: false,
    decisionRunId: null,
    suggestion: null,
    conflict: false,
    blocked: false,
  });
  suppliersApiMock.create.mockReset();
  suppliersApiMock.search.mockReset().mockResolvedValue({
    items: [supplier],
    pagination: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
  });
  viesApi.check.mockReset();
});

describe("PurchaseInvoiceEuEditorPage NAV bevételezés", () => {
  it("üres számlaszámnál piros hibát jelez és a mezőre fókuszál", async () => {
    navigation.params = new URLSearchParams();
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    const invoiceNumber = screen.getByRole("textbox", { name: "Számlaszám" });
    expect(invoiceNumber).toHaveFocus();
    expect(invoiceNumber).toHaveAttribute("aria-invalid", "true");
    expect(invoiceNumber).toHaveAttribute(
      "placeholder",
      "A számlaszám megadása kötelező.",
    );
    expect(invoiceNumber).toHaveClass("ring-pilot-red-500");
    expect(
      screen.getByText("A számlaszám megadása kötelező."),
    ).toBeInTheDocument();
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
  });

  /*
    A VISSZALÉPÉS BAL FELÜL, KIS NYÍLLAL (Picasso 3.16): MI PIROSÍT: ha a hivatkozás újra a fejléc jobb oldalán áll gombként, vagy a cél vagy a felirat változik
    (a NAV-számláról érkezve a NAV számlához, egyébként a listához).
  */
  it("the back link stands top left above the title, to the list (or to the NAV invoice when coming from it)", async () => {
    navigation.params = new URLSearchParams();
    const first = render(createElement(PurchaseInvoiceEuEditorPage));
    const back = screen.getByRole("link", { name: "Vissza a listához" });
    expect(back.getAttribute("href")).toBe("/beszerzes");
    const title = screen.getByRole("heading", { level: 1 });
    // it comes BEFORE the title in the page, and is not a button in the header's action area
    expect(
      back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Vissza a/ })).toBeNull();
    first.unmount();

    navigation.params = new URLSearchParams("navInvoiceId=nav-invoice-1");
    render(createElement(PurchaseInvoiceEuEditorPage));
    expect(
      screen
        .getByRole("link", { name: "Vissza a NAV számlához" })
        .getAttribute("href"),
    ).toBe("/beszerzes/nav-szamlak/nav-invoice-1");
  });

  it("a pénznemet fixen HUF-ként jeleníti meg", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));

    const currency = await screen.findByRole("textbox", { name: "Pénznem" });
    expect(currency).toHaveValue("HUF");
    expect(currency).toBeDisabled();
  });

  it("a nettó végösszeget forintnál Ft-ként írja", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    await screen.findByRole("textbox", { name: "Pénznem" });

    // the field is there before the invoice is: the sum comes with the answer
    await waitFor(() =>
      expect(
        screen.getByText("Nettó összeg").nextElementSibling?.textContent,
      ).toMatch(/^10\s?000 Ft$/),
    );
  });

  it("a rögzítési kérésben is HUF pénznemet küld", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    expect(purchasingApiMock.create).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({
        source: "HU_NAV",
        currency: "HUF",
        navIncomingInvoiceId: "nav-invoice-1",
      }),
    );
  });

  /** 2026-12-10 (Balázs, Luca): a piszkozat mentése nem mozgat készletet, a fő gomb igen. */
  it("DRAFT-BUTTON: a piszkozat gomb draft:true-t küld, a fő gomb semmit", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", { name: "Mentés piszkozatként" }),
    );
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    expect(purchasingApiMock.create.mock.calls.at(-1)![1]).toEqual(
      expect.objectContaining({ draft: true }),
    );
  });

  it("DRAFT-BUTTON: a fő gomb után nincs draft kulcs, a piszkozat után sem öröklődik", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    expect(purchasingApiMock.create.mock.calls.at(-1)![1]).not.toHaveProperty(
      "draft",
    );
  });

  /** 5ec62e35 (Luca): a kép a rögzítés után a szerkesztőben is csatolható. */
  it("a leltár utáni kérdés: „megszámoltuk” piszkozatként ment", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(await screen.findByText(supplier.name));
    const question = "Megszámoltátok ezt az árut a leltárban?";
    const asked = new ApiError(question, 409, "ARRIVAL_AFTER_COUNT_REQUIRED");
    purchasingApiMock.create
      .mockRejectedValueOnce(asked)
      .mockRejectedValueOnce(asked);
    const main = () =>
      fireEvent.click(
        screen.getByRole("button", {
          name: "Számla rögzítése és készlet frissítése",
        }),
      );
    main();
    fireEvent.click(await screen.findByRole("button", { name: "Mégse" }));
    expect(screen.queryByText(question)).toBeNull();
    expect(purchasingApiMock.create).toHaveBeenCalledTimes(1);

    await waitFor(main);
    fireEvent.click(
      await screen.findByRole("button", { name: "Igen, megszámoltuk" }),
    );
    await waitFor(() =>
      expect(purchasingApiMock.create).toHaveBeenCalledTimes(3),
    );
    const draft = purchasingApiMock.create.mock.calls.at(-1)![1];
    expect(draft).toMatchObject({ draft: true });
    expect(draft).not.toHaveProperty("arrivedAfterCount");
  });

  it("a leltár utáni kérdésre a „nincs benne” válasz a rögzítéssel megy, piszkozat nélkül", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(await screen.findByText(supplier.name));
    purchasingApiMock.create.mockRejectedValueOnce(
      new ApiError("Előtt vagy után?", 409, "ARRIVAL_AFTER_COUNT_REQUIRED"),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Nem, nincs benne" }),
    );
    await waitFor(() =>
      expect(purchasingApiMock.create).toHaveBeenCalledTimes(2),
    );
    const sent = purchasingApiMock.create.mock.calls.at(-1)![1];
    expect(sent).toMatchObject({ arrivedAfterCount: true });
    expect(sent).not.toHaveProperty("draft");
  });

  it("SCAN-IN-EDITOR: a rögzített számlához itt csatolja a számlaképet", async () => {
    purchasingApiMock.attachScan.mockReset().mockResolvedValue([
      {
        id: "scan-1",
        fileName: "szamla.jpg.pdf",
        createdAt: "2026-10-08T18:00:00.000Z",
      },
    ]);
    render(createElement(PurchaseInvoiceEuEditorPage));
    expect(
      screen.queryByLabelText("Számlakép csatolása"),
    ).not.toBeInTheDocument();

    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
    const input = await screen.findByLabelText("Számlakép csatolása");
    const file = new File(["kep"], "szamla.jpg", { type: "image/jpeg" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() =>
      expect(purchasingApiMock.attachScan).toHaveBeenCalledWith(
        "token-owner",
        "purchase-invoice-1",
        file,
      ),
    );
    expect(
      await screen.findByRole("button", { name: "szamla.jpg.pdf megnyitása" }),
    ).toBeInTheDocument();
  });

  /** #1199 A-007: a sor a NAV sorszámával megy, a szerver ebből köti a NAV sorhoz. */
  it("a NAV-sorból jött tétel a NAV sorszámát is küldi", async () => {
    navApi.detail.mockResolvedValue({
      ...navDetail,
      lines: navDetail.lines.map((line) => ({ ...line, lineNumber: 7 })),
    });
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres.lines).toHaveLength(1);
    expect(keres.lines[0]).toMatchObject({
      navLineNumber: 7,
      sourceDescription: "Teszt termék",
    });
  });

  it("a NAV-ból jött díjsor nem kér javaslatot, a termék-sor igen", async () => {
    // Balázs, 2026-09-29 11:49 UTC: a díjsor-szabály minden szállítóra; a
    // NAV-ból jövő "Szállítási díj" eddig termék-javaslatot kért.
    // BEKAPCSOLT javaslat kell: az alapértelmezett `enabled: false` válasz után
    // a szerkesztő több sort nem kérdez, és a teszt a díjsor nélkül is zöld lenne.
    purchasingApiMock.suggestLine.mockResolvedValue({
      enabled: true,
      decisionRunId: null,
      suggestion: null,
      conflict: false,
      blocked: false,
    });
    navApi.detail.mockResolvedValue({
      ...navDetail,
      lines: [
        navDetail.lines[0]!,
        {
          ...navDetail.lines[0]!,
          lineNumber: 2,
          description: "Szállítási díj",
          lineNetAmount: "1500",
          unitPrice: "1500",
          isCharge: true,
        },
      ],
    });
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(await screen.findByText(supplier.name));

    await waitFor(() =>
      expect(purchasingApiMock.suggestLine).toHaveBeenCalledWith(
        "token-owner",
        expect.objectContaining({ description: "Teszt termék" }),
      ),
    );
    // A szerkesztő a sorokat EGYMÁS UTÁN kérdezi: az első hívás után a
    // következő még úton lehet. Hagyjuk lefutni, és csak utána számoljunk --
    // különben a díjsor kérése a számolás után érkezne, és a teszt zöld maradna.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const descriptions = purchasingApiMock.suggestLine.mock.calls.map(
      ([, request]) => (request as { description: string }).description,
    );
    expect(descriptions).toEqual(["Teszt termék"]);
  });

  /*
    A SZÁLLÍTÓ A TÖRZSSZÁMBÓL (Hanna, 2026-09-30). A NAV részletező a
    törzsszámmal talált szállítót adja; a szerkesztő kiválasztja, és a sor a
    NAV termékkódjaival kér javaslatot - kattintás nélkül. MI PIROSÍT: ha a
    szerkesztő nem választ, a javaslat nem indul; ha a kódok nem kerülnek a
    sorra, a kérés nélkülük megy. A kontroll a szállító nélküli részletező:
    ott se választás, se kérés.
  */
  it("a törzsszámmal ismert szállítót kiválasztja, és a sor a NAV kódjaival kér javaslatot", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue({
      enabled: true,
      decisionRunId: null,
      suggestion: null,
      conflict: false,
      blocked: false,
    });
    suppliersApiMock.detail.mockReset().mockResolvedValue(supplier);
    navApi.detail.mockResolvedValue({
      ...navDetail,
      supplierId: supplier.id,
      lines: [
        {
          ...navDetail.lines[0]!,
          productCodes: [
            { category: "VTSZ", value: "90278017" },
            { category: "OWN", value: "HI98107" },
            { category: "OTHER", value: "5901234123457" },
          ],
          supplierSku: "HI98107",
          ean: "5901234123457",
        },
      ],
    });
    render(createElement(PurchaseInvoiceEuEditorPage));

    await waitFor(() =>
      expect(purchasingApiMock.suggestLine).toHaveBeenCalledWith(
        "token-owner",
        expect.objectContaining({
          supplierId: supplier.id,
          description: "Teszt termék",
          supplierSku: "HI98107",
          ean: "5901234123457",
        }),
      ),
    );
    expect(suppliersApiMock.detail).toHaveBeenCalledWith(
      "token-owner",
      supplier.id,
    );
  });

  it("szállító nélküli NAV-számlánál nem választ, és javaslatot sem kér (kontroll)", async () => {
    suppliersApiMock.detail.mockReset().mockResolvedValue(supplier);
    navApi.detail.mockResolvedValue({ ...navDetail, supplierId: null });
    render(createElement(PurchaseInvoiceEuEditorPage));

    await screen.findByText(supplier.name);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(suppliersApiMock.detail).not.toHaveBeenCalled();
    expect(purchasingApiMock.suggestLine).not.toHaveBeenCalled();
  });

  /*
    Luca, 2026-10-08: on a Slovak invoice she could not name a manual line.
    The field existed, below, unlabelled on a wide screen; the title above it
    is only text. The new line's name field now takes the focus, says what it
    is, and the title points to it until a name is typed.
  */
  it("a kézi tétel neve a fókuszba kerül, és név nélkül nem menthető", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    await screen.findByText(supplier.name);
    fireEvent.click(
      screen.getByRole("button", { name: "Kézi tétel felvétele" }),
    );
    const names = screen.getAllByPlaceholderText("Megnevezés a számlán");
    const field = names.at(-1)!;
    expect(document.activeElement).toBe(field);
    expect(
      screen.getByText(
        /Kézi tétel: a nevét lent, a „Megnevezés a számlán” mezőben add meg/,
      ),
    ).toBeTruthy();
    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
    expect(
      await screen.findByText(/megnevezés megadása kötelező/),
    ).toBeTruthy();
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "Szlovák tétel" } });
    expect(screen.getByText("Szlovák tétel")).toBeTruthy();
  });

  /*
    Luca, 2026-10-08: "akkor is kiadta ezt a hibat", with her name typed. With
    several lines, an EMPTY one elsewhere stopped the save, and the message
    did not say which; it looked like the filled one failed.
  */
  it("kitöltött kézi tétel mellett egy másik, üres sor számát nevezi meg", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    await screen.findByText(supplier.name);
    fireEvent.click(
      screen.getByRole("button", { name: "Kézi tétel felvétele" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Kézi tétel felvétele" }),
    );
    const names = screen.getAllByPlaceholderText("Megnevezés a számlán");
    // the NAV line is the 1st; the 2nd is named, the 3rd is left empty
    fireEvent.change(names.at(-2)!, { target: { value: "Szlovák tétel" } });
    fireEvent.change(screen.getAllByLabelText("Egység").at(-2)!, {
      target: { value: "db" },
    });
    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
    expect(
      await screen.findByText(/^A\(z\) 3\. tétel megnevezése hiányzik/),
    ).toBeTruthy();
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
  });

  it("a NAV-sorból új helyi terméket készít és a számlával együtt küldi", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Új helyi termék létrehozása",
      }),
    );
    expect(
      screen.getByText(
        "A belső cikkszámot az Acropora OS automatikusan generálja mentéskor.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Új helyi termék cikkszáma" }),
    ).not.toBeInTheDocument();
    fireEvent.change(
      screen.getByRole("combobox", {
        name: "Új helyi termék kategóriája",
      }),
      { target: { value: "category-1" } },
    );
    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    expect(purchasingApiMock.create).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            createLocalProduct: {
              name: "Teszt termék",
              primaryCategoryId: "category-1",
              brandId: undefined,
              // card f95615b5: nothing typed, so no rate is sent; the server takes the invoice line's own rate
              vatRate: undefined,
              ean: undefined,
              supplierSku: undefined,
              webshopDraft: false,
            },
            sourceDescription: "Teszt termék",
          }),
        ],
      }),
    );
  });

  // projekt nélkül a foglalás nem indítható, és a sáv megmondja, mi a teendő
  it("projekt nélkül a Projekt hozzáadása le van tiltva, és a sáv megmondja, miért", async () => {
    purchasingApiMock.listProjects.mockResolvedValue([]);
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Új helyi termék létrehozása",
      }),
    );
    expect(
      await screen.findByRole("button", { name: "Projekt hozzáadása" }),
    ).toBeDisabled();
    expect(
      screen.getByText("Előbb hozz létre egy projektet a fenti mezővel."),
    ).toBeInTheDocument();
  });

  it("a bevételezett mennyiséget projekthez tudja foglalni", async () => {
    purchasingApiMock.listProjects.mockResolvedValue([
      {
        id: "project-1",
        projectNumber: "PRJ-000001",
        name: "Állatkerti projekt",
        status: "ACTIVE",
      },
    ]);
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Új helyi termék létrehozása",
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Projekt hozzáadása" }),
    );
    expect(screen.getByRole("combobox", { name: "Projekt" })).toHaveValue(
      "project-1",
    );
    // a foglalás-sáv a foglalást levonja a szabad készletből, és megnevezi
    // a projektet; az összegző a valós foglalást számolja (Direction F)
    expect(
      screen.getByText(
        "Szabad raktárkészlet ebből a sorból: 0 db · PRJ-000001: 1 db foglalva",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("1 számlasor · 1 helyi termék · 1 projektfoglalás"),
    ).toBeInTheDocument();
    fireEvent.click(await screen.findByText(supplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    expect(purchasingApiMock.create).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({
        lines: [
          expect.objectContaining({
            projectAllocations: [{ projectId: "project-1", quantity: 1 }],
          }),
        ],
      }),
    );
  });

  it("EU-s beszerzésnél csak nem magyarországi beszállítót mutat", async () => {
    navigation.params = new URLSearchParams();
    suppliersApiMock.search.mockResolvedValue({
      items: [supplier, euSupplier],
      pagination: { page: 1, pageSize: 10, totalItems: 2, totalPages: 1 },
    });
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.change(
      screen.getByRole("textbox", { name: "Beszállító keresése" }),
      {
        target: { value: "Beszállító" },
      },
    );

    await waitFor(() =>
      expect(suppliersApiMock.search).toHaveBeenCalledWith(
        "token-owner",
        "Beszállító",
        "EU",
      ),
    );
    expect(await screen.findByText(euSupplier.name)).toBeInTheDocument();
    expect(screen.queryByText(supplier.name)).not.toBeInTheDocument();
  });

  it("belföldi beszerzésnél csak magyarországi beszállítót mutat", async () => {
    navigation.params = new URLSearchParams();
    suppliersApiMock.search.mockResolvedValue({
      items: [supplier, euSupplier],
      pagination: { page: 1, pageSize: 10, totalItems: 2, totalPages: 1 },
    });
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(screen.getByRole("button", { name: "Belföldi (kézi)" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "Beszállító keresése" }),
      {
        target: { value: "Beszállító" },
      },
    );

    await waitFor(() =>
      expect(suppliersApiMock.search).toHaveBeenCalledWith(
        "token-owner",
        "Beszállító",
        "DOMESTIC",
      ),
    );
    expect(await screen.findByText(supplier.name)).toBeInTheDocument();
    expect(screen.queryByText(euSupplier.name)).not.toBeInTheDocument();
  });

  it("belföldi új beszállítónál zárolt HU országkódot küld", async () => {
    navigation.params = new URLSearchParams();
    suppliersApiMock.create.mockResolvedValue(supplier);
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(screen.getByRole("button", { name: "Belföldi (kézi)" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Új beszállító létrehozása" }),
    );
    const country = screen.getByRole("textbox", { name: "Ország" });
    expect(country).toHaveValue("HU");
    expect(country).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Beszállító neve" }), {
      target: { value: supplier.name },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Beszállító létrehozása" }),
    );

    await waitFor(() => expect(suppliersApiMock.create).toHaveBeenCalled());
    expect(suppliersApiMock.create).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({ country: "HU" }),
    );
  });

  it("EU-s új beszállítónál az adószámból tölti ki az országkódot", async () => {
    navigation.params = new URLSearchParams();
    suppliersApiMock.create.mockResolvedValue(euSupplier);
    render(createElement(PurchaseInvoiceEuEditorPage));

    fireEvent.click(
      screen.getByRole("button", { name: "Új beszállító létrehozása" }),
    );
    const country = screen.getByRole("textbox", { name: "Ország" });
    expect(country).toHaveValue("");
    expect(country).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Adószám" }), {
      target: { value: "DE123456789" },
    });
    expect(country).toHaveValue("DE");
    fireEvent.change(screen.getByRole("textbox", { name: "Beszállító neve" }), {
      target: { value: euSupplier.name },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Beszállító létrehozása" }),
    );

    await waitFor(() => expect(suppliersApiMock.create).toHaveBeenCalled());
    expect(suppliersApiMock.create).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({
        taxNumber: "DE123456789",
        country: "DE",
      }),
    );
  });

  /** Kártya 600575a0: itt csak név van; az üreset kitölti, a beírtat felajánlja. */
  it("a VIES-név az üres névbe kerül, a beírt nevet csak gombra írja felül", async () => {
    navigation.params = new URLSearchParams();
    viesApi.check.mockResolvedValue({
      valid: true,
      name: "COOLBLUE B.V.",
      address: "WEENA 00664\n3012CN ROTTERDAM",
    });
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(
      screen.getByRole("button", { name: "Új beszállító létrehozása" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Adószám" }), {
      target: { value: "NL810433941B01" },
    });
    const name = screen.getByRole("textbox", { name: "Beszállító neve" });
    fireEvent.click(screen.getByRole("button", { name: "VIES" }));
    await waitFor(() => expect(name).toHaveValue("COOLBLUE B.V."));

    fireEvent.change(name, { target: { value: "Coolblue" } });
    fireEvent.click(screen.getByRole("button", { name: "VIES" }));
    await screen.findByRole("group", { name: "VIES eltérések" });
    expect(name).toHaveValue("Coolblue");
    fireEvent.click(
      screen.getByRole("button", { name: "Felülírás a VIES adataival" }),
    );
    expect(name).toHaveValue("COOLBLUE B.V.");
  });

  /** Balázs on the live site, 2026-10-08: a valid answer without name or address. */
  it("az érvényes, de név nélküli VIES-válasznál megmondja, hogy kézzel kell megadni", async () => {
    navigation.params = new URLSearchParams();
    viesApi.check.mockResolvedValue({ valid: true });
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(
      screen.getByRole("button", { name: "Új beszállító létrehozása" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Adószám" }), {
      target: { value: "DE300632593" },
    });
    fireEvent.click(screen.getByRole("button", { name: "VIES" }));
    expect(
      await screen.findByText(
        "A(z) Németország adóhatósága a VIES-ben nem adja ki a nevet és a címet, ezeket kézzel kell megadni.",
      ),
    ).toBeTruthy();
  });

  /** barracuda #1603: the same stale-answer guard as the supplier editor's. */
  it("a közben átírt adószámra a régi VIES-válasz nem tölt ki semmit", async () => {
    navigation.params = new URLSearchParams();
    let answer: (value: unknown) => void = () => {};
    viesApi.check.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(
      screen.getByRole("button", { name: "Új beszállító létrehozása" }),
    );
    const taxNumber = screen.getByRole("textbox", { name: "Adószám" });
    fireEvent.change(taxNumber, { target: { value: "NL810433941B01" } });
    fireEvent.click(screen.getByRole("button", { name: "VIES" }));
    // the number changes while VIES is answering
    fireEvent.change(taxNumber, { target: { value: "DE123456789" } });
    answer({
      valid: true,
      name: "COOLBLUE B.V.",
      address: "WEENA 00664\n3012CN ROTTERDAM",
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "VIES" })).toBeEnabled(),
    );
    expect(
      screen.getByRole("textbox", { name: "Beszállító neve" }),
    ).toHaveValue("");
    expect(screen.queryByText(/COOLBLUE/)).toBeNull();
  });
});

/** #1199 P-026: a beszállítói számlafájl csak előtölt, a mentés a régi út. */
describe("PurchaseInvoiceEuEditorPage beszállítói számla betöltése", () => {
  const imported: SupplierInvoiceImportResult = {
    format: "XML",
    supplier: {
      name: "Német Beszállító GmbH",
      vatId: "DE123456789",
      country: "DE",
    },
    invoiceNumber: "990001",
    invoiceDate: "2026-09-25",
    dueDate: "2026-10-02",
    currency: "EUR",
    netTotal: 93.5,
    lines: [
      {
        lineNumber: 1,
        supplierSku: "81593",
        ean: "4011444815934",
        description: "Dupla Marin Coral Plugs 10 St., SB",
        quantity: 3,
        unit: "db",
        unitNet: 4.5,
        discountPercent: null,
        lineNet: 13.5,
        isCharge: false,
      },
      {
        lineNumber: 2,
        supplierSku: "z1",
        ean: null,
        description: "Frachtkosten (anteilig)",
        quantity: 1,
        unit: "db",
        unitNet: 80,
        discountPercent: null,
        lineNet: 80,
        isCharge: true,
      },
    ],
    warnings: [],
  };

  beforeEach(() => {
    navigation.params = new URLSearchParams();
    purchasingApiMock.importSupplierInvoice
      .mockReset()
      .mockResolvedValue(imported);
    suppliersApiMock.search.mockResolvedValue({
      items: [euSupplier],
      pagination: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
    });
  });

  function upload() {
    const input = screen.getByLabelText("Beszállítói számla fájl");
    const file = new File(["<x/>"], "Rechnung.xml", { type: "text/xml" });
    fireEvent.change(input, { target: { files: [file] } });
    return file;
  }

  it("fills the header, the supplier search and the lines, without a product", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    const file = upload();

    await screen.findByText("Számla betöltve XML-ből");
    expect(purchasingApiMock.importSupplierInvoice).toHaveBeenCalledWith(
      "token-owner",
      file,
    );
    expect(screen.getByRole("textbox", { name: "Számlaszám" })).toHaveValue(
      "990001",
    );
    expect(
      screen.getByText("Dupla Marin Coral Plugs 10 St., SB"),
    ).toBeInTheDocument();
    expect(screen.getByText("Beszállítói cikkszám: 81593")).toBeInTheDocument();
    // the freight line is a charge, not a product missing from the catalogue
    expect(screen.getAllByText("Nincs terméktörzsben")).toHaveLength(1);
    expect(screen.getAllByText("Díjsor")).toHaveLength(1);
    await waitFor(() =>
      expect(suppliersApiMock.search).toHaveBeenCalledWith(
        "token-owner",
        "DE123456789",
        "EU",
      ),
    );
    // a second file cannot overwrite lines someone may have worked on
    expect(screen.getByLabelText("Beszállítói számla fájl")).toBeDisabled();
  });

  // What must fail: a charge line offered as a product to link or create
  // (acrobot 25066, Marine Aquatics 32600405), or no way out when the reader
  // took a product for a charge.
  it("offers no product buttons on a charge line, until 'Mégis termék'", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    upload();
    await screen.findByText("Frachtkosten (anteilig)");
    expect(
      screen.getAllByRole("button", { name: "Kapcsolás meglévő termékhez" }),
    ).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Új helyi termék létrehozása" }),
    ).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Mégis termék" }));
    expect(
      screen.getAllByRole("button", { name: "Kapcsolás meglévő termékhez" }),
    ).toHaveLength(2);
    expect(screen.queryByText("Díjsor")).not.toBeInTheDocument();
    expect(screen.getAllByText("Nincs terméktörzsben")).toHaveLength(2);
  });

  // What must fail (Balázs, 2026-11-05 20:37, card 1ff7c758): the product search opening at the top of the list, so
  // the user had to scroll up from the line being linked; a second search box left up top while one is open below;
  // the search not focused; the panel staying open after "Mégse" or after the link.
  describe("linking a line to an existing product", () => {
    const openLink = async () => {
      render(createElement(PurchaseInvoiceEuEditorPage));
      upload();
      await screen.findByText("Frachtkosten (anteilig)");
      fireEvent.click(
        screen.getByRole("button", { name: "Kapcsolás meglévő termékhez" }),
      );
      return screen.getByLabelText("Termék keresése");
    };

    it("opens the search inside the line being linked, focused, and shows no second search box", async () => {
      const search = await openLink();
      const lineBox = search.closest("[data-line-state]") as HTMLElement | null;
      expect(lineBox).not.toBeNull();
      expect(
        within(lineBox!).getByText("Dupla Marin Coral Plugs 10 St., SB"),
      ).toBeInTheDocument();
      expect(screen.getByTestId("line-product-search")).toContainElement(
        search,
      );
      expect(search).toHaveFocus();
      expect(screen.getAllByLabelText("Termék keresése")).toHaveLength(1);
      // the manual item stays in the top block
      expect(
        screen.getByRole("button", { name: "Kézi tétel felvétele" }),
      ).toBeInTheDocument();
    });

    it("closes with Mégse, and the top search comes back", async () => {
      await openLink();
      fireEvent.click(
        within(screen.getByTestId("line-product-search")).getByRole("button", {
          name: "Mégse",
        }),
      );
      expect(
        screen.queryByTestId("line-product-search"),
      ).not.toBeInTheDocument();
      const top = screen.getByLabelText("Termék keresése");
      expect(top.closest("[data-line-state]")).toBeNull();
    });

    it("links the chosen product to that line and closes the panel", async () => {
      purchasingApiMock.searchProducts.mockResolvedValue([
        {
          variantId: "variant-1",
          sku: "SKU-1",
          productName: "Kapcsolt termék",
          unit: "db",
          currentStock: 3,
          origin: "LOCAL",
        },
      ]);
      const search = await openLink();
      const lineBox = search.closest("[data-line-state]") as HTMLElement;
      fireEvent.click(await within(lineBox).findByText("Kapcsolt termék"));
      await waitFor(() =>
        expect(
          screen.queryByTestId("line-product-search"),
        ).not.toBeInTheDocument(),
      );
      expect(screen.getByText("Kapcsolt termék")).toBeInTheDocument();
      expect(
        screen.getByLabelText("Termék keresése").closest("[data-line-state]"),
      ).toBeNull();
    });
  });

  it("marks a PDF-read invoice as one to check, with its warnings", async () => {
    purchasingApiMock.importSupplierInvoice.mockResolvedValue({
      ...imported,
      format: "PDF",
      warnings: [
        "PDF-ből olvasva, nem XML-ből: vesd össze a sorokat a számlával mentés előtt.",
      ],
    });
    render(createElement(PurchaseInvoiceEuEditorPage));
    upload();

    expect(
      await screen.findByText("PDF-ből olvasva, ellenőrizendő"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/vesd össze a sorokat a számlával/),
    ).toBeInTheDocument();
  });

  it("shows the reader's refusal and fills nothing", async () => {
    purchasingApiMock.importSupplierInvoice.mockRejectedValue(
      new Error(
        "Ez jóváírás, nem számla: beszerzési számlaként nem tölthető be.",
      ),
    );
    render(createElement(PurchaseInvoiceEuEditorPage));
    upload();

    expect(
      await screen.findByText(/Ez jóváírás, nem számla/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Nincs terméktörzsben")).not.toBeInTheDocument();
  });

  it("saves through the usual invoice path; the supplier code is not sent", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    upload();
    await screen.findByText("Számla betöltve XML-ből");

    fireEvent.click(await screen.findByText(euSupplier.name));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres).toMatchObject({
      source: "EU",
      supplierId: euSupplier.id,
      supplierInvoiceNumber: "990001",
      currency: "EUR",
    });
    expect(keres.lines).toHaveLength(2);
    expect(keres.lines[0]).toMatchObject({
      sourceDescription: "Dupla Marin Coral Plugs 10 St., SB",
      orderedQuantity: 3,
      unitNet: 4.5,
    });
    expect(keres.lines[0].variantId).toBeUndefined();
    expect(JSON.stringify(keres)).not.toContain("81593");
  });
});

/** #1199 P-026 UJ-TERMEK: új termék a számlasorból, és hogy tényleg új-e. */
describe("PurchaseInvoiceEuEditorPage új termék a számlasorból", () => {
  const imported: SupplierInvoiceImportResult = {
    format: "XML",
    supplier: {
      name: "Német Beszállító GmbH",
      vatId: "DE123456789",
      country: "DE",
    },
    invoiceNumber: "990001",
    invoiceDate: "2026-09-25",
    dueDate: null,
    currency: "EUR",
    netTotal: 13.5,
    lines: [
      {
        lineNumber: 1,
        supplierSku: "81593",
        ean: "4011444815934",
        description: "Dupla Marin Coral Plugs 10 St., SB",
        quantity: 3,
        unit: "db",
        unitNet: 4.5,
        discountPercent: null,
        lineNet: 13.5,
        isCharge: false,
      },
    ],
    warnings: [],
  };

  beforeEach(() => {
    navigation.params = new URLSearchParams();
    purchasingApiMock.importSupplierInvoice
      .mockReset()
      .mockResolvedValue(imported);
    suppliersApiMock.search.mockResolvedValue({
      items: [euSupplier],
      pagination: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
    });
  });

  async function importAndStartNewProduct() {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.change(screen.getByLabelText("Beszállítói számla fájl"), {
      target: { files: [new File(["<x/>"], "r.xml", { type: "text/xml" })] },
    });
    await screen.findByText("Számla betöltve XML-ből");
    fireEvent.click(await screen.findByText(euSupplier.name));
    fireEvent.click(
      screen.getByRole("button", { name: "Új helyi termék létrehozása" }),
    );
  }

  it("prefills EAN and supplier code from the invoice and sends the new details", async () => {
    await importAndStartNewProduct();

    expect(screen.getByLabelText("Új helyi termék EAN-je")).toHaveValue(
      "4011444815934",
    );
    expect(
      screen.getByLabelText("Új helyi termék beszállítói cikkszáma"),
    ).toHaveValue("81593");
    await waitFor(() =>
      expect(purchasingApiMock.productConflicts).toHaveBeenCalledWith(
        "token-owner",
        {
          ean: "4011444815934",
          supplierId: euSupplier.id,
          supplierSku: "81593",
        },
      ),
    );
    fireEvent.change(await screen.findByLabelText("Új helyi termék márkája"), {
      target: { value: "brand-dupla" },
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres.lines[0].createLocalProduct).toEqual({
      name: "Dupla Marin Coral Plugs 10 St., SB",
      primaryCategoryId: undefined,
      brandId: "brand-dupla",
      vatRate: undefined,
      ean: "4011444815934",
      supplierSku: "81593",
      // not asked for the webshop: the product stays out of the Medusa projection
      webshopDraft: false,
    });
  });

  it("sends the webshop-draft choice only when it is ticked, and it starts unticked", async () => {
    // Balázs, 2026-09-28 20:53 UTC: into the webshop only if wanted, as a draft.
    await importAndStartNewProduct();
    const box = screen.getByRole("checkbox", {
      name: "Új helyi termék a webshopba is, piszkozatként",
    });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres.lines[0].createLocalProduct.webshopDraft).toBe(true);
  });

  it("says when the product already exists, and links the line to it", async () => {
    purchasingApiMock.productConflicts.mockResolvedValue({
      byEan: {
        variantId: "variant-plugs",
        sku: "ACR-L-000042",
        productName: "Coral Plugs 10 db",
      },
      bySupplierSku: null,
    });
    await importAndStartNewProduct();

    expect(
      await screen.findByText(
        /Ez az EAN már a „Coral Plugs 10 db” \(ACR-L-000042\) termékhez tartozik/,
      ),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Kötés a meglévő termékhez" }),
    );
    expect(screen.getByText("Coral Plugs 10 db")).toBeInTheDocument();
    expect(
      screen.queryByLabelText("Új helyi termék EAN-je"),
    ).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres.lines[0]).toMatchObject({ variantId: "variant-plugs" });
    expect(keres.lines[0].createLocalProduct).toBeUndefined();
  });
});

/** #1199 P-026: javaslat a termék nélküli sorhoz; magától soha nem köt. */
describe("PurchaseInvoiceEuEditorPage sor-javaslat", () => {
  const imported: SupplierInvoiceImportResult = {
    format: "XML",
    supplier: {
      name: "Német Beszállító GmbH",
      vatId: "DE123456789",
      country: "DE",
    },
    invoiceNumber: "990001",
    invoiceDate: "2026-09-25",
    dueDate: null,
    currency: "EUR",
    netTotal: 93.5,
    lines: [
      {
        lineNumber: 1,
        supplierSku: "81593",
        ean: "4011444815934",
        description: "Dupla Marin Coral Plugs 10 St., SB",
        quantity: 3,
        unit: "db",
        unitNet: 4.5,
        discountPercent: null,
        lineNet: 13.5,
        isCharge: false,
      },
      {
        lineNumber: 2,
        supplierSku: "z1",
        ean: null,
        description: "Frachtkosten (anteilig)",
        quantity: 1,
        unit: "db",
        unitNet: 80,
        discountPercent: null,
        lineNet: 80,
        isCharge: true,
      },
    ],
    warnings: [],
  };
  const suggested = (overrides: Record<string, unknown>) => ({
    enabled: true,
    decisionRunId: "run-1",
    suggestion: {
      source: "MAPPING",
      variantId: "variant-plugs",
      sku: "ACR-L-000042",
      productName: "Coral Plugs 10 db",
      confidence: null,
    },
    conflict: false,
    blocked: false,
    ...overrides,
  });

  beforeEach(() => {
    navigation.params = new URLSearchParams();
    purchasingApiMock.importSupplierInvoice
      .mockReset()
      .mockResolvedValue(imported);
    suppliersApiMock.search.mockResolvedValue({
      items: [euSupplier],
      pagination: { page: 1, pageSize: 10, totalItems: 1, totalPages: 1 },
    });
  });

  async function importAndPickSupplier() {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.change(screen.getByLabelText("Beszállítói számla fájl"), {
      target: { files: [new File(["<x/>"], "r.xml", { type: "text/xml" })] },
    });
    await screen.findByText("Számla betöltve XML-ből");
    fireEvent.click(await screen.findByText(euSupplier.name));
  }

  function save() {
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );
  }

  it("asks for the product line once, never for the freight line", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue(suggested({}));
    await importAndPickSupplier();
    await waitFor(() =>
      expect(purchasingApiMock.suggestLine).toHaveBeenCalledTimes(1),
    );
    expect(purchasingApiMock.suggestLine).toHaveBeenCalledWith(
      "token-owner",
      expect.objectContaining({
        supplierId: euSupplier.id,
        description: "Dupla Marin Coral Plugs 10 St., SB",
        supplierSku: "81593",
        ean: "4011444815934",
      }),
    );
  });

  /*
    DIRECTION F (Beszerzés-brief, 2026-09-30, 14., 15. és 18. pont). MI
    PIROSÍT: ha a javaslatos sor nem kapja a meleg ellenőrzendő állapotot, ha
    elfogadás után is ellenőrzendőnek látszik, ha a projektfoglalás sávja nem
    a valós szabad készletet mondja, vagy ha az alsó összegző nem a valós
    sorokat számolja.
  */
  it("a suggested line is marked for review, and after accepting it is linked", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue(suggested({}));
    await importAndPickSupplier();
    await screen.findByText(/Javaslat \(beszállítói leképezés\):/);
    const line = () =>
      screen
        .getByText("Beszállítói cikkszám: 81593")
        .closest("[data-line-state]") as HTMLElement;
    expect(line().getAttribute("data-line-state")).toBe("suggested");
    expect(
      within(line()).getByText("Javaslat ellenőrzendő"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Elfogadom" }));
    expect(line().getAttribute("data-line-state")).toBe("matched");
    expect(within(line()).queryByText("Javaslat ellenőrzendő")).toBeNull();
    expect(within(line()).getByText("Termékhez kötve")).toBeInTheDocument();
    // a kötött sor foglalás-sávja a valós szabad készletet mondja
    expect(
      within(line()).getByText("Nincs projektfoglalás · szabad készlet: 3 db"),
    ).toBeInTheDocument();
    // az összegző a valós sorokból: két számlasor, nincs helyi, nincs foglalás
    expect(
      screen.getByText("2 számlasor · 0 helyi termék · 0 projektfoglalás"),
    ).toBeInTheDocument();
  });

  it("accepting fills the line's product, and the save carries the run", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue(suggested({}));
    await importAndPickSupplier();
    expect(
      await screen.findByText(/Javaslat \(beszállítói leképezés\):/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Elfogadom" }));
    expect(screen.getByText("Coral Plugs 10 db")).toBeInTheDocument();
    save();
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres.lines[0]).toMatchObject({
      variantId: "variant-plugs",
      decisionRunId: "run-1",
      // a linked line carries its supplier code: the server learns from it
      supplierSku: "81593",
    });
    expect(keres.lines[1].decisionRunId).toBeUndefined();
  });

  it("a Jev suggestion shows its confidence; 'Nem ez' hides it and the run still goes with the save", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue(
      suggested({
        suggestion: {
          source: "JEV",
          variantId: "variant-plugs",
          sku: "ACR-L-000042",
          productName: "Coral Plugs 10 db",
          confidence: 0.96,
        },
      }),
    );
    await importAndPickSupplier();
    expect(await screen.findByText(/Javaslat \(Jev\):/)).toBeInTheDocument();
    expect(screen.getByText(/, 96%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Nem ez" }));
    expect(screen.queryByText(/Javaslat \(Jev\):/)).not.toBeInTheDocument();
    save();
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres.lines[0].variantId).toBeUndefined();
    expect(keres.lines[0].decisionRunId).toBe("run-1");
  });

  it("names a conflict and a blocked line, and offers nothing", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue(
      suggested({ suggestion: null, conflict: true }),
    );
    await importAndPickSupplier();
    expect(
      await screen.findByText(/Ütközés: a beszállítói leképezés és az EAN/),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Elfogadom" }),
    ).not.toBeInTheDocument();
  });

  it("with the pilot off it offers nothing and asks no further", async () => {
    // two product lines: after the first "off" answer the second is not asked
    purchasingApiMock.importSupplierInvoice.mockResolvedValue({
      ...imported,
      lines: [
        imported.lines[0]!,
        {
          ...imported.lines[0]!,
          lineNumber: 3,
          supplierSku: "81594",
          description: "Dupla Marin Coral Plugs 20 St., SB",
        },
      ],
    });
    await importAndPickSupplier();
    await waitFor(() =>
      expect(purchasingApiMock.suggestLine).toHaveBeenCalledTimes(1),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(purchasingApiMock.suggestLine).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Javaslat \(/)).not.toBeInTheDocument();
  });
});

/**
 * VÁRHATÓ BEÉRKEZÉS A SZERKESZTŐBEN (?beerkezes=<id>). MI PIROSIT: ha a
 * levélből jött számla nem tölt elő; ha az ismert beszállító nincs
 * kiválasztva; ha a tárolt javaslat helyett új javaslatot kér (új audit-futás
 * nyílna); ha a mentés nem viszi a beérkezés azonosítóját (a tétel a listán
 * maradna) vagy a tárolt futást; ha egy proforma-rendelés hibáját elnyeli.
 */
describe("PurchaseInvoiceEuEditorPage várható beérkezésből", () => {
  const detail = {
    id: "arr-1",
    supplierId: euSupplier.id,
    supplierName: euSupplier.name,
    orderReference: "13858",
    invoiceNumber: "FA00009139",
    documentId: "doc-1",
    fileName: "Facture FA00009139.pdf",
    importResult: {
      format: "PDF",
      supplier: { name: euSupplier.name, vatId: "DE123456789", country: "DE" },
      invoiceNumber: "FA00009139",
      invoiceDate: "2026-09-30",
      dueDate: null,
      currency: "EUR",
      netTotal: 93.5,
      lines: [
        {
          lineNumber: 1,
          supplierSku: "81593",
          ean: null,
          description: "Dupla Marin Coral Plugs",
          quantity: 3,
          unit: "db",
          unitNet: 4.5,
          discountPercent: null,
          lineNet: 13.5,
          isCharge: false,
        },
        {
          lineNumber: 2,
          supplierSku: null,
          ean: null,
          description: "Frachtkosten",
          quantity: 1,
          unit: "db",
          unitNet: 80,
          discountPercent: null,
          lineNet: 80,
          isCharge: true,
        },
      ],
      warnings: [],
    } satisfies SupplierInvoiceImportResult,
    lineSuggestions: [
      {
        lineKey: "import-0-1",
        lineNumber: 1,
        result: {
          enabled: true,
          decisionRunId: "run-arrival-1",
          suggestion: {
            source: "MAPPING",
            variantId: "variant-plugs",
            sku: "ACR-L-000042",
            productName: "Coral Plugs 10 db",
            confidence: null,
          },
          conflict: false,
          blocked: false,
        },
      },
    ],
  };

  beforeEach(() => {
    navigation.params = new URLSearchParams("beerkezes=arr-1");
    arrivalsApi.detail.mockReset().mockResolvedValue(detail);
    suppliersApiMock.detail.mockReset().mockResolvedValue(euSupplier);
  });

  it("fills the invoice, picks the known supplier and shows the kept suggestion without asking again", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));

    expect(
      await screen.findByText("Várható beérkezésből előtöltve"),
    ).toBeInTheDocument();
    expect(arrivalsApi.detail).toHaveBeenCalledWith("token-owner", "arr-1");
    expect(
      await screen.findByText(/Javaslat \(beszállítói leképezés\):/),
    ).toBeInTheDocument();
    expect(screen.getByText(euSupplier.name)).toBeInTheDocument();
    expect(screen.queryByLabelText("Beszállítói számla fájl")).toBeNull();
    // give the suggestion effect a chance: it must not ask for the kept line
    await waitFor(() =>
      expect(suppliersApiMock.detail).toHaveBeenCalledWith(
        "token-owner",
        euSupplier.id,
      ),
    );
    expect(purchasingApiMock.suggestLine).not.toHaveBeenCalled();
  });

  // THE SUPPLIER RECORDED AFTER THE ARRIVAL (Aquarioom, 2026-09-30): nothing
  // was kept at arrival (no supplier then), the detail now names the supplier.
  // What must fail: an empty kept list marking the lines as asked, so the
  // editor asks nothing even with a supplier selected.
  it("with nothing kept at arrival, the resolved supplier's lines are asked live, the charge line not", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue({
      enabled: true,
      decisionRunId: "run-live-1",
      suggestion: null,
      conflict: false,
      blocked: false,
    });
    arrivalsApi.detail.mockResolvedValue({ ...detail, lineSuggestions: [] });
    render(createElement(PurchaseInvoiceEuEditorPage));

    await waitFor(() =>
      expect(purchasingApiMock.suggestLine).toHaveBeenCalledWith(
        "token-owner",
        expect.objectContaining({
          supplierId: euSupplier.id,
          lineKey: "import-0-1",
          supplierSku: "81593",
        }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(purchasingApiMock.suggestLine).toHaveBeenCalledTimes(1);
  });

  it("the save books the arrival and closes the kept run", async () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(await screen.findByRole("button", { name: "Elfogadom" }));
    const save = screen.getByRole("button", {
      name: "Számla rögzítése és készlet frissítése",
    });
    // the form fills from a chain of answers (arrival, supplier, rate, suggestion): a save before the last one finds the
    // form incomplete and sends nothing
    await answered(
      arrivalsApi.detail,
      suppliersApiMock.detail,
      purchasingApiMock.getExchangeRate,
      purchasingApiMock.suggestLine,
    );
    fireEvent.click(save);

    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    const [, keres] = purchasingApiMock.create.mock.calls[0] ?? [];
    expect(keres).toMatchObject({
      expectedArrivalId: "arr-1",
      supplierId: euSupplier.id,
      supplierInvoiceNumber: "FA00009139",
    });
    expect(keres.navIncomingInvoiceId).toBeUndefined();
    expect(keres.lines[0]).toMatchObject({
      variantId: "variant-plugs",
      decisionRunId: "run-arrival-1",
    });
  });

  it("says why a proforma-only order cannot be opened, and fills nothing", async () => {
    arrivalsApi.detail.mockRejectedValue(
      new Error(
        "Ehhez a rendeléshez még csak a proforma érkezett meg, a számla nem.",
      ),
    );
    render(createElement(PurchaseInvoiceEuEditorPage));

    expect(
      await screen.findByText("A várható beérkezés nem tölthető be"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/csak a proforma érkezett meg/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Várható beérkezésből előtöltve")).toBeNull();
  });
});

describe("PurchaseInvoiceEuEditorPage szám-mezők", () => {
  it("az árfolyam gépelés közben megtartja a „401.0” alakot, a betöltött MNB-árfolyamot pedig mutatja (barracuda, #2233)", async () => {
    navigation.params = new URLSearchParams();
    render(createElement(PurchaseInvoiceEuEditorPage));

    const rate = screen.getByRole("spinbutton", { name: "Árfolyam" });
    await waitFor(() => expect(rate).toHaveValue(398.5));

    fireEvent.change(rate, { target: { value: "401.0" } });
    expect((rate as HTMLInputElement).value).toBe("401.0");
    fireEvent.change(rate, { target: { value: "401.05" } });
    expect((rate as HTMLInputElement).value).toBe("401.05");
  });
});

describe("the editor's line state and summary", () => {
  const line = (overrides: Record<string, unknown> = {}) =>
    ({
      variantId: null,
      createLocalProduct: null,
      projectAllocations: [],
      ...overrides,
    }) as unknown as Parameters<typeof lineState>[0] &
      Parameters<typeof submitSummary>[0][number];

  it("names the four states, a conflict or a dismissed suggestion is not a suggestion", () => {
    const suggestion = {
      enabled: true,
      decisionRunId: "r",
      suggestion: {
        source: "MAPPING" as const,
        variantId: "v",
        sku: "S",
        productName: "P",
        confidence: null,
      },
      conflict: false,
      blocked: false,
    };
    expect(lineState(line({ variantId: "v" }), undefined)).toBe("matched");
    expect(
      lineState(line({ createLocalProduct: { name: "x" } }), suggestion),
    ).toBe("local");
    expect(lineState(line(), suggestion)).toBe("suggested");
    expect(lineState(line(), { ...suggestion, dismissed: true })).toBe(
      "unlinked",
    );
    expect(lineState(line(), { ...suggestion, conflict: true })).toBe(
      "unlinked",
    );
    expect(lineState(line(), undefined)).toBe("unlinked");
  });

  it("counts lines, local products and real reservations only", () => {
    expect(submitSummary([])).toBe("Még nincs számlasor");
    expect(
      submitSummary([
        line({
          projectAllocations: [
            { key: "a", projectId: "p1", quantity: 2 },
            { key: "b", projectId: "", quantity: 1 },
            { key: "c", projectId: "p2", quantity: 0 },
          ],
        }),
        line({ createLocalProduct: { name: "x" } }),
      ]),
    ).toBe("2 számlasor · 1 helyi termék · 1 projektfoglalás");
  });
});

// Receiving with a hand scanner (card 9ce4affc). What must fail: Enter saving a half-filled invoice; a scanned barcode not becoming a
// line; a carton booked as a piece without a word; an unlinked line saved in silence.
describe("PurchaseInvoiceEuEditorPage receiving", () => {
  const product = {
    variantId: "variant-1",
    sku: "SKU-1",
    productName: "Olvasott termék",
    unit: "db",
    currentStock: "3",
    origin: "LOCAL",
    exactBarcode: true,
  };

  beforeEach(() => {
    navigation.params = new URLSearchParams();
  });

  const searchField = () => screen.getByLabelText("Termék keresése");

  /** A scanner types into the field and presses Enter; `false`: the page kept the browser from saving. */
  const scan = (code: string, field: HTMLElement = searchField()) => {
    field.focus();
    fireEvent.change(field, { target: { value: code } });
    return fireEvent.keyDown(field, { key: "Enter" });
  };

  const save = () =>
    fireEvent.click(
      screen.getByRole("button", {
        name: "Számla rögzítése és készlet frissítése",
      }),
    );

  it("adds the product of the one exact barcode, saves nothing, and is ready for the next scan", async () => {
    purchasingApiMock.searchProducts.mockResolvedValue([product]);
    render(createElement(PurchaseInvoiceEuEditorPage));

    expect(scan("4006381333931")).toBe(false);

    await screen.findByText("Olvasott termék");
    expect(purchasingApiMock.searchProducts).toHaveBeenCalledWith(
      "token-owner",
      "4006381333931",
    );
    expect(searchField()).toHaveValue("");
    expect(searchField()).toHaveFocus();
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
  });

  it("does not erase the next code while the previous one is looked up", async () => {
    let answer: (found: unknown) => void = () => {};
    purchasingApiMock.searchProducts.mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );
    render(createElement(PurchaseInvoiceEuEditorPage));
    scan("4006381333931");
    await waitFor(() =>
      expect(purchasingApiMock.searchProducts).toHaveBeenCalled(),
    );
    fireEvent.change(searchField(), { target: { value: "590123" } });
    answer([product]);
    await screen.findByText("Olvasott termék");
    expect(searchField()).toHaveValue("590123");
  });

  it("reads a code typed by a reader set to another keyboard layout", async () => {
    purchasingApiMock.searchProducts.mockResolvedValue([product]);
    render(createElement(PurchaseInvoiceEuEditorPage));
    scan("4öö6381333931");
    await screen.findByText("Olvasott termék");
    expect(purchasingApiMock.searchProducts).toHaveBeenCalledWith(
      "token-owner",
      "4006381333931",
    );
  });

  it.each([
    [[{ ...product, exactBarcode: undefined }], "egy terméken sincs rajta"],
    [
      [product, { ...product, variantId: "variant-2", sku: "SKU-2" }],
      "2 terméken is rajta van",
    ],
  ])(
    "adds nothing when the barcode is not one product's (%#)",
    async (found, sentence) => {
      purchasingApiMock.searchProducts.mockResolvedValue(found);
      render(createElement(PurchaseInvoiceEuEditorPage));
      scan("4006381333931");
      expect(await screen.findByRole("status")).toHaveTextContent(sentence);
      expect(screen.getByText(/Még nincs felvett tétel/)).toBeInTheDocument();
      // the code is back in the field, for a look or to be replaced by the next scan
      expect(searchField()).toHaveValue("4006381333931");
    },
  );

  /*
    IN CHROME THE ZERO-DELAY TIMER CAN RUN BEFORE THE RENDER (release rehearsal, 2027-01-02: 8 of 8), so a selection made from
    such a timer found an empty field, and the next scan was typed after the code. Here the timer is put ahead of the render on
    purpose. WHAT TURNS IT RED: the returned code is not selected; the next scan lands behind it.
  */
  it("selects the returned code after the render, so the next scan replaces it", async () => {
    const timer = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      delay?: number,
    ) => {
      if (delay) return timer(run, delay);
      queueMicrotask(run);
      return 0;
    }) as typeof setTimeout);
    try {
      purchasingApiMock.searchProducts.mockResolvedValue([]);
      render(createElement(PurchaseInvoiceEuEditorPage));
      scan("4006381333931");
      await screen.findByRole("status");

      const field = searchField() as HTMLInputElement;
      expect(field).toHaveValue("4006381333931");
      expect(field).toHaveFocus();
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, 13]);

      purchasingApiMock.searchProducts.mockResolvedValue([product]);
      const { value, selectionStart, selectionEnd } = field;
      scan(
        `${value.slice(0, selectionStart!)}5901234123457${value.slice(selectionEnd!)}`,
      );
      await screen.findByText("Olvasott termék");
      expect(purchasingApiMock.searchProducts).toHaveBeenLastCalledWith(
        "token-owner",
        "5901234123457",
      );
    } finally {
      spy.mockRestore();
    }
  });

  it("does not look up a typed name on Enter, and still saves nothing", () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    expect(scan("só")).toBe(false);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(searchField()).toHaveValue("só");
  });

  it("keeps Enter from saving in every field, and leaves it to the buttons", () => {
    render(createElement(PurchaseInvoiceEuEditorPage));
    fireEvent.click(
      screen.getByRole("button", { name: "Kézi tétel felvétele" }),
    );
    for (const field of [
      screen.getByRole("textbox", { name: "Számlaszám" }),
      screen.getByRole("spinbutton", { name: /Tényleges/ }),
    ])
      expect(fireEvent.keyDown(field, { key: "Enter" })).toBe(false);
    expect(
      fireEvent.keyDown(
        screen.getByRole("button", { name: "Mentés piszkozatként" }),
        { key: "Enter" },
      ),
    ).toBe(true);
  });

  /** The NAV invoice counts two cartons; the product it is linked to is sold by the piece. */
  const cartons = async () => {
    navigation.params = new URLSearchParams("navInvoiceId=nav-invoice-1");
    navApi.detail.mockResolvedValue({
      ...navDetail,
      lines: [{ ...navDetail.lines[0]!, quantity: "2", unit: "karton" }],
    });
    purchasingApiMock.searchProducts.mockResolvedValue([product]);
    render(createElement(PurchaseInvoiceEuEditorPage));
    await screen.findByText("Teszt termék");
    fireEvent.click(await screen.findByText(supplier.name));
  };

  const group = () => screen.getByRole("group", { name: /Eltérő egység/ });
  const confirmBox = () => within(group()).getByRole("checkbox");
  const actual = () => screen.getByRole("spinbutton", { name: /Tényleges/ });

  it("warns about cartons linked to a product sold by the piece, and saves only after the quantity is confirmed", async () => {
    await cartons();
    fireEvent.click(
      screen.getByRole("button", { name: "Kapcsolás meglévő termékhez" }),
    );
    scan("4006381333931");
    await waitFor(() => expect(group()).toBeInTheDocument());
    expect(group()).toHaveTextContent(
      "A számlán 2 karton, a termék egysége db.",
    );
    expect(searchField()).toHaveFocus();

    save();
    await screen.findByText(/erősítsd meg a darabszámot a\(z\) 1\. tételnél/);
    expect(purchasingApiMock.create).not.toHaveBeenCalled();

    fireEvent.change(actual(), { target: { value: "24" } });
    fireEvent.click(confirmBox());
    // the invoice's own words stay on the page
    expect(group()).toHaveTextContent("A számlán 2 karton");
    // another quantity asks again
    fireEvent.change(actual(), { target: { value: "23" } });
    expect(confirmBox()).not.toBeChecked();
    fireEvent.change(actual(), { target: { value: "24" } });
    expect(confirmBox()).toBeChecked();

    save();
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    expect(purchasingApiMock.create.mock.calls[0]![1].lines[0]).toMatchObject({
      variantId: "variant-1",
      unit: "db",
      actualQuantity: 24,
      orderedQuantity: 24,
    });
  });

  it("asks for the unit of a product linked from a suggestion, and warns the same way", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue({
      enabled: true,
      decisionRunId: "run-1",
      suggestion: {
        source: "EAN",
        variantId: "variant-1",
        sku: "SKU-1",
        productName: "Olvasott termék",
        confidence: null,
      },
      conflict: false,
      blocked: false,
    });
    await cartons();
    fireEvent.click(await screen.findByRole("button", { name: "Elfogadom" }));
    await waitFor(() => expect(group()).toBeInTheDocument());
    expect(purchasingApiMock.searchProducts).toHaveBeenCalledWith(
      "token-owner",
      "SKU-1",
    );
    save();
    await screen.findByText(/erősítsd meg a darabszámot/);
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
  });

  const suggestOneProduct = () =>
    purchasingApiMock.suggestLine.mockResolvedValue({
      enabled: true,
      decisionRunId: "run-1",
      suggestion: {
        source: "EAN",
        variantId: "variant-1",
        sku: "SKU-1",
        productName: "Olvasott termék",
        confidence: null,
      },
      conflict: false,
      blocked: false,
    });

  it("asks for a word on cartons when the search does not find the linked product", async () => {
    suggestOneProduct();
    await cartons();
    purchasingApiMock.searchProducts.mockResolvedValue([]);
    fireEvent.click(await screen.findByRole("button", { name: "Elfogadom" }));
    await waitFor(() => expect(group()).toBeInTheDocument());
    expect(group()).toHaveTextContent("a termék egysége most nem olvasható ki");

    fireEvent.click(confirmBox());
    save();
    await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
    // nothing to convert to: the invoice's own unit and quantity are saved
    expect(purchasingApiMock.create.mock.calls[0]![1].lines[0]).toMatchObject({
      unit: "karton",
      actualQuantity: 2,
      orderedQuantity: 2,
    });
  });

  it("turns the save buttons off while the unit is looked up", async () => {
    suggestOneProduct();
    await cartons();
    purchasingApiMock.searchProducts.mockReturnValue(new Promise(() => {}));
    fireEvent.click(await screen.findByRole("button", { name: "Elfogadom" }));
    save();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Mentés piszkozatként" }),
      ).toBeDisabled(),
    );
  });

  it("does not save when the linked product's unit cannot be read", async () => {
    purchasingApiMock.suggestLine.mockResolvedValue({
      enabled: true,
      decisionRunId: "run-1",
      suggestion: {
        source: "EAN",
        variantId: "variant-1",
        sku: "SKU-1",
        productName: "Olvasott termék",
        confidence: null,
      },
      conflict: false,
      blocked: false,
    });
    await cartons();
    purchasingApiMock.searchProducts.mockRejectedValue(new Error("offline"));
    fireEvent.click(await screen.findByRole("button", { name: "Elfogadom" }));
    save();
    await screen.findByText(/egysége most nem ellenőrizhető/);
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
  });

  it("says before and after the save how many goods lines will not reach the stock", async () => {
    navigation.params = new URLSearchParams("navInvoiceId=nav-invoice-1");
    navApi.detail.mockResolvedValue({
      ...navDetail,
      lines: [
        navDetail.lines[0]!,
        {
          ...navDetail.lines[0]!,
          lineNumber: 2,
          description: "Szállítási díj",
          isCharge: true,
        },
      ],
    });
    render(createElement(PurchaseInvoiceEuEditorPage));
    await screen.findByText("Szállítási díj");
    fireEvent.click(await screen.findByText(supplier.name));
    // the charge is on the invoice and was never meant for the shelf
    const sentence = "1 sor nincs termékhez kötve, ezek nem kerülnek készletre";
    expect(screen.getByText(`${sentence}.`)).toBeInTheDocument();

    save();
    await screen.findByText(/Számla rögzítve/);
    expect(screen.getByText(new RegExp(sentence))).toBeInTheDocument();
  });

  it.each(["", "2027. 01. 0"])(
    "says in Hungarian that the invoice date is missing or wrong (%j), and saves nothing",
    async (typed) => {
      purchasingApiMock.searchProducts.mockResolvedValue([product]);
      render(createElement(PurchaseInvoiceEuEditorPage));
      fireEvent.change(screen.getByLabelText("Számlaszám"), {
        target: { value: "SZ-1" },
      });
      fireEvent.change(screen.getByLabelText("Számla kelte"), {
        target: { value: typed },
      });

      save();

      expect(
        await screen.findByText("A számla kelte hiányzik vagy hibás."),
      ).toBeInTheDocument();
      expect(screen.queryByText(/Invalid time value/)).toBeNull();
      expect(purchasingApiMock.create).not.toHaveBeenCalled();
    },
  );

  describe("a read code that did not become a line", () => {
    const UNKNOWN = "4006381333931";
    const OTHER = "4006381333948";
    const line = () =>
      screen
        .queryAllByRole("status")
        .map((element) => element.textContent)
        .join(" ");
    const second = { ...product, variantId: "variant-2", sku: "SKU-2" };

    it("stays on the screen after the next ones, until the screen is told otherwise", async () => {
      purchasingApiMock.searchProducts
        .mockResolvedValueOnce([])
        .mockRejectedValueOnce(new Error("network"))
        .mockResolvedValue([product]);
      render(createElement(PurchaseInvoiceEuEditorPage));

      scan(UNKNOWN);
      scan(OTHER);
      scan("5901234123457");
      await screen.findByText("Olvasott termék");

      expect(line()).toContain(
        `Nem került fel: ${UNKNOWN} (egy terméken sincs rajta). Keresd meg név szerint, vagy vedd fel kézi tételként.`,
      );
      expect(line()).toContain(
        `A keresés nem sikerült, nem került fel: ${OTHER}.`,
      );
      expect(line()).not.toContain("5901234123457");

      fireEvent.click(screen.getByRole("button", { name: "Bezárás" }));
      expect(screen.queryByRole("status")).toBeNull();
      expect(searchField()).toHaveFocus();
    });

    it("goes when the same code finds its product after all", async () => {
      purchasingApiMock.searchProducts
        .mockRejectedValueOnce(new Error("network"))
        .mockResolvedValue([product]);
      render(createElement(PurchaseInvoiceEuEditorPage));

      scan(UNKNOWN);
      await screen.findByRole("status");
      scan(UNKNOWN);
      await screen.findByText("Olvasott termék");

      expect(screen.queryByRole("status")).toBeNull();
    });

    it("goes when one of the products it was listed with goes in", async () => {
      purchasingApiMock.searchProducts
        .mockResolvedValueOnce([product, second])
        .mockResolvedValue([second]);
      render(createElement(PurchaseInvoiceEuEditorPage));

      scan(UNKNOWN);
      await screen.findByRole("status");
      expect(line()).toContain(
        "(2 terméken is rajta van). Válassz a listából, vagy olvasd be újra.",
      );
      scan("5901234123457");
      await screen.findByText("Olvasott termék");

      expect(screen.queryByRole("status")).toBeNull();
    });

    const loaded = async () => {
      navigation.params = new URLSearchParams("navInvoiceId=nav-invoice-1");
      navApi.detail.mockResolvedValue(navDetail);
      purchasingApiMock.searchProducts.mockResolvedValue([]);
      render(createElement(PurchaseInvoiceEuEditorPage));
      await screen.findByText("Teszt termék");
      fireEvent.click(await screen.findByText(supplier.name));
      scan(UNKNOWN);
      // the prefill has a status of its own: the entry itself is what must be there before the save
      await waitFor(() =>
        expect(line()).toContain(`Nem került fel: ${UNKNOWN}`),
      );
    };

    it("goes with the saved invoice, and the message of the save names it", async () => {
      await loaded();

      save();

      await screen.findByText(
        new RegExp(`1 beolvasott kód nem került fel: ${UNKNOWN}\\.`),
      );
      expect(line()).not.toContain("Nem került fel:");
    });

    it("read while the save is on its way stays on the screen", async () => {
      await loaded();
      let answer: () => void = () => {};
      const saved = purchasingApiMock.create.getMockImplementation();
      purchasingApiMock.create.mockImplementation(
        (...args: unknown[]) =>
          new Promise((resolve) => {
            answer = () => resolve(saved!(...args));
          }),
      );

      save();
      await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
      scan(OTHER);
      await waitFor(() => expect(line()).toContain(OTHER));
      await act(async () => answer());

      await screen.findByText(
        new RegExp(`1 beolvasott kód nem került fel: ${UNKNOWN}\\.`),
      );
      expect(line()).toContain(`Nem került fel: ${OTHER}`);
      expect(line()).not.toContain(`Nem került fel: ${UNKNOWN}`);
    });

    it("a product read while the save is on its way keeps its line, the saved ones go", async () => {
      await loaded();
      let answer: () => void = () => {};
      const saved = purchasingApiMock.create.getMockImplementation();
      purchasingApiMock.create.mockImplementation(
        (...args: unknown[]) =>
          new Promise((resolve) => {
            answer = () => resolve(saved!(...args));
          }),
      );

      save();
      await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
      purchasingApiMock.searchProducts.mockResolvedValue([product]);
      scan("5901234123457");
      await screen.findByText("Olvasott termék");
      await act(async () => answer());

      await screen.findByText(
        new RegExp(`1 beolvasott kód nem került fel: ${UNKNOWN}\\.`),
      );
      expect(screen.getByText("Olvasott termék")).toBeInTheDocument();
      expect(screen.queryByText("Teszt termék")).toBeNull();
      expect(
        screen.getByText(
          /Amit a mentés közben olvastál be, az még nincs mentve, és a már mentett számlához itt nem adható hozzá\./,
        ),
      ).toBeInTheDocument();
    });

    const held = () => {
      let answer: (found: unknown[]) => void = () => {};
      purchasingApiMock.searchProducts.mockReturnValue(
        new Promise<unknown[]>((resolve) => {
          answer = resolve;
        }),
      );
      return (found: unknown[]) => act(async () => answer(found));
    };

    it("a save pressed while a code is being looked up waits, and sends that line too", async () => {
      await loaded();
      const answer = held();

      scan("5901234123457");
      await act(async () => {});
      save();
      await act(async () => {});
      expect(purchasingApiMock.create).not.toHaveBeenCalled();
      expect(screen.getByText("Várok a beolvasásra…")).toBeInTheDocument();
      await answer([product]);

      await waitFor(() =>
        expect(purchasingApiMock.create).toHaveBeenCalledTimes(1),
      );
      expect(purchasingApiMock.create.mock.calls[0]![1].lines).toHaveLength(2);
      expect(screen.queryByText(/még nincs mentve/)).toBeNull();
    });

    it("a waited code that is on no product stops the save too; saved again, it goes without it", async () => {
      await loaded();
      const answer = held();

      scan("5901234123457");
      await act(async () => {});
      save();
      await answer([]);

      expect(
        screen.getByText(
          /nem lett belőle sor: 5901234123457 \(egy terméken sincs rajta\)/,
        ),
      ).toBeInTheDocument();
      expect(purchasingApiMock.create).not.toHaveBeenCalled();
      save();
      await waitFor(() =>
        expect(purchasingApiMock.create).toHaveBeenCalledTimes(1),
      );
    });

    it("a code still being looked up when the save succeeds is said to be not saved", async () => {
      await loaded();
      let finish: () => void = () => {};
      const saved = purchasingApiMock.create.getMockImplementation();
      purchasingApiMock.create.mockImplementation(
        (...args: unknown[]) =>
          new Promise((resolve) => {
            finish = () => resolve(saved!(...args));
          }),
      );
      save();
      await waitFor(() => expect(purchasingApiMock.create).toHaveBeenCalled());
      const answer = held();
      scan("5901234123457");
      await act(async () => {});
      await act(async () => finish());

      await screen.findByText(
        /Amit a mentés közben olvastál be, az még nincs mentve/,
      );
      await answer([product]);
    });

    it("a lookup that never answers stops the save and names the code; saved again, it goes without it", async () => {
      await loaded();
      held();
      vi.useFakeTimers();
      try {
        scan("5901234123457");
        await act(async () => {});
        save();
        await act(async () => vi.advanceTimersByTimeAsync(8_100));

        expect(purchasingApiMock.create).not.toHaveBeenCalled();
        expect(
          screen.getByText(
            /A mentés nem indult el, mert nem lett belőle sor: 5901234123457 \(a keresése nem jött vissza\)\./,
          ),
        ).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }

      save();
      await screen.findByText(/nem került fel: .*5901234123457/);
      expect(purchasingApiMock.create).toHaveBeenCalledTimes(1);
    });
  });

  it("does not book a barcode scanned into a quantity field", async () => {
    await cartons();
    fireEvent.change(actual(), { target: { value: "4006381333931" } });
    save();
    await screen.findByText(/nem lehet darabszám/);
    expect(purchasingApiMock.create).not.toHaveBeenCalled();
  });
});

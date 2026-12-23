import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ProductDetail, Session } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductDetailPage } from "./product-detail-page";

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  updateExtension: vi.fn(),
  takeCatalogAuthority: vi.fn(),
  setStockTracked: vi.fn(),
  setWebshopExcluded: vi.fn(),
  update: vi.fn(),
  categoryOptions: vi.fn(),
  brandOptions: vi.fn(),
  /*
    A SZALLITASI PROFIL LEKERESE IS A DUPLA RESZE, KULONBEN A LAP ELHASAL.

    A kartya a lap betoltesekor lekeri a profilt. Egy dupla, amibol ez a
    fuggveny hianyzik, nem "kevesebbet ad vissza", hanem `undefined`-ot, es a
    `.then` hivas ott dob -- vagyis a HIVO minden hasznalt erteket meg kell
    kapjon a duplatol, nem csak azt, amit a teszt allit.
  */
  getShippingProfile: vi.fn(async () => null),
  getDiscontinuation: vi.fn(async () => null),
  // the husbandry card of a live animal (V2.2 S2) asks its own endpoint
  husbandry: vi.fn(async () => ({
    productId: "product-1",
    livestockKind: "FISH",
    facts: {},
    verification: { verified: false, byUserId: null, at: null },
    missing: [],
  })),
  saveShippingProfile: vi.fn(),
  // the JEV card beside the description (the server's switch off: no run)
  enrichment: vi.fn(async () => ({
    availability: "off",
    lastRun: null,
    fields: [],
  })),
}));
// The supplier purchase prices card under each variant asks its own API.
const priceLists = vi.hoisted(() => ({
  variantPrices: vi.fn(async (_token: string, variantId: string) => ({
    variantId,
    sellingNetHuf: "10000.00",
    sellingReason: null,
    rows: [],
  })),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));
const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  params: new URLSearchParams(),
}));

// a lap a Direction F óta `PilotThemeRoot` alatt áll (Inter, `next/font/local`)
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => navigation.params,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session, isLoading: false }),
}));
vi.mock("@/lib/api/products", () => ({ productApi: api }));
// the stock correction card reads on its own (card f4ee9eb6); unmocked it would call a server
vi.mock("@/lib/api/stock-corrections", () => ({
  stockCorrectionApi: {
    view: vi.fn(async (_token: string, productId: string) => ({
      productId,
      variants: [],
      isPackage: false,
      packageComponents: [],
      history: [],
    })),
    correct: vi.fn(),
  },
}));
vi.mock("@/lib/api/price-lists", () => ({ priceListsApi: priceLists }));
// the Mediatar pictures card (os-mediatar-menu, slice 3) asks for the product's links: an empty, instant answer
vi.mock("@/lib/api/mediatar", () => ({
  mediatarApi: { links: vi.fn().mockResolvedValue([]) },
}));
/*
  A TERMÉKLAP KEZDŐLAP-KÁRTYÁJA a mountkor lekéri a kiemelt termékeket (`homepageContentApi.featured`); mockolatlanul a hívás a happy-dom alapcímére
  (127.0.0.1:3000) ment, ECONNREFUSED-del bukott (41 hívás egy futásban, mérve 2026-12-01, task d3d8c2c9). Üres lista, azonnali válasz: a kártya mérése nem e
  spec tárgya.
*/
vi.mock("@/lib/api/homepage-content", () => ({
  homepageContentApi: { featured: async () => [], setFeatured: vi.fn() },
}));
// The dose list card (ReefClub slice 7) asks its own API: no row, no suggestion.
vi.mock("@/lib/api/dose-effects", () => ({
  doseEffectApi: {
    forProduct: vi.fn(async () => ({ items: [] })),
    suggestion: vi.fn(async () => ({
      productId: "product-1",
      jev: { status: "NONE", effects: [], sourceRef: null },
      dosing: null,
      rows: [],
    })),
  },
}));
// The manufacturer claims card (T5.3) asks its own API: no claim.
vi.mock("@/lib/api/manufacturer-claims", () => ({
  manufacturerClaimApi: {
    forProduct: vi.fn(async () => ({ items: [], truncated: false })),
  },
}));

const detail: ProductDetail = {
  id: "product-1",
  name: "Reef Salt",
  productType: "PHYSICAL",
  origin: "UNAS",
  catalogAuthority: "UNAS",
  isActive: true,
  webshopSellable: false,
  advisorKind: null,
  fenyIgeny: null,
  aramlasIgeny: null,
  livestockKind: null,
  magyarNev: null,
  angolNev: null,
  nemetNev: null,
  archivedAt: null,
  brand: { id: "brand-1", name: "Acme" },
  primaryCategory: {
    id: "category-1",
    name: "Só",
    isPrimary: true,
    sortOrder: 0,
  },
  primarySku: "SALT-1",
  thumbnail: null,
  unasListing: null,
  grossPrice: null,
  priceSource: "unas" as const,
  saleGrossPrice: null,
  stockOnHand: null,
  description: "Tengeri só",
  descriptionLong: null,
  categories: [],
  images: [],
  channelListings: [],
  variants: [
    {
      id: "variant-1",
      sku: "SALT-1",
      name: null,
      unit: "db",
      isActive: true,
      vatRate: "27",
      sellingGrossPrice: null,
      sellingPriceCurrency: null,
      sellingSaleGrossPrice: null,
      sellingSaleStartsAt: null,
      sellingSaleEndsAt: null,
      manufacturerPartNumber: "MPN-1",
      secondaryUnit: "karton",
      secondaryUnitFactor: "12",
      unasBaseSku: "SKU-1",
      unasVariantValues: null,
      unasReportedStock: "5",
      unasReportedStockSyncedAt: "2026-07-31T10:00:00.000Z",
      barcodes: [
        { id: "barcode-1", code: "5901234123457", isPrimary: true },
        { id: "barcode-2", code: "96385074", isPrimary: false },
      ],
      extension: {
        variantId: "variant-1",
        preferredSupplierId: null,
        defaultPurchaseCurrency: "EUR",
        defaultWarehouseId: null,
        defaultLocationId: null,
        minimumStock: "2",
        optimalStock: "8",
        reorderPoint: "3",
        safetyStock: "1",
        lastPurchaseNetPrice: "10",
        lastPurchaseVatRate: null,
        stockTrackingEnabled: true,
        purchasingDisabled: false,
        phaseOut: false,
        autoReorderEnabled: true,
        internalNote: "Csak belső adat",
        updatedAt: "2026-07-20T10:00:00.000Z",
      },
    },
  ],
  unasMirror: {
    source: "UNAS",
    state: "ACTIVE",
    externalId: "159850145",
    sourceCreatedAt: "2026-07-19T10:00:00.000Z",
    sourceUpdatedAt: "2026-07-20T09:00:00.000Z",
    lastSyncedAt: "2026-07-20T10:00:00.000Z",
    missingSince: null,
    currency: "HUF",
    netPrice: "1000",
    grossPrice: "1270",
    vatRate: "27",
    saleNetPrice: null,
    saleGrossPrice: null,
    saleStartsAt: null,
    saleEndsAt: null,
    priceDisplay: "normal",
    productUrl: null,
    manufacturerUrl: null,
    /**
     * EGYEDI ERTEKEK, SZANDEKOSAN. A korabbi "1" es "1" par egyik allitasban sem
     * szerepelt, es ha most azokra mernenk, a `getByText` a lap barmelyik masik
     * egyesevel osszeakadhatna -- a teszt akkor is zold lenne, ha a harom mezo
     * kozul csak egy jelenik meg.
     *
     * A lepeskoz a TAROLT alakjaban all (`Decimal(19, 6)`): igy az allitas azt is
     * meri, hogy a lap nem kerekit. A maximum `null` MARAD, mert az a hiany
     * kontrollja: ott a `—` jelnek kell allnia, nem uresnek.
     */
    minimumOrderQuantity: "3",
    maximumOrderQuantity: null,
    orderQuantityStep: "0.250000",
    lowStockThreshold: "2",
    backorderAllowed: true,
    variantStockEnabled: false,
    reportedStock: "7.5",
    reportedStockSyncedAt: "2026-07-20T10:00:00.000Z",
  },
  isPackage: false,
  packageComponents: [],
};

const noExtensionDetail: ProductDetail = {
  ...detail,
  variants: [{ ...detail.variants[0]!, extension: null }],
};

const localDetail: ProductDetail = {
  ...detail,
  origin: "LOCAL",
  catalogAuthority: "ACROPORA",
  unasMirror: null,
};

const hufDetail: ProductDetail = {
  ...detail,
  variants: [
    {
      ...detail.variants[0]!,
      extension: {
        ...detail.variants[0]!.extension!,
        defaultPurchaseCurrency: "HUF",
        lastPurchaseNetPrice: "1000",
        lastPurchaseVatRate: "27",
      },
    },
  ],
};

const stockDetail: ProductDetail = {
  ...detail,
  stockOnHand: "24900",
};

const packageDetail: ProductDetail = {
  ...detail,
  stockOnHand: null,
  isPackage: true,
  packageComponents: [
    { variantId: "variant-a", sku: "COMP-A", name: "A összetevő", qty: "2" },
    { variantId: "variant-b", sku: "COMP-B", name: "B összetevő", qty: "0.5" },
  ],
};

const richDescriptionHtml = [
  "<p>Leírás <strong>vastagon</strong> és <em>dőlt</em> szöveggel.</p>",
  "<ul><li>Első tulajdonság</li><li>Második tulajdonság</li></ul>",
  '<a href="https://example.com/adatlap" onclick="alert(1)">Gyártói adatlap</a>',
  '<img src="https://example.com/kep.jpg" onerror="alert(2)" alt="Termékkép" />',
  "<script>alert(3)</script>",
  '<a href="javascript:alert(4)">Veszélyes hivatkozás</a>',
].join("");

const richDescriptionDetail: ProductDetail = {
  ...detail,
  description: richDescriptionHtml,
};

// Finds the <dt>/<dd> pair for a given UNAS mirror field label and scopes
// queries to just that pair, so assertions don't collide with the same
// "10"/"—" text appearing elsewhere on the page (e.g. in the Acropora
// Product Extension editor for the same variant).
const findMirrorField = (label: string) => {
  const dt = screen.getByText(label);
  return within(dt.parentElement as HTMLElement);
};

describe("ProductDetailPage mirror ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navigation.params = new URLSearchParams();
    auth.session = {
      id: "session-owner",
      token: "token-owner",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "owner",
        email: "owner@acropora.local",
        displayName: "Owner",
        role: "OWNER",
        customerId: null,
        supplierId: null,
      },
    };
    api.detail.mockResolvedValue(detail);
    api.updateExtension.mockResolvedValue(detail.variants[0]!.extension);
    api.categoryOptions.mockResolvedValue([]);
    api.brandOptions.mockResolvedValue([]);
  });

  /*
    DIRECTION F (Balázs briefje, 2026-09-30, 6. pont): a jobb oldal nem egy
    függetlenül lefelé csúszó oszlop, hanem párok. MI PIROSÍT: ha a párok
    sorrendje felborul (a jobb oldali kártyák egy tömbben állnának a bal
    oldaliak után), ha a belső megjegyzés kétszer áll a lapon, ha a
    "Készlet és beszerzés" nem a változat értékeit mutatja, ha a többváltozatos
    terméknél egy változat értékét adná ki a termékének, vagy ha a lap a sötét
    preferenciát követné, amihez a tervnek nincs értéke.
  */
  /*
    AZ ÁFA-KULCS A VÁLTOZATNÁL (kártya f95615b5). MI PIROSÍT: ha egy Acropora-gazdájú termék üres kulcsa nem látszik
    hiánynak (a számla és a pénztár ebből dolgozik); ha a UNAS-gazdájú termék üres kulcsa hiánynak látszik (ott a tükör
    tartja); ha a tárolt „27.00” nem 27%-ként áll.
  */
  it("az ÁFA-kulcs a változatnál: Acropora-terméknél az üres hiány, UNAS-terméknél nem", async () => {
    const variant = detail.variants[0]!;
    api.detail.mockResolvedValue({
      ...detail,
      catalogAuthority: "ACROPORA",
      variants: [{ ...variant, vatRate: null }],
    });
    const { unmount } = render(<ProductDetailPage productId="product-1" />);
    const own = await screen.findByText("Változatok és SKU-k");
    const ownSection = own.closest("section")!;
    expect(within(ownSection).getByText("Nincs megadva")).toBeInTheDocument();
    unmount();

    api.detail.mockResolvedValue({
      ...detail,
      variants: [{ ...variant, vatRate: null }],
    });
    const second = render(<ProductDetailPage productId="product-1" />);
    const mirrored = (await screen.findByText("Változatok és SKU-k")).closest(
      "section",
    )!;
    expect(within(mirrored).queryByText("Nincs megadva")).toBeNull();
    second.unmount();

    api.detail.mockResolvedValue({
      ...detail,
      variants: [{ ...variant, vatRate: "27.00" }],
    });
    render(<ProductDetailPage productId="product-1" />);
    const stated = (await screen.findByText("Változatok és SKU-k")).closest(
      "section",
    )!;
    expect(within(stated).getByText("27%")).toBeInTheDocument();
  });

  it("a kártyák páronként állnak: bal, jobb, bal, jobb", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    const titles = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual([
      "Katalógusgazda",
      "Alapadatok",
      // the manual permanently-discontinued mark (V4.2) in its own row, with no card beside it
      "Véglegesen megszűnt termék",
      "Szállítási jellemzők",
      // the product dose list (ReefClub slice 7) under the shipping card
      "Adag-hatás",
      // the manufacturer claims (T5.3) in the same left stack, content rights
      "Gyártói állítások",
      "Készlet és beszerzés",
      // the hand stock correction (card f4ee9eb6) under it, in the same right stack
      "Készlet javítása",
      "UNAS terméktükör",
      "Csatornák",
      "Változatok és SKU-k",
      "Belső megjegyzés",
      "Termékleírás",
      // the JEV card stands beside the description (2026-10-02, discovery Q1)
      "JEV adatellenőrzés",
      "Képek",
      // the Mediatar pictures (os-mediatar-menu, slice 3) in a row of their own
      "Képek a Mediatárból",
    ]);
  });

  it("az élő állat lapján megjelenik a Tartási adatok kártya, más terméken nem", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    expect(screen.queryByText("Tartási adatok")).toBeNull();
    expect(api.husbandry).not.toHaveBeenCalled();
  });

  it("az élő állat lapján (livestockKind) a kártya megjelenik és lekéri a tartási adatokat", async () => {
    api.detail.mockResolvedValue({ ...detail, livestockKind: "FISH" });
    render(<ProductDetailPage productId="product-1" />);
    expect(await screen.findByText("Tartási adatok")).toBeTruthy();
    await waitFor(() =>
      expect(api.husbandry).toHaveBeenCalledWith("token-owner", "product-1"),
    );
  });

  // card 20b0dd47, acrobot 46058: the names card on every live animal, the fish included; not on other products
  it.each(["FISH", "CORAL", "INVERTEBRATE"] as const)(
    "a Nevek kártya élő állaton megjelenik: %s",
    async (kind) => {
      api.detail.mockResolvedValue({ ...detail, livestockKind: kind });
      render(<ProductDetailPage productId="product-1" />);
      await screen.findByText("UNAS terméktükör");
      expect(await screen.findByText("Magyar név")).toBeTruthy();
    },
  );

  it("a Nevek kártya nem élő állaton nincs a lapon", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    expect(screen.queryByText("Magyar név")).toBeNull();
  });

  it("a JEV kártya a szerver kapcsolóját mondja, és az aloldalra visz", async () => {
    render(<ProductDetailPage productId="product-1" />);
    const card = (
      await screen.findByRole("heading", { name: "JEV adatellenőrzés" })
    ).closest("section") as HTMLElement;
    expect(
      await within(card).findByText(
        "A termékadat-ellenőrzés jelenleg nem elérhető.",
      ),
    ).toBeTruthy();
    expect(
      within(card)
        .getByRole("link", { name: "Adatellenőrzés megnyitása" })
        .getAttribute("href"),
    ).toBe("/products/product-1/adatellenorzes");
    expect(api.enrichment).toHaveBeenCalledWith("token-owner", "product-1");
  });

  it("ha a JEV állapot nem jön meg, a kártya hibát mond, a termék lapja marad", async () => {
    api.enrichment.mockRejectedValueOnce(new Error("boom"));
    render(<ProductDetailPage productId="product-1" />);
    const card = (
      await screen.findByRole("heading", { name: "JEV adatellenőrzés" })
    ).closest("section") as HTMLElement;
    expect((await within(card).findByRole("alert")).textContent).toBe(
      "Az ellenőrzés állapota nem tölthető be.",
    );
    expect(screen.getByText("UNAS terméktükör")).toBeTruthy();
  });

  it("a forintos beszerzési árat Ft-ként írja, a devizásét a kódjával", async () => {
    api.detail.mockResolvedValue(hufDetail);
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    const stockCard = screen
      .getByRole("heading", { name: "Készlet és beszerzés" })
      .closest("section") as HTMLElement;
    expect(
      within(stockCard).getByText("Beszerzár").parentElement?.textContent,
    ).toBe("Beszerzár1000 Ft");
  });

  it("egyváltozatos terméknél a belső megjegyzés egyszer áll, a meleg kártyában, és a készlet-kártya a változat értékeit mutatja", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    const note = screen.getByText("Csak belső adat");
    const noteCard = note.closest("section");
    expect(noteCard?.querySelector("h2")?.textContent).toBe("Belső megjegyzés");
    expect(noteCard?.className).toContain("bg-pilot-accent-warm-soft");

    const stockCard = screen
      .getByRole("heading", { name: "Készlet és beszerzés" })
      .closest("section") as HTMLElement;
    const field = (label: string) =>
      within(stockCard).getByText(label).parentElement?.textContent;
    expect(field("Beszerzár")).toBe("Beszerzár10,00 EUR");
    expect(field("Minimum")).toBe("Minimum2");
    expect(field("Optimális")).toBe("Optimális8");
    expect(field("Újrarendelési pont")).toBe("Újrarendelési pont3");
  });

  // Picasso 3.21: an empty internal note read "Nincs belső megjegyzés" inside a warm (orange) box, which looks like a warning
  it("üres belső megjegyzés nem meleg (narancs) kártyában áll", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      variants: detail.variants.map((variant) => ({
        ...variant,
        extension: variant.extension
          ? { ...variant.extension, internalNote: null }
          : variant.extension,
      })),
    } as typeof detail);
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    const line = screen.getByText("Nincs belső megjegyzés.");
    const card = line.closest("section");
    expect(card?.querySelector("h2")?.textContent).toBe("Belső megjegyzés");
    expect(card?.className).not.toContain("bg-pilot-accent-warm-soft");
  });

  it("többváltozatos terméknél a készlet-kártya a Változatok kártyára utal, nem egy változat értékét adja ki", async () => {
    const first = detail.variants[0]!;
    api.detail.mockResolvedValue({
      ...detail,
      variants: [
        first,
        {
          ...first,
          id: "variant-2",
          sku: "SALT-2",
          unasBaseSku: "SKU-2",
          barcodes: [],
          extension: { ...first.extension!, variantId: "variant-2" },
        },
      ],
    });
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    const stockCard = screen
      .getByRole("heading", { name: "Készlet és beszerzés" })
      .closest("section") as HTMLElement;
    expect(within(stockCard).queryByText("Beszerzár")).toBeNull();
    expect(
      within(stockCard).getByText(
        "Változatonként: a Változatok és SKU-k kártyán.",
      ),
    ).toBeInTheDocument();
  });

  it("sötét preferencia mellett is világos marad, mert a terv színeinek nincs sötét értéke", async () => {
    window.localStorage.setItem("acropora-theme-preference", "dark");
    try {
      const { container } = render(<ProductDetailPage productId="product-1" />);
      await screen.findByText("UNAS terméktükör");
      // A tárolt preferenciát a hook EFFEKTBEN olvassa: az első render még
      // "light" akkor is, ha a lap a sötétet követné. Az effektek lefutása
      // után mérünk, különben a hibás kód is zöld (mérve, 2026-09-30).
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(
        container.querySelector("[data-theme]")?.getAttribute("data-theme"),
      ).toBe("light");
    } finally {
      window.localStorage.removeItem("acropora-theme-preference");
    }
  });

  // T7a (card 4ab450d7). WHAT TURNS IT RED: a taken-over product's mirror still saying "Szinkronban", or a shop-mastered one saying "Befagyott".
  it("az átvett termék tükre befagyottnak látszik, a UNAS-gazdájúé szinkronban", async () => {
    api.detail.mockResolvedValue({ ...detail, catalogAuthority: "ACROPORA" });
    const taken = render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    expect(screen.getByText("Befagyott")).toBeInTheDocument();
    expect(
      screen.getByText(/az átvétel óta nem frissülnek/),
    ).toBeInTheDocument();
    expect(screen.queryByText("Szinkronban")).toBeNull();
    taken.unmount();

    api.detail.mockResolvedValue({ ...detail, catalogAuthority: "UNAS" });
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    expect(screen.getByText("Szinkronban")).toBeInTheDocument();
    expect(screen.queryByText("Befagyott")).toBeNull();
  });

  it("az UNAS terméktükör árai Ft-tal és tizedes kerekítéssel jelennek meg, nem nyers számként", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      unasMirror: {
        ...detail.unasMirror!,
        netPrice: "6141.7323",
        grossPrice: "7800",
        saleGrossPrice: "3500",
      },
    });
    render(<ProductDetailPage productId="product-1" />);

    await screen.findByText("UNAS terméktükör");
    expect(screen.getByText("6141,73 Ft")).toBeInTheDocument();
    expect(screen.getByText("7800 Ft")).toBeInTheDocument();
    expect(screen.getByText("3500 Ft")).toBeInTheDocument();
    expect(screen.queryByText(/6141\.7323/)).not.toBeInTheDocument();
  });

  it("a változat saját beállításai telefonon két oszlopban állnak, nem egy hosszú listában", async () => {
    render(<ProductDetailPage productId="product-1" />);

    await screen.findByText("UNAS terméktükör");
    const list = screen
      .getAllByText("Beszerzési deviza")[0]!
      .closest("dl") as HTMLElement;
    expect(list.className).toContain("grid-cols-2");
    expect(list.className).toContain("sm:grid-cols-3");
  });

  it("separates the read-only UNAS mirror from Acropora extension data", async () => {
    render(<ProductDetailPage productId="product-1" />);

    expect(await screen.findByText("UNAS-termék")).toBeInTheDocument();
    expect(await screen.findByText("UNAS terméktükör")).toBeInTheDocument();
    expect(
      screen.getByText("Product Master adatok · csak olvasható"),
    ).toBeInTheDocument();
    expect(screen.getByText("159850145")).toBeInTheDocument();
    expect(screen.getByText("1270 Ft")).toBeInTheDocument();
    expect(
      screen.getByText("Összehasonlító adat, nem az Acropora készlet."),
    ).toBeInTheDocument();
    expect(screen.getByText("Acropora Product Extension")).toBeInTheDocument();
    expect(screen.getByText("Csak belső adat")).toBeInTheDocument();
  });

  /**
   * A szerkesztő megjelenése a TULAJDONJOGON múlik, nem a jogosultságon. Mind a
   * két felét állítjuk: egy webshop-gazdájú terméken nem jelenhet meg, egy
   * átvetten meg kell jelennie. Csak az elsőt nézve egy olyan felület is
   * átmenne, ami sehol nem kínál szerkesztést; csak a másodikat nézve egy
   * olyan, ami mindenhol.
   */
  /**
   * A RENDELESI KORLATOK, HAROM KULON ALLITASSAL.
   *
   * MIERT NEM EGY: harom kulon sor viszi oket a lapon, es egy osszevont allitas
   * elbukna, ha barmelyik hianyzik, de nem mondana meg, MELYIK.
   *
   * ES MIERT A CIMKE SZULOJEBEN KERESSUK AZ ERTEKET, nem a lapon barhol: az
   * elso valtozat `getByText("3")` alakban allt, es "Found multiple elements"
   * hibaval elhasalt -- a harmas mashol is all a lapon. Egy ilyen allitas nem
   * attol lenne jo, hogy egyedi erteket valasztunk (az a kovetkezo fixture-nal
   * ujra elromlana), hanem attol, hogy a SZERKEZETET meri: a cimke melletti
   * ertek az, ami bizonyit.
   */
  it("kiírja a minimális rendelhető mennyiséget a tükör-adatok közt", async () => {
    render(<ProductDetailPage productId="product-1" />);

    const cimke = await screen.findByText("Minimális rendelhető mennyiség");
    expect(cimke.parentElement?.textContent).toContain("3");
  });

  it("kiírja a rendelési lépésközt, a tárolt pontosságával", async () => {
    render(<ProductDetailPage productId="product-1" />);

    const cimke = await screen.findByText("Rendelési lépésköz");
    expect(cimke.parentElement?.textContent).toContain("0.250000");
  });

  /**
   * A HIANYZO MAXIMUM KONTROLLJA. A mert adatban a maximum a legritkabb a
   * haromkozul (a 09-03-as exporton het termeken all), tehat ez az ag fut le
   * szinte mindenhol -- es a lapnak akkor is ki kell irnia a SORT, nem
   * elhagynia, kulonben a kollega nem tudja megkulonboztetni a "nincs korlat"
   * es a "nem tudjuk" esetet.
   */
  it("hiányzó maximumnál is kiírja a sort, üres jellel", async () => {
    render(<ProductDetailPage productId="product-1" />);

    const cimke = await screen.findByText("Maximális rendelhető mennyiség");
    expect(cimke).toBeInTheDocument();
    expect(cimke.parentElement?.textContent).toContain("—");
  });

  it("nem kínál szerkesztőt a webshop által gondozott terméken", async () => {
    render(<ProductDetailPage productId="product-1" />);

    expect(await screen.findByText("UNAS-termék")).toBeInTheDocument();
    expect(screen.queryByText("Alapadatok szerkesztése")).toBeNull();
  });

  it("az átvett terméken megjeleníti az alapadatok szerkesztőjét", async () => {
    api.detail.mockResolvedValue(localDetail);

    render(<ProductDetailPage productId="product-1" />);

    expect(
      await screen.findByText("Alapadatok szerkesztése"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Név")).toBeInTheDocument();
    /*
      A LEIRAS A KOZOS SZERKESZTO: a TipTap egy effektben jon letre
      (`immediatelyRender: false`), tehat a neve egy korrel kesobb all ott.
    */
    expect(await screen.findByLabelText("Rövid leírás")).toBeInTheDocument();
    expect(screen.getByLabelText("Hosszú leírás")).toBeInTheDocument();
    expect(screen.getByLabelText("Elsődleges kategória")).toBeInTheDocument();
  });

  it("a helyi terméket külön Acropora OS badge-dzsel jelöli", async () => {
    api.detail.mockResolvedValue(localDetail);

    render(<ProductDetailPage productId="product-1" />);

    expect(
      await screen.findByText("Helyi Acropora OS-termék"),
    ).toBeInTheDocument();
    expect(screen.queryByText("UNAS terméktükör")).not.toBeInTheDocument();
  });

  // A KÉSZLETKEZELÉS ÉS A MÉRTÉKEGYSÉG SZERKESZTŐJE (kártya 94f8e5d0, acrobot 71040): csak az OS-ben felvett terméken. MI PIROSÍT: ha a UNAS-terméken is megjelenne; ha a helyin nem.
  it("a készletkezelés kártya és a mértékegység szerkesztője csak a helyi terméken látszik", async () => {
    api.detail.mockResolvedValue(localDetail);
    const { unmount } = render(<ProductDetailPage productId="product-1" />);
    expect(await screen.findByText("Készletkezelés")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mértékegység módosítása" }),
    ).toBeInTheDocument();
    unmount();
    api.detail.mockResolvedValue(detail);
    render(<ProductDetailPage productId="product-1" />);
    expect(await screen.findByText("UNAS-termék")).toBeInTheDocument();
    expect(screen.queryByText("Készletkezelés")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Mértékegység módosítása" }),
    ).toBeNull();
  });

  // A WEBSHOP KÁRTYA (kártya 94f8e5d0, S1, acrobot 71091): csak az OS-ben felvett terméken. MI PIROSÍT: ha a UNAS-terméken is megjelenne; ha a helyin nem; ha a hiányzó jelző (régi szerver) webshopos terméknek látszana.
  it("a webshop kártya csak a helyi terméken látszik, és a hiányzó jelzőt kizártnak olvassa", async () => {
    api.detail.mockResolvedValue(localDetail);
    const { unmount } = render(<ProductDetailPage productId="product-1" />);
    expect(await screen.findByText("Webshop")).toBeInTheDocument();
    expect(screen.getByText("Csak bolti")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Webshopra is felveszem" }),
    ).toBeInTheDocument();
    unmount();
    api.detail.mockResolvedValue(detail);
    const second = render(<ProductDetailPage productId="product-1" />);
    expect(await screen.findByText("UNAS-termék")).toBeInTheDocument();
    expect(screen.queryByText("Csak bolti")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Webshopra is felveszem" }),
    ).toBeNull();
    // az ÁTVETT termék (UNAS-eredet, Acropora-gazda) sem kapja meg: a kártya a helyi termék dolga
    second.unmount();
    api.detail.mockResolvedValue({ ...detail, catalogAuthority: "ACROPORA" });
    render(<ProductDetailPage productId="product-1" />);
    expect(
      await screen.findByText("Alapadatok szerkesztése"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Csak bolti")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Webshopra is felveszem" }),
    ).toBeNull();
  });

  // AZ OS-BEN FELVETT TERMÉK SZÖVEGEI (kártya 94f8e5d0, acrobot 71030). MI PIROSÍT: ha a helyi termék adatlapján átvételkori UNAS-érték vagy "a UNAS-ból töltődik" állna; ha az oldal nem adná át a helyi jelzést; ha a UNAS-termék szövege megváltozna.
  it("a helyi terméken nincs átvételkori UNAS-érték és UNAS-ból töltődő szállítás, a UNAS-terméken marad", async () => {
    api.detail.mockResolvedValue(localDetail);
    const { unmount } = render(<ProductDetailPage productId="product-1" />);
    expect(
      await screen.findByText("Helyi Acropora OS-termék"),
    ).toBeInTheDocument();
    expect(screen.getByText(/az OS-ben vették fel/)).toBeInTheDocument();
    expect(screen.queryByText(/Az átvételkori UNAS-értéken áll/)).toBeNull();
    expect(screen.getByText(/nincs UNAS-adata/)).toBeInTheDocument();
    expect(screen.queryByText(/A UNAS-ból töltődik/)).toBeNull();
    // a további UNAS-szagú szövegek (kártya 94f8e5d0, acrobot 71060): a UNAS-készlet felirat, a "nem tartozik terméktükör" sáv, a megszűnt-kártya UNAS-állapot mondata, a leírás-súgó szinkron-mondata
    expect(screen.queryByText("UNAS készlet")).toBeNull();
    expect(screen.queryByText(/nem tartozik UNAS terméktükör/)).toBeNull();
    // a megszűnt-kártya aszinkron tölt: előbb megvárjuk, hogy kiírja a saját mondatát, különben a hiány-állítás üres világot mérne
    expect(
      await screen.findByText(/Nincs végleg megszűntnek jelölve/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/a UNAS-állapotból jelzi/)).toBeNull();
    expect(await screen.findByLabelText("Rövid leírás")).toBeInTheDocument();
    expect(screen.queryByText(/a szinkron nem hozza vissza/)).toBeNull();
    expect(screen.getByText(/nem lehet visszahozni/)).toBeInTheDocument();
    unmount();
    api.detail.mockResolvedValue(detail);
    render(<ProductDetailPage productId="product-1" />);
    expect(await screen.findByText("UNAS-termék")).toBeInTheDocument();
    expect(screen.getByText(/A UNAS-ból töltődik/)).toBeInTheDocument();
    expect(screen.getByText("UNAS készlet")).toBeInTheDocument();
    // aszinkron tölt (a CI-n a getByText még üres kártyát talált): megvárjuk
    expect(
      await screen.findByText(/a UNAS-állapotból jelzi/),
    ).toBeInTheDocument();
  });

  it("a csomagterméket számított készlettel és komponenslistával jelöli", async () => {
    api.detail.mockResolvedValue(packageDetail);

    render(<ProductDetailPage productId="product-1" />);

    expect(
      await screen.findByText("Számított csomagtermék"),
    ).toBeInTheDocument();
    expect(screen.getByText("Nincs önálló készlet")).toBeInTheDocument();
    expect(screen.getByText("Csomag összetevői")).toBeInTheDocument();
    expect(screen.getByText("COMP-A")).toBeInTheDocument();
    expect(screen.getByText("COMP-B")).toBeInTheDocument();
  });

  it("edits only the Acropora-owned extension fields", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    fireEvent.click(screen.getByRole("button", { name: "Szerkesztés" }));
    fireEvent.change(screen.getByLabelText("Minimumkészlet"), {
      target: { value: "4,5" },
    });
    fireEvent.change(screen.getByLabelText("Belső megjegyzés"), {
      target: { value: "Frissített belső adat" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.updateExtension).toHaveBeenCalledWith(
        "token-owner",
        "variant-1",
        expect.objectContaining({
          minimumStock: "4.5",
          internalNote: "Frissített belső adat",
        }),
      ),
    );
    await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(2));
  });

  it("visszalépéskor megőrzi a lista szűrt URL-jét a returnTo paraméterből", async () => {
    navigation.params = new URLSearchParams(
      `returnTo=${encodeURIComponent("q=reef&page=3")}`,
    );
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    // a visszalépés a bal felső nyíl-link (a közös alak, picasso R12): a cél a szűrt lista
    expect(
      screen.getByRole("link", { name: "Termékek" }).getAttribute("href"),
    ).toBe("/products?q=reef&page=3");
  });

  it("returnTo paraméter nélkül az alap lista URL-re lép vissza", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    expect(
      screen.getByRole("link", { name: "Termékek" }).getAttribute("href"),
    ).toBe("/products");
  });

  it("a termékleírást a Képek kártya fölött, külön kártyában jeleníti meg", async () => {
    render(<ProductDetailPage productId="product-1" />);

    const description = await screen.findByText("Termékleírás");
    expect(screen.getByText("Tengeri só")).toBeInTheDocument();
    const images = screen.getByText("Képek");
    expect(
      description.compareDocumentPosition(images) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  // picasso leltár 3.21: mentett beállítás nélkül EGY mondat nevezi meg a mezőket (a 07-21-i döntés szerint a mezők mentés előtt is
  // ismertek), nem tizenkét üres "—" sor változatonként. Az ellenpróba a következő eset: mentett beállításnál a rács áll.
  it("mentett beállítás nélkül egy mondat nevezi meg a mezőket, üres rács nélkül", async () => {
    api.detail.mockResolvedValue(noExtensionDetail);
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    const sentence = screen.getByText(
      /^Ehhez a változathoz még nincs mentett saját beállítás\./,
    );
    expect(sentence.textContent).toContain("beszerzési deviza");
    expect(sentence.textContent).toContain("utolsó beszerzési ár");
    expect(sentence.textContent).toContain("minimumkészlet");
    expect(screen.queryByText("Beszerzési deviza")).not.toBeInTheDocument();
    expect(screen.queryByText("Minimumkészlet")).not.toBeInTheDocument();
  });

  it("nem forintos devizánál egyetlen beszerzési ár mezőt mutat", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    // the currency rides on the amount now, not on the label (T1.5)
    expect(screen.getByText("Utolsó beszerzési ár")).toBeInTheDocument();
    expect(
      screen.getByText("Utolsó beszerzési ár").nextElementSibling?.textContent,
    ).toBe("10,00 EUR");
    expect(
      screen.queryByText("Utolsó beszerzési nettó ár"),
    ).not.toBeInTheDocument();
  });

  it("forintos devizánál nettó, ÁFA és számított bruttó árat mutat", async () => {
    api.detail.mockResolvedValue(hufDetail);
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    expect(screen.getByText("Utolsó beszerzési nettó ár")).toBeInTheDocument();
    expect(
      screen.getByText("Utolsó beszerzési nettó ár").nextElementSibling
        ?.textContent,
    ).toBe("1000 Ft");
    expect(screen.getByText("Utolsó beszerzési ÁFA")).toBeInTheDocument();
    // its own field: the variant's VAT rate stands on the page too (card f95615b5)
    expect(
      screen.getByText("Utolsó beszerzési ÁFA").nextElementSibling?.textContent,
    ).toBe("27%");
    expect(screen.getByText("Utolsó beszerzési bruttó ár")).toBeInTheDocument();
    // was the raw "1270.00" (T1.5): the computed gross goes through the formatter
    expect(
      screen.getByText("Utolsó beszerzési bruttó ár").nextElementSibling
        ?.textContent,
    ).toBe("1270 Ft");
  });

  it("nem forintos devizánál egy mezőként menti az utolsó beszerzési árat", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    fireEvent.click(screen.getByRole("button", { name: "Szerkesztés" }));
    fireEvent.change(screen.getByLabelText("Utolsó beszerzési ár"), {
      target: { value: "12,5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.updateExtension).toHaveBeenCalledWith(
        "token-owner",
        "variant-1",
        expect.objectContaining({
          lastPurchaseNetPrice: "12.5",
          lastPurchaseVatRate: null,
        }),
      ),
    );
  });

  it("HUF devizára váltva a nettó/ÁFA mezőket menti, a bruttót nem", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    fireEvent.click(screen.getByRole("button", { name: "Szerkesztés" }));
    fireEvent.change(screen.getByLabelText("Beszerzési deviza"), {
      target: { value: "HUF" },
    });
    expect(
      await screen.findByText("Utolsó beszerzési nettó ár"),
    ).toBeInTheDocument();
    // the pilot field hands the number keyboard and the spacing on to the real input (barracuda, #2312)
    expect(screen.getByLabelText("Utolsó beszerzési nettó ár")).toHaveAttribute(
      "inputmode",
      "decimal",
    );
    expect(screen.getByLabelText("Utolsó beszerzési nettó ár")).toHaveClass(
      "mt-1",
    );
    fireEvent.change(screen.getByLabelText("Utolsó beszerzési nettó ár"), {
      target: { value: "1000" },
    });
    fireEvent.change(screen.getByLabelText("Utolsó beszerzési ÁFA"), {
      target: { value: "27" },
    });
    await waitFor(() =>
      // the edit form's computed gross (its label is a <span>), not the UNAS mirror's own
      // "Bruttó ár", which can show the same amount and would make this a decoy
      expect(
        screen
          .getAllByText("Bruttó ár")
          .filter((label) => label.tagName === "SPAN")
          .map((label) => label.nextElementSibling?.textContent),
      ).toEqual(["1270 Ft"]),
    );

    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.updateExtension).toHaveBeenCalledWith(
        "token-owner",
        "variant-1",
        expect.objectContaining({
          defaultPurchaseCurrency: "HUF",
          lastPurchaseNetPrice: "1000",
          lastPurchaseVatRate: "27",
        }),
      ),
    );
  });

  it("nem mutatja a Minimum mennyiséget és a Lépésközt az UNAS terméktükörben", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    expect(screen.queryByText("Minimum mennyiség")).not.toBeInTheDocument();
    expect(screen.queryByText("Lépésköz")).not.toBeInTheDocument();
  });

  it("az UNAS terméktükörben megjeleníti az utolsó beszerárat a devizájával", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    // detail fixture: primarySku "SALT-1" variant extension has
    // lastPurchaseNetPrice "10" / defaultPurchaseCurrency "EUR".
    const field = findMirrorField("Utolsó beszerár");
    expect(field.getByText("10,00 EUR")).toBeInTheDocument();
  });

  it("az UNAS terméktükörben megjeleníti az Acropora OS készletet", async () => {
    api.detail.mockResolvedValue(stockDetail);
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    const field = findMirrorField("Acropora OS készlet");
    // hu-HU grouping separator character varies by ICU data (space, NBSP,
    // narrow NBSP) - same tolerant pattern used by product-list-page's
    // stock/price assertions, "." here is a regex wildcard not a literal dot.
    expect(field.getByText(/^24.900$/)).toBeInTheDocument();
  });

  it("hiányzó beszerár esetén csak gondolatjelet mutat, önálló deviza nélkül", async () => {
    api.detail.mockResolvedValue(noExtensionDetail);
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    const field = findMirrorField("Utolsó beszerár");
    expect(field.getByText("—")).toBeInTheDocument();
    expect(field.queryByText(/EUR|HUF|USD/)).not.toBeInTheDocument();
  });

  /*
    WHAT ONLY THE DETAIL SAYS SURVIVES THE THREE SAVES ABOVE THE EDITOR
    (barracuda, #3754). The answer of these saves has neither the sentence's
    flag nor the image hosts. What turns this red: the page showing that answer
    instead of reading the product again, so the sentence is missing until a
    reload (the takeover) or disappears (the two switches).
  */
  it.each([
    {
      save: "a törzsadat átvétele",
      before: detail,
      call: api.takeCatalogAuthority,
      buttons: ["Törzsadat átvétele", "Átvesszük a törzsadatot"],
    },
    {
      save: "a készletkezelés kapcsolója",
      before: { ...localDetail, stockTracked: true },
      call: api.setStockTracked,
      buttons: ["Készlet nélkülivé teszem"],
    },
    {
      save: "a webshop kapcsolója",
      before: { ...localDetail, webshopExcluded: true },
      call: api.setWebshopExcluded,
      buttons: ["Webshopra is felveszem"],
    },
  ])(
    "$save után újratöltés nélkül ott a mondat a leírások fölött",
    async ({ before, call, buttons }) => {
      const sentence = "A webshop most nem ezt a két leírást mutatja";
      const after = { ...before, catalogAuthority: "ACROPORA" as const };
      api.detail.mockResolvedValueOnce(before);
      call.mockImplementation(async () => {
        // from here on the server's detail carries the flag; the answer does not
        api.detail.mockResolvedValue({ ...after, shopShowsApprovedCopy: true });
        return after;
      });
      render(<ProductDetailPage productId="product-1" />);
      for (const name of buttons)
        fireEvent.click(await screen.findByRole("button", { name }));
      expect(await screen.findByText(sentence)).toBeInTheDocument();
      expect(call).toHaveBeenCalledTimes(1);
    },
  );

  /*
    BOTH TEXTS, AS THE SHOP SHOWS THEM (card 33dcdc59). What turns this red: the
    long text missing from the page (it was, until the editor could write it),
    or the order turned round.
  */
  it("a termékleírás a rövid és utána a hosszú szöveget mutatja", async () => {
    api.detail.mockResolvedValue({
      ...detail,
      description: "<p>Rövid szöveg.</p>",
      descriptionLong: "<p>Hosszú szöveg.</p>",
    });
    render(<ProductDetailPage productId="product-1" />);
    const description = await screen.findByTestId("product-description");
    expect(description.textContent?.replace(/\s+/g, "")).toBe(
      "Rövidszöveg.Hosszúszöveg.",
    );
  });

  it("a termékleírásban megtartja az engedélyezett HTML-formázást", async () => {
    api.detail.mockResolvedValue(richDescriptionDetail);
    const { container } = render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    // Scoped to the rendered description block rather than the whole page:
    // other cards (the barcode list, for one) legitimately contain their own
    // <ul><li>, and this test is about the description's own markup.
    const description = container.querySelector(
      "[data-testid=product-description]",
    );
    expect(description).not.toBeNull();
    expect(description?.querySelector("strong")?.textContent).toBe("vastagon");
    expect(description?.querySelector("em")?.textContent).toBe("dőlt");
    const items = description?.querySelectorAll("ul li") ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toBe("Első tulajdonság");
    expect(items[1]?.textContent).toBe("Második tulajdonság");

    const safeLink = screen.getByText("Gyártói adatlap");
    expect(safeLink.getAttribute("href")).toBe("https://example.com/adatlap");
    expect(safeLink.getAttribute("target")).toBe("_blank");
    expect(safeLink.getAttribute("rel")).toBe("noopener noreferrer");

    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("https://example.com/kep.jpg");
    expect(image?.getAttribute("alt")).toBe("Termékkép");
  });

  it("eltávolítja a script, az eseménykezelő és a javascript: URL-eket a leírásból", async () => {
    api.detail.mockResolvedValue(richDescriptionDetail);
    const { container } = render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");

    const html = container.innerHTML;
    expect(html).not.toContain("<script");
    expect(html).not.toContain("alert(3)");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");

    const dangerousLink = screen.getByText("Veszélyes hivatkozás");
    expect(dangerousLink.hasAttribute("href")).toBe(false);
    expect(dangerousLink.getAttribute("target")).toBe("_blank");

    const safeLink = screen.getByText("Gyártói adatlap");
    expect(safeLink.hasAttribute("onclick")).toBe(false);

    const image = container.querySelector("img");
    expect(image?.hasAttribute("onerror")).toBe(false);
  });

  it("a beszerzési ár kártya a változat alatt áll annak, akinek van beszerzési joga, és a változat azonosítójával kérdez", async () => {
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    await screen.findByText(
      "Ehhez a változathoz nincs párosított beszállítói árlista-sor.",
    );
    expect(priceLists.variantPrices).toHaveBeenCalledWith(
      "token-owner",
      "variant-1",
      expect.anything(),
    );
  });

  it("beszerzési jog nélkül (SALES) a kártya nem jelenik meg, és a szerver sem kap kérdést", async () => {
    auth.session = {
      ...auth.session!,
      user: { ...auth.session!.user, role: "SALES" },
    };
    render(<ProductDetailPage productId="product-1" />);
    await screen.findByText("UNAS terméktükör");
    expect(screen.queryByTestId("supplier-prices-card")).toBeNull();
    expect(priceLists.variantPrices).not.toHaveBeenCalled();
  });
});

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { BrandDetail, BrandListResponse, Session } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrandEditorPage } from "./brand-editor-page";
import { BrandListPage } from "./brand-list-page";

const state = vi.hoisted(() => ({
  params: new URLSearchParams(),
  session: null as Session | null,
}));
const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const api = vi.hoisted(() => ({
  list: vi.fn(),
  detail: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  archive: vi.fn(),
  restore: vi.fn(),
  addAlias: vi.fn(),
  removeAlias: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/admin/brands",
  useSearchParams: () => state.params,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: state.session,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));
vi.mock("@/lib/api/brands", () => ({ brandsApi: api }));
const homepage = vi.hoisted(() => ({ uploadImage: vi.fn() }));
vi.mock("@/lib/api/homepage-content", () => ({ homepageContentApi: homepage }));
// A KATALÓGUS-MŰVELETEK PANELJE mountkor lekéri az áttekintést; mockolatlanul a hívás 127.0.0.1:3000-re ment (ECONNREFUSED, task d3d8c2c9). A termelés-szerű "nem engedélyezett" válasz: a panel nem rajzol semmit, ami ennek a specnek a tárgya lenne.
vi.mock("@/lib/api/catalog-actions", () => ({
  catalogActionsApi: {
    overview: async () => ({ enabled: false, actions: [] }),
  },
}));

const owner: Session = {
  id: "s",
  token: "token",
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
const brand: BrandDetail = {
  id: "b1",
  name: "OASE",
  normalizedName: "oase",
  slug: "oase",
  isActive: true,
  aliases: [
    {
      id: "a1",
      alias: "Oase GmbH",
      normalizedAlias: "oase gmbh",
      source: "UNAS",
      isPreferred: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  externalMappings: [{ id: "e1", system: "UNAS", externalId: "42" }],
  usage: { productCount: 3, reviewReferenceCount: 4 },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-02T00:00:00.000Z",
};
const list: BrandListResponse = {
  items: [brand],
  pagination: { page: 1, pageSize: 25, totalItems: 1, totalPages: 1 },
};

describe("Brand management UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.session = owner;
    state.params = new URLSearchParams();
    api.list.mockResolvedValue(list);
    api.detail.mockResolvedValue(brand);
    api.create.mockResolvedValue(brand);
    api.update.mockResolvedValue(brand);
    api.archive.mockResolvedValue({ ...brand, isActive: false });
    api.restore.mockResolvedValue(brand);
    api.addAlias.mockResolvedValue(brand);
    api.removeAlias.mockResolvedValue({ ...brand, aliases: [] });
  });
  it("shows list loading then populated rows", async () => {
    let resolve!: (value: BrandListResponse) => void;
    api.list.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    render(<BrandListPage />);
    expect(screen.getByLabelText("Márkák betöltése")).toBeInTheDocument();
    resolve(list);
    expect(await screen.findByText("OASE")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
  });
  it("shows the empty state", async () => {
    api.list.mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 25, totalItems: 0, totalPages: 0 },
    });
    render(<BrandListPage />);
    expect(await screen.findByText("Nincsenek márkák")).toBeInTheDocument();
  });
  it("serializes filters and pagination", async () => {
    render(<BrandListPage />);
    await screen.findByText("OASE");
    fireEvent.change(screen.getByLabelText("Státusz"), {
      target: { value: "ARCHIVED" },
    });
    expect(router.replace).toHaveBeenCalledWith(
      expect.stringContaining("status=ARCHIVED"),
    );
  });
  it("hides create actions for read-only users", async () => {
    state.session = { ...owner, user: { ...owner.user, role: "WAREHOUSE" } };
    render(<BrandListPage />);
    await screen.findByText("OASE");
    expect(screen.queryByText("Új márka")).not.toBeInTheDocument();
  });
  it("denies access without products.view", () => {
    state.session = null;
    render(<BrandListPage />);
    expect(
      screen.getByText("Nincs hozzáférésed a márkákhoz"),
    ).toBeInTheDocument();
  });
  it("validates the create form", () => {
    render(<BrandEditorPage />);
    fireEvent.click(screen.getByText("Változások mentése"));
    expect(screen.getByText("A kanonikus név kötelező.")).toBeInTheDocument();
  });
  it("creates a prefilled Brand and returns without accepting review", async () => {
    state.params = new URLSearchParams(
      "name=Nyos&sourceName=NYOS&source=UNAS&returnTo=%2Fadmin%2Fimports%2Funas%2Fbatch%2Freview",
    );
    render(<BrandEditorPage />);
    expect(screen.getByLabelText("Kanonikus név")).toHaveValue("Nyos");
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith(
        "token",
        expect.objectContaining({
          name: "Nyos",
          aliases: [{ alias: "NYOS", source: "UNAS" }],
        }),
      ),
    );
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith(
        expect.stringContaining("brandCreated=b1"),
      ),
    );
  });
  /*
    THE LOGO UPLOAD (kezdolap-marka-sav, 2026-10-27). What turns these red: the
    upload offered where the home page editor is not served (production: the
    endpoint is a 404); the uploaded address not landing in the URL field, so
    the save would not store it; a failed upload not said.
  */
  /*
    PICASSO LELTÁR 3.23: a Változások mentése a lap közepén áll, alatta Aliasok, Használat, Audit. What turns these red: the sentence on
    the save's scope missing on an existing brand (or shown on a new one, which has no aliases); the alias button free to wrap.
  */
  it("says what the save covers on an existing brand, and the alias button does not wrap", async () => {
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    expect(screen.getByTestId("brand-save-scope").textContent).toContain(
      "az archiválás külön művelet",
    );
    expect(
      screen.getByRole("button", { name: "Alias hozzáadása" }).parentElement!
        .className,
    ).toContain("whitespace-nowrap");
    cleanup();
    render(<BrandEditorPage />);
    expect(screen.queryByTestId("brand-save-scope")).toBeNull();
  });

  it("offers the logo upload only where the home page editor is served, and the address goes into the save", async () => {
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    expect(screen.queryByLabelText("Logó feltöltése")).toBeNull();
    cleanup();

    state.session = {
      ...owner,
      navigation: [{ id: "homepage-content", surfaces: ["web"] }],
    } as Session;
    homepage.uploadImage.mockResolvedValue({
      url: "https://shop.example/static/logo.png",
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    const file = new File(["png"], "logo.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Logó feltöltése"), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(homepage.uploadImage).toHaveBeenCalledWith("token", file),
    );
    expect(await screen.findByAltText("A márka logója")).toHaveAttribute(
      "src",
      "https://shop.example/static/logo.png",
    );
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "token",
        "b1",
        expect.objectContaining({
          logoUrl: "https://shop.example/static/logo.png",
        }),
      ),
    );
  });

  /*
    A LIGHT LOGO'S FLAG (acrobot 77587, barracuda 77579): the webshop reads `#logo-vilagos` at the END of the logo address. WHAT TURNS THIS RED: a flagged address without the
    sentence; the sentence on an unflagged logo; a re-upload that drops the flag and says nothing (the exact silent loss the sentence exists for).
  */
  it("tells the editor about the light-logo flag, and when a replacement dropped it", async () => {
    api.detail.mockResolvedValue({
      ...brand,
      logoUrl: "https://shop.example/static/eco.png#logo-vilagos",
    });
    state.session = {
      ...owner,
      navigation: [{ id: "homepage-content", surfaces: ["web"] }],
    } as Session;
    homepage.uploadImage.mockResolvedValue({
      url: "https://shop.example/static/eco2.png",
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    expect(screen.getByTestId("brand-logo-hint").textContent).toContain(
      "vissza kell tenni",
    );
    const file = new File(["png"], "eco2.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Logó feltöltése"), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(screen.getByTestId("brand-logo-hint").textContent).toContain(
        "ez elveszett",
      ),
    );
    cleanup();
    api.detail.mockResolvedValue({
      ...brand,
      logoUrl: "https://shop.example/static/a.png",
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    expect(screen.queryByTestId("brand-logo-hint")).toBeNull();
  });

  it("says so when the logo upload fails", async () => {
    state.session = {
      ...owner,
      navigation: [{ id: "homepage-content", surfaces: ["web"] }],
    } as Session;
    homepage.uploadImage.mockRejectedValue(
      new Error("A webshopba küldés ki van kapcsolva."),
    );
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    fireEvent.change(screen.getByLabelText("Logó feltöltése"), {
      target: { files: [new File(["x"], "x.png", { type: "image/png" })] },
    });
    expect(
      await screen.findByText("A webshopba küldés ki van kapcsolva."),
    ).toBeInTheDocument();
  });

  it("loads and saves an edit with concurrency token", async () => {
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Használat és források");
    fireEvent.change(screen.getByLabelText("Kanonikus név"), {
      target: { value: "Oase GmbH" },
    });
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "token",
        "b1",
        expect.objectContaining({ expectedUpdatedAt: brand.updatedAt }),
      ),
    );
  });
  /*
    SEO P0 PR 11 (barracuda #1678, 5. pont). MI PIROSÍTJA: a négy SEO-mező
    valamelyike nem töltődik be vagy nem megy el mentéskor, vagy egy kiürített
    mező üres szövegként megy null helyett (a webshop csak a null-ra esik vissza
    a névre és a leírásra).
  */
  it("loads and saves the four brand page fields, an emptied one as null", async () => {
    api.detail.mockResolvedValue({
      ...brand,
      seoTitle: "Régi cím",
      metaDescription: "Régi leírás",
      intro: "Bevezető.",
      merchantBrandName: "Oase Merchant",
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Márkaoldal a webshopban");
    expect(screen.getByLabelText("Oldalcím (SEO)")).toHaveProperty(
      "value",
      "Régi cím",
    );
    fireEvent.change(screen.getByLabelText("Oldalcím (SEO)"), {
      target: { value: "Új cím" },
    });
    fireEvent.change(screen.getByLabelText("Meta leírás"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "token",
        "b1",
        expect.objectContaining({
          seoTitle: "Új cím",
          metaDescription: null,
          intro: "Bevezető.",
          merchantBrandName: "Oase Merchant",
        }),
      ),
    );
  });
  /*
    A MÁRKAOLDAL SABLON (kártya 15b5ad54, O2). MI PIROSÍTJA: egy mező nem töltődik be, vagy nem megy el mentéskor; egy kiürített mező üres szövegként megy null helyett; a túl világos szín átmegy a
    helyi ellenőrzésen; a mentés a hibás sablonnal kimegy a szerverre.
  */
  it("loads the template fields, saves an emptied one as null and a new fact in the list", async () => {
    api.detail.mockResolvedValue({
      ...brand,
      accentColor: "#6b2f8f",
      tagline: "Régi mondat",
      facts: [{ value: "2000", label: "alapítva" }],
      gallery: [{ url: "https://shop.example/static/g.jpg", alt: "Üzem" }],
      categoryImages: { so: "https://shop.example/static/so.jpg" },
      showTileSection: true,
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Márkaoldal sablon");
    expect(screen.getByLabelText("A márka színe")).toHaveProperty(
      "value",
      "#6b2f8f",
    );
    expect(screen.getByLabelText("Tény 1 értéke")).toHaveProperty(
      "value",
      "2000",
    );
    expect(
      screen.getByLabelText("Kategória 1 azonosítója (handle)"),
    ).toHaveProperty("value", "so");
    fireEvent.change(screen.getByLabelText("Rövid mondat a márkáról"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByText("Tény hozzáadása"));
    fireEvent.change(screen.getByLabelText("Tény 2 értéke"), {
      target: { value: "PL" },
    });
    fireEvent.change(screen.getByLabelText("Tény 2 címkéje"), {
      target: { value: "származás" },
    });
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "token",
        "b1",
        expect.objectContaining({
          accentColor: "#6b2f8f",
          tagline: null,
          facts: [
            { value: "2000", label: "alapítva" },
            { value: "PL", label: "származás" },
          ],
          gallery: [{ url: "https://shop.example/static/g.jpg", alt: "Üzem" }],
          categoryImages: { so: "https://shop.example/static/so.jpg" },
          showTileSection: true,
        }),
      ),
    );
  });

  it("an all-empty template is saved as nulls (nothing drawn), and a colour too light is said at once and does not leave", async () => {
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Márkaoldal sablon");
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "token",
        "b1",
        expect.objectContaining({
          accentColor: null,
          heroImageUrl: null,
          facts: null,
          gallery: null,
          categoryImages: null,
        }),
      ),
    );
    api.update.mockClear();
    fireEvent.change(screen.getByLabelText("A márka színe"), {
      target: { value: "#ffee00" },
    });
    expect(screen.getByTestId("brand-color-error").textContent).toContain(
      "Túl világos",
    );
    expect(screen.queryByTestId("brand-color-preview")).toBeNull();
    fireEvent.click(await screen.findByText("Változások mentése"));
    expect(
      await screen.findByText(/A márkaoldal sablonja nem menthető/),
    ).toBeInTheDocument();
    expect(api.update).not.toHaveBeenCalled();
  });

  it("a template picture upload goes to the shop storage and its address fills the field", async () => {
    state.session = {
      ...owner,
      navigation: [{ id: "homepage-content", surfaces: ["web"] }],
    } as Session;
    homepage.uploadImage.mockResolvedValue({
      url: "https://shop.example/static/hero.jpg",
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Márkaoldal sablon");
    const file = new File(["jpg"], "hero.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Hero kép feltöltése"), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Hero kép címe")).toHaveProperty(
        "value",
        "https://shop.example/static/hero.jpg",
      ),
    );
    expect(homepage.uploadImage).toHaveBeenCalledWith("token", file);
  });

  /*
    THE HERO FOCUS (acrobot 77940): a `#fokusz-NN` flag at the end of the desktop hero image's address, edited as a number. What turns these red: the stored flag not shown in the field (an
    editor would overwrite it blind); typing a number not reaching the address, or doubling the flag; the default (50) and an emptied field leaving a flag behind; a non-number typed
    into the field changing the address; an upload replacing the image dropping the focus; the saved address losing the flag.
  */
  it("the hero focus is read from the address end, typed into the address, kept over an upload, and saved with the image", async () => {
    state.session = {
      ...owner,
      navigation: [{ id: "homepage-content", surfaces: ["web"] }],
    } as Session;
    api.detail.mockResolvedValue({
      ...brand,
      heroImageUrl: "https://shop.example/static/hero.jpg#fokusz-70",
    });
    homepage.uploadImage.mockResolvedValue({
      url: "https://shop.example/static/uj.jpg",
    });
    api.update.mockResolvedValue({ ...brand });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Márkaoldal sablon");
    // A SÚGÓ A MÉRT VISELKEDÉST MONDJA (acrobot 77984): nem ígéri, hogy az asztali nézeten eltol, mert a 16:9-es banner ott a keret szélességéhez illeszkedik (a kirakaton mérve a
    // vízszintes pozíció 0, 50 és 100 között azonos képet ad), és megmondja, hol hat: telefonon és keskeny ablaknál, telefonos kép nélkül. Telefonos képpel 16:9-nél csak egy keskeny sávban vágna, ezért nem ígér hatást
    const sugo =
      screen.getByText(/Azt állítja, a kép melyik részét/).textContent ?? "";
    expect(sugo).toMatch(/nem mozdít\s+semmit/);
    expect(sugo).toMatch(
      /telefonon\s+és keskeny ablaknál, ha nincs\s+külön telefonos kép/,
    );
    expect(sugo).toMatch(/16:9-es bannernél gyakorlatilag nincs\s+hatása/);
    expect(sugo).not.toMatch(/820/);
    expect(sugo).not.toMatch(/tolj jobbra|eltol/i);
    const focus = screen.getByLabelText("Hero fókusz") as HTMLInputElement;
    const address = screen.getByLabelText("Hero kép címe") as HTMLInputElement;
    expect(focus.value).toBe("70");
    fireEvent.change(focus, { target: { value: "30" } });
    expect(address.value).toBe(
      "https://shop.example/static/hero.jpg#fokusz-30",
    );
    // a non-number leaves the focus unset (an address without a flag), nothing else changes
    fireEvent.change(focus, { target: { value: "bal" } });
    expect(address.value).toBe("https://shop.example/static/hero.jpg");
    fireEvent.change(focus, { target: { value: "85" } });
    expect(address.value).toBe(
      "https://shop.example/static/hero.jpg#fokusz-85",
    );
    // the default and an emptied field are no flag
    fireEvent.change(focus, { target: { value: "50" } });
    expect(address.value).toBe("https://shop.example/static/hero.jpg");
    fireEvent.change(focus, { target: { value: "85" } });
    // the replaced image keeps the focus
    const file = new File(["jpg"], "uj.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Hero kép feltöltése"), {
      target: { files: [file] },
    });
    await waitFor(() =>
      expect(address.value).toBe(
        "https://shop.example/static/uj.jpg#fokusz-85",
      ),
    );
    expect(
      (screen.getByLabelText("Hero fókusz") as HTMLInputElement).value,
    ).toBe("85");
    fireEvent.click(screen.getByText("Változások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2]).toMatchObject({
      heroImageUrl: "https://shop.example/static/uj.jpg#fokusz-85",
    });
  });

  it("adds and removes aliases", async () => {
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Oase GmbH");
    fireEvent.change(screen.getByLabelText("Új alias"), {
      target: { value: "Oase Europe" },
    });
    fireEvent.click(screen.getByText("Alias hozzáadása"));
    await waitFor(() => expect(api.addAlias).toHaveBeenCalled());

    fireEvent.click(screen.getByText("Eltávolítás"));

    // A kérdés megmondja, MI VÉSZ EL: a következő import már nem ismeri fel
    // ezen a néven a márkát. Enélkül az „Eltávolítás" ártalmatlannak látszik.
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/import ismeretlen márkaként/);
    expect(api.removeAlias).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Alias eltávolítása"));
    await waitFor(() =>
      expect(api.removeAlias).toHaveBeenCalledWith("token", "b1", "a1"),
    );
  });
  it("says the alias source in words: Kézi for MANUAL, UNAS stays, the stored value is unchanged", async () => {
    api.detail.mockResolvedValue({
      ...brand,
      aliases: [
        ...brand.aliases,
        {
          ...brand.aliases[0]!,
          id: "a2",
          alias: "Oase kézi",
          source: "MANUAL",
        },
      ],
    });
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Oase GmbH");

    const select = screen.getByLabelText("Alias forrása") as HTMLSelectElement;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ["MANUAL", "Kézi"],
      ["UNAS", "UNAS"],
    ]);
    expect(select.value).toBe("MANUAL");
    const row = (alias: string) => screen.getByText(alias).parentElement!;
    expect(row("Oase kézi")).toHaveTextContent("Kézi");
    expect(row("Oase GmbH")).toHaveTextContent("UNAS");
    expect(screen.queryByText("MANUAL")).toBeNull();

    fireEvent.change(screen.getByLabelText("Új alias"), {
      target: { value: "Oase Europe" },
    });
    fireEvent.click(screen.getByText("Alias hozzáadása"));
    await waitFor(() =>
      expect(api.addAlias).toHaveBeenCalledWith(
        "token",
        "b1",
        expect.objectContaining({ alias: "Oase Europe", source: "MANUAL" }),
      ),
    );
  });

  it("warns about product usage before archive", async () => {
    render(<BrandEditorPage brandId="b1" />);
    await screen.findByText("Archiválás");
    fireEvent.click(screen.getByText("Archiválás"));
    expect(screen.getByRole("dialog")).toHaveTextContent("3 termék");
    fireEvent.click(screen.getByText("Archiválás megerősítése"));
    await waitFor(() =>
      expect(api.archive).toHaveBeenCalledWith("token", "b1"),
    );
  });
});

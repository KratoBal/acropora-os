import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ProductDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ProductBasicsEditor } from "./product-basics-editor";

const api = vi.hoisted(() => ({
  update: vi.fn(),
  detail: vi.fn(),
  categoryOptions: vi.fn(),
  brandOptions: vi.fn(),
  list: vi.fn(),
  barcodes: vi.fn(),
}));
const auth = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock("@/lib/api/products", () => ({ productApi: api }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/products/product-1",
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token-1",
      user: {
        id: "user-1",
        email: "b@acropora.local",
        displayName: "Balázs",
        role: "OWNER",
        permissions: auth.permissions,
      },
    },
  }),
}));

const product = (overrides: Partial<ProductDetail> = {}): ProductDetail =>
  ({
    id: "product-1",
    name: "Régi név",
    description: "Régi leírás",
    descriptionLong: null,
    catalogAuthority: "ACROPORA",
    origin: "UNAS",
    primaryCategory: { id: "cat-1", name: "Szivattyúk" },
    webshopSellable: false,
    categories: [],
    variants: [],
    images: [],
    ...overrides,
  }) as unknown as ProductDetail;

/** Typing into one of the two editors, by its label, through TipTap's own API. */
async function type(label: string, html: string) {
  const field = await screen.findByLabelText(label);
  act(() => {
    (
      field as HTMLElement & {
        editor: { commands: { setContent(html: string): boolean } };
      }
    ).editor.commands.setContent(html);
  });
}

beforeEach(() => {
  api.update.mockReset();
  api.detail.mockReset();
  api.categoryOptions.mockReset().mockResolvedValue([
    { id: "cat-1", label: "Szivattyúk" },
    { id: "cat-2", label: "Lehabzók" },
  ]);
  api.brandOptions.mockReset().mockResolvedValue([
    { id: "brand-1", label: "Red Sea" },
    { id: "brand-2", label: "Aqua Medic" },
  ]);
  auth.permissions = [];
});

describe("ProductBasicsEditor", () => {
  /**
   * A három mező egy űrlapon megy be, egy mentéssel. Külön-külön ellenőrizve a
   * teszt egy olyan szerkesztővel is átmenne, ami hármat kér és egyet küld.
   */
  it("sends every field in one save", async () => {
    api.update.mockResolvedValue(product());
    api.detail.mockResolvedValue(
      product({ name: "Új név", description: "Új leírás" }),
    );
    const onSaved = vi.fn();

    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={onSaved}
      />,
    );

    fireEvent.change(screen.getByLabelText("Név"), {
      target: { value: "Új név" },
    });
    /*
      A leiras a kozos szerkesztoben all (contenteditable), a parancs a TipTap
      API-jan megy: a billentyu-szimulacio a happy-dom alatt nem hu.
    */
    await type("Rövid leírás", "<p>Új <strong>leírás</strong></p>");
    await type(
      "Hosszú leírás",
      "<table><tbody><tr><td><p>PAR</p></td></tr></tbody></table>",
    );
    /**
     * AZ OPCIÓRA VÁRUNK, NEM A MEZŐRE, és ez a különbség tette billegővé ezt a
     * tesztet 2026-09-01-ig.
     *
     * A „Elsődleges kategória" MEZŐ a kategóriák betöltésétől FÜGGETLENÜL ott
     * van: a `FormField` mindig renderel, és a select üresen is létezik. Egy rá
     * váró `waitFor` tehát AZONNAL teljesül -- nem tud elbukni, tehát nem is
     * véd. A `cat-2` OPCIÓ viszont csak az aszinkron betöltés után jelenik meg.
     *
     * MI TÖRTÉNT NÉLKÜLE: ha a `fireEvent.change` a betöltés ELŐTT futott, a
     * nem létező opcióra a select értéke nem állt be, és a mentés
     * `primaryCategoryId: null`-t küldött `cat-2` helyett. Ugyanaz a kód, két
     * kimenetel, gépsebesség szerint. MÉRVE: függőben hagyott
     * `categoryOptions` ígérettel a teszt pontosan ezzel a különbséggel bukik.
     */
    await screen.findByRole("option", { name: "Lehabzók" });
    fireEvent.change(screen.getByLabelText("Elsődleges kategória"), {
      target: { value: "cat-2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith("token-1", "product-1", {
        name: "Új név",
        description: "<p>Új <strong>leírás</strong></p>",
        descriptionLong:
          "<table><tbody><tr><td><p>PAR</p></td></tr></tbody></table>",
        primaryCategoryId: "cat-2",
        webshopSellable: false,
      }),
    );
  });

  /**
   * A mentés utáni állapotnak VISSZAOLVASOTTNAK kell lennie. Egy szerkesztő,
   * ami a saját mezőit hagyja a képernyőn, ugyanígy nézne ki, és pontosan
   * akkor tévedne, amikor a szerver mást mentett, mint amit küldtünk.
   */
  /**
   * A VÁSÁROLHATÓ JELÖLŐNÉGYZET ÁLLÁSA ELMEGY A SZERVERRE.
   *
   * Ez a mező az ELSŐ írási út a `webshopSellable`-höz: eddig hat helyen
   * szerepelt a fában, mind olvasásként, tehát semmi nem tudta igazra
   * állítani. Ha ez az állítás elesik, a kapcsoló megint csak látszik.
   */
  it("sends the purchasable box the way the user left it", async () => {
    api.update.mockResolvedValue(product());
    api.detail.mockResolvedValue(product({ webshopSellable: true }));
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={() => {}}
      />,
    );

    fireEvent.click(screen.getByLabelText("Vásárolható a webshopban"));
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "token-1",
        "product-1",
        expect.objectContaining({ webshopSellable: true }),
      ),
    );
  });

  /**
   * A JELÖLŐNÉGYZET A TERMÉK ÁLLAPOTÁBÓL INDUL, nem üresen.
   *
   * Enélkül egy már vásárolható termék szerkesztője üres négyzetet mutatna, és
   * az első mentés VISSZAKAPCSOLNÁ a terméket -- csendben, mert a felhasználó
   * ahhoz a mezőhöz hozzá sem nyúlt.
   */
  // A MÁRKA (kártya 94f8e5d0, S2). MI PIROSÍT: ha a márka a változatlan mentésben is elmenne (felülírná a másik úton állítottat); ha a választás nem menne el; ha a "Nincs márka" nem null-t küldene (a törlés); ha a termék saját márkája nem látszana kiválasztva.
  it("sends the brand only when the choice changed, and null when it is cleared", async () => {
    api.update.mockResolvedValue(product());
    api.detail.mockResolvedValue(product());
    const withBrand = product({
      brand: { id: "brand-1", name: "Red Sea" },
    } as Partial<ProductDetail>);
    const { unmount } = render(
      <ProductBasicsEditor
        token="token-1"
        product={withBrand}
        canManage
        onSaved={() => {}}
      />,
    );
    await screen.findByRole("option", { name: "Aqua Medic" });
    expect((screen.getByLabelText("Márka") as HTMLSelectElement).value).toBe(
      "brand-1",
    );
    // változatlan választás: a kulcs sem megy
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect("brandId" in (api.update.mock.calls[0]![2] as object)).toBe(false);
    // másik márka
    fireEvent.change(screen.getByLabelText("Márka"), {
      target: { value: "brand-2" },
    });
    // a mentés alatt a gomb felirata "Mentés…": megvárjuk, hogy visszaálljon
    fireEvent.click(await screen.findByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect((api.update.mock.calls[1]![2] as { brandId?: string }).brandId).toBe(
      "brand-2",
    );
    unmount();
    // törlés
    render(
      <ProductBasicsEditor
        token="token-1"
        product={withBrand}
        canManage
        onSaved={() => {}}
      />,
    );
    await screen.findByRole("option", { name: "Aqua Medic" });
    fireEvent.change(screen.getByLabelText("Márka"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(3));
    expect(
      (api.update.mock.calls[2]![2] as { brandId?: string | null }).brandId,
    ).toBeNull();
  });

  it("starts from the product's own state, not from unchecked", () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({ webshopSellable: true })}
        canManage
        onSaved={() => {}}
      />,
    );

    expect(
      (screen.getByLabelText("Vásárolható a webshopban") as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  /**
   * A LEIRAS CSAK SZERKESZTES UTAN MEGY EL. Egy UNAS-bol atvett leirasban
   * `style` es `div` all; ha a nev mentese a leirast is kuldene, a szerver
   * teljes profilu tisztitoja azt csendben atirna.
   */
  it("leaves the description out of a save that did not touch it", async () => {
    api.update.mockResolvedValue(product());
    api.detail.mockResolvedValue(product());
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({
          description: '<div style="color:red">UNAS leírás</div>',
          descriptionLong: '<div style="color:red">UNAS hosszú</div>',
        })}
        canManage
        onSaved={() => {}}
      />,
    );

    fireEvent.change(screen.getByLabelText("Név"), {
      target: { value: "Csak a név" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0]?.[2]).not.toHaveProperty("description");
    expect(api.update.mock.calls[0]?.[2]).not.toHaveProperty("descriptionLong");
  });

  /*
    THE TWO TEXTS ARE SEPARATE IN THE SAVE (card 33dcdc59). What turns this red:
    a fix of one text sending the other along (the server would clean it
    unasked), the long text landing in the short field, or a cleared long text
    going out as an empty paragraph instead of null.
  */
  it("sends only the text that was edited, and null for a cleared one", async () => {
    api.update.mockResolvedValue(product());
    // the server gives back what the first save stored
    api.detail
      .mockResolvedValueOnce(product({ descriptionLong: "<p>Új hosszú</p>" }))
      .mockResolvedValue(product());
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({ descriptionLong: "<p>Régi hosszú</p>" })}
        canManage
        onSaved={() => {}}
      />,
    );
    await type("Hosszú leírás", "<p>Új hosszú</p>");
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0]?.[2]).toMatchObject({
      descriptionLong: "<p>Új hosszú</p>",
    });
    expect(api.update.mock.calls[0]?.[2]).not.toHaveProperty("description");

    await screen.findByRole("button", { name: "Mentés" });
    await type("Hosszú leírás", "");
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]?.[2]).toMatchObject({
      descriptionLong: null,
    });

    // a third save touches neither: the marks are cleared by the save
    fireEvent.click(await screen.findByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(3));
    expect(api.update.mock.calls[2]?.[2]).not.toHaveProperty("descriptionLong");
  });

  /*
    WHAT THE SAVE DROPPED LEAVES THE EDITOR TOO. What turns this red: the old
    picture still standing in the editor after "Mentve", though the server no
    longer has it.
  */
  it("shows the stored text in the editor after a save", async () => {
    api.update.mockResolvedValue(product());
    api.detail.mockResolvedValue(
      product({ descriptionLong: "<p>Tárolt szöveg</p>" }),
    );
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={() => {}}
      />,
    );
    await type(
      "Hosszú leírás",
      '<p>Tárolt szöveg</p><p><img src="https://cdn.unas.hu/regi.jpg"></p>',
    );
    const editor = screen.getByLabelText("Hosszú leírás");
    expect(editor.querySelector("img[src]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(editor.querySelector("img[src]")).toBeNull());
    expect(editor).toHaveTextContent("Tárolt szöveg");
  });

  /*
    TYPED WHILE THE SAVE RUNS (barracuda, #3750). What turns this red: the
    answer taking the mark off the new text, so the next save leaves it out and
    the reading back puts the old one in its place, without a word.
  */
  it("keeps and sends what was typed while a save was running", async () => {
    let answer: (value: ProductDetail) => void = () => {};
    api.update.mockReturnValueOnce(
      new Promise<ProductDetail>((resolve) => {
        answer = resolve;
      }),
    );
    api.update.mockResolvedValue(product());
    api.detail
      .mockResolvedValueOnce(product({ descriptionLong: "<p>Első</p>" }))
      .mockResolvedValue(product({ descriptionLong: "<p>Második</p>" }));
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={() => {}}
      />,
    );
    await type("Hosszú leírás", "<p>Első</p>");
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    await type("Hosszú leírás", "<p>Második</p>");
    act(() => answer(product()));
    await screen.findByText("Mentve");
    expect(screen.getByLabelText("Hosszú leírás")).toHaveTextContent("Második");

    fireEvent.click(await screen.findByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]?.[2]).toMatchObject({
      descriptionLong: "<p>Második</p>",
    });
    expect(api.update.mock.calls[1]?.[2]).not.toHaveProperty("description");
  });

  // What turns this red: a refused save forgetting that the text still waits to be sent.
  it("sends the text again after a failed save", async () => {
    api.update.mockRejectedValueOnce(new Error("Nincs kapcsolat"));
    api.update.mockResolvedValue(product());
    api.detail.mockResolvedValue(product());
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={() => {}}
      />,
    );
    await type("Rövid leírás", "<p>Új rövid</p>");
    await type("Hosszú leírás", "<p>Új hosszú</p>");
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));
    await screen.findByText("Nincs kapcsolat");
    fireEvent.click(await screen.findByRole("button", { name: "Mentés" }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]?.[2]).toMatchObject({
      description: "<p>Új rövid</p>",
      descriptionLong: "<p>Új hosszú</p>",
    });
  });

  // What turns this red: someone editing two texts the shop does not show, and the form saying nothing.
  it("says when the shop shows an approved text in place of these two", () => {
    const form = (shopShowsApprovedCopy: boolean) => (
      <ProductBasicsEditor
        token="token-1"
        product={product({ shopShowsApprovedCopy })}
        canManage
        onSaved={() => {}}
      />
    );
    const { rerender } = render(form(false));
    const sentence = "A webshop most nem ezt a két leírást mutatja";
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
    rerender(form(true));
    expect(screen.getByText(sentence)).toBeInTheDocument();
  });

  /*
    ONE PREVIEW, WITH BOTH TEXTS, BY THE SHOP'S RULE. What turns this red: the
    order turned round, one of them missing, or a text that the other holds
    word for word shown twice (the shop shows it once).
  */
  it("previews the two texts together, the short one first, a repetition once", async () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({
          description: "<p>Rövid szöveg.</p>",
          descriptionLong: "<p>Hosszú szöveg.</p>",
        })}
        canManage
        onSaved={() => {}}
      />,
    );
    const preview = () => screen.getByTestId("web-content-preview-body");
    expect(preview().textContent?.replace(/\s+/g, "")).toBe(
      "Rövidszöveg.Hosszúszöveg.",
    );
    await type("Hosszú leírás", "<p>Rövid szöveg.</p><p>És a folytatása.</p>");
    await waitFor(() =>
      expect(preview().textContent?.replace(/\s+/g, "")).toBe(
        "Rövidszöveg.Ésafolytatása.",
      ),
    );
  });

  it("names what the editor cannot keep, and shows the live preview", () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({
          description:
            '<meta charset="utf-8"><div style="color:red"><p>UNAS <span class="x">leírás</span></p></div><table><tbody><tr><td>Méret</td><td>20 cm</td></tr></tbody></table>',
          descriptionLong:
            '<meta charset="utf-8"><p class="x">Csak láthatatlan jelölés</p>',
        })}
        canManage
        onSaved={() => {}}
      />,
    );

    // the warning stands at the short text only: nothing a customer sees goes from the long one
    const shortField = screen.getByRole("group", {
      name: "Rövid leírás szerkesztője",
    });
    expect(
      screen.getByText("Módosításkor nem minden marad meg ebből a szövegből"),
    ).toBe(
      within(shortField).getByText(
        "Módosításkor nem minden marad meg ebből a szövegből",
      ),
    );
    expect(
      within(shortField).getByText(
        /eltűnik belőle: betűszín vagy betűméret\. /,
      ),
    ).toBeInTheDocument();
    const elonezet = screen.getByTestId("web-content-preview");
    expect(elonezet).toHaveTextContent("Régi név");
    expect(
      screen.getByRole("tab", { name: "Műszaki adatok" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Leírás" })).toBeInTheDocument();
    expect(screen.getByTestId("web-content-preview-body").innerHTML).toBe(
      "<table><tbody><tr><td>Méret</td><td>20 cm</td></tr></tbody></table>",
    );
  });

  /* The shop's address comes with the detail; without it the preview opened the path on the OS. */
  it("previews a shop path as a link into the shop the detail names", () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({
          description: '<p><a href="/hu/termek/x">másik termék</a></p>',
          descriptionShopOrigin: "https://shop-staging.example.hu",
        })}
        canManage
        onSaved={() => {}}
      />,
    );

    expect(
      screen
        .getByTestId("web-content-preview-body")
        .querySelector("a")
        ?.getAttribute("href"),
    ).toBe("https://shop-staging.example.hu/hu/termek/x");
  });

  /*
    THE IMAGE HOSTS (RICH_TEXT_IMAGE_HOSTS, sent with the detail): the picker
    offers only the product images the save keeps, the preview shows no other,
    and an image in the stored text from another host is named before an edit
    drops it. What turns this red: a foreign image offered or previewed, or
    lost without a word.
  */
  it("offers and previews only images from the save's hosts, and names a foreign one", () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({
          description:
            '<p>a</p><p><img src="https://cdn.unas.hu/regi.jpg" alt="régi"></p>',
          descriptionImageHosts: ["static.acropora.hu"],
          images: [
            {
              id: "img-1",
              url: "https://static.acropora.hu/sajat.webp",
              altText: "saját",
              sortOrder: 0,
            },
            {
              id: "img-2",
              url: "https://cdn.unas.hu/idegen.jpg",
              altText: "idegen",
              sortOrder: 1,
            },
          ] as ProductDetail["images"],
        })}
        canManage
        onSaved={() => {}}
      />,
    );

    expect(screen.getByText(/eltűnik belőle: 1 kép/)).toBeInTheDocument();
    expect(
      screen.getByTestId("web-content-preview-body").querySelector("img"),
    ).toBeNull();
    const shortField = within(
      screen.getByRole("group", { name: "Rövid leírás szerkesztője" }),
    );
    fireEvent.click(shortField.getByRole("button", { name: "Kép beszúrása" }));
    const valaszto = screen.getByRole("group", { name: "Kép választása" });
    expect(valaszto.querySelector('[aria-label="saját"]')).not.toBeNull();
    expect(valaszto.querySelector('[aria-label="idegen"]')).toBeNull();
    // one image in reach: no gallery
    expect(
      screen.queryByRole("button", { name: "Galéria beszúrása" }),
    ).toBeNull();
  });

  it("offers no image at all without a host list", () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product({
          images: [
            {
              id: "img-1",
              url: "https://static.acropora.hu/sajat.webp",
              altText: "saját",
              sortOrder: 0,
            },
          ] as ProductDetail["images"],
        })}
        canManage
        onSaved={() => {}}
      />,
    );
    expect(screen.queryByRole("button", { name: "Kép beszúrása" })).toBeNull();
  });

  it("shows what the server gives back, not what was typed", async () => {
    api.update.mockResolvedValue(product());
    const reread = product({ name: "A szerver szerinti név" });
    api.detail.mockResolvedValue(reread);
    const onSaved = vi.fn();

    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={onSaved}
      />,
    );

    fireEvent.change(screen.getByLabelText("Név"), {
      target: { value: "Amit begépeltem" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.detail).toHaveBeenCalledWith("token-1", "product-1"),
    );
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(reread));
  });

  it("reports a refusal instead of pretending it saved", async () => {
    api.update.mockRejectedValue(new Error("PRODUCT_MANAGED_BY_UNAS"));
    const onSaved = vi.fn();

    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage
        onSaved={onSaved}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(screen.getByText("PRODUCT_MANAGED_BY_UNAS")).toBeTruthy(),
    );
    expect(api.detail).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("offers nothing without the permission to manage products", () => {
    render(
      <ProductBasicsEditor
        token="token-1"
        product={product()}
        canManage={false}
        onSaved={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Mentés" })).toBeNull();
  });
});

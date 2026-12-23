import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";

import {
  categoryPath,
  toProductDetail,
  toProductListItem,
  type ProductWithRelations,
} from "./product.types.js";

function baseProduct(
  overrides: Partial<ProductWithRelations> = {},
): ProductWithRelations {
  return {
    id: "product-1",
    name: "Reef Salt",
    type: "PHYSICAL",
    origin: "LOCAL",
    catalogAuthority: "ACROPORA",
    isActive: true,
    archivedAt: null,
    brand: null,
    categories: [],
    variants: [],
    channelListings: [],
    images: [],
    isPackage: false,
    packageComponents: [],
    unasSnapshot: null,
    ...overrides,
  } as unknown as ProductWithRelations;
}

describe("toProductListItem", () => {
  it("sums StockItem.onHand across warehouses and active variants", () => {
    const product = baseProduct({
      variants: [
        {
          id: "variant-1",
          sku: "sku-1",
          isActive: true,
          stockItems: [
            { onHand: new Prisma.Decimal("3") },
            { onHand: new Prisma.Decimal("2") },
          ],
        },
        {
          id: "variant-2",
          sku: "sku-2",
          isActive: true,
          stockItems: [{ onHand: new Prisma.Decimal("4") }],
        },
        {
          id: "variant-retired",
          sku: "sku-retired",
          isActive: false,
          stockItems: [{ onHand: new Prisma.Decimal("100") }],
        },
      ],
    } as unknown as Partial<ProductWithRelations>);

    assert.equal(toProductListItem(product).stockOnHand, "9");
  });

  it("reports null stock (not 0) when the variant has no StockItem row at all", () => {
    const product = baseProduct({
      variants: [
        { id: "variant-1", sku: "sku-1", isActive: true, stockItems: [] },
      ],
    } as unknown as Partial<ProductWithRelations>);

    assert.equal(toProductListItem(product).stockOnHand, null);
  });

  it("reads gross/sale price from the UNAS snapshot when present", () => {
    const product = baseProduct({
      unasSnapshot: {
        grossPrice: new Prisma.Decimal("1270"),
        saleGrossPrice: new Prisma.Decimal("990"),
      },
    } as unknown as Partial<ProductWithRelations>);

    const item = toProductListItem(product);
    assert.equal(item.grossPrice, "1270");
    assert.equal(item.saleGrossPrice, "990");
  });

  it("defaults price fields to null for a non-UNAS-mirrored product", () => {
    const item = toProductListItem(baseProduct());
    assert.equal(item.origin, "LOCAL");
    assert.equal(item.catalogAuthority, "ACROPORA");
    assert.equal(item.grossPrice, null);
    assert.equal(item.saleGrossPrice, null);
    assert.equal(item.stockOnHand, null);
  });
});

describe("which price the list is showing", () => {
  const withSnapshot = (grossPrice: string) =>
    ({
      grossPrice: new Prisma.Decimal(grossPrice),
      saleGrossPrice: null,
    }) as unknown as ProductWithRelations["unasSnapshot"];

  it("says the mirror is still maintained while the shop owns the product", () => {
    const item = toProductListItem(
      baseProduct({
        catalogAuthority: "UNAS",
        unasSnapshot: withSnapshot("4990"),
      }),
    );

    assert.equal(item.priceSource, "unas");
    assert.equal(item.grossPrice, "4990");
  });

  /**
   * THE ONE THE FIELD EXISTS FOR. After a takeover the import stops writing the
   * snapshot, so this column shows the last price the shop had - and the number
   * alone cannot say so.
   */
  it("says the mirror is FROZEN once the product is ours", () => {
    const item = toProductListItem(
      baseProduct({
        catalogAuthority: "ACROPORA",
        unasSnapshot: withSnapshot("4990"),
      }),
    );

    assert.equal(item.priceSource, "unas_frozen");
  });

  // A KÉSZLETKEZELÉS KIJELZÉSE (kártya 94f8e5d0, acrobot 71040). MI PIROSÍT: ha az adatlap nem hordozná a termék stockTracked értékét (a felület nem látná, melyik a készlet nélküli).
  it("carries the stock-tracked flag on the detail", () => {
    assert.equal(
      toProductDetail(
        baseProduct({ stockTracked: false } as Partial<ProductWithRelations>),
      ).stockTracked,
      false,
    );
    assert.equal(
      toProductDetail(
        baseProduct({ stockTracked: true } as Partial<ProductWithRelations>),
      ).stockTracked,
      true,
    );
  });

  it("says there is no source at all for a purely local product", () => {
    const item = toProductListItem(
      baseProduct({ catalogAuthority: "ACROPORA", unasSnapshot: null }),
    );

    assert.equal(item.priceSource, "none");
    assert.equal(item.grossPrice, null);
  });

  /*
    A SAJÁT ÁR A LISTÁN (acrobot 70994, kártya 94f8e5d0; az átvett terméké T7a, kártya 4ab450d7). MI PIROSÍT: ha az OS-ben felvett vagy átvett termék ára a változat saját ára ellenére a tükörből vagy sehonnan jönne; ha
    a UNAS-gazdájú termék száma a saját árra változna; ha a saját ár egy inaktív változatról jönne. A teljes szabály: `shown-price.spec.ts`.
  */
  it("shows a purely local product's own price, from its first active variant", () => {
    const item = toProductListItem(
      baseProduct({
        catalogAuthority: "ACROPORA",
        unasSnapshot: null,
        variants: [
          {
            id: "v-old",
            sku: "OLD",
            isActive: false,
            sellingGrossPrice: new Prisma.Decimal("999"),
            stockItems: [],
          },
          {
            id: "v-1",
            sku: "ACR-L-000200",
            isActive: true,
            sellingGrossPrice: new Prisma.Decimal("1290"),
            stockItems: [],
          },
        ],
      } as unknown as Partial<ProductWithRelations>),
    );
    assert.equal(item.grossPrice, "1290");
    assert.equal(item.priceSource, "own");
    assert.equal(item.saleGrossPrice, null);
  });

  it("shows OUR price for a taken-over product, on the list and on the detail, and the mirror's for the shop's", () => {
    const product = (catalogAuthority: "ACROPORA" | "UNAS") =>
      baseProduct({
        catalogAuthority,
        unasSnapshot: withSnapshot("4990"),
        variants: [
          {
            id: "v-1",
            sku: "SKU",
            isActive: true,
            sellingGrossPrice: new Prisma.Decimal("1290"),
            sellingPriceCurrency: "HUF",
            sellingSaleGrossPrice: new Prisma.Decimal("990"),
            sellingSaleStartsAt: new Date("2027-01-01T00:00:00.000Z"),
            sellingSaleEndsAt: new Date("2027-02-01T00:00:00.000Z"),
            stockItems: [],
            barcodes: [],
          },
        ],
      } as unknown as Partial<ProductWithRelations>);
    const during = new Date("2027-01-10T00:00:00.000Z");
    const after = new Date("2027-02-01T00:00:00.000Z");
    const shown = (item: {
      grossPrice: string | null;
      saleGrossPrice: string | null;
      priceSource: string;
    }) => [item.grossPrice, item.saleGrossPrice, item.priceSource];

    for (const read of [
      (p: ProductWithRelations, now: Date) => toProductListItem(p, now),
      (p: ProductWithRelations, now: Date) => toProductDetail(p, null, now),
    ]) {
      assert.deepEqual(shown(read(product("ACROPORA"), during)), [
        "1290",
        "990",
        "own",
      ]);
      assert.deepEqual(shown(read(product("ACROPORA"), after)), [
        "1290",
        null,
        "own",
      ]);
      assert.deepEqual(shown(read(product("UNAS"), during)), [
        "4990",
        null,
        "unas",
      ]);
    }
  });

  it("treats an unset authority as the shop's, like every other read", () => {
    const item = toProductListItem(
      baseProduct({
        catalogAuthority: null,
        unasSnapshot: withSnapshot("4990"),
      }),
    );

    assert.equal(item.priceSource, "unas");
  });
});

// What must fail: the list losing the ancestors (the image fallback then sees
// only a brand leaf such as "Fauna Marin"), or the path coming out leaf first.
describe("the primary category's path on the list", () => {
  it("names the root first and the leaf last, as far as loaded", () => {
    const product = baseProduct({
      categories: [
        {
          isPrimary: true,
          sortOrder: 0,
          category: {
            id: "c-leaf",
            name: "Fauna Marin",
            parent: {
              name: "Nyomelemek",
              parent: { name: "Termékek", parent: null },
            },
          },
        },
      ],
    } as unknown as Partial<ProductWithRelations>);

    const item = toProductListItem(product);
    assert.equal(item.primaryCategory?.name, "Fauna Marin");
    assert.deepEqual(item.primaryCategory?.path, [
      "Termékek",
      "Nyomelemek",
      "Fauna Marin",
    ]);
  });

  it("a category loaded without ancestors is its own path, and a cycle stops", () => {
    assert.deepEqual(categoryPath({ name: "Halak" }), ["Halak"]);
    const loop: { name: string; parent?: unknown } = { name: "A" };
    loop.parent = loop;
    assert.equal(
      categoryPath(loop as { name: string; parent: null }).length,
      8,
    );
  });
});

/*
  A NEVEK AZ ADATLAPON (kartya 20b0dd47, S2). MI PIROSIT: a reszletes nezet nem adja vissza a magyar, angol vagy nemet
  nevet (az adatlap sorabol); egy nev egy masik mezo helyen jelenik meg (a ket nyelv felcserelese); adatlap nelkul nem
  null, hanem hianyzo ertek (a "nincs kitoltve" jele a null).
*/
describe("toProductDetail: a nevek az adatlapon", () => {
  it("a magyar, az angol es a nemet nevet a sajat mezojebe adja", () => {
    const detail = toProductDetail(
      baseProduct({
        datasheet: {
          fenyIgeny: null,
          aramlasIgeny: null,
          magyarNev: "Szarvkorall",
          angolNev: "Staghorn coral",
          nemetNev: "Hirschgeweihkoralle",
        },
      } as unknown as Partial<ProductWithRelations>),
    );
    assert.equal(detail.magyarNev, "Szarvkorall");
    assert.equal(detail.angolNev, "Staghorn coral");
    assert.equal(detail.nemetNev, "Hirschgeweihkoralle");
  });

  it("adatlap nelkul mindharom null (nincs kitoltve)", () => {
    const detail = toProductDetail(baseProduct());
    assert.equal(detail.magyarNev, null);
    assert.equal(detail.angolNev, null);
    assert.equal(detail.nemetNev, null);
  });
});

/*
  AZ ELO ALLAT FAJTAJA A RESZLETES NEZETEN (kartya 20b0dd47): a Nevek blokk csak a korallnal es a gerinctelennel jelenik meg.
  MI PIROSIT: a fajta nem a kategoria-ut GYOKERENEK nevebol jon (egy level-kategoria neve szamit); egy masodlagos
  besorolas gyokere elvesz; nem elo allat kategoria fajtat kap; kategoria nelkul nem null.
*/
describe("toProductDetail: az elo allat fajtaja", () => {
  const node = (names: string[]) =>
    names.reduceRight<{ name: string; parent: unknown } | null>(
      (parent, name) => ({ name, parent }),
      null,
    );
  const withCategories = (paths: string[][]) =>
    toProductDetail(
      baseProduct({
        categories: paths.map((path, index) => ({
          isPrimary: index === 0,
          sortOrder: index,
          category: { id: `c${index}`, ...node(path.slice().reverse()) },
        })),
      } as unknown as Partial<ProductWithRelations>),
    ).livestockKind;

  it("a kategoria-ut gyokerebol: SPS a Korallok alatt korall", () => {
    assert.equal(withCategories([["Korallok", "SPS"]]), "CORAL");
    assert.equal(
      withCategories([["Gerinctelenek", "Rakok", "Garnela"]]),
      "INVERTEBRATE",
    );
  });

  it("egy levelnek adott 'Korallok' nev nem gyoker: csak a gyoker szamit", () => {
    assert.equal(withCategories([["Technika", "Korallok"]]), null);
  });

  it("minden besorolas szamit: a masodlagos besorolas gyokere is", () => {
    assert.equal(
      withCategories([
        ["Technika", "Szivattyu"],
        ["Korallok", "LPS"],
      ]),
      "CORAL",
    );
    assert.equal(
      withCategories([
        ["Korallok", "LPS"],
        ["Halak", "Doktorhal"],
      ]),
      null,
    );
  });

  it("nem elo allat vagy kategoria nelkul null", () => {
    assert.equal(withCategories([["Technika", "Szivattyu"]]), null);
    assert.equal(withCategories([]), null);
  });
});

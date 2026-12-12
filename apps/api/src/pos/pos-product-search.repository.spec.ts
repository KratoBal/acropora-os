import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";
import {
  PosProductSearchRepository,
  type PosProductSearchDatabase,
} from "./pos-product-search.repository.js";
import { SELLABLE_UNTRACKED_LOCAL_VARIANT } from "./pos-local-product.js";

// No database connection: verify the additive response against existing
// stock/price/VAT fallback values and the sale resolver's snapshot flag.
describe("POS search package flag", () => {
  it("uses the sale resolver's UNAS flag and leaves every existing field intact", async () => {
    const decimal = (value: string) => new Prisma.Decimal(value);
    const variants = [true, false, null].map((flag, index) => ({
      id: `v${index}`,
      productId: `p${index}`,
      sku: `SKU${index}`,
      name: null,
      unit: "db",
      vatRate: index === 0 ? decimal("27") : null,
      sellingGrossPrice: null,
      unasReportedStock: index === 1 ? decimal("4") : null,
      product: {
        name: `Termék ${index}`,
        catalogAuthority: "UNAS" as const,
        stockTracked: true,
        unasSnapshot:
          flag === null
            ? null
            : {
                grossPrice: decimal("1000"),
                vatRate: decimal("5"),
                reportedStock: decimal("8"),
                // A flagged package still counts as a package even if its components
                // cannot be resolved; checkout is responsible for that validation.
                isPackageProduct: flag,
              },
      },
    }));
    let query: any;
    const database: PosProductSearchDatabase = {
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: {
        findMany: async (args) => {
          query = args;
          return variants;
        },
      },
      stockItem: {
        findMany: async () => [
          { variantId: "v0", onHand: decimal("10"), reserved: decimal("2") },
        ],
      },
    };
    const result = await new PosProductSearchRepository(database).search("SKU");
    assert.deepEqual(result, [
      {
        variantId: "v0",
        productId: "p0",
        sku: "SKU0",
        productName: "Termék 0",
        unit: "db",
        vatRate: "27",
        grossPrice: "1000",
        currentStock: "8",
        isPackageProduct: true,
      },
      {
        variantId: "v1",
        productId: "p1",
        sku: "SKU1",
        productName: "Termék 1",
        unit: "db",
        vatRate: "5",
        grossPrice: "1000",
        currentStock: "4",
        isPackageProduct: false,
      },
      {
        variantId: "v2",
        productId: "p2",
        sku: "SKU2",
        productName: "Termék 2",
        unit: "db",
        vatRate: null,
        grossPrice: null,
        currentStock: "0",
        isPackageProduct: false,
      },
    ]);
    assert.equal(query.select.productId, true);
    assert.equal(
      query.select.product.select.unasSnapshot.select.isPackageProduct,
      true,
    );
    assert.equal(query.where.AND[0].OR[2].barcodes.some.code.contains, "SKU");
  });
});

/*
  WORD BY WORD AT THE TILL (card 2c24953c): 84 product names carry a double space, and a cashier types one. WHAT TURNS IT RED: the
  term searched as one string again, a word lost, or a zero-width character from a pasted term left in a word.
*/
describe("POS search, word by word", () => {
  it("asks for every word, each in the SKU, the product name or a barcode", async () => {
    let query: any;
    const database: PosProductSearchDatabase = {
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: {
        findMany: async (args) => {
          query = args;
          return [];
        },
      },
      stockItem: { findMany: async () => [] },
    };
    await new PosProductSearchRepository(database).search(
      " Red  Sea\u200b Coral ",
    );
    // a felső szintű OR CSAK a termék-kapu (UNAS, vagy készlet nélküli helyi termék): a szavak az AND-ben vannak, nem egy szabad szöveg-OR-ban
    assert.deepEqual(
      query.where.OR.map((branch: any) => branch.product.catalogAuthority),
      ["UNAS", "ACROPORA"],
    );
    assert.deepEqual(
      query.where.AND.map((member: any) => member.OR[1].product.name.contains),
      ["Red", "Sea", "Coral"],
    );
    // a term of only spaces and invisible characters asks the database nothing
    query = undefined;
    assert.deepEqual(
      await new PosProductSearchRepository(database).search(" \u200b\u00a0"),
      [],
    );
    assert.equal(query, undefined);
  });
});

/*
  A KÉSZLET NÉLKÜLI, OS-BEN FELVETT TERMÉK A POS-BAN (Balázs, 2026-12-12 12:27 UTC; kártya 94f8e5d0). MI PIROSÍT: ha a készletkezelt helyi termék is megjelenne; ha a készlet nélküli helyi termék
  ár vagy ÁFA nélkül megjelenne; ha az ára a (nem létező) UNAS-snapshotból jönne, és "Nincs ár" lenne; ha a készlet nélküli termék nem kapna `stockTracked: false` jelet; ha egy UNAS-termék kapna.
*/
describe("POS search, a local product without stock", () => {
  const decimal = (value: string) => new Prisma.Decimal(value);
  const database = (rows: unknown[], capture: { query?: any }) =>
    ({
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: {
        findMany: async (args: unknown) => {
          capture.query = args;
          return rows;
        },
      },
      stockItem: { findMany: async () => [] },
    }) as unknown as PosProductSearchDatabase;

  it("lets in only the UNAS products and the stock-free local ones that have an own price and a VAT rate", async () => {
    const capture: { query?: any } = {};
    await new PosProductSearchRepository(database([], capture)).search("víz");
    // the second branch is the condition the sale's lookup uses too (#3452 4th point): one place, not two copies
    assert.deepEqual(capture.query.where.OR, [
      { product: { isActive: true, catalogAuthority: "UNAS" } },
      SELLABLE_UNTRACKED_LOCAL_VARIANT,
    ]);
  });

  it("prices the stock-free product from its own gross price and marks it stockTracked false", async () => {
    const capture: { query?: any } = {};
    const rows = [
      {
        id: "v-water",
        productId: "p-water",
        sku: "ACR-L-000200",
        name: null,
        unit: "l",
        vatRate: decimal("27"),
        sellingGrossPrice: decimal("127"),
        unasReportedStock: null,
        product: {
          name: "Ozmózisvíz",
          catalogAuthority: "ACROPORA" as const,
          stockTracked: false,
          unasSnapshot: null,
        },
      },
    ];
    const result = await new PosProductSearchRepository(
      database(rows, capture),
    ).search("víz");
    assert.deepEqual(result, [
      {
        variantId: "v-water",
        productId: "p-water",
        sku: "ACR-L-000200",
        productName: "Ozmózisvíz",
        unit: "l",
        vatRate: "27",
        grossPrice: "127",
        currentStock: "0",
        isPackageProduct: false,
        stockTracked: false,
      },
    ]);
    assert.equal(capture.query.select.sellingGrossPrice, true);
  });
});

/*
  A PÉNZTÁRI OLVASÓ (QR-lap, Balázs 2026-12-12 19:21 UTC). MI PIROSÍT: ha a magyar kiosztású gépen beírt `ACRüLüööö123` nem találná meg a `ACR-L-000123` cikkszámot; ha a visszafordított keresés akkor is
  futna, amikor a beírt szöveg már talált; ha a részleges beírás (több találat) is `exactSku` lenne; ha a pontos cikkszám nem kapna jelzést (a felület nem tenné rögtön a kosárba); ha az ö/ü nélküli
  üres keresés második lekérdezést indítana.
*/
describe("the till's reader (QR sheet)", () => {
  const variant = (sku: string, index: number) => ({
    id: `v${index}`,
    productId: `p${index}`,
    sku,
    name: null,
    unit: "db",
    vatRate: new Prisma.Decimal("27"),
    sellingGrossPrice: new Prisma.Decimal("2500"),
    unasReportedStock: null,
    product: {
      name: `Bolti termék ${index}`,
      catalogAuthority: "ACROPORA" as const,
      stockTracked: false,
      unasSnapshot: null,
    },
  });
  const setup = (skus: string[]) => {
    const searched: string[] = [];
    const database: PosProductSearchDatabase = {
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: {
        findMany: async (args) => {
          // a keresett szó a `where.AND`-ban áll: a cikkszám-feltétel `contains` értéke
          const text = JSON.stringify(args);
          searched.push(text);
          const wanted = skus.filter((sku) =>
            [...text.matchAll(/"sku":\{"contains":"([^"]+)"/g)].every((m) =>
              sku.toLowerCase().includes(m[1]!.toLowerCase()),
            ),
          );
          return wanted.map((sku, index) => variant(sku, index));
        },
      },
      stockItem: { findMany: async () => [] },
    };
    return { repository: new PosProductSearchRepository(database), searched };
  };

  it("finds a code typed straight (US layout) and marks the single exact match", async () => {
    const { repository } = setup(["ACR-L-000123", "ACR-L-000124"]);
    const result = await repository.search("ACR-L-000123");
    assert.equal(result.length, 1);
    assert.equal(result[0]!.sku, "ACR-L-000123");
    assert.equal(result[0]!.exactSku, true);
  });

  it("turns the Hungarian-layout characters back (ö is 0, ü is -) when the typed text finds nothing", async () => {
    const { repository, searched } = setup(["ACR-L-000123", "ACR-L-000124"]);
    const result = await repository.search("ACRüLüööö123");
    assert.equal(result.length, 1);
    assert.equal(result[0]!.sku, "ACR-L-000123");
    assert.equal(result[0]!.exactSku, true);
    assert.equal(
      searched.length,
      2,
      "first the typed text, then the turned-back one",
    );
  });

  it("does not mark a partial typing with several hits, and runs no second search without ö or ü", async () => {
    const { repository, searched } = setup(["ACR-L-000123", "ACR-L-000124"]);
    const partial = await repository.search("ACR-L-00012");
    assert.equal(partial.length, 2);
    assert.ok(partial.every((item) => item.exactSku === undefined));
    const nothing = await repository.search("NINCSILYEN");
    assert.deepEqual(nothing, []);
    assert.equal(
      searched.length,
      2,
      "one search per query: no ö or ü, no retry",
    );
  });

  it("does not take a longer sku for the exact one: the single hit must equal the typed text", async () => {
    const { repository } = setup(["ACR-L-000123"]);
    const result = await repository.search("ACR-L-0001");
    assert.equal(result.length, 1);
    assert.equal(result[0]!.exactSku, undefined);
  });
});

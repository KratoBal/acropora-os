import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Prisma } from "@acropora/database";
import {
  PosProductSearchRepository,
  type PosProductSearchDatabase,
} from "./pos-product-search.repository.js";
import { TILL_SEARCH_PRODUCTS } from "./pos-sellable.js";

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
      sellingPriceCurrency: null,
      sellingSaleGrossPrice: null,
      sellingSaleStartsAt: null,
      sellingSaleEndsAt: null,
      unasVariantExtraGrossPrice: null,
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
                currency: null,
                saleGrossPrice: null,
                saleStartsAt: null,
                saleEndsAt: null,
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
    // a felső szintű OR CSAK a termék-kapu (UNAS vagy Acropora gazda): a szavak az AND-ben vannak, nem egy szabad szöveg-OR-ban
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

  it("lets in the active UNAS-mastered and Acropora-mastered products", async () => {
    const capture: { query?: any } = {};
    await new PosProductSearchRepository(database([], capture)).search("víz");
    assert.deepEqual(capture.query.where.OR, [...TILL_SEARCH_PRODUCTS]);
    assert.equal(capture.query.where.isActive, true);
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
        unasVariantExtraGrossPrice: null,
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
  THE TAKEN-OVER PRODUCT AT THE TILL (card ddadadf0). MI PIROSÍT: ha az átvett, készletkezelt termék ára a befagyott tükörből jönne; ha a futó saját akció nem érvényesülne;
  ha készletsor nélkül a UNAS befagyott jelentése látszana készletnek; ha ár vagy ÁFA nélkül a találat eltűnne, ok nélkül látszana, vagy az olvasó a kosárba tenné;
  ha egy UNAS-gazdájú termék ára a tükör futó akciójától vagy bármitől megváltozna.
*/
describe("POS search, an Acropora-mastered product", () => {
  const decimal = (value: string) => new Prisma.Decimal(value);
  const day = 24 * 60 * 60 * 1000;
  const row = (over: Record<string, unknown> = {}, authority = "ACROPORA") => ({
    id: "v1",
    productId: "p1",
    sku: "SALT-1",
    name: null,
    unit: "db",
    vatRate: decimal("27"),
    sellingGrossPrice: decimal("5000"),
    sellingPriceCurrency: "HUF",
    sellingSaleGrossPrice: null,
    sellingSaleStartsAt: null,
    sellingSaleEndsAt: null,
    unasReportedStock: decimal("12"),
    unasVariantExtraGrossPrice: null,
    product: {
      name: "Átvett só",
      catalogAuthority: authority,
      stockTracked: true,
      unasSnapshot: {
        grossPrice: decimal("4000"),
        saleGrossPrice: decimal("3000"),
        saleStartsAt: null,
        saleEndsAt: null,
        vatRate: decimal("27"),
        reportedStock: decimal("12"),
        isPackageProduct: false,
      },
    },
    ...over,
  });
  const search = async (rows: unknown[], typed = "SALT-1") =>
    new PosProductSearchRepository({
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: { findMany: async () => rows },
      stockItem: { findMany: async () => [] },
    } as unknown as PosProductSearchDatabase).search(typed);

  it("shows its own price, and no frozen UNAS stock when it has no stock row", async () => {
    const [hit] = await search([row()]);
    assert.equal(hit!.grossPrice, "5000");
    assert.equal(hit!.currentStock, "0");
    assert.equal(hit!.unsellableReason, undefined);
    assert.equal(hit!.exactSku, true);
  });

  it("shows the running own sale price, and the list price after it", async () => {
    const sale = (from: number, to: number) => ({
      sellingSaleGrossPrice: decimal("4500"),
      sellingSaleStartsAt: new Date(Date.now() + from * day),
      sellingSaleEndsAt: new Date(Date.now() + to * day),
    });
    const [running] = await search([row(sale(-1, 1))]);
    assert.equal(running!.grossPrice, "4500");
    const [over] = await search([row(sale(-3, -2))]);
    assert.equal(over!.grossPrice, "5000");
    // the stock-free local product too: at the till it now follows its own running sale
    const local = row(sale(-1, 1));
    local.product.stockTracked = false;
    const [untracked] = await search([local]);
    assert.equal(untracked!.grossPrice, "4500");
    assert.equal(untracked!.stockTracked, false);
  });

  it("shows what keeps it from being sold, and the reader does not put it in the cart", async () => {
    const reason = async (over: Record<string, unknown>) => {
      const value = row(over);
      value.product.unasSnapshot.vatRate = null as never;
      const [hit] = await search([value]);
      assert.equal(hit!.exactSku, undefined);
      return hit!.unsellableReason;
    };
    assert.equal(
      await reason({ sellingGrossPrice: null }),
      "nincs eladási ára",
    );
    assert.equal(await reason({ vatRate: null }), "nincs ÁFA-kulcsa");
    assert.equal(
      await reason({ sellingGrossPrice: null, vatRate: null }),
      "nincs eladási ára és nincs ÁFA-kulcsa",
    );
    assert.equal(
      await reason({ sellingPriceCurrency: "EUR" }),
      "az eladási ára nem forintban van",
    );
  });

  it("crosses out the regular price only while a lower own sale runs", async () => {
    const sale = (price: string, to: number) => ({
      sellingSaleGrossPrice: decimal(price),
      sellingSaleStartsAt: new Date(Date.now() - 3 * day),
      sellingSaleEndsAt: new Date(Date.now() + to * day),
    });
    const regular = async (over: Record<string, unknown>) =>
      (await search([row(over)]))[0]!.regularGrossPrice;
    assert.equal(await regular(sale("4500", 1)), "5000");
    assert.equal(await regular(sale("4500", -1)), undefined);
    assert.equal(await regular(sale("5000", 1)), undefined);
    assert.equal(await regular({}), undefined);
  });

  // Balázs, 2026-12-31: "Igen ott is akcios de jelezzuk a penztarban"
  it("sells a UNAS-mastered product at the old shop's running sale price, and says the regular one", async () => {
    const [hit] = await search([row({}, "UNAS")]);
    assert.equal(hit!.grossPrice, "3000");
    assert.equal(hit!.regularGrossPrice, "4000");
    assert.equal(hit!.currentStock, "12");
    assert.equal(hit!.unsellableReason, undefined);
  });

  it("goes back to the regular price outside the sale's days, and for a sale price of zero", async () => {
    const mirror = async (over: Record<string, unknown>) => {
      const value = row({}, "UNAS");
      Object.assign(value.product.unasSnapshot, over);
      const [hit] = await search([value]);
      return [hit!.grossPrice, hit!.regularGrossPrice];
    };
    const regular = ["4000", undefined];
    assert.deepEqual(
      await mirror({ saleEndsAt: new Date(Date.now() - 1.1 * day) }),
      regular,
    );
    // the mirror keeps the last day as its midnight: the sale still runs that day
    assert.deepEqual(
      await mirror({ saleEndsAt: new Date(Date.now() - 0.9 * day) }),
      ["3000", "4000"],
    );
    assert.deepEqual(
      await mirror({ saleStartsAt: new Date(Date.now() + day) }),
      regular,
    );
    assert.deepEqual(await mirror({ saleGrossPrice: decimal("0") }), regular);
    assert.deepEqual(await mirror({ saleGrossPrice: null }), regular);
    assert.deepEqual(await mirror({ grossPrice: null, saleGrossPrice: null }), [
      null,
      undefined,
    ]);
  });

  it("adds the variant's surcharge to the old shop's price, the sale and the regular one alike", async () => {
    const extra = { unasVariantExtraGrossPrice: decimal("150") };
    const [sale] = await search([row(extra, "UNAS")]);
    assert.equal(sale!.grossPrice, "3150");
    assert.equal(sale!.regularGrossPrice, "4150");
    const plain = row(extra, "UNAS");
    plain.product.unasSnapshot.saleGrossPrice = null as never;
    const [hit] = await search([plain]);
    assert.equal(hit!.grossPrice, "4150");
    // an own price already holds it
    const [own] = await search([row(extra)]);
    assert.equal(own!.grossPrice, "5000");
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
    sellingPriceCurrency: "HUF",
    sellingSaleGrossPrice: null,
    sellingSaleStartsAt: null,
    sellingSaleEndsAt: null,
    unasReportedStock: null,
    unasVariantExtraGrossPrice: null,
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

  // kártya c25099cd: a scanned barcode is one cart line too, but only when it is one variant's whole code
  const byBarcode = (codes: string[][]) => {
    const database: PosProductSearchDatabase = {
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: {
        findMany: async () =>
          codes.map((barcodes, index) => ({
            ...variant(`ACR-L-00000${index}`, index),
            barcodes: barcodes.map((code) => ({ code })),
          })),
      },
      stockItem: { findMany: async () => [] },
    };
    return new PosProductSearchRepository(database).search("5901234123457");
  };

  it("marks the single hit whose whole barcode was read", async () => {
    const [hit] = await byBarcode([["4006381333931", "5901234123457"]]);
    assert.equal(hit!.exactSku, true);
  });

  it("does not mark part of a barcode, nor one code on two variants", async () => {
    const [part] = await byBarcode([["59012341234570"]]);
    assert.equal(part!.exactSku, undefined);
    const shared = await byBarcode([["5901234123457"], ["5901234123457"]]);
    assert.equal(shared.length, 2);
    assert.ok(shared.every((item) => item.exactSku === undefined));
  });

  // a UNAS-mastered product without a price has no reason to show, and would go into the cart for 0 Ft
  it("does not mark a product without a price, read by its item number or its barcode", async () => {
    const database: PosProductSearchDatabase = {
      warehouse: {
        findFirst: async () => ({ id: "main", name: "Fő raktár" }),
        create: async () => ({ id: "main", name: "Fő raktár" }),
      },
      productVariant: {
        findMany: async () => [
          {
            ...variant("UNAS-1", 1),
            sellingGrossPrice: null,
            barcodes: [{ code: "5901234123457" }],
            product: {
              name: "Ár nélküli",
              catalogAuthority: "UNAS" as const,
              stockTracked: true,
              unasSnapshot: null,
            },
          },
        ],
      },
      stockItem: { findMany: async () => [] },
    };
    const repository = new PosProductSearchRepository(database);
    for (const typed of ["UNAS-1", "5901234123457"]) {
      const [hit] = await repository.search(typed);
      assert.equal(hit!.grossPrice, null);
      assert.equal(hit!.exactSku, undefined, typed);
    }
  });

  it("does not take a longer sku for the exact one: the single hit must equal the typed text", async () => {
    const { repository } = setup(["ACR-L-000123"]);
    const result = await repository.search("ACR-L-0001");
    assert.equal(result.length, 1);
    assert.equal(result[0]!.exactSku, undefined);
  });
});

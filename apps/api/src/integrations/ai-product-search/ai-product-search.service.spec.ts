import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { Prisma } from "@acropora/database";

import { AI_PRODUCT_SEARCH_PROJECTION_VERSION } from "./ai-product-search.config.js";
import type {
  AiProductSearchRepository,
  ProductSearchRow,
} from "./ai-product-search.repository.js";
import { AiProductSearchService } from "./ai-product-search.service.js";

const row = (overrides: Partial<ProductSearchRow> = {}): ProductSearchRow => ({
  id: "prod_1",
  name: "Fauna Marin Balling Light",
  catalogAuthority: "UNAS",
  description: null,
  mirrorState: "ACTIVE",
  missingSince: null,
  lastSyncedAt: new Date("2026-08-27T06:00:00.000Z"),
  brand: { name: "Fauna Marin" },
  categories: [{ category: { name: "Adalékok" } }],
  uniquePiece: false,
  stockTracked: true,
  variants: [
    {
      sku: "FM-BL-1",
      name: "1 liter",
      manufacturerPartNumber: null,
      sellingGrossPrice: null,
      sellingPriceCurrency: null,
      sellingSaleGrossPrice: null,
      sellingSaleStartsAt: null,
      sellingSaleEndsAt: null,
      vatRate: null,
      stockItems: [],
      inventoryCountLines: [],
    },
  ],
  unasSnapshot: {
    isPackageProduct: false,
    descriptionShort: "Balling rendszer alapoldat.",
    descriptionLong: "Hosszú leírás.",
    parameters: { kiszereles: "1 l" },
    netPrice: "10000",
    grossPrice: "12700",
    currency: "HUF",
    reportedStock: "4",
    reportedStockSyncedAt: new Date("2026-08-27T05:30:00.000Z"),
    updatedAt: new Date("2026-08-27T06:00:00.000Z"),
  },
  ...overrides,
});

const serviceWith = (rows: ProductSearchRow[], totalMatched = rows.length) =>
  new AiProductSearchService({
    search: async () => ({ rows, totalMatched }),
  } as unknown as AiProductSearchRepository);

describe("AiProductSearchService projekció", () => {
  it("says that the shop takes an order with none in stock, for all but a one-off piece", async () => {
    const none = { ...row().unasSnapshot!, reportedStock: "0" };
    const { hits } = await serviceWith([
      row({ unasSnapshot: none }),
      row({ unasSnapshot: none, uniquePiece: true }),
    ]).search({ query: "balling" });
    assert.deepEqual(
      hits.map(({ stock, orderableWhenOut }) => [
        stock?.quantity,
        orderableWhenOut,
      ]),
      [
        [0, true],
        [0, false],
      ],
    );
  });

  it("az árat és a készletet STRUKTURÁLTAN adja, nem a szövegbe olvasztva", async () => {
    /**
     * A projekció legfontosabb szabálya. Amit a modell szövegként kap, azt
     * ÁTFOGALMAZZA: egy leírásba ágyazott "12 700 Ft" a válaszban lehet
     * "körülbelül 13 ezer", kerekítve vagy rossz pénznemmel. Egy strukturált
     * mezőt, amit a felület jelenít meg, nem fogalmaz át senki - és ez akkor
     * is igaz, ha az ár soha nem változik.
     */
    const result = await serviceWith([row()]).search({ query: "balling" });
    const hit = result.hits[0]!;

    assert.deepEqual(hit.price, {
      net: 10000,
      gross: 12700,
      currency: "HUF",
      source: "unas",
      at: "2026-08-27T06:00:00.000Z",
    });
    assert.deepEqual(hit.stock, {
      quantity: 4,
      source: "unas",
      at: "2026-08-27T05:30:00.000Z",
    });

    // és a szöveges mezőkben nincs ott az ár
    assert.equal(hit.descriptionShort?.includes("12700"), false);
    assert.equal(hit.descriptionLong?.includes("12700"), false);
  });

  it("a hiányzó árat null-lal adja vissza, nem nullával", async () => {
    // "Nem tudjuk, mennyibe kerül" és "ingyen van" két külön állítás, és
    // csak az egyik igaz.
    const result = await serviceWith([
      row({
        unasSnapshot: {
          isPackageProduct: false,
          descriptionShort: null,
          descriptionLong: null,
          parameters: null,
          netPrice: null,
          grossPrice: null,
          currency: null,
          reportedStock: null,
          reportedStockSyncedAt: new Date("2026-08-27T05:30:00.000Z"),
          updatedAt: new Date("2026-08-27T06:00:00.000Z"),
        },
      }),
    ]).search({ query: "x" });

    assert.equal(result.hits[0]!.price, null);
    assert.equal(result.hits[0]!.stock, null);
  });

  it("megmondja, MELYIK készletről beszél", async () => {
    // Ma csak az UNAS jelentése áll rendelkezésre itt, és a projekció ezt ki
    // is mondja, ahelyett hogy sajátként adná tovább. Amikor a POS
    // sorrendje be lesz kötve, csak a source mező változik, az alak nem.
    const result = await serviceWith([row()]).search({ query: "x" });

    assert.equal(result.hits[0]!.stock?.source, "unas");
  });

  it("a frissesség a találattal együtt utazik", async () => {
    /**
     * Egy keresési eredmény, ami nem tudja megmondani, milyen régi, egy
     * leállt szinkronból magabiztos választ csinál - és a képernyőn semmi
     * nem mutatná.
     */
    const result = await serviceWith([
      row({ lastSyncedAt: new Date("2026-08-27T06:00:00.000Z") }),
      row({ id: "prod_2", lastSyncedAt: new Date("2026-08-20T06:00:00.000Z") }),
    ]).search({ query: "x" });

    assert.equal(result.hits[0]!.lastSyncedAt, "2026-08-27T06:00:00.000Z");
    assert.equal(result.oldestSyncedAt, "2026-08-20T06:00:00.000Z");
  });

  it("a teljes találatszámot külön mondja meg, nem csak a visszaadottakat", async () => {
    // Enélkül a "nem volt több" és a "levágtuk a listát" egyformán néz ki, és
    // aki a választ értékeli, nem tud különbséget tenni.
    const result = await serviceWith([row()], 57).search({ query: "x" });

    assert.equal(result.hits.length, 1);
    assert.equal(result.totalMatched, 57);
  });

  it("a projekció VERZIÓJA a válaszban utazik", async () => {
    // A tárolt értékelés csak akkor értelmezhető később, ha tudjuk, milyen
    // alakú adatból készült a válasz.
    const result = await serviceWith([row()]).search({ query: "x" });

    assert.equal(
      result.projectionVersion,
      AI_PRODUCT_SEARCH_PROJECTION_VERSION,
    );
  });

  it("a leírás TISZTÍTVA hagyja el a szolgáltatást, nem nyersen", async () => {
    /**
     * Ez a teszt nem a tisztító függvényről szól - annak sajátja van -, hanem
     * arról, hogy a vetítés HÍVJA is. A drágább hibaosztály ebben a projektben
     * eddig mindig ez volt: a darab megvan, négy teszt állít róla, és az az
     * útvonal, ami használná, kihagyja. Zöld unit teszt és be nem kötött kód
     * tökéletesen megfér egymás mellett.
     *
     * A bemenet szándékosan olyan leírás, amit az UNAS SIMA SZÖVEGNEK jelöl:
     * a mért katalógusban 774 termék ilyen. A jelzőt itt nem is adjuk át.
     */
    const service = serviceWith([
      row({
        unasSnapshot: {
          isPackageProduct: false,
          descriptionShort: "Els&odblac; sor<br>M&aacute;sodik sor",
          descriptionLong: "<p>Hossz&uacute; leírás.</p>",
          parameters: null,
          netPrice: null,
          grossPrice: null,
          currency: null,
          reportedStock: null,
          reportedStockSyncedAt: new Date("2026-08-27T05:30:00.000Z"),
          updatedAt: new Date("2026-08-27T06:00:00.000Z"),
        },
      }),
    ]);

    const result = await service.search({ query: "x" });

    assert.equal(result.hits[0]!.descriptionShort, "Első sor\nMásodik sor");
    assert.equal(result.hits[0]!.descriptionLong, "Hosszú leírás.");
  });

  it("SEMMIT nem ad vissza, ami nincs a projekcióban", async () => {
    /**
     * A ProductExtension egy relációnyira van a terméktől, és beszerzési árat
     * meg beszállítót tart. Amit a kontextusba teszünk, azt KIMONDOTTNAK kell
     * tekinteni - ezért a mezőlista zárt, és ezt a teszt tételesen állítja.
     */
    const result = await serviceWith([row()]).search({ query: "x" });

    assert.deepEqual(Object.keys(result.hits[0]!).sort(), [
      "brand",
      "categories",
      "descriptionLong",
      "descriptionShort",
      "descriptionSource",
      "knowledge",
      "lastSyncedAt",
      "mirrorState",
      "missingSince",
      "name",
      "orderableWhenOut",
      "parameters",
      "parametersSource",
      "price",
      "productId",
      "sku",
      "stock",
      "variants",
    ]);
  });
});

/**
 * A price and a stock quantity are two claims of different ages, and the
 * projection has to say which is which.
 *
 * WHY THIS IS NOT PEDANTRY: before this, the row carried one `lastSyncedAt`
 * for everything on it. A sync rewrites the snapshot row whenever ANY field
 * moves, while `reportedStockSyncedAt` only moves when the quantity is
 * actually re-read - so a row can be minutes old while the quantity on it is
 * days old. Reporting the row's time for the quantity would round that
 * difference away silently, and the answer would sound fresher than it is.
 */
describe("az ár és a készlet kora", () => {
  it("az ár idejét a pillanatkép sorából veszi, a készletét a saját oszlopából", async () => {
    const result = await serviceWith([
      row({
        unasSnapshot: {
          isPackageProduct: false,
          descriptionShort: "Rövid.",
          descriptionLong: "Hosszú.",
          parameters: null,
          netPrice: "10000",
          grossPrice: "12700",
          currency: "HUF",
          reportedStock: "4",
          reportedStockSyncedAt: new Date("2026-08-20T09:00:00.000Z"),
          updatedAt: new Date("2026-08-27T06:00:00.000Z"),
        },
      }),
    ]).search({ query: "balling" });
    const hit = result.hits[0]!;

    assert.equal(hit.price?.at, "2026-08-27T06:00:00.000Z");
    assert.equal(hit.price?.source, "unas");

    assert.equal(hit.stock?.at, "2026-08-20T09:00:00.000Z");
    assert.equal(hit.stock?.source, "unas");

    assert.notEqual(
      hit.stock?.at,
      hit.price?.at,
      "a két időpont külön oszlopból jön, tehát nem eshet egybe csak azért, mert egy soron ülnek",
    );
  });

  it("nullát mond, ha egy forrás nem hoz időpontot, és nem tippel helyette", async () => {
    const result = await serviceWith([
      row({
        unasSnapshot: {
          isPackageProduct: false,
          descriptionShort: "Rövid.",
          descriptionLong: null,
          parameters: null,
          netPrice: null,
          grossPrice: null,
          currency: null,
          reportedStock: "4",
          reportedStockSyncedAt: null,
          updatedAt: new Date("2026-08-27T06:00:00.000Z"),
        },
      }),
    ]).search({ query: "balling" });

    assert.equal(result.hits[0]!.stock?.at, null);
  });
});

/**
 * THE PRODUCT'S KNOWLEDGE IN THE AI'S HIT (Product Knowledge 4. szelet, kártya
 * 85c38ab1). WHAT TURNS IT RED: an address reaches the model through a fact's
 * value; a rule's fact passes as a person's; an empty value travels.
 */
describe("a termékismeret a találatban", () => {
  it("érték, egység, a forrás fajtája és a megerősítés; cím nélkül", async () => {
    const result = await serviceWith([
      row({
        knowledgeFacts: [
          {
            field: "dosingGuidance",
            value:
              "Mérje a KH-t hetente, részletek: https://gyarto.example.invalid/x www.gyarto.example.invalid",
            unit: null,
            acceptedByRule: "AUTO_V1",
            fieldResult: { sourceType: "MANUFACTURER_PAGE" },
          },
          {
            field: "dosingTests",
            value: "KALCIUM;KH",
            unit: null,
            acceptedByRule: null,
            fieldResult: { sourceType: "MANUFACTURER_PAGE" },
          },
          {
            field: "dosingMode",
            value: null,
            unit: null,
            acceptedByRule: null,
            fieldResult: { sourceType: null },
          },
        ],
      }),
    ]).search({ query: "x" });
    assert.deepEqual(result.hits[0]!.knowledge, [
      {
        field: "dosingGuidance",
        value: "Mérje a KH-t hetente, részletek:",
        unit: null,
        source: "MANUFACTURER_PAGE",
        confirmed: false,
      },
      {
        field: "dosingTests",
        value: "KALCIUM;KH",
        unit: null,
        source: "MANUFACTURER_PAGE",
        confirmed: true,
      },
    ]);
    assert.doesNotMatch(JSON.stringify(result.hits[0]), /gyarto\.example/);
  });

  it("tények nélküli sor: üres lista", async () => {
    const result = await serviceWith([row()]).search({ query: "x" });
    assert.deepEqual(result.hits[0]!.knowledge, []);
  });
});

/**
 * A PRODUCT WE OWN (T7a, card ec5ba51e). Its mirror is frozen. WHAT TURNS IT RED: the frozen price or stock travelling
 * as current; the frozen price coming back through a parameter; the takeover day passing as the answer's age, or a
 * MISSING of the frozen mirror as "we no longer carry it"; a product the shop still owns losing anything.
 */
describe("az átvett termék a találatban", () => {
  const frozenParameters = [
    { id: "1", type: "text", name: "Kiszerelés", value: "1000 ml" },
    { id: "2", type: "text", name: "Gyártói cikkszám", value: "REGI-1" },
    {
      id: "3",
      type: "text",
      name: "Olcsóbbat.hu Termék ára szállítási költséggel",
      value: "7490",
    },
  ];
  const ours = (overrides: Partial<ProductSearchRow> = {}) => {
    const base = row();
    return row({
      catalogAuthority: "ACROPORA",
      mirrorState: "MISSING",
      missingSince: new Date("2026-08-01T00:00:00.000Z"),
      variants: [
        {
          ...base.variants[0]!,
          manufacturerPartNumber: "UJ-1",
          sellingGrossPrice: new Prisma.Decimal("9900"),
          sellingPriceCurrency: "HUF",
          vatRate: new Prisma.Decimal("27"),
          stockItems: [
            { onHand: new Prisma.Decimal(7), reserved: new Prisma.Decimal(2) },
          ],
        },
      ],
      unasSnapshot: { ...base.unasSnapshot!, parameters: frozenParameters },
      ...overrides,
    });
  };

  it("a saját ár és készlet megy, a befagyott egyik mezőben sem", async () => {
    const before = Date.now();
    const hit = (await serviceWith([ours()]).search({ query: "x" })).hits[0]!;
    assert.deepEqual(
      { ...hit.price, at: null },
      {
        net: 7795.2756,
        gross: 9900,
        currency: "HUF",
        source: "acropora",
        at: null,
      },
    );
    assert.deepEqual(
      { ...hit.stock, at: null },
      { quantity: 5, source: "acropora", at: null },
    );
    assert.ok(Date.parse(hit.price!.at!) >= before);
    assert.equal(hit.stock!.at, hit.price!.at);
    assert.doesNotMatch(JSON.stringify(hit), /12700|10000|7490/);
  });

  it("saját ár és készletsor nélkül null, nem a befagyott szám", async () => {
    const hit = (
      await serviceWith([ours({ variants: row().variants })]).search({
        query: "x",
      })
    ).hits[0]!;
    assert.equal(hit.price, null);
    assert.equal(hit.stock, null);
  });

  it("a paraméterből csak a nem avuló név megy, és a saját cikkszám a befagyott helyett", async () => {
    const hit = (await serviceWith([ours()]).search({ query: "x" })).hits[0]!;
    assert.equal(hit.parametersSource, "unas_frozen");
    assert.deepEqual(hit.parameters, [frozenParameters[0]]);
    assert.deepEqual(hit.variants, [
      { sku: "FM-BL-1", name: "1 liter", manufacturerPartNumber: "UJ-1" },
    ]);
  });

  it("a befagyott tükör kora és állapota nem beszél a termékről", async () => {
    const mixed = await serviceWith([ours(), row({ id: "prod_2" })]).search({
      query: "x",
    });
    const hit = mixed.hits[0]!;
    assert.deepEqual(
      [hit.lastSyncedAt, hit.mirrorState, hit.missingSince],
      [null, null, null],
    );
    assert.equal(mixed.oldestSyncedAt, "2026-08-27T06:00:00.000Z");
    const onlyOurs = await serviceWith([ours()]).search({ query: "x" });
    assert.equal(onlyOurs.oldestSyncedAt, null);
  });

  it("a UNAS-gazdájú termék mellett álló saját mezők nem szólnak bele", async () => {
    const theirs = ours({ catalogAuthority: "UNAS" });
    const hit = (await serviceWith([theirs]).search({ query: "x" })).hits[0]!;
    assert.equal(hit.price?.gross, 12700);
    assert.equal(hit.price?.source, "unas");
    assert.equal(hit.stock?.quantity, 4);
    assert.equal(hit.parametersSource, "unas");
    assert.deepEqual(hit.parameters, frozenParameters);
    assert.deepEqual(hit.variants, [{ sku: "FM-BL-1", name: "1 liter" }]);
    assert.equal(hit.mirrorState, "MISSING");
  });
});

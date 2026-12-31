import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildDocument,
  chooseDescription,
  AI_PRODUCT_SEARCH_DOCUMENT_VERSION,
  type DocumentSourceProduct,
  chooseParameters,
} from "./ai-product-search.document.js";

function sourceProduct(
  overrides: Partial<DocumentSourceProduct> = {},
): DocumentSourceProduct {
  return {
    id: "product-1",
    name: "Reef Salt",
    isActive: true,
    mirrorState: "ACTIVE",
    catalogAuthority: "UNAS",
    description: null,
    descriptionLong: null,
    brand: { name: "Aqua Medic" },
    categories: [{ category: { name: "Tengeri akvarisztika" } }],
    variants: [
      {
        sku: "REEF-SALT-01",
        manufacturerPartNumber: null,
        barcodes: [],
        supplierProducts: [],
      },
    ],
    unasSnapshot: {
      descriptionShort: "Tengeri só",
      descriptionLong: "<p>Hosszabb leírás</p>",
      parameters: null,
    },
    ...overrides,
  };
}

describe("which description the document carries", () => {
  /*
    OWNERSHIP DECIDES, NOTHING ELSE (acrobot 82944). What turns this red: the
    frozen mirror speaking for a product we own, also when a text of ours is
    empty (somebody may have deleted it here), or a shop-owned product reading
    our fields.
  */
  it("reads our texts for a product we own, the mirror's for the shop's", () => {
    const chosen = (
      catalogAuthority: string | null,
      description: string | null,
      descriptionLong: string | null,
    ) =>
      chooseDescription({
        catalogAuthority,
        description,
        descriptionLong,
        unasSnapshot: {
          descriptionShort: "Bolti rövid",
          descriptionLong: "Bolti hosszú",
        },
      });
    const ours = (short: string | null, long: string | null) => ({
      source: "acropora",
      short,
      long,
    });
    const shops = {
      source: "unas",
      short: "Bolti rövid",
      long: "Bolti hosszú",
    };
    assert.deepEqual(
      chosen("ACROPORA", "<p>Rövid</p>", "<p>Hosszú</p>"),
      ours("Rövid", "Hosszú"),
    );
    assert.deepEqual(
      chosen("ACROPORA", null, "<p>Hosszú</p>"),
      ours(null, "Hosszú"),
    );
    assert.deepEqual(chosen("ACROPORA", "Rövid", null), ours("Rövid", null));
    assert.deepEqual(
      chosen("ACROPORA", "<p></p>", "<p>&nbsp;</p>"),
      ours(null, null),
    );
    assert.deepEqual(chosen("ACROPORA", null, null), ours(null, null));
    assert.deepEqual(chosen("UNAS", "Rövid", "Hosszú"), shops);
    assert.deepEqual(chosen(null, "Rövid", "Hosszú"), shops);
  });

  /*
    THE SAME TEXT AS ON THE SHOP'S PAGE (`buildProductDescription`). What turns
    this red: a repeated text given to the model twice, a word of either text
    lost by the join, or the short text leaving its own band.
  */
  it("says a repeated text once, as the shop's page does", () => {
    const own = (description: string, descriptionLong: string) => {
      const { short, long } = chooseDescription({
        catalogAuthority: "ACROPORA",
        description,
        descriptionLong,
        unasSnapshot: null,
      });
      return [short, long];
    };
    assert.deepEqual(own("<p>Ugyanaz</p>", "<p>Ugyanaz</p>"), [
      "Ugyanaz",
      null,
    ]);
    assert.deepEqual(own("<p>Só</p>", "<p>Só</p><p>20 kg</p>"), [
      null,
      "Só\n20 kg",
    ]);
    assert.deepEqual(own("<p>Só</p><p>20 kg</p>", "<p>Só</p>"), [
      "Só\n20 kg",
      null,
    ]);
    const shared =
      "<p>Ez a bekezdés mind a két szövegben szóról szóra ott áll.</p>";
    assert.deepEqual(
      own(`<p>Csak a rövidben.</p>${shared}`, `${shared}<p>Csak itt.</p>`),
      [
        "Csak a rövidben.",
        "Ez a bekezdés mind a két szövegben szóról szóra ott áll.\nCsak itt.",
      ],
    );
  });

  it("does not claim two texts where one exists", () => {
    // A saját leírás EGY szöveg. A hosszú mező üresen hagyása igaz válasz a
    // "van-e hosszú leírás" kérdésre; a másolat két független szöveget
    // állítana ott, ahol egy van.
    const chosen = chooseDescription({
      catalogAuthority: "ACROPORA",
      description: "Saját leírás",
      descriptionLong: null,
      unasSnapshot: {
        descriptionShort: "Bolti rövid",
        descriptionLong: "Bolti hosszú",
      },
    });
    assert.equal(chosen.short, "Saját leírás");
    assert.equal(chosen.long, null);
  });
});

describe("the search document a product is turned into", () => {
  it("puts the words in the bands the weights expect", () => {
    const document = buildDocument(sourceProduct());

    assert.equal(document.title, "Reef Salt");
    assert.equal(document.skus, "REEF-SALT-01");
    assert.equal(document.facets, "Aqua Medic Tengeri akvarisztika");
    assert.equal(document.descriptionShort, "Tengeri só");
    // A markup ITT is eltűnik: a dokumentum ugyanazon az úton készül, mint a
    // válasz, különben az index az egyik szöveget tokenizálná, a válasz a
    // másikat.
    assert.equal(document.descriptionLong, "Hosszabb leírás");
    assert.equal(document.documentVersion, AI_PRODUCT_SEARCH_DOCUMENT_VERSION);
  });

  it("flattens the parameter block into words and keeps the names", () => {
    const document = buildDocument(
      sourceProduct({
        unasSnapshot: {
          descriptionShort: null,
          descriptionLong: null,
          parameters: [{ name: "Kiszerelés", value: "4 kg" }],
        },
      }),
    );

    for (const word of ["name", "Kiszerelés", "value", "4 kg"])
      assert.ok(
        document.parameters.includes(word),
        `hiányzik a paraméterekből: ${word}`,
      );
  });

  it("keeps a locally created product searchable", () => {
    /**
     * EZ A TESZT EGY MÉRT HIBÁT ŐRIZ. A jelző első alakja
     * `mirrorState === "ACTIVE"` volt, és a helyben létrehozott terméknek
     * (`origin = LOCAL`) NINCS tükör-állapota: NULL. Azzal a feltétellel a
     * keresés némán csak a tükrözött katalógusról válaszolt volna, miközben
     * minden teszt zöld marad - pontosan az a félig bekötött alak, amit ez a
     * lépés meg akar szüntetni.
     */
    assert.equal(
      buildDocument(sourceProduct({ mirrorState: null })).isSearchable,
      true,
    );
  });

  it("drops the flag but keeps the row when the product goes away", () => {
    // "Ezt árultuk, és mióta nem" megőrzendő tudás, ezért a sor marad.
    assert.equal(
      buildDocument(sourceProduct({ mirrorState: "MISSING" })).isSearchable,
      false,
    );
    assert.equal(
      buildDocument(sourceProduct({ isActive: false })).isSearchable,
      false,
    );
    assert.equal(
      buildDocument(sourceProduct({ mirrorState: "MISSING" })).title,
      "Reef Salt",
    );
  });

  it("does not ask the frozen mirror whether a product WE own is still there", () => {
    const ours = { catalogAuthority: "ACROPORA", mirrorState: "MISSING" };
    assert.equal(buildDocument(sourceProduct(ours)).isSearchable, true);
    // ... while our own switch still decides
    assert.equal(
      buildDocument(sourceProduct({ ...ours, isActive: false })).isSearchable,
      false,
    );
  });

  it("leaves a disputed product findable", () => {
    // CONFLICT: az adat vitatott, de a "van ilyenünk" állítás igaz marad.
    assert.equal(
      buildDocument(sourceProduct({ mirrorState: "CONFLICT" })).isSearchable,
      true,
    );
  });
});

describe("every article number lands in the same searchable band", () => {
  const variant = (overrides: Record<string, unknown> = {}) => ({
    sku: "REEF-SALT-01",
    manufacturerPartNumber: null,
    barcodes: [],
    supplierProducts: [],
    ...overrides,
  });

  it("carries the maker's part number, the barcode and the supplier's own code", () => {
    const document = buildDocument(
      sourceProduct({
        variants: [
          variant({
            manufacturerPartNumber: "AM-12345",
            barcodes: [{ code: "5999881234567" }],
            supplierProducts: [{ supplierSku: "SUP-99" }],
          }),
        ],
      }),
    );

    for (const value of [
      "REEF-SALT-01",
      "AM-12345",
      "5999881234567",
      "SUP-99",
    ]) {
      assert.ok(
        document.skus.split(" ").includes(value),
        `${value} is missing from "${document.skus}"`,
      );
    }
  });

  it("collects them across every active variant", () => {
    const document = buildDocument(
      sourceProduct({
        variants: [
          variant({ sku: "A-1", barcodes: [{ code: "111" }] }),
          variant({ sku: "B-2", barcodes: [{ code: "222" }] }),
        ],
      }),
    );

    assert.equal(document.skus, "A-1 111 B-2 222");
  });

  /**
   * The same string is legitimately both our SKU and a supplier's, and a
   * repeat would raise the product's rank for that term without adding
   * anything. This is the assertion, not tidiness.
   */
  it("says each number once, however many places hold it", () => {
    const document = buildDocument(
      sourceProduct({
        variants: [
          variant({
            sku: "SAME",
            manufacturerPartNumber: "SAME",
            barcodes: [{ code: "SAME" }],
            supplierProducts: [{ supplierSku: "SAME" }],
          }),
        ],
      }),
    );

    assert.equal(document.skus, "SAME");
  });

  it("drops empty and whitespace-only values instead of padding the band", () => {
    const document = buildDocument(
      sourceProduct({
        variants: [
          variant({
            sku: "A-1",
            manufacturerPartNumber: "   ",
            barcodes: [{ code: "" }],
          }),
        ],
      }),
    );

    assert.equal(document.skus, "A-1");
  });

  it("trims, so the same number written with a space is not stored twice", () => {
    const document = buildDocument(
      sourceProduct({
        variants: [
          variant({ sku: "A-1", supplierProducts: [{ supplierSku: " A-1 " }] }),
        ],
      }),
    );

    assert.equal(document.skus, "A-1");
  });
});

describe("which parameters the document carries, and why an empty band is an answer", () => {
  it("reads the mirror while the shop still owns the product", () => {
    const document = buildDocument(
      sourceProduct({
        catalogAuthority: "UNAS",
        unasSnapshot: {
          descriptionShort: "x",
          descriptionLong: null,
          parameters: { Kiszereles: "5 liter" },
        },
      }),
    );

    assert.ok(document.parameters.includes("5 liter"));
  });

  /**
   * AFTER A TAKEOVER THE MIRROR IS FROZEN (T7a). WHAT TURNS IT RED: a parameter that goes stale (a price portal's
   * price is one of them) in the search text; a name nobody has looked at; a frozen brand or part number beside ours.
   */
  const parameter = (name: string, value: string) => ({
    id: "1",
    type: "text",
    name,
    value,
  });
  const frozen = (parameters: unknown) => ({
    descriptionShort: "x",
    descriptionLong: null,
    parameters,
  });
  const noOwn = { brand: null, variants: [{ manufacturerPartNumber: null }] };
  const names = (chosen: { value: unknown }) =>
    (chosen.value as Array<{ name: string }>).map((entry) => entry.name);

  it("keeps only the lasting names of a frozen mirror, and says it is frozen", () => {
    const parameters = [
      parameter("Google Product Category", "kisállat-felszerelés"),
      parameter("Gyártói cikkszám", "9579907673293"),
      parameter("brand", "Modern Reef"),
      parameter("Szín", "Fekete"),
      parameter("Kiszerelés", "1000ml"),
      parameter("Tájékoztató ár", "Az élőlények árai folyamatosan változnak"),
      parameter("Olcsóbbat.hu Termék ára szállítási költséggel", "7490"),
      parameter("Olcsóbbat.hu Szállítási idő", "10"),
      parameter("Valami új név", "12 900 Ft"),
    ];
    const chosen = chooseParameters({
      catalogAuthority: "ACROPORA",
      ...noOwn,
      unasSnapshot: { parameters },
    });
    assert.equal(chosen.source, "unas_frozen");
    assert.deepEqual(names(chosen), [
      "Google Product Category",
      "Gyártói cikkszám",
      "brand",
      "Szín",
      "Kiszerelés",
    ]);

    const document = buildDocument(
      sourceProduct({
        catalogAuthority: "ACROPORA",
        unasSnapshot: frozen(parameters),
      }),
    );
    assert.ok(document.parameters.includes("1000ml"));
    assert.doesNotMatch(document.parameters, /7490|12 900|Olcsóbbat|élőlények/);
  });

  it("compares a name like the import does: accents and case do not count", () => {
    const chosen = chooseParameters({
      catalogAuthority: "ACROPORA",
      ...noOwn,
      unasSnapshot: { parameters: [parameter("KISZERELES", "5 liter")] },
    });
    assert.deepEqual(names(chosen), ["KISZERELES"]);
  });

  it("leaves out the frozen brand and part number where ours are filled, each on its own", () => {
    const parameters = [
      parameter("brand", "Régi Márka"),
      parameter("Gyártói cikkszám", "REGI-1"),
    ];
    const read = (brand: string | null, partNumber: string | null) =>
      chooseParameters({
        catalogAuthority: "ACROPORA",
        brand: brand === null ? null : { name: brand },
        variants: [
          { manufacturerPartNumber: null },
          { manufacturerPartNumber: partNumber },
        ],
        unasSnapshot: { parameters },
      });
    assert.deepEqual(names(read("Új Márka", null)), ["Gyártói cikkszám"]);
    assert.deepEqual(names(read(null, "UJ-1")), ["brand"]);
    assert.deepEqual(names(read(" ", " ")), ["brand", "Gyártói cikkszám"]);
    assert.equal(read("Új Márka", "UJ-1").source, "none");
  });

  it("says 'none' when nothing lasting is left, or the shape has no names to check", () => {
    for (const parameters of [
      null,
      [],
      { Kiszereles: "5 liter" },
      "Kiszerelés: 5 liter",
      [parameter("Kiszerelés", " "), null, "Kiszerelés", { name: "Szín" }],
      [parameter("Olcsóbbat.hu Gyártó", "Acropora")],
    ])
      assert.deepEqual(
        chooseParameters({
          catalogAuthority: "ACROPORA",
          ...noOwn,
          unasSnapshot: { parameters },
        }),
        { source: "none", value: null, words: "" },
        JSON.stringify(parameters),
      );
  });

  it("reports the mirror as the source even when the mirror is empty", () => {
    // A UNAS product with no parameters is a fact about the product. An
    // ACROPORA one with none is a fact about us. The source keeps them apart.
    const chosen = chooseParameters({
      catalogAuthority: "UNAS",
      ...noOwn,
      unasSnapshot: { parameters: null },
    });

    assert.equal(chosen.source, "unas");
    assert.equal(chosen.words, "");
  });

  it("treats an unset authority like the shop's, not like ours", () => {
    // Null authority is neither, and the safe reading is the one that keeps
    // showing what we have: dropping data on an unset flag would lose it.
    const chosen = chooseParameters({
      catalogAuthority: null,
      ...noOwn,
      unasSnapshot: { parameters: { Kiszereles: "5 liter" } },
    });

    assert.equal(chosen.source, "unas");
    assert.ok(chosen.words.includes("5 liter"));
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  baseDomainOf,
  brandSitesFromCategories,
  manufacturerSites,
  pageKey,
  sourceUrlProblem,
  unasLinkIsManufacturerSite,
} from "./enrichment-sources.js";
import { sourcesFor, type ProductFacts } from "./enrichment-run.js";

const SITES = {
  manufacturer: ["gyarto.example.invalid"],
  supplier: "beszallito.example.invalid",
};

// PD-013 calibration: a URL outside the four allowed sources is refused.
describe("a négy engedélyezett forrás, és semmi más", () => {
  it("a két kereskedő a saját domainjén és aldomainjén olvasható", () => {
    assert.equal(
      sourceUrlProblem(
        "BULK_REEF_SUPPLY",
        "https://www.bulkreefsupply.com/p/1",
        SITES,
      ),
      null,
    );
    assert.equal(
      sourceUrlProblem(
        "MARINE_AQUATICS",
        "https://marine-aquatics.eu/x",
        SITES,
      ),
      null,
    );
    assert.equal(
      sourceUrlProblem(
        "MARINE_AQUATICS",
        "https://shop.marine-aquatics.eu/x",
        SITES,
      ),
      null,
    );
    assert.equal(
      sourceUrlProblem("OLIBETTA", "https://www.olibetta.hu/nyos/x", SITES),
      null,
    );
  });

  it("más hoszt, hasonló név, vagy rossz fajta: elutasítva", () => {
    for (const [kind, url] of [
      ["BULK_REEF_SUPPLY", "https://bulkreefsupply.com.evil.example/p"],
      ["BULK_REEF_SUPPLY", "https://notbulkreefsupply.com/p"],
      ["BULK_REEF_SUPPLY", "https://marine-aquatics.eu/p"],
      ["MARINE_AQUATICS", "https://marine-aquatics.eu.example/p"],
      ["OLIBETTA", "https://olibetta.hu.example/p"],
      ["OLIBETTA", "https://www.invitalpet.hu/p"],
      ["MANUFACTURER", "https://www.bulkreefsupply.com/p"],
      ["SUPPLIER", "https://gyarto.example.invalid/p"],
    ] as const)
      assert.equal(sourceUrlProblem(kind, url, SITES), "HOST_NOT_ALLOWED", url);
  });

  it("csak https, hitelesítő adat és saját port nélkül, IP-cím nem", () => {
    assert.equal(
      sourceUrlProblem(
        "BULK_REEF_SUPPLY",
        "http://www.bulkreefsupply.com/p",
        SITES,
      ),
      "NOT_HTTPS",
    );
    assert.equal(
      sourceUrlProblem(
        "BULK_REEF_SUPPLY",
        "https://a:b@www.bulkreefsupply.com/p",
        SITES,
      ),
      "BAD_URL",
    );
    assert.equal(
      sourceUrlProblem(
        "BULK_REEF_SUPPLY",
        "https://www.bulkreefsupply.com:8443/p",
        SITES,
      ),
      "BAD_URL",
    );
    assert.equal(
      sourceUrlProblem("SUPPLIER", "https://10.0.0.1/p", SITES),
      "BAD_URL",
    );
    assert.equal(sourceUrlProblem("SUPPLIER", "nem url", SITES), "BAD_URL");
  });

  it("gyártói vagy beszállítói oldal csak ismert saját oldal mellett", () => {
    const none = { manufacturer: [], supplier: null };
    assert.equal(
      sourceUrlProblem(
        "MANUFACTURER",
        "https://gyarto.example.invalid/p",
        none,
      ),
      "NO_MANUFACTURER_SITE",
    );
    assert.equal(
      sourceUrlProblem(
        "SUPPLIER",
        "https://beszallito.example.invalid/p",
        none,
      ),
      "NO_SUPPLIER_SITE",
    );
    assert.equal(
      sourceUrlProblem(
        "MANUFACTURER",
        "https://www.gyarto.example.invalid/p",
        SITES,
      ),
      null,
    );
    assert.equal(
      sourceUrlProblem(
        "SUPPLIER",
        "https://beszallito.example.invalid/p",
        SITES,
      ),
      null,
    );
  });

  // acrobot 35067: Product.brandId is empty, the brand is a UNAS category
  it("a márka-kategória a lista domainjeit adja gyártói webhelynek, de csak egy márkánál", () => {
    const chain = (...names: string[]) => names;
    assert.deepEqual(
      brandSitesFromCategories([
        chain("Termékek", "Nyomelemek", "Fauna Marin"),
      ]),
      ["faunamarin.de", "faunamarincorals.de"],
    );
    // the whole name, case aside; a part of a name is not the brand
    assert.deepEqual(
      brandSitesFromCategories([chain("Nyomelemek", " RED SEA ")]),
      ["redseafish.com"],
    );
    assert.deepEqual(
      brandSitesFromCategories([chain("Nyomelemek", "Red Sea Max")]),
      [],
    );
    // two different brands: whose site is the manufacturer's cannot be told
    assert.deepEqual(
      brandSitesFromCategories([
        chain("Nyomelemek", "Triton"),
        chain("Aminosavak", "Aquaforest"),
      ]),
      [],
    );
    // the same brand twice is one brand
    assert.deepEqual(
      brandSitesFromCategories([
        chain("Nyomelemek", "Triton"),
        chain("Foszfátmegkötők", "Triton"),
      ]),
      ["triton.de"],
    );
    assert.deepEqual(brandSitesFromCategories([chain("Nyomelemek")]), []);
    // the category's sites join the manufacturer's, a retailer still does not
    assert.deepEqual(
      manufacturerSites(null, null, [
        "aquaforest.eu",
        "www.bulkreefsupply.com",
      ]),
      ["aquaforest.eu"],
    );
    assert.equal(
      sourceUrlProblem("MANUFACTURER", "https://aquaforest.eu/en/products/x/", {
        manufacturer: manufacturerSites(null, null, ["aquaforest.eu"]),
        supplier: null,
      }),
      null,
    );
    assert.equal(
      sourceUrlProblem("MANUFACTURER", "https://aquaforest.eu/en/products/x/", {
        manufacturer: manufacturerSites(null, null, []),
        supplier: null,
      }),
      "NO_MANUFACTURER_SITE",
    );
  });

  /*
    THE PRODUCT'S OWN BRAND (card 85c38ab1, the first Fauna Marin run: Bacto Reef Balls and Dino M, brand set, no brand
    category, NO_MANUFACTURER_SITE) AND THE BRAND'S SHOP (faunamarincorals.de, the AMIN page HOST_NOT_ALLOWED). WHAT TURNS THIS
    RED: the brand field not counted; a brand field and a category naming two brands giving any site; the shop's page refused
    for a Fauna Marin product; a look-alike host let through.
  */
  it("a termék saját márkája is kulcs, ugyanazzal az egy-márka szabállyal; a Fauna Marin boltoldala gyártói lap", () => {
    assert.deepEqual(brandSitesFromCategories([["Termékek"]], "Fauna Marin"), [
      "faunamarin.de",
      "faunamarincorals.de",
    ]);
    assert.deepEqual(
      brandSitesFromCategories([["Termékek", "Fauna Marin"]], " fauna marin "),
      ["faunamarin.de", "faunamarincorals.de"],
    );
    assert.deepEqual(
      brandSitesFromCategories([["Nyomelemek", "Triton"]], "Fauna Marin"),
      [],
    );
    assert.deepEqual(brandSitesFromCategories([["Termékek"]], null), []);
    assert.deepEqual(
      brandSitesFromCategories([["Termékek"]], "Ismeretlen Márka"),
      [],
    );
    assert.deepEqual(
      brandSitesFromCategories([["Termékek"]], "constructor"),
      [],
    );
    const manufacturer = manufacturerSites(
      null,
      null,
      brandSitesFromCategories([["Termékek"]], "Fauna Marin"),
    );
    for (const [url, expected] of [
      ["https://www.faunamarincorals.de/en/Amin-1000ml/11135V", null],
      ["https://www.faunamarin.de/en/elementals-trace-se/", null],
      ["https://faunamarincorals.de.example.invalid/x", "HOST_NOT_ALLOWED"],
      ["https://notfaunamarincorals.de/x", "HOST_NOT_ALLOWED"],
    ] as const)
      assert.equal(
        sourceUrlProblem("MANUFACTURER", url, { manufacturer, supplier: null }),
        expected,
        url,
      );
  });

  // card 85c38ab1, PK bulk round: Modern Reef's shop (the Impressum names Euro Corals, whose brand it is). WHAT TURNS THIS
  // RED: the brand's category or brand name not giving modernreef.eu; a look-alike host let through.
  it("a Modern Reef kategória és márkanév a modernreef.eu-t adja", () => {
    assert.deepEqual(
      brandSitesFromCategories([["Termékek", "Nyomelemek", "Modern Reef"]]),
      ["modernreef.eu"],
    );
    assert.deepEqual(brandSitesFromCategories([["Termékek"]], "Modern Reef"), [
      "modernreef.eu",
    ]);
    const manufacturer = manufacturerSites(
      null,
      null,
      brandSitesFromCategories([["Termékek", "Nyomelemek", "Modern Reef"]]),
    );
    for (const [url, expected] of [
      ["https://modernreef.eu/shop/reef-supplements/mg-1000ml/", null],
      ["https://modernreef.eu.example.invalid/x", "HOST_NOT_ALLOWED"],
      ["https://notmodernreef.eu/x", "HOST_NOT_ALLOWED"],
    ] as const)
      assert.equal(
        sourceUrlProblem("MANUFACTURER", url, { manufacturer, supplier: null }),
        expected,
        url,
      );
  });

  it("a gyártó oldala a márka weboldala és a UNAS link; kereskedőre mutató link nem az", () => {
    assert.deepEqual(
      manufacturerSites(
        "https://www.gyarto.example.invalid",
        "https://gyarto.example.invalid/x",
      ),
      ["gyarto.example.invalid"],
    );
    assert.deepEqual(
      manufacturerSites(null, "https://www.bulkreefsupply.com/p"),
      [],
    );
    assert.equal(
      baseDomainOf("gyarto.example.invalid"),
      "gyarto.example.invalid",
    );
    assert.equal(baseDomainOf("ftp://x.example.invalid"), null);
  });
});

// barracuda, #1821: one key for the run's read-once check and the rule's shared-page check
describe("a T4.4 pilot négy márkája a saját domainjét kapja", () => {
  // card 8639ac2a, T4.4 pilot-20: six products came back NO_MANUFACTURER_SITE. WHAT TURNS THIS RED: one of the four brands
  // (by category or by brand name) not giving its own domain; a look-alike host let through; Microbe-Lift's European
  // partner (arka-biotech.de) treated as its maker.
  it("Korallen-Zucht, Grotech, Blue Life, Tropic Marin: a saját domain, más nem", () => {
    for (const [brand, domain] of [
      ["Korallen-Zucht", "korallen-zucht.de"],
      ["Grotech", "grotech-shop.de"],
      ["Blue Life", "bluelifeusa.com"],
      ["Tropic Marin", "tropic-marin.com"],
    ] as const) {
      // the first domain is the brand's own; Tropic Marin has its product-information site after it
      assert.deepEqual(
        brandSitesFromCategories([["Termékek"]], brand)[0],
        domain,
        brand,
      );
      assert.deepEqual(
        brandSitesFromCategories([["Termékek", brand]])[0],
        domain,
        brand,
      );
      const manufacturer = manufacturerSites(null, null, [domain]);
      for (const [url, expected] of [
        [`https://www.${domain}/x`, null],
        [`https://${domain}.example.invalid/x`, "HOST_NOT_ALLOWED"],
        [`https://not${domain}/x`, "HOST_NOT_ALLOWED"],
      ] as const)
        assert.equal(
          sourceUrlProblem("MANUFACTURER", url, {
            manufacturer,
            supplier: null,
          }),
          expected,
          url,
        );
    }
    assert.deepEqual(
      brandSitesFromCategories([["Termékek"]], "Microbe-Lift"),
      [],
    );
  });

  // polip 52429: the pilot's Syn-Biotic source is on the brand's product-information site, which tropic-marin.com
  // itself redirects to (301, measured 2026-11-14). WHAT TURNS THIS RED: the site missing from the brand's line; a
  // look-alike host let through; the line reaching another brand.
  it("a Tropic Marin termékinformációs oldala a márka sora, más márkáé nem", () => {
    assert.deepEqual(brandSitesFromCategories([["Termékek"]], "Tropic Marin"), [
      "tropic-marin.com",
      "tropic-marin-smartinfo.com",
    ]);
    const manufacturer = manufacturerSites(
      null,
      null,
      brandSitesFromCategories([["Termékek"]], "Tropic Marin"),
    );
    for (const [url, expected] of [
      ["https://www.tropic-marin-smartinfo.com/syn-biotic", null],
      [
        "https://tropic-marin-smartinfo.com.example.invalid/x",
        "HOST_NOT_ALLOWED",
      ],
    ] as const)
      assert.equal(
        sourceUrlProblem("MANUFACTURER", url, { manufacturer, supplier: null }),
        expected,
        url,
      );
    const grotech = manufacturerSites(
      null,
      null,
      brandSitesFromCategories([["Termékek"]], "Grotech"),
    );
    assert.equal(
      sourceUrlProblem(
        "MANUFACTURER",
        "https://www.tropic-marin-smartinfo.com/syn-biotic",
        { manufacturer: grotech, supplier: null },
      ),
      "HOST_NOT_ALLOWED",
    );
  });
});

describe("egy lap, egy kulcs", () => {
  it("fragment, query, kis- és nagybetű, záró perjel nélkül", () => {
    const key = pageKey("https://gyarto.example.invalid/p/mg-plus/");
    for (const url of [
      "https://gyarto.example.invalid/p/mg-plus",
      "https://Gyarto.example.invalid/P/Mg-Plus//",
      "https://gyarto.example.invalid/p/mg-plus/?utm_source=unas",
      "https://gyarto.example.invalid/p/mg-plus#adagolas",
    ])
      assert.equal(pageKey(url), key, url);
    assert.notEqual(pageKey("https://gyarto.example.invalid/p/ca-plus"), key);
  });
});

/*
  A UNAS GYARTOI CIM CSAK AKKOR GYARTOI OLDAL, HA NEM A SAJAT BOLTUNK ES ISMERT GYARTOI HOSTRA MUTAT (card ee6b25a8, acrobot 77177). MI PIROSIT: ha egy acropora.hu-s
  cim (akarmelyik aldomain) gyartoi oldalnak szamit; ha egy idegen ceg domainje (Microsoft, Intel ...) gyartoi oldalnak szamit; ha a marka WEBOLDALA vagy a kategoria
  listazott domainje melletti link kiesik (a jogos eset); ha egy hasonlo nevu domain (acropora.hu.evil.com, kisacropora.hu) a sajatunknak latszik; ha az elveszett link a
  forrasok koze kerul.
*/
describe("a UNAS gyartoi cim", () => {
  it("a sajat domainunk (barmelyik aldomain) soha nem gyartoi oldal, a marka weboldala mellett sem", () => {
    for (const cim of [
      "https://shop.acropora.hu/Aquaforest-PolyGlue-250gr",
      "https://acropora.hu/x",
      "https://www.acropora.hu/x",
      "https://regi.shop.acropora.hu/x",
    ])
      assert.equal(
        unasLinkIsManufacturerSite(cim, "https://acropora.hu", ["acropora.hu"]),
        false,
        cim,
      );
  });

  it("csak az ismert gyartoi hostra mutato link az: marka weboldala vagy a kategoria listazott domainje, azonos host vagy aldomain (a szulo NEM)", () => {
    const marka = "https://www.faunamarin.de/en/";
    assert.equal(
      unasLinkIsManufacturerSite("https://www.faunamarin.de/x", marka),
      true,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://faunamarin.de/x", marka),
      true,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://shop.faunamarin.de/x", marka),
      true,
    );
    // a SZULO nem illik (barracuda, #3617): egy nagyon rovid alapdomain (pl. egy "co.uk"-ra mutato link) igy sem illeszkedhet semelyik markahoz
    assert.equal(
      unasLinkIsManufacturerSite(
        "https://faunamarin.de/x",
        "https://shop.faunamarin.de",
      ),
      false,
    );
    assert.equal(
      unasLinkIsManufacturerSite(
        "https://co.uk/x",
        "https://www.faunamarin.co.uk",
      ),
      false,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://de/x", "https://www.faunamarin.de"),
      false,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://aquaforest.eu/p", null, [
        "aquaforest.eu",
      ]),
      true,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://microsoft.com/x", marka),
      false,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://faunamarin.de.evil.com/x", marka),
      false,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://notfaunamarin.de/x", marka),
      false,
    );
  });

  it("ismert gyartoi host nelkul (nincs marka-weboldal, nincs kategoria-domain) nem szamit, es egy hibas vagy ures cim sem", () => {
    assert.equal(
      unasLinkIsManufacturerSite("https://modernreef.eu/p", null),
      false,
    );
    assert.equal(
      unasLinkIsManufacturerSite("https://modernreef.eu/p", null, []),
      false,
    );
    for (const cim of [
      null,
      undefined,
      "",
      "   ",
      "nem url",
      "ftp://modernreef.eu/p",
    ])
      assert.equal(
        unasLinkIsManufacturerSite(cim, "https://modernreef.eu"),
        false,
        String(cim),
      );
  });

  it("a manufacturerSites csak a megengedett cimet viszi a gyartoi hostok koze, a marka es a kategoria domainjeit mindig", () => {
    assert.deepEqual(
      manufacturerSites("https://faunamarin.de", "https://shop.acropora.hu/x", [
        "aquaforest.eu",
      ]),
      ["faunamarin.de", "aquaforest.eu"],
    );
    assert.deepEqual(
      manufacturerSites(
        "https://faunamarin.de",
        "https://shop.faunamarin.de/x",
        [],
      ),
      ["faunamarin.de", "shop.faunamarin.de"],
    );
    assert.deepEqual(
      manufacturerSites(null, "https://microsoft.com/x", []),
      [],
    );
  });

  /*
    A 153-AS LISTA KALIBRACIOJA (polip merese, 2026-09-08, a UNAS-export 406 kitoltott gyartoi cimebol). Elotte: a regi szabaly a 153 mindegyiket gyartoi
    oldalnak vette (a viszonteladokon kivul semmi nem esett ki), utana: egyiket sem. A 112 onhivatkozas es a 41 idegen domain darabszama a lapbol; a hostok a lap listaja.
  */
  it("a 153 hibas link: elotte mind gyartoi oldal volt, utana egy sem, akarmilyen marka-weboldal mellett", () => {
    const idegen: [string, number][] = [
      ["scitecnutrition.com", 11],
      ["microsoft.com", 5],
      ["intel.com", 4],
      ["sony.com", 4],
      ["samsung.com", 2],
      ["pioneer.eu", 2],
      ["harmankardon.com", 2],
      ["biotechusa.com", 3],
      ["pioneer.com", 1],
      ["apacer.com", 1],
      ["asus.com", 1],
      ["jbl.com", 1],
      ["kef.com", 1],
      ["onkyo.com", 1],
      ["panasonic.com", 1],
      ["philips.com", 1],
    ];
    const hibas = [
      ...Array.from(
        { length: 112 },
        (_, i) => `https://shop.acropora.hu/termek-${i}`,
      ),
      ...idegen.flatMap(([host, n]) =>
        Array.from({ length: n }, (_, i) => `https://www.${host}/p/${i}`),
      ),
    ];
    assert.equal(hibas.length, 153);
    const regiSzabaly = (cim: string) => baseDomainOf(cim) !== null;
    assert.equal(hibas.filter(regiSzabaly).length, 153);
    for (const marka of [
      null,
      "https://www.faunamarin.de/en/",
      "https://modernreef.eu",
    ]) {
      for (const kategoria of [
        [],
        ["faunamarin.de"],
        ["modernreef.eu", "aquaforest.eu"],
      ]) {
        const marad = hibas.filter((cim) =>
          unasLinkIsManufacturerSite(cim, marka, kategoria),
        );
        assert.deepEqual(marad, [], `marka ${marka} kategoria ${kategoria}`);
      }
    }
  });

  it("a forrasok koze csak a megengedett UNAS-link kerul: sajat bolt es idegen domain nem, a marka oldalan allo igen", () => {
    const tenyek = (
      unasManufacturerUrl: string | null,
      brandWebsiteUrl: string | null,
    ): ProductFacts => ({
      productId: "p-1",
      name: "Termek",
      brandWebsiteUrl,
      unasManufacturerUrl,
      current: {},
    });
    const urlek = (f: ProductFacts) =>
      sourcesFor({ productId: "p-1", sources: [] }, f).map(
        (x) => `${x.kind} ${x.url}`,
      );
    assert.deepEqual(
      urlek(tenyek("https://shop.acropora.hu/x", "https://faunamarin.de")),
      [],
    );
    assert.deepEqual(
      urlek(tenyek("https://www.microsoft.com/x", "https://faunamarin.de")),
      [],
    );
    assert.deepEqual(urlek(tenyek("https://faunamarin.de/p/1", null)), []);
    assert.deepEqual(
      urlek(tenyek("https://faunamarin.de/p/1", "https://www.faunamarin.de")),
      ["MANUFACTURER https://faunamarin.de/p/1"],
    );
  });
});

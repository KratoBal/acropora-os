import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { medusaMergeMetadata } from "../../testing/medusa-merge-metadata.fixture.js";

import type {
  MedusaAdminClient,
  MedusaProductInput,
  MedusaProductRow,
} from "./medusa-admin.client.js";
import {
  DISCONTINUED_KEY,
  isOwnedMetadataKey,
  UNIQUE_PIECE_KEY,
} from "./medusa-metadata-merge.js";
import type { MedusaProductLinkRepository } from "./medusa-product-link.repository.js";
import {
  MedusaProductProjectionService,
  type ProjectableProduct,
} from "./medusa-product-projection.service.js";
import { projectedCopy } from "../../products/knowledge/knowledge.policy.js";

/**
 * A vetítés DÖNTÉSE mérve, hívás nélkül.
 *
 * Amit itt bizonyítani kell, az nem az, hogy a HTTP-hívás jól van megírva,
 * hanem hogy a döntés helyes akkor is, amikor a világ nem a legegyszerűbb
 * állapotában van: elveszett leképezés, törölt sor, két élő találat.
 */

const now = new Date("2026-08-24T23:00:00.000Z");

const product: ProjectableProduct = {
  id: "prod-os-1",
  name: "Reef Pump",
  description: "Leírás",
  descriptionLong: null,
  primarySku: "PUMP-1",
  /*
    EGY VALTOZAT, UNAS KOMBINACIO NELKUL: ez a hetkoznapi termek alakja (ma
    1884 ilyen van). A vetites ilyenkor a sajat alapertelmezett opciojat adja,
    es EZ AZ AZ ALAK, aminek a viselkedese NEM valtozhat.
  */
  variantRows: [{ sku: "PUMP-1", unasVariantValues: null }],
  /**
   * Alapból ÉRTÉKESÍTHETŐ állapot, hogy a meglévő tesztek arról szóljanak,
   * amiről eddig: az azonossági láncról. A publikációs viselkedést külön
   * tesztek mérik, saját bemenettel.
   */
  /** A fixtura NEM ad teljes kategoria-listat: a mezo igy nem kerul a torzsbe. */
  medusaCategoryIds: null,
  primaryMedusaCategoryId: null,
  medusaSimilarIds: [],
  medusaPackageComponents: "",
  medusaAccessoryIds: [],
  uniquePiece: false,
  medusaCollectionId: null,
  barcode: null,
  variantBarcodes: [],
  unit: null,
  secondaryUnit: null,
  secondaryUnitFactor: null,
  minimumOrderQuantity: null,
  maximumOrderQuantity: null,
  orderQuantityStep: null,
  slug: null,
  seoRobots: null,
  seoTitle: null,
  seoDescription: null,
  seoKeywords: null,
  unasProductUrl: null,
  images: null,
  imageTexts: null,
  publication: {
    catalogAuthority: "ACROPORA",
    isActive: true,
    webshopSellable: true,
    activeVariantCount: 1,
  },
};

/** A stage csatornája; a tesztekben csak annyi számít, hogy VAN érték. */
const SALES_CHANNEL = "sc_test_channel";

function fakes(options: {
  link?: { productId: string; medusaProductId: string } | null;
  found?: MedusaProductRow[];
  truncated?: boolean;
  channelMissing?: boolean;
  /** A cel oldalon MAR ALLO metaadat, amit a vetitesnek meg kell oriznie. */
  existingMetadata?: Record<string, unknown> | null;
  /** Ha all, a metaadat-lekerdezes EZT dobja. */
  metadataError?: unknown;
}) {
  const calls: string[] = [];
  const linked: { productId: string; medusaProductId: string }[] = [];
  /**
   * A create BEMENETE, nem csak az, hogy meghívtuk. A hívás-sorrend eddig is
   * mérve volt, a küldött alak viszont nem, és pont az bukott el élesben: a
   * Medusa a változat ár-tömbjét megköveteli, mi meg nem küldtük.
   */
  const createdWith: MedusaProductInput[] = [];
  /**
   * Az update BEMENETE, ugyanabból az okból, amiért a create-é: a publikációs
   * kör állítása az, hogy MIT küldünk, nem az, hogy hívunk-e.
   */
  const updatedWith: Partial<MedusaProductInput>[] = [];

  const links = {
    findByProductId: async () => {
      calls.push("findLink");
      return options.link ? { ...options.link, lastSyncedAt: null } : null;
    },
    link: async (productId: string, medusaProductId: string) => {
      calls.push("link");
      linked.push({ productId, medusaProductId });
      return { productId, medusaProductId, lastSyncedAt: now };
    },
  } as unknown as MedusaProductLinkRepository;

  const medusa = {
    // SEO P0 PR 8 árva-kezelés: a frissítés mindig lekéri; alapból nincs mérték
    listVariantMeasures: async () => [],
    // a default variant's name is read on every update; by default the shop has no row to compare
    listVariantTitles: async () => [],
    findByExternalId: async () => {
      calls.push("search");
      return {
        rows: options.found ?? [],
        truncated: options.truncated ?? false,
      };
    },
    create: async (input: MedusaProductInput) => {
      calls.push("create");
      createdWith.push(input);
      return { id: "prod_uj", deleted_at: null };
    },
    findSalesChannel: async (id: string) => {
      calls.push("findSalesChannel");
      return options.channelMissing ? null : { id, name: "Acropora Webshop" };
    },
    /**
     * A CEL OLDALI METAADAT LEKERDEZESE -- a hivo MOSTANTOL HASZNALJA.
     *
     * A dupla `as unknown as` varraton ul, tehat a fordito NEM kenyszeriti ki
     * ezt a mezot: nelkule a hivas futasidoben hasalna el. Amit a hivo hasznal
     * es a teszt nem allit, az a dupla biztos hibaja.
     */
    fetchMetadata: async () => {
      calls.push("fetchMetadata");
      if (options.metadataError) throw options.metadataError;
      return options.existingMetadata ?? null;
    },
    update: async (_id: string, input: Partial<MedusaProductInput>) => {
      calls.push("update");
      updatedWith.push(input);
      return {
        id: options.link?.medusaProductId ?? "prod_x",
        deleted_at: null,
      };
    },
  } as unknown as MedusaAdminClient;

  return {
    calls,
    linked,
    createdWith,
    updatedWith,
    links,
    medusa,
    service: new MedusaProductProjectionService(links, medusa, SALES_CHANNEL),
  };
}

/**
 * A VETITES NEM EJTHET MEZOT CSENDBEN.
 *
 * MIERT LETEZIK: 2026-09-03-ig a vetites HAT dolgot vitt at (nev, leiras,
 * azonosito, allapot, csatorna, kategoria plusz a cikkszam), es senki nem
 * vette eszre, hogy a tobbi lemarad. A `handle` peldaul MAR OTT VOLT a kliens
 * tipusaban, es a vetites megsem kuldte -- egy be nem kotott mezo semmiben nem
 * kulonbozik egy nem letezotol, amig valaki meg nem szamolja.
 *
 * A LISTA A FIXTURABOL JON, NEM KEZZEL IRVA. Ha valaki uj mezot vesz fel a
 * `ProjectableProduct`-ba, a fixtura kulcsai kozott megjelenik, es ez az
 * allitas AZONNAL szol -- meg akkor is, ha a bekotest elfelejtette. Egy kezzel
 * karbantartott lista pontosan az uj mezot hagyna ki, amiert letezik.
 *
 * ES EZ A MASODIK VEDELEM, NEM AZ ELSO -- kalibraciobol tudjuk. Ha a mezo
 * KOTELEZO, a fordito elobb megall: a harom fixtura es a hivo mind hianyolja.
 * Ez az allitas akkor szolal meg, amikor a fejleszto MAR VEGIGVITTE a mezot
 * mindenhol, es csak a nyilvantartasba nem vette fel -- mert onnantol a
 * fordito elegedett, es semmi mas nem szolna.
 */
const MEZO_SORSA: Record<string, "atmegy" | "szandekosan-nem"> = {
  id: "atmegy", // -> external_id
  name: "atmegy", // -> title es a valtozat neve
  description: "atmegy",
  primarySku: "atmegy", // -> a valtozat sku mezoje
  slug: "atmegy", // -> handle
  seoRobots: "atmegy", // -> metadata.seo_robots
  seoTitle: "atmegy", // -> metadata.seo_title (ma ures, lasd a tipus melletti indokot)
  seoDescription: "atmegy", // -> metadata.seo_description (ma ures)
  seoKeywords: "atmegy", // -> metadata.seo_keywords (ma ures)
  unasProductUrl: "atmegy", // -> metadata.unas_product_url
  descriptionLong: "atmegy", // -> description (osszefuzve) es metadata
  images: "atmegy", // -> images (sorrendben) es thumbnail (az elso elem)
  imageTexts: "atmegy", // -> metadata.acropora_images (JSON, csak a szoveges kepek)
  medusaCategoryIds: "atmegy", // -> categories, ha van teljes lista
  primaryMedusaCategoryId: "atmegy", // -> metadata.primary_category_id, ha van
  medusaSimilarIds: "atmegy", // -> metadata.unas_similar_ids, ha nem ures
  medusaAccessoryIds: "atmegy", // -> metadata.unas_accessory_ids, ha nem ures
  medusaPackageComponents: "atmegy", // -> metadata.unas_package_components, ha nem ures
  medusaCollectionId: "atmegy", // -> collection_id (a marka gyujtemenye)
  barcode: "atmegy", // -> a valtozat ean vagy upc mezoje, hossz szerint
  // -> a valtozatok ean/upc mezoje a frissites-agon es a tobbvaltozatos
  // letrehozaskor (SEO P0 PR 4)
  variantBarcodes: "atmegy",
  unit: "atmegy", // -> metadata.unas_unit
  secondaryUnit: "atmegy", // -> metadata.unas_secondary_unit
  secondaryUnitFactor: "atmegy", // -> metadata.unas_secondary_unit_factor
  minimumOrderQuantity: "atmegy", // -> metadata.unas_minimum_order_quantity
  maximumOrderQuantity: "atmegy", // -> metadata.unas_maximum_order_quantity
  orderQuantityStep: "atmegy", // -> metadata.unas_order_quantity_step
  uniquePiece: "atmegy", // -> metadata.unique_piece, csak ha igaz
  /**
   * A publikacios ALLAPOT bemenet, nem mezo: belole a `status` es a
   * `sales_channels` szuletik, a szolgaltatas dontese szerint.
   */
  publication: "atmegy",
  /**
   * A VALTOZAT-SOROK: ebbol szuletik az `options` blokk es a `variants` lista.
   *
   * Tengely nelkul a vetites a sajat alapertelmezett opciojat adja (ez ma az
   * 1884 hetkoznapi termek alakja); tengellyel a FORRAS nevet es ertekeit.
   */
  variantRows: "atmegy",
};

describe("MedusaProductProjectionService -- nem ejt mezot csendben", () => {
  it("a bemenet minden mezojenek ki van mondva a sorsa", () => {
    const fixturaMezok = Object.keys(product).sort();
    const nyilvantartott = Object.keys(MEZO_SORSA).sort();
    assert.deepEqual(
      fixturaMezok,
      nyilvantartott,
      "uj mezo a ProjectableProduct-ban: vedd fel a MEZO_SORSA tablaba, es " +
        "mondd ki, atmegy-e vagy szandekosan nem",
    );
  });

  /**
   * ES A NYILVANTARTAS NEM ELEG: az "atmegy" jelolesnek LATSZANIA is kell a
   * keres torzseben. Enelkul a tabla csak egy szandek-nyilatkozat lenne, es
   * pontosan ugy nezne ki egy bekotott es egy elfelejtett mezo.
   */
  /**
   * A TELJES BEMENET, EGY HELYEN. Ket allitas dolgozik belole (a mezo-sorsa es a
   * kulcsnev-orzo), es KET kulon fixtura ket kulon igazsagot merne: az egyik
   * bovitese utan a masik csendben elavulna.
   */
  async function teljesBemenetTorzse(): Promise<MedusaProductInput> {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      {
        ...product,
        slug: "Teszt-cim",
        seoRobots: "noindex, nofollow",
        seoTitle: "Teszt cim",
        seoDescription: "Teszt leiras",
        seoKeywords: "teszt, kulcsszo",
        unasProductUrl: "https://bolt.test/regi-lap",
        medusaCategoryIds: ["cat_1"],
        primaryMedusaCategoryId: "cat_1",
        medusaSimilarIds: ["prod_medusa_9", "prod_medusa_8"],
        medusaPackageComponents: "prod_medusa_5:2,prod_medusa_4:1",
        medusaAccessoryIds: ["prod_medusa_7", "prod_medusa_6"],
        medusaCollectionId: "pcol_1",
        barcode: { field: "ean" as const, value: "4006381333931" },
        unit: "ml",
        secondaryUnit: "karton",
        secondaryUnitFactor: "12",
        minimumOrderQuantity: "2",
        maximumOrderQuantity: "50",
        orderQuantityStep: "5",
        uniquePiece: true,
        images: ["https://kep/1.jpg", "https://kep/2.jpg"],
        imageTexts: [
          { url: "https://kep/1.jpg", alt: "Teszt alt", title: null },
          { url: "https://kep/2.jpg", alt: null, title: null },
        ],
        descriptionLong: "Hosszú leírás",
      },
      now,
    );
    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    return torzs;
  }

  /**
   * A `variantBarcodes` a FRISSÍTÉS-ágon megy ki (SEO P0 PR 4): a változat
   * saját kérésében, nem a termék törzsében. Ezért külön futás méri.
   */
  async function frissitesVonalkodIrasai(): Promise<unknown[]> {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_medusa_1" },
      found: [],
    });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantBarcodes: async () => [
        { id: "variant_1", sku: "PUMP-1", ean: null, upc: null },
      ],
      updateVariantBarcode: async (...args: unknown[]) => {
        irasok.push(args);
      },
    });
    await f.service.project(
      {
        ...product,
        variantBarcodes: [
          { sku: "PUMP-1", field: "upc" as const, value: "036000291452" },
        ],
      },
      now,
    );
    return irasok;
  }

  it("amire azt mondjuk, hogy atmegy, az tenyleg ott van a keresben", async () => {
    const torzs = await teljesBemenetTorzse();
    const vonalkodIrasok = await frissitesVonalkodIrasai();
    const megjelenik: Record<string, boolean> = {
      id: torzs.external_id === "prod-os-1",
      name: torzs.title === "Reef Pump",
      description: (torzs.description ?? "").includes("Leírás"),
      descriptionLong: (torzs.description ?? "").includes("Hosszú leírás"),
      primarySku: torzs.variants[0]?.sku === "PUMP-1",
      slug: torzs.handle === "teszt-cim",
      medusaCategoryIds: torzs.categories?.[0]?.id === "cat_1",
      primaryMedusaCategoryId: torzs.metadata?.primary_category_id === "cat_1",
      /**
       * A SORREND IS SZAMIT, NEM CSAK A JELENLET: a kirakat ezt a sztringet
       * bontja fel, es a kert sorrendet allitja helyre belole. Egy halmaz-alaku
       * allitas (`includes`) egy megforditott listat is atengedne.
       */
      medusaSimilarIds:
        torzs.metadata?.unas_similar_ids === "prod_medusa_9,prod_medusa_8",
      /**
       * A KIEGESZITOK KULON KULCSON, es a sorrend itt is szamit -- ugyanabbol
       * az okbol: a kirakat ebbol a sztringbol allitja helyre a kert sorrendet.
       */
      medusaAccessoryIds:
        torzs.metadata?.unas_accessory_ids === "prod_medusa_7,prod_medusa_6",
      /** The package contents travel as `id:qty` pairs, and their ORDER is the UNAS row order the storefront shows. */
      medusaPackageComponents:
        torzs.metadata?.unas_package_components ===
        "prod_medusa_5:2,prod_medusa_4:1",
      medusaCollectionId: torzs.collection_id === "pcol_1",
      barcode: torzs.variants[0]?.ean === "4006381333931",
      variantBarcodes:
        JSON.stringify(vonalkodIrasok) ===
        JSON.stringify([
          ["prod_medusa_1", "variant_1", { upc: "036000291452" }],
        ]),
      unit: torzs.metadata?.unas_unit === "ml",
      secondaryUnit: torzs.metadata?.unas_secondary_unit === "karton",
      secondaryUnitFactor: torzs.metadata?.unas_secondary_unit_factor === "12",
      minimumOrderQuantity: torzs.metadata?.unas_minimum_order_quantity === "2",
      maximumOrderQuantity:
        torzs.metadata?.unas_maximum_order_quantity === "50",
      orderQuantityStep: torzs.metadata?.unas_order_quantity_step === "5",
      uniquePiece: torzs.metadata?.unique_piece === "true",
      seoRobots: torzs.metadata?.seo_robots === "noindex, nofollow",
      seoTitle: torzs.metadata?.seo_title === "Teszt cim",
      seoDescription: torzs.metadata?.seo_description === "Teszt leiras",
      seoKeywords: torzs.metadata?.seo_keywords === "teszt, kulcsszo",
      unasProductUrl:
        torzs.metadata?.unas_product_url === "https://bolt.test/regi-lap",
      images:
        torzs.images?.[0]?.url === "https://kep/1.jpg" &&
        torzs.thumbnail === "https://kep/1.jpg",
      imageTexts:
        torzs.metadata?.acropora_images ===
        JSON.stringify([
          { url: "https://kep/1.jpg", alt: "Teszt alt", title: null },
        ]),
      publication: torzs.status !== undefined,
      /**
       * ES A JELOLESNEK LATSZANIA IS KELL: a fixtura EGY, kombinacio nelkuli
       * sort ad, tehat pontosan egy bolti valtozat all elo, az alapertelmezett
       * opcioval. A `primarySku` sora ugyanezt a valtozatot meri, de a MASIK
       * mezojet -- itt a DARABSZAM az allitas.
       */
      variantRows: torzs.variants.length === 1,
    };
    const hianyzo = Object.entries(MEZO_SORSA)
      .filter(([mezo, sors]) => sors === "atmegy" && !megjelenik[mezo])
      .map(([mezo]) => mezo);
    assert.deepEqual(
      hianyzo,
      [],
      "a tablaban 'atmegy', a keresbol mégis hianyzik",
    );
  });

  /**
   * ES MINDEN KIKULDOTT METAADAT-KULCSNAK A MIENKNEK KELL LENNIE.
   *
   * === MIT VED, ES MIERT NEMA NELKULE ===
   *
   * Az osszefesules a MI kulcsainkat tartja karban: ami nem illik a `seo_` vagy
   * `unas_` elotagra es nem szerepel az `OWNED_METADATA_KEYS` listaban, azt
   * IDEGENNEK veszi -- idegen kulcsot pedig soha nem vesz le. Egy uj, rosszul
   * elnevezett kulcs tehat KIMENNE (mert mi kuldjuk), es utana ORAKKE ottmaradna
   * a cel oldalon, meg akkor is, ha kesobb abbahagyjuk a kuldeset. Semmi nem
   * hasal el tole: a hiba nema.
   *
   * === MIERT KULON TESZT, ES NEM A FENTI ALLITAS MELLETT ===
   *
   * Merve (kalibracio, 2026-09-07): amig ugyanabban a tesztben allt, egy
   * kulcsnev-rontas ugyanazt a NEVET adta pirosnak, mint a mezo-sorsa allitas,
   * tehat a kimenetbol nem latszott, MELYIK vedelem sult el. Egy piros, ami nem
   * mondja meg, mit vedett, csak annyit bizonyit, hogy valami elromlott.
   *
   * === A LANC, AMIERT EL FOG SULNI ===
   *
   * Egy uj mezo eloszor a MEZO_SORSA tablan akad fenn (az kikenyszeriti a
   * fixtura bovitesét), es a bovitett fixtura utan ez az allitas nezi meg a
   * NEVET.
   */
  /**
   * A SZERZODES A BOLT FELE, KIMONDVA ES MERVE.
   *
   * === MIERT KELL, HOLOTT A KULCS MAR KONSTANSBAN ALL ===
   *
   * A konstans EZT az oldalt tartja egyben. A masik oldal (a kirakat
   * `uniquePieceOf` fuggvenye) egy MASIK REPOBAN ugyanezt a szoveget olvassa, es
   * kozos konstanst nem tudunk megosztani. A szerzodes tehat ket helyen all --
   * ezt nem lehet eltuntetni, csak KIMONDANI es orzot tenni ra.
   *
   * Amit ez az allitas ved: egy atnevezes ITT ne mehessen at csendben. Ha valaki
   * a kulcsot `unas_unique_piece`-re irja (a tobbi kulcs mintajara, ami mind
   * `unas_` elotagu), ez a sor pirosodik ki -- kulonben a jelzo kimenne, a bolt
   * nem talalna meg, es a lapon a HALKABB teves allitas jelenne meg
   * ("elfogyott" az "eladva" helyett), amire senki nem keres ra.
   *
   * (nautilus merese, 2026-09-07: a stage-en minden mas metaadat-kulcs `unas_`
   * elotagot visel, tehat a mintakovetes itt VALODI kockazat, nem elmeleti.)
   */
  it("a jelzo kulcsa pontosan az, amit a bolt olvas", async () => {
    const torzs = await teljesBemenetTorzse();

    assert.equal(UNIQUE_PIECE_KEY, "unique_piece");
    assert.equal(torzs.metadata?.[UNIQUE_PIECE_KEY], "true");
    // ES A PREFIXES ALAK NEM SZEREPEL: ha valaki MELLE veszi fel, az is hiba.
    assert.equal("unas_unique_piece" in (torzs.metadata ?? {}), false);
  });

  it("minden kikuldott metaadat-kulcs a mienk", async () => {
    const torzs = await teljesBemenetTorzse();

    for (const kulcs of Object.keys(torzs.metadata ?? {})) {
      assert.ok(
        isOwnedMetadataKey(kulcs),
        `a(z) "${kulcs}" metaadat-kulcs nem a mienk: seo_ vagy unas_ elotag ` +
          `kell hozza, vagy fel kell venni az OWNED_METADATA_KEYS listaba. ` +
          `Enelkul az osszefesules idegennek veszi, es soha nem tudjuk levenni.`,
      );
    }
    // ISMERT POZITIV KONTROLL: ha a torzs metaadata URES lenne, a fenti ciklus
    // nulla korben futna, es az allitas ures halmazon lenne "zold".
    assert.ok(
      Object.keys(torzs.metadata ?? {}).length >= 10,
      "a fixtura nem allitott elo eleg metaadat-kulcsot: az orzo ures halmazon futna",
    );
  });
});

describe("MedusaProductProjectionService -- az indexelesi tiltas", () => {
  /**
   * KULON ALLITAS, NEM A "TOBBI MEZO" CSOMAGBAN -- acrobot kikotese, es a szam
   * indokolja: az 1893 termekbol MINDOSSZE KETTONEK van kezzel irt Meta
   * blokkja, es mindkettonel CSAK a `Robots` all benne. A tobbi 1891
   * automatikusan generalt, amit a bolt is tudna.
   *
   * Vagyis az at nem vitel itt nem veszteseg, hanem a TILTAS ELTUNESE.
   */
  it("a noindex tiltast atviszi a metadata mezobe", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      { ...product, seoRobots: "noindex, nofollow" },
      now,
    );
    assert.equal(f.createdWith[0]?.metadata?.seo_robots, "noindex, nofollow");
  });

  /**
   * A SZUKITES: tiltas nelkul a `metadata` mezo KI SEM KERUL a keresbe.
   *
   * Egy ures `metadata` felulirna, amit a bolt oldalan barki mas oda tett -- ez
   * ugyanaz a megkulonboztetes, mint a `handle`-nel: a hiany es az uresség ket
   * kulonbozo dolog.
   */
  it("ha SEMMI nem megy a metaadatba, a mezot ki sem kuldi", async () => {
    /**
     * A FELTETEL 2026-09-04-en BOVULT, es az allitas VELE EGYUTT -- nem lazult.
     *
     * Korabban eleg volt a `seoRobots: null`, mert csak az kerult a metaadatba.
     * Azota a KET LEIRAS is odamegy (kulon kulcson), tehat az uresség
     * feltetele HAROM mezo egyuttes hianya. A vedelem valtozatlan: egy URES
     * `metadata` felulirna, amit a bolt oldalan barki mas oda tett.
     */
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      { ...product, seoRobots: null, description: null, descriptionLong: null },
      now,
    );
    assert.equal("metadata" in (f.createdWith[0] ?? {}), false);
  });

  /**
   * ES AZ UJ VISELKEDES ALLITASA, KULON: tiltas NELKUL is kimegy a metaadat, ha
   * van leiras. Enelkul a fenti allitas ugy is teljesulne, hogy a leirasok
   * SOSEM jutnak el a metaadatba -- vagyis a kirakat nem tudna ket slotot
   * tolteni, es a szukites elrejtené a hianyt.
   */
  it("tiltas nelkul is kimegy a metaadat, ha van leiras", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      {
        ...product,
        seoRobots: null,
        description: "<p>Rovid</p>",
        descriptionLong: "<p>Hosszu</p>",
      },
      now,
    );
    const torzs = f.createdWith[0];
    assert.equal(torzs?.metadata?.unas_short_description, "<p>Rovid</p>");
    assert.equal(torzs?.metadata?.unas_long_description, "<p>Hosszu</p>");
    assert.ok(!("seo_robots" in (torzs?.metadata ?? {})));
  });

  /**
   * A NEGY UJ MEZO KULON-KULON, ES NEM EGY TESZTBEN.
   *
   * Kulon, mert kulon ronthatok: mindegyik sajat felteteles agat kap a
   * metaadat-osszeallitasban. Egy tesztbe irva a kalibracio ugyanazt a nevet
   * adna vissza mindegyikre, tehat nem mondana meg, melyik ag romlott el.
   */
  /**
   * A MERTEKEGYSEG A "db" ESETEN IS KIMEGY, es ez DONTES, nem mulasztas.
   *
   * 1893 termekbol 1844-en a "db" all -- a szukites tehat kezenfekvo lenne. De
   * az egy BEEGETETT erteket tenne a kodba a MI katalogusunkrol, es az a
   * valosag elmozdulasakor csendben hazuggá valna: holnap lehet 1800, es a kod
   * ettol nem lesz pirosabb, csak hamisabb.
   *
   * Ezert all itt allitas KIFEJEZETTEN a "db" ertekre: enelkul egy kesobbi
   * "optimalizalas" eltavolithatna, es semmi nem szolna.
   */
  it("a db mertekegyseg is kimegy, nem csak a ritka egysegek", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project({ ...product, unit: "db" }, now);

    assert.equal(f.createdWith[0]?.metadata?.unas_unit, "db");
  });

  it("a masodlagos egyseg es a szorzo kulon kulcsot kap", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      { ...product, secondaryUnit: "karton", secondaryUnitFactor: "12" },
      now,
    );

    const metadata = f.createdWith[0]?.metadata ?? {};
    assert.equal(metadata.unas_secondary_unit, "karton");
    assert.equal(metadata.unas_secondary_unit_factor, "12");
  });

  /**
   * ES A HIANYZO MASODLAGOS EGYSEG KULCSA KI SEM MEGY. A mert adatban 1893-bol
   * 1874 termeknek NINCS masodlagos egysege, tehat ez az ag fut le szinte
   * mindenhol -- egy kikuldott ures ertek felulirna, amit a bolt oldalan barki
   * mas oda tett.
   */
  it("masodlagos egyseg nelkul a ket kulcs ki sem kerul", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      {
        ...product,
        unit: "db",
        secondaryUnit: null,
        secondaryUnitFactor: null,
      },
      now,
    );

    const metadata = f.createdWith[0]?.metadata ?? {};
    assert.equal(metadata.unas_unit, "db");
    assert.ok(!("unas_secondary_unit" in metadata));
    assert.ok(!("unas_secondary_unit_factor" in metadata));
  });

  /**
   * A RENDELESI KORLATOK. HAROM KULON ALLITAS, mert harom kulon sor viszi oket,
   * es egy ciklus EGY allitas lenne: elbukna, ha barmelyik hianyzik, de nem
   * mondana meg, MELYIK.
   *
   * A CEL-HELY MERT: a Medusa 2.19.0 termek- es variant-modelljen nincs
   * rendelesi korlat mezo, tehat metaadat, `unas_` elotaggal.
   */
  it("a minimalis rendelheto mennyiseg a metaadatba megy", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project({ ...product, minimumOrderQuantity: "2" }, now);

    assert.equal(f.createdWith[0]?.metadata?.unas_minimum_order_quantity, "2");
  });

  it("a maximalis rendelheto mennyiseg a metaadatba megy", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project({ ...product, maximumOrderQuantity: "50" }, now);

    assert.equal(f.createdWith[0]?.metadata?.unas_maximum_order_quantity, "50");
  });

  /**
   * A LEPESKOZ A HAROM KOZUL A LEGGYAKORIBB: merve a 09-03-as exporton, HUSZ
   * termeken all (a maximum heten), es a husz kozul tizenhat publikalt. Foleg
   * kimert, meroedenybol adagolt tetel -- ott csak a meroegyseg tobbszorose
   * rendelheto.
   */
  it("a rendelesi lepeskoz a metaadatba megy", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project({ ...product, orderQuantityStep: "5" }, now);

    assert.equal(f.createdWith[0]?.metadata?.unas_order_quantity_step, "5");
  });

  /**
   * ES KORLAT NELKUL A HAROM KULCS KI SEM KERUL. Ez nem szepitesi kerdes: a
   * metaadat CSERE-szemantikaju, tehat egy kikuldott ures ertek felulirna azt,
   * amit a bolt oldalan barki mas oda tett. A mert adatban a termekek
   * TULNYOMO tobbsegen nincs korlat, vagyis ez az ag fut le szinte mindenhol.
   */
  it("rendelesi korlat nelkul a harom kulcs ki sem kerul", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      {
        ...product,
        unit: "db",
        minimumOrderQuantity: null,
        maximumOrderQuantity: null,
        orderQuantityStep: null,
      },
      now,
    );

    const metadata = f.createdWith[0]?.metadata ?? {};
    assert.equal(metadata.unas_unit, "db");
    assert.ok(!("unas_minimum_order_quantity" in metadata));
    assert.ok(!("unas_maximum_order_quantity" in metadata));
    assert.ok(!("unas_order_quantity_step" in metadata));
  });

  it("a vonalkod a valtozat ean mezojebe kerul", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      { ...product, barcode: { field: "ean", value: "4006381333931" } },
      now,
    );

    assert.equal(f.createdWith[0]?.variants[0]?.ean, "4006381333931");
  });

  it("a 12 jegyu kod az upc mezobe kerul, nem az ean-be", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      { ...product, barcode: { field: "upc", value: "036000291452" } },
      now,
    );

    const valtozat = f.createdWith[0]?.variants[0];
    assert.equal(valtozat?.upc, "036000291452");
    assert.ok(!("ean" in (valtozat ?? {})));
  });

  /**
   * VONALKOD NELKUL A KULCS KI SEM MEGY. Egy ures `ean` kikuldese felulirna
   * azt, amit a bolt oldalan barki mas oda tett -- ugyanaz a szabaly, mint a
   * metaadatnal, es ugyanugy a kulcs JELENLETET merjuk, nem az erteket.
   */
  it("vonalkod nelkul sem ean, sem upc kulcs nem kerul a valtozatra", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project({ ...product, barcode: null }, now);

    const valtozat = f.createdWith[0]?.variants[0] ?? {};
    assert.ok(!("ean" in valtozat));
    assert.ok(!("upc" in valtozat));
  });

  it("a UNAS bolti cime a metaadatba megy, nem a handle-be", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      { ...product, unasProductUrl: "https://bolt.test/regi-lap" },
      now,
    );

    const torzs = f.createdWith[0];
    assert.equal(
      torzs?.metadata?.unas_product_url,
      "https://bolt.test/regi-lap",
    );
    // A handle ettol fuggetlen: a slugbol jon, es itt nincs slug.
    assert.ok(!("handle" in (torzs ?? {})));
  });

  /**
   * A JOVAHAGYOTT OS-SZOVEG (termekismeret, #1431) A UNAS LEIRAS HELYETT.
   *
   * MI PIROSITJA: ha a leiras tovabbra is a UNAS mezokbol allna ossze, ha a
   * ket `unas_*_description` kulcs kimenne a mi szovegunk mellett (a kirakat
   * kulon slotba tenne, tehat a vevo ketszer latna), vagy ha a jovahagyott
   * SEO-cim nem irna felul.
   */
  it("a jovahagyott OS-szoveg a leirasba megy, a UNAS kulcsok nelkul, es a SEO-t felulirja", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      {
        ...product,
        description: "<p>Rovid</p>",
        descriptionLong: "<p>Hosszu</p>",
        seoTitle: "UNAS cim",
        seoDescription: "UNAS meta",
        knowledgeCopy: {
          description: "<p>Bevezető</p>\n<p>Törzs</p>",
          seoTitle: "OS cim",
          seoDescription: null,
        },
      },
      now,
    );
    const torzs = f.createdWith[0];
    assert.equal(torzs?.description, "<p>Bevezető</p>\n<p>Törzs</p>");
    assert.ok(!("unas_short_description" in (torzs?.metadata ?? {})));
    assert.ok(!("unas_long_description" in (torzs?.metadata ?? {})));
    assert.equal(torzs?.metadata?.seo_title, "OS cim");
    // Ami nincs jovahagyva, az a mai erteket hagyja.
    assert.equal(torzs?.metadata?.seo_description, "UNAS meta");
  });

  it("jovahagyott leiras nelkul (null) a leiras pontosan a mai marad", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      {
        ...product,
        description: "<p>Rovid</p>",
        descriptionLong: null,
        knowledgeCopy: {
          description: null,
          seoTitle: "OS cim",
          seoDescription: null,
        },
      },
      now,
    );
    const torzs = f.createdWith[0];
    assert.equal(torzs?.description, "<p>Rovid</p>");
    assert.equal(torzs?.metadata?.unas_short_description, "<p>Rovid</p>");
  });

  /*
    D5 A MÁR KINT LÉVŐ SZÖVEGRE (barracuda review, PR 1). Ha egy jóváhagyott
    szöveg már nem publikálható (egy nem VERIFIED tény mellett írták), az
    újravetítés a forrásszövegre állítja vissza a leírást, és a régi SEO-cím
    kikerül. MI PIROSÍT: a régi szöveg bent marad, mert az update kihagyja a
    leírást; a bent ragadt seo_title marad; vagy egy idegen kulcs elveszik.
  */
  it("a nem publikálható szöveg helyére a forrásszöveg kerül vissza, a régi SEO-cím kikerül", async () => {
    const knowledgeCopy = projectedCopy(
      [
        {
          block: "lead",
          body: "Régi bevezető",
          status: "APPROVED",
          revision: 1,
          basedOn: { dosing: 1 },
          usedFields: [],
        },
        {
          block: "body",
          body: "Régi törzs",
          status: "APPROVED",
          revision: 1,
          basedOn: { dosing: 1 },
          usedFields: [],
        },
        {
          block: "seoTitle",
          body: "Régi OS cím",
          status: "APPROVED",
          revision: 1,
          basedOn: { dosing: 1 },
          usedFields: [],
        },
      ],
      [
        {
          field: "dosing",
          variantId: null,
          revision: 1,
          status: "CONFLICTING_SOURCES",
          public: true,
        },
      ],
      "ACROPORA",
    );
    assert.equal(knowledgeCopy, null);

    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
      existingMetadata: { seo_title: "Régi OS cím", idegen_kulcs: "marad" },
    });
    await f.service.project(
      {
        ...product,
        description: "<p>Forrás</p>",
        descriptionLong: null,
        seoTitle: null,
        seoDescription: null,
        knowledgeCopy,
      },
      now,
    );
    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.equal(torzs.description, "<p>Forrás</p>");
    assert.equal(torzs.metadata?.unas_short_description, "<p>Forrás</p>");
    // the shop merges metadata: a dropped key goes out as "" (2026-10-08)
    assert.equal(torzs.metadata?.seo_title, "");
    assert.equal("idegen_kulcs" in (torzs.metadata ?? {}), false);
  });

  it("üres forrásnál a leírás kifejezetten kiürül, nem marad bent a régi szöveg", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
    });
    await f.service.project(
      {
        ...product,
        description: null,
        descriptionLong: null,
        knowledgeCopy: null,
      },
      now,
    );
    const torzs = f.updatedWith[0];
    assert.ok(
      torzs && "description" in torzs,
      "a leírás mezője nem maradhat el",
    );
    assert.equal(torzs.description, null);
  });

  it("a harom tovabbi SEO mezo kulon kulcsot kap a metaadatban", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      {
        ...product,
        seoTitle: "Cim",
        seoDescription: "Leiras",
        seoKeywords: "egy, ketto",
      },
      now,
    );

    const torzs = f.createdWith[0];
    assert.equal(torzs?.metadata?.seo_title, "Cim");
    assert.equal(torzs?.metadata?.seo_description, "Leiras");
    assert.equal(torzs?.metadata?.seo_keywords, "egy, ketto");
  });

  /**
   * ES AZ URES MEZO KULCSA KI SEM MEGY.
   *
   * Nem `null`-t kuldunk, hanem semmit: a `metadata` a cel oldalon
   * CSERE-szemantikaju, tehat egy kikuldott ures ertek felulirna azt, amit a
   * bolt oldalan barki mas oda tett. Ez az allitas azert kell, mert a harom uj
   * SEO mezo MA gyakorlatilag mindig ures (a UNAS-ban 1893-bol kettonek van
   * kezzel irt Meta blokkja), tehat ez az ag fut le szinte minden termeknel.
   */
  it("ures SEO mezonel a kulcs ki sem kerul a metaadatba", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      { ...product, seoRobots: "noindex", seoTitle: null, seoKeywords: null },
      now,
    );

    const metadata = f.createdWith[0]?.metadata ?? {};
    assert.equal(metadata.seo_robots, "noindex");
    assert.ok(!("seo_title" in metadata));
    assert.ok(!("seo_keywords" in metadata));
  });

  it("a frissitesnel is atviszi", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
    });
    await f.service.project(
      { ...product, seoRobots: "noindex, nofollow" },
      now,
    );
    assert.equal(f.updatedWith[0]?.metadata?.seo_robots, "noindex, nofollow");
  });

  /**
   * AZ UPDATE-AG A LEIRASRA, es ez NEM ugyanaz, mint a fenti.
   *
   * A fenti allitas a `seo_robots` kulcsot meri, tehat csak azt mondja ki,
   * hogy a metaadat MINT MEZO kimegy a frissitesen. A leirasra eddig minden
   * allitasom a create-agon allt (`createdWith`), es a ketto NEM egy ut: a
   * `metadataPatch` mas feltetelbol keletkezik, es a `description` kulon mezo.
   *
   * Es epp ez az az ut, amin egy MAR ATVITT termek ujrafuttatasa megy: az elso
   * adag termekei a regi kod szerint mentek at, tehat a boltban ma a csonka
   * leiras all, es a javitasukhoz ugyanaz a `medusa:project` parancs fut le
   * ujra -- csak most a link mar megvan, tehat az UPDATE-ag visz mindent.
   * Enelkul az allitas nelkul a "ujrafuttathato" mondat kodolvasas, nem meres.
   */
  const updateWithBothDescriptions = async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
    });
    await f.service.project(
      {
        ...product,
        seoRobots: null,
        description: "<p>Rovid</p>",
        descriptionLong: "<p>Hosszu</p>",
      },
      now,
    );
    assert.equal(f.createdWith.length, 0, "meglevo linknel nem hozunk letre");
    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    return torzs;
  };

  /**
   * A MARKA GYUJTEMENYKENT MEGY AT, ES A HAROM ALLITAS KULON TESZT.
   *
   * Kulon, mert kulon ronthatok: a create-ag, az update-ag es a mezo
   * ELHAGYASA harom kulonbozo sor a szolgaltatasban. Egy tesztbe irva a
   * kalibracio kimenete mindharomra ugyanazt a nevet adna vissza, tehat nem
   * mondana meg, melyik ut romlott el.
   */
  it("a create-agon kimegy a marka gyujtemenye", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project({ ...product, medusaCollectionId: "pcol_9" }, now);

    assert.equal(f.createdWith[0]?.collection_id, "pcol_9");
  });

  it("az update-agon is kimegy a marka gyujtemenye", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
    });

    await f.service.project({ ...product, medusaCollectionId: "pcol_9" }, now);

    assert.equal(f.updatedWith[0]?.collection_id, "pcol_9");
  });

  /**
   * ES A HARMADIK, AMI NEM ADODIK MAGATOL: marka nelkul a mezo EL SEM MEGY.
   *
   * Nem `null`-t kuldunk, hanem semmit. A ketto nem ugyanaz: a `null` LEVENNE
   * azt a gyujtemenyt, amit a bolt oldalan barki mas oda tett, es a hivas
   * sikerrel terne vissza. Egy `assert.equal(..., null)` alaku allitas ezt a
   * kulonbseget NEM latna, ezert a kulcs JELENLETET merjuk.
   */
  it("marka nelkul a gyujtemeny-mezo el sem megy a keresben", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
    });

    await f.service.project({ ...product, medusaCollectionId: null }, now);

    assert.ok(!("collection_id" in (f.updatedWith[0] ?? {})));
  });

  it("az update-agon a FO mezoben ott van mindket leiras", async () => {
    const torzs = await updateWithBothDescriptions();

    // Az osszefuzott fo mezo az, ami keresheto a boltban.
    assert.ok((torzs.description ?? "").includes("Rovid"));
    assert.ok((torzs.description ?? "").includes("Hosszu"));
  });

  /**
   * KULON teszt, nem ugyanannak a masik fele: a `description` es a
   * `metadataPatch` KET kulon mezo, kulon feltetellel keletkeznek, es kulon
   * rontas donti pirosra oket. Egy tesztbe irva a kalibracio kimenete
   * ugyanazt a nevet adna mindket rontasra, tehat nem mondana meg, melyik ut
   * romlott el.
   */
  it("az update-agon a METAADAT is viszi kulon mindket leirast", async () => {
    const torzs = await updateWithBothDescriptions();

    assert.equal(torzs.metadata?.unas_short_description, "<p>Rovid</p>");
    assert.equal(torzs.metadata?.unas_long_description, "<p>Hosszu</p>");
  });
});

describe("MedusaProductProjectionService -- a bolti cim", () => {
  /**
   * EZ AZ ALLITAS A MEZO LETEZESENEK OKA.
   *
   * A vetites 2026-09-03-ig nem kuldott `handle`-t, tehat a Medusa a NEVBOL
   * szarmaztatta. Merve az 1893 termeken: a mai SefUrl-lel mindossze NEGY
   * egyezne beture, a tobbi 1809 UJ cimet kapna -- es a regi hivatkozasok
   * sehova nem vezetnenek.
   *
   * A CIM 2026-09-04 OTA KISBETUS, es ez nem szepites: a cel oldal KOVETELI.
   * Az elutasitott alak nem "csunyabb" cimet adna, hanem elbuktatna a termeket
   * -- merve, az 1813-bol 1799-et.
   */
  it("a bolti cimet kisbetusitve viszi at a letrehozasnal", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      { ...product, slug: "Aqua-Illumination-Prime-HD-LED-panel" },
      now,
    );
    assert.equal(
      f.createdWith[0]?.handle,
      "aqua-illumination-prime-hd-led-panel",
    );
  });

  /**
   * A PAR A KIMENETBEN IS OTT VAN, NEM CSAK A LEKEPEZESBEN.
   *
   * A tiszta fuggveny allitasa nem eleg: ez azt meri, hogy a vetites TOVABB IS
   * ADJA a part -- enelkul a lista sehol nem allna elo, es a hiba nema lenne
   * (a cim helyes, csak a regi elveszne).
   *
   * MI PIROSIT: ha a `cim` mezo kimarad a visszateresbol.
   */
  it("a regi-uj cim part a KIMENETBEN is atadja", async () => {
    const f = fakes({ link: null, found: [] });
    const outcome = await f.service.project(
      { ...product, slug: "Aqua-Illumination-Prime-HD-LED-panel" },
      now,
    );
    assert.equal(outcome.action, "created");
    assert.deepEqual(outcome.action === "created" ? outcome.cim : undefined, {
      regi: "Aqua-Illumination-Prime-HD-LED-panel",
      uj: "aqua-illumination-prime-hd-led-panel",
    });
  });

  it("a bolti cimet a frissitesnel is kisbetusitve viszi at", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_x" },
    });
    await f.service.project(
      { ...product, slug: "Aqua-Illumination-Prime-HD-LED-panel" },
      now,
    );
    assert.equal(
      f.updatedWith[0]?.handle,
      "aqua-illumination-prime-hd-led-panel",
    );
  });

  /**
   * A SZUKITES ALLITASA: cim nelkul a mezo KI SEM KERUL a keresbe.
   *
   * Ez nem ugyanaz, mint egy ures ertek: az ures `handle` felulirna azt, amit
   * a Medusa korabban a nevbol szarmaztatott. A `handle in input` alak
   * szandekos -- egy `equal(undefined)` akkor is atmenne, ha a mezot URESEN
   * kikuldenenk.
   */
  it("cim nelkul a handle mezot ki sem kuldi", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project({ ...product, slug: null }, now);
    assert.equal("handle" in (f.createdWith[0] ?? {}), false);
  });

  /**
   * A VALODI ADAT ALAKJA: 107 SefUrl PERJELET tartalmaz a mertekegyseg miatt,
   * es a `handle` egyetlen URL-szegmens. Perjellel a cim kettevalna.
   */
  it("a mertekegyseg perjelet atalakitva viszi at", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      { ...product, slug: "Jebao-Sine-Wave-Pump-SLW-5-aramoltato-3000-l/h" },
      now,
    );
    assert.equal(
      f.createdWith[0]?.handle,
      "jebao-sine-wave-pump-slw-5-aramoltato-3000-l-h",
    );
  });
});

describe("MedusaProductProjectionService", () => {
  it("creates the product when nothing points at it yet", async () => {
    const { service, calls, linked } = fakes({ link: null, found: [] });

    const outcome = await service.project(product, now);

    assert.deepEqual(outcome, {
      action: "created",
      cim: null,
      medusaProductId: "prod_uj",
      publication: {
        status: "published",
        salesChannel: "attach",
        reason: "értékesíthető a webshopban",
        salesChannelName: "Acropora Webshop",
      },
    });
    assert.deepEqual(calls, [
      "findSalesChannel",
      "findLink",
      "search",
      "create",
      "link",
    ]);
    assert.deepEqual(linked, [
      { productId: "prod-os-1", medusaProductId: "prod_uj" },
    ]);
  });

  /**
   * A KÜLDÖTT ALAK, karakterre.
   *
   * Ez az állítás egy éles bukásból született: a Medusa 400-zal utasította el
   * a létrehozást, mert a változat `prices` mezője kötelező, és mi nem
   * küldtük. A hiba hangos volt, de a mező HIÁNYÁT semmi nem tartotta: a
   * hívás-sorrend zöld maradt, a kliens tesztje pedig a keresést méri.
   *
   * Az `prices: []` itt nem formaság, hanem a kör állítása: a mező azért van
   * ott, mert a cél oldal megköveteli, és azért ÜRES, mert nem viszünk át
   * árat. Ha valaki egyszer beleír egy összeget, ennek a sornak kell pirosra
   * váltania, nem egy éles futásnak.
   */
  it("sends the shape the create endpoint requires, with no price in it", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });

    await service.project(product, now);

    assert.equal(createdWith.length, 1);
    assert.deepEqual(createdWith[0], {
      title: "Reef Pump",
      description: "Leírás",
      /**
       * A METAADAT 2026-09-04 OTA ITT ALL, es ez a halo epp ezert letezik: a
       * ket UNAS-leiras KULON kulcson is atmegy, hogy a kirakat ket slotba
       * tudja tenni oket, ahogy a mai bolt teszi. A fixtura csak rovid
       * leirast ad, ezert csak az egyik kulcs all itt.
       */
      metadata: { unas_short_description: "Leírás" },
      external_id: "prod-os-1",
      /**
       * A publikációs mezők a LÉTREHOZÁSNÁL is mennek, és ez nem díszítés: a
       * telepített 2.19.0 validátora szerint a `status` alapértelmezése
       * `draft`, tehát a mező elhagyása nem semleges, hanem draftot jelent.
       */
      status: "published",
      sales_channels: [{ id: SALES_CHANNEL }],
      options: [{ title: "Kivitel", values: ["Alap"] }],
      variants: [
        {
          title: "Reef Pump",
          sku: "PUMP-1",
          options: { Kivitel: "Alap" },
          prices: [],
        },
      ],
    });
  });

  /**
   * A második futás NEM hoz létre semmit. Ez a kör első bizonyítása, és a
   * hívás-sorrend a bizonyíték: `create` nem szerepel benne.
   */
  it("updates instead of creating when the mapping is already there", async () => {
    const { service, calls } = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
    });

    const outcome = await service.project(product, now);

    assert.deepEqual(outcome, {
      action: "updated",
      cim: null,
      medusaProductId: "prod_megvan",
      publication: {
        status: "published",
        salesChannel: "attach",
        reason: "értékesíthető a webshopban",
        salesChannelName: "Acropora Webshop",
      },
      /**
       * A METAADAT SORSA IS AZ EREDMENY RESZE, es a TELJES objektumra allitunk.
       * Egy szukebb allitas (csak az `action`) nem venne eszre, ha egy kesobbi
       * valtozas elhagyna ezt a mezot -- es akkor a jelentes hallgatna arrol,
       * hogy a metaadat kimaradt-e.
       */
      metadata: "merged",
      metadataRemovedKeys: [],
    });
    /**
     * A `fetchMetadata` a hivas-listaban is LATSZIK, es a sorrend szamit: a
     * lekerdezes az IRAS ELOTT all. Forditva a merges mar a felulirt allapotot
     * olvasna vissza.
     */
    assert.deepEqual(calls, [
      "findSalesChannel",
      "findLink",
      "fetchMetadata",
      "update",
      "link",
    ]);
    assert.ok(
      !calls.includes("create"),
      "meglévő leképezésnél nem hozunk létre",
    );
    assert.ok(!calls.includes("search"), "leképezéssel nem is kell keresni");
  });

  /**
   * A második bizonyítás: elveszett leképezés mellett a külső azonosító
   * megtalálja az ÉLŐ terméket, és abból áll helyre a leképezés. Egy
   * megvalósítás, ami itt létrehoz, minden elveszett leképezésnél új terméket
   * szülne - és pontosan ezt kellett kizárni.
   */
  it("recovers the mapping from a live match instead of creating a second product", async () => {
    const { service, calls, linked } = fakes({
      link: null,
      found: [{ id: "prod_elo", deleted_at: null }],
    });

    const outcome = await service.project(product, now);

    assert.deepEqual(outcome, {
      action: "relinked",
      cim: null,
      medusaProductId: "prod_elo",
      publication: {
        status: "published",
        salesChannel: "attach",
        reason: "értékesíthető a webshopban",
        salesChannelName: "Acropora Webshop",
      },
      metadata: "merged",
      metadataRemovedKeys: [],
    });
    assert.ok(!calls.includes("create"));
    assert.deepEqual(linked, [
      { productId: "prod-os-1", medusaProductId: "prod_elo" },
    ]);
  });

  /**
   * KZ Amino stage run (#1431 comment 5972125293, finding 3): the first run
   * after a relink set the link and nothing else, so the approved description
   * waited for a second run. WHAT TURNS IT RED: a `relinked` branch that
   * links and returns without the update.
   */
  it("a relinked run writes the product in the same run, the knowledge copy included", async () => {
    const { service, calls, updatedWith } = fakes({
      link: null,
      found: [{ id: "prod_elo", deleted_at: null }],
    });

    const outcome = await service.project(
      {
        ...product,
        knowledgeCopy: {
          description: "<p>Jóváhagyott leírás.</p>",
          seoTitle: null,
          seoDescription: null,
        },
      },
      now,
    );

    assert.equal(outcome.action, "relinked");
    assert.deepEqual(calls, [
      "findSalesChannel",
      "findLink",
      "search",
      "fetchMetadata",
      "update",
      "link",
    ]);
    assert.equal(updatedWith.length, 1);
    assert.equal(updatedWith[0]!.description, "<p>Jóváhagyott leírás.</p>");
    assert.equal(updatedWith[0]!.external_id, "prod-os-1");
  });

  it("a relinked run whose write fails stops, and leaves no link behind", async () => {
    const f = fakes({
      link: null,
      found: [{ id: "prod_elo", deleted_at: null }],
    });
    (f.medusa as unknown as { update: () => Promise<never> }).update =
      async () => {
        throw new Error("kitalált hálózati hiba");
      };

    const outcome = await f.service.project(product, now);

    assert.equal(outcome.action, "stopped");
    if (outcome.action !== "stopped") return;
    assert.equal(outcome.reason, "medusa-write-failed");
    assert.deepEqual(f.linked, []);
  });

  /**
   * Egy TÖRÖLT és egy ÉLŐ sor ugyanazzal az azonosítóval hétköznapi állapot,
   * NEM hiba: pont az áll elő, ha valamit törölnek és az azonosító újra
   * bekerül. Az élő számít; a törölt történelem. Ez az az eset, amit nyers
   * sorokat számolva tévesen hibának néznénk.
   */
  it("treats a deleted row beside a live one as history, not as ambiguity", async () => {
    const { service } = fakes({
      link: null,
      found: [
        { id: "prod_regi", deleted_at: "2026-08-01T00:00:00.000Z" },
        { id: "prod_elo", deleted_at: null },
      ],
    });

    assert.deepEqual(await service.project(product, now), {
      action: "relinked",
      cim: null,
      medusaProductId: "prod_elo",
      publication: {
        status: "published",
        salesChannel: "attach",
        reason: "értékesíthető a webshopban",
        salesChannelName: "Acropora Webshop",
      },
      metadata: "merged",
      metadataRemovedKeys: [],
    });
  });

  /**
   * Két ÉLŐ találat: nem választunk közülük. A Medusa nem garantálja a külső
   * azonosító egyediségét (nincs rajta index), tehát ez előfordulhat, és a
   * helyes válasz a megállás - mindkettőt néven nevezve, mert egy szám nem
   * mondja meg, melyikről van szó.
   */
  it("stops on two live matches, and names both", async () => {
    const { service, calls } = fakes({
      link: null,
      found: [
        { id: "prod_egy", deleted_at: null },
        { id: "prod_ketto", deleted_at: null },
      ],
    });

    const outcome = await service.project(product, now);

    assert.equal(outcome.action, "stopped");
    assert.equal(
      outcome.action === "stopped" ? outcome.reason : null,
      "ambiguous",
    );
    assert.match(
      outcome.action === "stopped" ? outcome.details : "",
      /prod_egy.*prod_ketto/,
    );
    assert.ok(!calls.includes("create"));
    assert.ok(!calls.includes("link"), "ütközésnél leképezést sem írunk");
  });

  /**
   * Csak törölt találat: MEGSZAKADT AZONOSSÁGI LÁNC, Balázs döntése szerint
   * megállás és jelentés.
   *
   * A jelentés tartalmát is állítjuk, nem csak a tényt: egy „identity
   * conflict" önmagában nem mondja meg, MELYIK terméket kell megnézni. Benne
   * kell lennie az OS-termék azonosítójának és a törölt Medusa-sornak.
   *
   * A mai stage-adaton ez az ág NEM érhető el (nulla puhán törölt termék),
   * tehát ez a teszt szándékosan konstruált állapotot vizsgál.
   */
  it("stops when the external id only sits on deleted products", async () => {
    const { service, calls } = fakes({
      link: null,
      found: [{ id: "prod_torolt", deleted_at: "2026-08-01T00:00:00.000Z" }],
    });

    const outcome = await service.project(product, now);

    assert.equal(outcome.action, "stopped");
    assert.equal(
      outcome.action === "stopped" ? outcome.reason : null,
      "broken-identity-chain",
    );
    const details = outcome.action === "stopped" ? outcome.details : "";
    assert.match(
      details,
      /prod-os-1/,
      "az OS-termék azonosítója szerepeljen benne",
    );
    assert.match(
      details,
      /prod_torolt/,
      "a törölt Medusa-sor is szerepeljen benne",
    );
    assert.match(details, /TÖRÖLT/, "mondja ki, hogy a találat törölt");
    assert.ok(
      !calls.includes("create"),
      "törölt találat mellé nem hozunk létre",
    );
    assert.ok(
      !calls.includes("link"),
      "megszakadt láncnál leképezést sem írunk",
    );
  });

  /**
   * Csonkolt válaszon nem döntünk. A lista nem rendez, tehát egy kimerített
   * limit tetszőleges részhalmazt ad, és abból az élők száma bármi lehet: két
   * élő és egy törölt találatból visszajöhetne egy élő meg egy törölt, amiből
   * a szolgáltatás azt olvasná ki, hogy pontosan egy élő van, és rákötné a
   * leképezést a rossz termékre.
   */
  it("refuses to decide on a truncated lookup", async () => {
    const { service, calls } = fakes({
      link: null,
      found: [{ id: "prod_elo", deleted_at: null }],
      truncated: true,
    });

    const outcome = await service.project(product, now);

    assert.equal(outcome.action, "stopped");
    assert.equal(
      outcome.action === "stopped" ? outcome.reason : null,
      "lookup-truncated",
    );
    assert.ok(!calls.includes("create"));
    assert.ok(
      !calls.includes("link"),
      "csonkolt halmaznál leképezést sem írunk",
    );
  });

  it("stops on a product with no sku instead of inventing one", async () => {
    const { service, calls } = fakes({ link: null, found: [] });

    const outcome = await service.project(
      {
        ...product,
        primarySku: null,
        /**
         * A VALÓSÁGOS eset: cikkszám akkor hiányzik, ha nincs aktív változat.
         * A `sku` oszlop nem nullázható, tehát a másik kombináció (aktív
         * változat, cikkszám nélkül) csak hívó-hibából állhat elő - annak
         * saját tesztje van.
         */
        publication: { ...product.publication, activeVariantCount: 0 },
      },
      now,
    );

    assert.equal(outcome.action, "stopped");
    assert.ok(outcome.action === "stopped");
    assert.equal(outcome.reason, "no-sku");
    assert.deepEqual(calls, [], "cikkszám nélkül semmit nem kérdezünk odaát");

    /**
     * AZ ÜZENET NEM ÁLLÍTHAT TÖBBET, MINT AMIT A SZOLGÁLTATÁS TUD.
     *
     * Régen azt írta, hogy „a terméknek nincs cikkszáma". Ezt innen nem lehet
     * tudni: a `sku` oszlop nem nullázható, tehát a terméknek LEHET cikkszáma,
     * csak nem olyan változaton, amit a hívó átvinne. A pontos okot az tudja,
     * aki a lekérdezést futtatta - lásd `describeNoProjectableSku`.
     */
    assert.ok(
      !/nincs cikkszáma$/.test(outcome.details),
      "ilyen állapot az adatmodell szerint elő sem állhat: a sku oszlop nem nullázható",
    );
    assert.match(outcome.details, /nincs AKTÍV változata/);
    assert.match(outcome.details, /változat aktiválása/);
  });
});

describe("a hiányzó cikkszám MELYIK esete", () => {
  /**
   * A KÉT ESET KÜLÖN, mert a teendő is más.
   *
   * A cikkszám oszlop nem nullázható, tehát a hiányzó elsődleges cikkszám nem
   * jelenthet cikkszám-hiányt. Vagy nincs aktív változat (a termék állapota),
   * vagy a hívó ellentmondó bemenetet adott (a hívó hibája). A régi, egyetlen
   * mondat mindkettőt „a terméknek nincs cikkszáma" néven fedte, és egyik
   * esetben sem mutatott a teendőre.
   */
  it("nincs aktív változat: a termék állapotát nevezi meg", async () => {
    const { service } = fakes({});
    const outcome = await service.project(
      {
        ...product,
        primarySku: null,
        publication: { ...product.publication, activeVariantCount: 0 },
      },
      now,
    );

    assert.ok(outcome.action === "stopped");
    assert.match(outcome.details, /nincs AKTÍV változata/);
    assert.match(outcome.details, /NEM cikkszám-hiány/);
  });

  it("van aktív változat, de nincs cikkszám: a HÍVÓT nevezi meg", async () => {
    const { service } = fakes({});
    const outcome = await service.project(
      {
        ...product,
        primarySku: null,
        publication: { ...product.publication, activeVariantCount: 2 },
      },
      now,
    );

    assert.ok(outcome.action === "stopped");
    assert.match(outcome.details, /ellentmondó bemenet/);
    assert.match(outcome.details, /2 aktív/);
    assert.ok(
      !outcome.details.includes("nincs AKTÍV változata"),
      "ez nem a termék állapota, és a mondat sem állíthatja annak",
    );
  });
});

describe("a publikáció és a csatorna a vetítésben", () => {
  const sellableProduct = (
    overrides: Partial<ProjectableProduct["publication"]> = {},
  ): ProjectableProduct => ({
    ...product,
    publication: { ...product.publication, ...overrides },
  });

  it("értékesíthető terméket published állapotban és a csatornához kötve hoz létre", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });

    const outcome = await service.project(sellableProduct(), now);

    assert.equal(outcome.action, "created");
    assert.equal(createdWith.at(-1)?.status, "published");
    assert.deepEqual(createdWith.at(-1)?.sales_channels, [
      { id: SALES_CHANNEL },
    ]);
  });

  /**
   * EZ AZ A MERCE, AMI MA NEMA LENNE.
   *
   * A gazda-feltetel 2026-09-02-ig UNAS terméknel `draft` allapotot es URES
   * csatorna-listat adott. Az atallas utan a termek ugyanugy publikalt --
   * es a kulonbseg egy ZOLD FUTASBOL NEM LATSZANA, mert a vetites mindket
   * esetben "created" eredmenyt jelent. A hiba nem hibauzenetben all elo,
   * hanem abban, hogy a boltban semmi nem latszik.
   *
   * A tulajdonos dontese (Balazs, 2026-09-02 17:54): "Ami az unasban van az
   * kell a medusaba is."
   */
  it("UNAS gazdájú terméket is published állapotban és a csatornához kötve hoz létre", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });

    const outcome = await service.project(
      sellableProduct({ catalogAuthority: "UNAS" }),
      now,
    );

    assert.equal(outcome.action, "created");
    assert.equal(createdWith.at(-1)?.status, "published");
    assert.deepEqual(createdWith.at(-1)?.sales_channels, [
      { id: SALES_CHANNEL },
    ]);
  });

  /**
   * A LEKEPEZETT AZONOSITOK ATMENNEK, es mind a KET iranyban: a letrehozas es a
   * frissites ugyanabbol a szamitasbol dolgozik.
   */
  it("a leképezett kategóriákat átadja a létrehozásban", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });

    await service.project(
      { ...sellableProduct(), medusaCategoryIds: ["pcat_1", "pcat_2"] },
      now,
    );

    assert.deepEqual(createdWith.at(-1)?.categories, [
      { id: "pcat_1" },
      { id: "pcat_2" },
    ]);
  });

  it("a leképezett kategóriákat átadja a frissítésben is", async () => {
    const { service, updatedWith } = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await service.project(
      { ...sellableProduct(), medusaCategoryIds: ["pcat_1"] },
      now,
    );

    assert.deepEqual(updatedWith.at(-1)?.categories, [{ id: "pcat_1" }]);
  });

  /**
   * EZ AZ AZ ALLITAS, AMI EGY CSENDES TORLEST ELOZ MEG.
   *
   * A mezo ELHAGYASA es az URES TOMB nem ugyanaz. A `sales_channels`-rol a
   * telepitett 2.19.0 forrasabol MERTUK, hogy csere-szemantikaju: ott az ures
   * lista a lekotes. A `categories`-ra ugyanez nincs elesben megmerve -- a
   * termek-frissites csere-listaja nem tartalmazza --, es amig nincs, a
   * szigorubb olvasat szerint jarunk el.
   *
   * Ha ez az allitas kiesne, es a mezo csere-szemantikaju lenne, egy vetites
   * LEVENNE a termekrol a kategoriait. Nem hibauzenettel: a hivas sikerrel
   * terne vissza, es a kirakatban esnenek ki a termekek a kategoriaikbol.
   */
  it("leképezés nélkül a kérés törzsében NINCS categories kulcs", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });

    await service.project(
      { ...sellableProduct(), medusaCategoryIds: null },
      now,
    );

    const torzs = createdWith.at(-1)!;
    assert.ok(
      !("categories" in torzs),
      "üres tömb helyett a mezőnek EL kell maradnia",
    );
  });

  /** Ugyanez ures listara: az sem lehet ures tomb a torzsben. */
  it("üres listából sem lesz üres tömb", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });

    await service.project({ ...sellableProduct(), medusaCategoryIds: [] }, now);

    assert.ok(!("categories" in createdWith.at(-1)!));
  });

  it("nem értékesíthető terméknél draft ÉS üres csatorna-lista megy egy kérésben", async () => {
    /**
     * Az üres lista a LEKÖTÉS: a telepített 2.19.0 frissítő folyamata a
     * mezőt cseréként kezeli, tehát a meglévő linkeket törli és a kapott
     * (üres) listát hozza létre.
     */
    const { service, updatedWith } = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await service.project(sellableProduct({ webshopSellable: false }), now);

    assert.equal(updatedWith.at(-1)?.status, "draft");
    assert.deepEqual(updatedWith.at(-1)?.sales_channels, []);
  });

  it("a második futás ugyanazt küldi, mint az első", async () => {
    // A brief 5. tesztje: nincs duplikált csatorna-kapcsolat. A cél oldali
    // csere-szemantika miatt ez abból következik, hogy ugyanazt küldjük.
    const first = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });
    await first.service.project(sellableProduct(), now);
    await first.service.project(sellableProduct(), now);

    assert.equal(first.updatedWith.length, 2);
    assert.deepEqual(first.updatedWith[0], first.updatedWith[1]);
  });

  it("a jelentés megmondja, mit állított be és miért", async () => {
    // A brief 11. tesztje. Egy "kész" sor önmagában nem mondja meg, mi lett
    // a termékkel.
    const { service } = fakes({ link: null, found: [] });

    const outcome = await service.project(
      sellableProduct({ isActive: false }),
      now,
    );

    assert.equal(outcome.action, "created");
    if (outcome.action !== "created") return;
    assert.equal(outcome.publication.status, "draft");
    assert.equal(outcome.publication.salesChannel, "detach");
    assert.equal(outcome.publication.reason, "a termék inaktív");
  });

  it("HANGOSAN megáll, ha a csatorna azonosítója nincs beállítva", async () => {
    /**
     * A legfontosabb teszt ebben a csoportban, és nem a leglátványosabb.
     *
     * A csendes alternatívák mindegyike rosszabb: a mező elhagyása félkész
     * állapotot hagyna (a status átáll, a link marad), az üres lista pedig
     * lekötésnek látszana, amit utólag senki nem tud megkülönböztetni egy
     * szándékos döntéstől. Ezért NEM küldünk semmit.
     */
    const { links, medusa, calls } = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });
    const service = new MedusaProductProjectionService(links, medusa, null);

    const outcome = await service.project(sellableProduct(), now);

    assert.equal(outcome.action, "stopped");
    if (outcome.action !== "stopped") return;
    assert.equal(outcome.reason, "sales-channel-not-configured");
    assert.equal(calls.length, 0, "egyetlen hívás sem mehetett ki");
  });
  it("HANGOSAN megáll, ha a beállított csatorna NEM LÉTEZIK a cél oldalon", async () => {
    /**
     * Ez az az eset, amit egy környezetből a másikba átörökölt beállítás
     * okoz: a stage azonosítója az élesen nem létezik. Az ELSŐ használatkor
     * derül ki, egyszer - és ez a legkorábbi pillanat, amikor egyáltalán
     * kiderülhet. Egy termék, ami nem jelenik meg a boltban, sokkal később és
     * sokkal drágábban mondaná el ugyanezt.
     */
    const { service, calls } = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
      channelMissing: true,
    });

    const outcome = await service.project(product, now);

    assert.equal(outcome.action, "stopped");
    if (outcome.action !== "stopped") return;
    assert.equal(outcome.reason, "sales-channel-not-found");
    assert.deepEqual(
      calls,
      ["findSalesChannel"],
      "a lekérdezésen kívül semmi nem mehetett ki",
    );
  });

  it("a csatornát EGYSZER kérdezi le, akárhány terméknél", async () => {
    // Az azonosító nem változik futás közben. Egy hívás terméknként olyan
    // költség lenne, amiért cserébe semmit nem tudnánk meg.
    const { service, calls } = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await service.project(product, now);
    await service.project(product, now);

    assert.equal(calls.filter((call) => call === "findSalesChannel").length, 1);
  });
});

/**
 * A KEPEK: A SORREND, A FO KEP, ES AZ, AMI NEM MEHET KI.
 *
 * A negy allitasbol KETTO a szukitest meri, nem a mukodest -- es ez szandekos.
 * Egy keszlet, ami csak azt nezi, hogy a kepek atmennek, ugyanolyan zold lenne
 * akkor is, ha a vetites URES listat kuldene: az is "atvinne" a kepeket.
 */
describe("MedusaProductProjectionService -- a termek kepei", () => {
  it("a lista sorrendben megy, es a fo kep az ELSO elem", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      { ...product, images: ["https://kep/a.jpg", "https://kep/b.jpg"] },
      now,
    );

    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    assert.deepEqual(torzs.images, [
      { url: "https://kep/a.jpg" },
      { url: "https://kep/b.jpg" },
    ]);
    assert.equal(torzs.thumbnail, "https://kep/a.jpg");
  });

  /**
   * AZ UPDATE-AG KULON ALLITAS, ES NEM ISMETLES.
   *
   * A cel oldalon a ket ag MASKEPP viselkedik: a create-nel a hianyzo
   * thumbnail visszaesik az elso kep URL-jere, az update-nel NEM -- ott a regi
   * ertek maradna benne. Ha csak a create-et mernenk, egy elfelejtett
   * thumbnail az update-agon csendben menne at.
   */
  it("az update-agon IS kimegy a fo kep, nem csak a lista", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await f.service.project(
      { ...product, images: ["https://kep/uj-fokep.jpg", "https://kep/b.jpg"] },
      now,
    );

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.equal(torzs.thumbnail, "https://kep/uj-fokep.jpg");
    assert.equal(torzs.images?.length, 2);
  });

  /**
   * ES A KET ALLITAS, AMI A NEMA KART MERI.
   *
   * Az `images` a cel oldalon csere-szemantikaju: egy ures lista LETOROLNE a
   * termek meglevo kepeit, es a hivas sikerrel terne vissza. A "nincs kepunk"
   * es a "torold a kepeket" tehat ket kulonbozo szandek, amit ugyanaz a
   * kimenet kepvisel -- ezert kell nev szerinti allitas arra, hogy a mezo KI
   * SEM KERUL.
   */
  it("ha nincs kep-lista, sem a lista, sem a fo kep NEM kerul a torzsbe", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await f.service.project({ ...product, images: null }, now);

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.ok(!("images" in torzs), "ures kep-lista ment ki");
    assert.ok(!("thumbnail" in torzs), "fo kep ment ki lista nelkul");
  });

  /**
   * A KIFEJEZETT TORLES (T4.1-D3, a kepek torlese): az OS-gazdaju termek utolso
   * kepenek torlese csak igy jut el a boltba. MI PIROSIT: ha a jelzo mellett a
   * lista vagy a fo kep nem urul ki; ha a jelzo egy nem ures listat felulir.
   */
  it("a kifejezett torles-jelzo ures listat es fo kep nelkuli termeket kuld", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await f.service.project(
      { ...product, images: null, imagesCleared: true },
      now,
    );

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.deepEqual(torzs.images, []);
    assert.equal(torzs.thumbnail, null);
  });

  it("a torles-jelzo a nem ures listat nem irja felul", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await f.service.project(
      { ...product, images: ["https://kep/a.jpg"], imagesCleared: true },
      now,
    );

    const torzs = f.updatedWith[0];
    assert.deepEqual(torzs?.images, [{ url: "https://kep/a.jpg" }]);
    assert.equal(torzs?.thumbnail, "https://kep/a.jpg");
  });

  it("az URES lista ugyanugy nem kerul ki, mint a hianyzo", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
    });

    await f.service.project({ ...product, images: [] }, now);

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.ok(!("images" in torzs), "ures tomb ment ki, ez torolne a kepeket");
    assert.ok(!("thumbnail" in torzs), "fo kep ment ki kepek nelkul");
  });
});

/**
 * A KEPEK ALT SZOVEGE A METAADATBAN (SEO P0 PR 9).
 *
 * Harom szandek, harom kimenet: egy lista a mostani allapotot mondja (a
 * szoveg nelkuli kep kimarad, az ures eredmeny leveszi a regit), a `null`
 * pedig MEGORZI a bolt oldalan allot, mert akkor a kepek is maradnak.
 */
describe("MedusaProductProjectionService -- a kepek alt szovege", () => {
  const regi = JSON.stringify([
    { url: "https://kep/a.jpg", alt: "Regi alt", title: null },
  ]);

  it("az update a mostani listat kuldi, a szoveg nelkuli kep nelkul", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
      existingMetadata: { acropora_images: regi, idegen: "marad" },
    });

    await f.service.project(
      {
        ...product,
        images: ["https://kep/a.jpg", "https://kep/b.jpg"],
        imageTexts: [
          { url: "https://kep/a.jpg", alt: null, title: null },
          { url: "https://kep/b.jpg", alt: "Uj alt", title: null },
        ],
      },
      now,
    );

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.equal(
      torzs.metadata?.acropora_images,
      JSON.stringify([
        { url: "https://kep/b.jpg", alt: "Uj alt", title: null },
      ]),
    );
    assert.equal("idegen" in (torzs.metadata ?? {}), false);
  });

  it("ha egyik kepnek sincs szovege, a regi kulcs lekerul", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
      existingMetadata: { acropora_images: regi },
    });

    await f.service.project(
      {
        ...product,
        images: ["https://kep/a.jpg"],
        imageTexts: [{ url: "https://kep/a.jpg", alt: null, title: null }],
      },
      now,
    );

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.ok(torzs.metadata, "a metaadat nem ment ki, a regi kulcs maradna");
    // the shop merges metadata: only "" removes the key (2026-10-08)
    assert.equal(torzs.metadata.acropora_images, "");
  });

  it("lista nelkul (null) a bolt oldalan allo ertek marad", async () => {
    const f = fakes({
      link: { productId: product.id, medusaProductId: "prod_medusa_1" },
      found: [],
      existingMetadata: { acropora_images: regi, unas_unit: "db" },
    });

    await f.service.project(
      { ...product, images: null, imageTexts: null },
      now,
    );

    const torzs = f.updatedWith[0];
    assert.ok(torzs, "az update nem futott le");
    assert.equal(torzs.metadata?.acropora_images, regi);
  });

  it("a create-agon is kimegy", async () => {
    const f = fakes({ link: null, found: [] });

    await f.service.project(
      {
        ...product,
        images: ["https://kep/a.jpg"],
        imageTexts: [{ url: "https://kep/a.jpg", alt: "Alt", title: "Cim" }],
      },
      now,
    );

    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    assert.equal(
      torzs.metadata?.acropora_images,
      JSON.stringify([{ url: "https://kep/a.jpg", alt: "Alt", title: "Cim" }]),
    );
  });
});

/**
 * A TOBB VALTOZAT ATVITELE: A FORRAS TENGELYE, ES EGY BOLTI SOR SORONKENT.
 *
 * A csomag harom allitasa harom KULON dolgot mer, es ezt a kalibracio
 * igazolta: az opcio-blokk nevet, a valtozatok szamat, es a vonalkod
 * elhagyasat. Ha egy allitas mind a harmat merne, egy reszleges rontas is
 * pirosat adna, es nem tudnank, mi romlott el.
 */
describe("MedusaProductProjectionService -- tobb valtozat", () => {
  const ketValtozat = {
    ...product,
    barcode: { field: "ean" as const, value: "4006381333931" },
    variantRows: [
      {
        sku: "RF-BLUEM-1",
        unasVariantValues: [{ name: "Szin", value: "Fekete" }],
      },
      {
        sku: "RF-BLUEM-2",
        unasVariantValues: [{ name: "Szin", value: "Feher" }],
      },
    ],
  };

  /*
    SEO P0 PR 4: a `ProductBarcode` valtozatonkent kulon sor, tehat a
    letrehozaskor minden sor a SAJAT kodjat kapja. MI PIROSIT: egy sor a
    masikeet kapja; a termek-szintu `barcode` (gyartoi cikkszam) mostantol
    minden sorra kimegy; egy kod nelkuli sor kulcsot kap.
  */
  it("tobb valtozatnal minden sor a sajat ProductBarcode kodjat kapja", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(
      {
        ...ketValtozat,
        variantBarcodes: [
          { sku: "RF-BLUEM-2", field: "upc" as const, value: "036000291452" },
        ],
      },
      now,
    );
    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    const sorok = torzs.variants as Record<string, unknown>[];
    assert.deepEqual(
      sorok.map((v) => [v.sku, v.ean ?? null, v.upc ?? null]),
      [
        ["RF-BLUEM-1", null, null],
        ["RF-BLUEM-2", null, "036000291452"],
      ],
    );
  });

  it("az opcio-blokk a FORRAS tengelyet viseli, nem az alapertelmezest", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(ketValtozat, now);

    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    assert.deepEqual(torzs.options, [
      { title: "Szin", values: ["Fekete", "Feher"] },
    ]);
  });

  it("minden sorbol egy bolti valtozat lesz, sajat cikkszammal", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(ketValtozat, now);

    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    assert.deepEqual(
      torzs.variants.map((valtozat) => ({
        sku: valtozat.sku,
        title: valtozat.title,
        options: valtozat.options,
      })),
      [
        {
          sku: "RF-BLUEM-1",
          title: "Fekete",
          options: { Szin: "Fekete" },
        },
        {
          sku: "RF-BLUEM-2",
          title: "Feher",
          options: { Szin: "Feher" },
        },
      ],
    );
  });

  /**
   * ES A VONALKOD NEM MEGY KI, HOLOTT A BEMENETBEN OTT ALL.
   *
   * A Medusa mind a harom vonalkod-mezore EGYEDI indexet tart, a mi
   * szinkronunk pedig UGYANAZT a `manufacturerPartNumber` erteket irja egy
   * termek MINDEN valtozat-soraba. Ket valtozatra ugyanaz a kod = a
   * letrehozas elhasal.
   *
   * ES NEM AZ ELSORE TESSZUK: az azt allitana, hogy epp ANNAK a valtozatnak ez
   * az EAN kodja. A hianyzo mezo lathato, egy rossz valtozathoz rendelt
   * vonalkod nem.
   */
  it("tobb valtozatnal a vonalkod EGYIKRE SEM kerul ki", async () => {
    const f = fakes({ link: null, found: [] });
    await f.service.project(ketValtozat, now);

    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    assert.deepEqual(
      torzs.variants.filter((valtozat) => valtozat.ean || valtozat.upc),
      [],
    );
  });

  /**
   * ES EGY MEGALLAS, AMI AZELOTT ALL MEG, HOGY BARMIT IRTUNK VOLNA.
   *
   * Nem eleg, hogy a lekepezes elutasit: a vetitesnek MEG KELL ALLNIA, es a
   * `create` nem futhat le. Egy felig letrehozott termek rosszabb, mint egy
   * meg nem letezo.
   */
  it("ellentmondo tengelyeknel megall, es NEM ir semmit", async () => {
    const f = fakes({ link: null, found: [] });
    const kimenet = await f.service.project(
      {
        ...ketValtozat,
        variantRows: [
          {
            sku: "X-1",
            unasVariantValues: [{ name: "Szin", value: "Fekete" }],
          },
          { sku: "X-2", unasVariantValues: [{ name: "Meret", value: "L" }] },
        ],
      },
      now,
    );

    assert.equal(kimenet.action, "stopped");
    if (kimenet.action !== "stopped") return;
    assert.equal(kimenet.reason, "variant-axes-inconsistent");
    assert.deepEqual(f.createdWith, []);
  });
});

/**
 * A METAADAT MEGORZESE AZ UPDATE AGON.
 *
 * === MIERT MOST KELL, HOLOTT A RES REGOTA ALL ===
 *
 * A `metadata` a cel oldalon CSERE-szemantikaju, es a vetites eddig soha nem
 * olvasta vissza: minden idegen kulcs egy futassal eltunt. Ezt eddig az fedte
 * el, hogy a mezo CSAK AKKOR ment ki, ha volt mondanivalonk -- a `unique_piece`
 * jelzo bekotesevel viszont a WYSIWYG termekeknel MINDIG van.
 *
 * === HAROM ALLITAS, MERT KETTO NEM HATAROL BE ===
 *
 * Az elso azt meri, hogy az idegen kulcs MEGMARAD. Onmagaban egy olyan
 * megvalositas is atmenne rajta, ami SOHA nem kuld metaadatot.
 * A masodik azt, hogy a mienk KIMEGY. Ez a ketto egyutt a helyes viselkedes.
 * A harmadik a bukas iranyat: ha a lekerdezes elhasal, INKABB nem irunk --
 * egy kimaradt frissites potolhato, egy felulirt idegen kulcs nem.
 */
describe("MedusaProductProjectionService -- a metaadat megőrzése", () => {
  it("az idegen kulcs túléli a futást, a miénk frissül", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      existingMetadata: {
        kezzel_irt: "amit valaki a Medusán adott hozzá",
        unas_unit: "régi",
      },
    });

    await f.service.project({ ...product, unit: "ml" }, now);

    // only our keys go out; the shop's merge keeps the foreign one (2026-10-08)
    const body = f.updatedWith[0]?.metadata;
    assert.deepEqual(body, {
      unas_unit: "ml",
      unas_short_description: "Leírás",
    });
    assert.deepEqual(
      medusaMergeMetadata(
        { kezzel_irt: "amit valaki a Medusán adott hozzá", unas_unit: "régi" },
        body ?? {},
      ),
      {
        kezzel_irt: "amit valaki a Medusán adott hozzá",
        unas_unit: "ml",
        unas_short_description: "Leírás",
      },
    );
  });

  it("a WYSIWYG jelző a metaadatba kerül, a többi mellé", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      existingMetadata: { kezzel_irt: "marad" },
    });

    await f.service.project({ ...product, uniquePiece: true }, now);

    assert.equal(f.updatedWith[0]?.metadata?.unique_piece, "true");
    // the foreign key is not sent back; the shop's merge keeps it
    assert.equal("kezzel_irt" in (f.updatedWith[0]?.metadata ?? {}), false);
  });

  /*
    THE NEXT ARRIVAL OF THE PRODUCT (V2.6 S3a). Mi pirosit: a kulcs nem kerul a metaadatba, ha van erkezes; egy
    erkezes nelkuli termeken a regi kulcs a boltban marad (az osszefesules az owned kulcsot ""-vel veszi le: a kirakat
    "Erkezik" sora ott allna, amit mar nem varunk); a kulcs idegen kulcsot visz magaval.
  */
  it("az érkezés kulcsa a metaadatba kerül, ha van olyan érkezés, amire a vevő előjegyezhet", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      existingMetadata: { kezzel_irt: "marad" },
    });
    const text = '{"v":1,"expected_on":"2026-11-13","status":"in_transit"}';

    await f.service.project({ ...product, livestockArrival: text }, now);

    assert.equal(f.updatedWith[0]?.metadata?.livestock_arrival, text);
    assert.equal("kezzel_irt" in (f.updatedWith[0]?.metadata ?? {}), false);
  });

  it('érkezés nélkül a régi kulcs törlődik (a boltban ""-vel megy ki), és a hiányzó érték nem küld újat', async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      existingMetadata: {
        livestock_arrival:
          '{"v":1,"expected_on":"2026-11-13","status":"ordered"}',
        kezzel_irt: "marad",
      },
    });

    await f.service.project({ ...product, livestockArrival: null }, now);

    assert.equal(f.updatedWith[0]?.metadata?.livestock_arrival, "");
    assert.equal("kezzel_irt" in (f.updatedWith[0]?.metadata ?? {}), false);
  });

  /*
    A TARTASI BLOKK KULCSA (V2.2 S3). Mi pirosit: a kulcs nem kerul a metaadatba, ha van mit mondani; a blokk nelkuli termeken a
    regi kulcs a boltban marad (az osszefesules az owned kulcsot ""-vel veszi le: a kirakat "ellenorzott" tartasi adatot
    mutatna, amit mar nem allitunk); a kulcs idegen kulcsot visz magaval.
  */
  it("a tartási blokk kulcsa a metaadatba kerül, ha van mit mondani", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      existingMetadata: { kezzel_irt: "marad" },
    });
    const text =
      '{"v":1,"kind":"fish","verified_on":"2026-11-10","difficulty":"HALADO"}';

    await f.service.project({ ...product, husbandry: text }, now);

    assert.equal(f.updatedWith[0]?.metadata?.husbandry, text);
    assert.equal("kezzel_irt" in (f.updatedWith[0]?.metadata ?? {}), false);
  });

  it('tartási blokk nélkül a régi kulcs törlődik (a boltban ""-vel megy ki)', async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      existingMetadata: {
        husbandry:
          '{"v":1,"kind":"fish","verified_on":"2026-11-10","difficulty":"HALADO"}',
        kezzel_irt: "marad",
      },
    });

    await f.service.project({ ...product, husbandry: null }, now);

    assert.equal(f.updatedWith[0]?.metadata?.husbandry, "");
  });

  /**
   * A BUKAS IRANYA A MEGORZES FELE ALL, ES A JELENTES KIMONDJA.
   *
   * A ket allitas kulon dolgot ved: az elso azt, hogy NEM IRUNK metaadatot; a
   * masodik azt, hogy a hivo MEGTUDJA. Egy nema kihagyas ugyanugy nezne ki,
   * mint egy sikeres futas -- es a termek tobbi mezoje kozben frissul.
   */
  it("ha a cél oldali metaadat nem olvasható, NEM küldünk metaadatot", async () => {
    const f = fakes({
      link: { productId: "prod-os-1", medusaProductId: "prod_megvan" },
      metadataError: new Error("503 Service Unavailable"),
    });

    const outcome = await f.service.project({ ...product, unit: "ml" }, now);

    assert.equal("metadata" in (f.updatedWith[0] ?? {}), false);
    assert.equal(f.updatedWith[0]?.title, "Reef Pump");
    assert.equal(
      outcome.action === "updated" ? outcome.metadata : null,
      "unreadable",
    );
    assert.match(
      outcome.action === "updated" ? (outcome.metadataError ?? "") : "",
      /503/,
    );
  });
});

/*
  A SZÁLLÍTÁS A LÉTREHOZÁSKOR (kártya 2a7f2313, a #1546 követő része). MI
  PIROSÍT: az új termék profil nélkül születik, holott a boltnak pontosan egy
  alapértelmezett profilja van; a profil-lekérdezés hibája mellett mégis
  létrejön (megrendelhetetlen termék); az osztály a kötés ELŐTT íródik (akkor
  még nincs mihez); az osztály kiírásának hibája visszavonja a létrehozást,
  vagy némán elvész; a nem egyértelmű profil csendben kimarad.
*/
describe("the shipping of a newly created product", () => {
  const withShipping = (shipping: {
    profile?: string | null;
    profileError?: Error;
    classError?: Error;
  }) => {
    const base = fakes({ link: null, found: [] });
    const service = new MedusaProductProjectionService(
      base.links,
      base.medusa,
      SALES_CHANNEL,
      {
        defaultProfileId: async () => {
          base.calls.push("defaultProfile");
          if (shipping.profileError) throw shipping.profileError;
          return shipping.profile === undefined
            ? "sp_default"
            : shipping.profile;
        },
        afterCreate: async (osProductId: string) => {
          base.calls.push(`shippingClass ${osProductId}`);
          if (shipping.classError) throw shipping.classError;
          return {
            action: "applied",
            medusaProductId: "prod_uj",
            flags: "bolti átvétel",
          };
        },
      },
    );
    return { ...base, service };
  };

  it("is created on the default profile, and its class is written after the link", async () => {
    const { service, calls, createdWith } = withShipping({});
    const outcome = await service.project(product, now);
    assert.equal(createdWith[0]!.shipping_profile_id, "sp_default");
    assert.deepEqual(calls, [
      "findSalesChannel",
      "findLink",
      "search",
      "defaultProfile",
      "create",
      "link",
      "shippingClass prod-os-1",
    ]);
    assert.equal(
      outcome.action === "created" ? outcome.shipping : null,
      "profil: az alapértelmezett; osztály: bolti átvétel",
    );
  });

  it("without exactly one default profile it is created without one, and says so", async () => {
    const { service, createdWith } = withShipping({ profile: null });
    const outcome = await service.project(product, now);
    assert.equal("shipping_profile_id" in createdWith[0]!, false);
    assert.match(
      outcome.action === "created" ? (outcome.shipping ?? "") : "",
      /profil: NINCS/,
    );
  });

  it("if the profile cannot be asked, nothing is created", async () => {
    const { service, calls } = withShipping({
      profileError: new Error("503"),
    });
    const outcome = await service.project(product, now);
    assert.equal(outcome.action, "stopped");
    assert.equal(calls.includes("create"), false);
  });

  it("a failed class write keeps the product and names the failure", async () => {
    const { service, calls } = withShipping({ classError: new Error("502") });
    const outcome = await service.project(product, now);
    assert.equal(outcome.action, "created");
    assert.ok(calls.includes("link"));
    assert.match(
      outcome.action === "created" ? (outcome.shipping ?? "") : "",
      /osztály: NEM íródott ki .*medusa:shipping-attributes --apply/,
    );
  });

  it("without the shipping part the create is as before", async () => {
    const { service, createdWith } = fakes({ link: null, found: [] });
    const outcome = await service.project(product, now);
    assert.equal("shipping_profile_id" in createdWith[0]!, false);
    assert.equal(outcome.action === "created" && "shipping" in outcome, false);
  });
});

/*
  A FRISSITES-AG VONALKODJA (SEO P0 PR 4, C3 "Vetites" 2.). MI PIROSIT: a mar
  helyes kod ujra iroddik; egy hianyzo cikkszam vagy egy elbukott iras megallitja
  a termeket; ures listanal a bolthoz fordulunk; a tobbvaltozatos letrehozas nem
  viszi a sorok kodjat.
*/
describe("MedusaProductProjectionService -- a valtozatok tomege es meretei (SEO P0 PR 8)", () => {
  const link = { productId: "prod-os-1", medusaProductId: "prod_medusa_1" };

  /*
    MI PIROSIT: az egyezo ertek ujra irodik; egy valtozat hibaja megallitja a
    tobbit; a hianyzo cikkszam nem kerul a jelentesbe; mertek nelkul is kerdez.
  */
  it("csak az eltero mezot irja; a hianyzo es az elbukott a jelentesbe megy", async () => {
    const f = fakes({ link, found: [] });
    const irasok: unknown[] = [];
    let listazas = 0;
    Object.assign(f.medusa, {
      listVariantMeasures: async () => {
        listazas += 1;
        return [
          {
            id: "v_a",
            sku: "A",
            weight: 120,
            length: null,
            width: null,
            height: null,
          },
          {
            id: "v_b",
            sku: "B",
            weight: null,
            length: 10,
            width: null,
            height: null,
          },
          {
            id: "v_c",
            sku: "C",
            weight: null,
            length: null,
            width: null,
            height: null,
          },
        ];
      },
      updateVariantMeasures: async (_p: string, id: string, patch: unknown) => {
        if (id === "v_c") throw new Error("validation");
        irasok.push([id, patch]);
      },
    });
    const outcome = await f.service.project(
      {
        ...product,
        variantMeasures: [
          { sku: "A", patch: { weight: 120 } },
          { sku: "B", patch: { length: 300, width: 40 } },
          { sku: "C", patch: { height: 5 } },
          { sku: "X", patch: { weight: 1 } },
        ],
      },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.equal(listazas, 1);
    assert.deepEqual(irasok, [["v_b", { length: 300, width: 40 }]]);
    assert.deepEqual(
      [
        outcome.measures?.written,
        outcome.measures?.unchanged,
        outcome.measures?.missing,
        outcome.measures?.failed.map((x) => x.sku),
      ],
      [["B"], 1, ["X"], ["C"]],
    );
  });

  it("a letrehozas utan is kiirja (kulonben a kovetkezo forras-valtozasig hianyozna)", async () => {
    const f = fakes({ link: null, found: [] });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantMeasures: async () => [
        {
          id: "v_a",
          sku: "A",
          weight: null,
          length: null,
          width: null,
          height: null,
        },
      ],
      updateVariantMeasures: async (p: string, id: string, patch: unknown) => {
        irasok.push([p, id, patch]);
      },
    });
    const outcome = await f.service.project(
      { ...product, variantMeasures: [{ sku: "A", patch: { weight: 250 } }] },
      now,
    );
    assert.equal(outcome.action, "created");
    if (outcome.action !== "created") return;
    assert.equal(irasok.length, 1);
    assert.deepEqual((irasok[0] as unknown[]).slice(1), [
      "v_a",
      { weight: 250 },
    ]);
    assert.deepEqual(outcome.measures?.written, ["A"]);
  });

  /*
    THE DEFAULT VARIANT'S NAME (card d39c4bd0). FAILS IF a renamed product leaves the old name on its variant; if a name
    that already matches is written again every round; if a product with two variants has one renamed; if a failed
    write is silent or stops the product.
  */
  it("the default variant's name follows the product's, and is written only when it differs", async () => {
    const run = async (
      titles: (string | null)[],
      write: () => Promise<void> = async () => {},
    ) => {
      const f = fakes({ link, found: [] });
      const writes: unknown[] = [];
      Object.assign(f.medusa, {
        listVariantTitles: async () =>
          titles.map((title, i) => ({ id: `v_${i}`, title })),
        updateVariantTitle: async (p: string, id: string, title: string) => {
          writes.push([p, id, title]);
          await write();
        },
      });
      const outcome = await f.service.project(product, now);
      assert.equal(outcome.action, "updated");
      return {
        writes,
        report: outcome.action === "updated" ? outcome.variantTitle : undefined,
      };
    };

    const stale = await run(["Old name"]);
    assert.deepEqual(stale.writes, [
      [link.medusaProductId, "v_0", product.name],
    ]);
    assert.deepEqual(stale.report, { written: true });

    const same = await run([product.name]);
    assert.deepEqual(same.writes, []);
    assert.equal(same.report, undefined);

    const two = await run(["Old name", "Other"]);
    assert.deepEqual(two.writes, []);

    const failed = await run(["Old name"], async () => {
      throw new Error("502");
    });
    assert.equal(failed.report?.written, false);
  });

  it("mertek nelkul is megnezi a valtozatokat, de ures jelentest nem ad", async () => {
    const f = fakes({ link, found: [] });
    let listazas = 0;
    Object.assign(f.medusa, {
      listVariantMeasures: async () => {
        listazas += 1;
        return [
          {
            id: "v_a",
            sku: "A",
            weight: null,
            length: null,
            width: null,
            height: null,
          },
        ];
      },
    });
    const outcome = await f.service.project(
      { ...product, variantMeasures: [] },
      now,
    );
    assert.equal(outcome.action, "updated");
    assert.equal(listazas, 1);
    assert.equal(
      outcome.action === "updated" ? outcome.measures : "x",
      undefined,
    );
  });

  /*
    ARVA MERTEK (barracuda, #1611 (a) es (b)). MI PIROSIT: egy tény nélküli érték
    nem kerül a jelentésbe; egy kézzel átírt értéket ürít; a saját, tény nélkül
    maradt értékét nem üríti; a nyilvántartás nem frissül.
  */
  it("a sajat, teny nelkul maradt erteket uriti; a kezzel atirtat es az idegent arvakent nevezi", async () => {
    const f = fakes({ link, found: [] });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantMeasures: async () => [
        {
          id: "v_a",
          sku: "A",
          weight: 250,
          length: null,
          width: null,
          height: null,
        },
        {
          id: "v_b",
          sku: "B",
          weight: 300,
          length: 10,
          width: null,
          height: null,
        },
      ],
      updateVariantMeasures: async (_p: string, id: string, patch: unknown) => {
        irasok.push([id, patch]);
      },
    });
    const outcome = await f.service.project(
      {
        ...product,
        variantMeasures: [],
        writtenMeasures: { A: { weight: 250 }, B: { weight: 250 } },
      },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.deepEqual(irasok, [["v_a", { weight: null }]]);
    assert.deepEqual(outcome.measures?.cleared, ["A.weight"]);
    assert.deepEqual(outcome.measures?.orphans, ["B.weight", "B.length"]);
    assert.deepEqual(outcome.measures?.written, []);
    assert.deepEqual(outcome.measures?.ledger, {});
  });

  it("a kiirt ertek a nyilvantartasba kerul; egy elbukott irasnal a regi marad", async () => {
    const f = fakes({ link, found: [] });
    Object.assign(f.medusa, {
      listVariantMeasures: async () => [
        {
          id: "v_a",
          sku: "A",
          weight: null,
          length: null,
          width: null,
          height: null,
        },
        {
          id: "v_b",
          sku: "B",
          weight: null,
          length: null,
          width: null,
          height: null,
        },
      ],
      updateVariantMeasures: async (_p: string, id: string) => {
        if (id === "v_b") throw new Error("validation");
      },
    });
    const outcome = await f.service.project(
      {
        ...product,
        variantMeasures: [
          { sku: "A", patch: { weight: 120 } },
          { sku: "B", patch: { weight: 90 } },
        ],
        writtenMeasures: { B: { weight: 80 } },
      },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.deepEqual(outcome.measures?.ledger, {
      A: { weight: 120 },
      B: { weight: 80 },
    });
  });
});

describe("MedusaProductProjectionService -- a valtozatok vonalkodja", () => {
  const link = { productId: "prod-os-1", medusaProductId: "prod_medusa_1" };

  it("csak az eltero kodot irja; a hianyzo es az elbukott a jelentesbe megy, a termek frissul", async () => {
    const f = fakes({ link, found: [] });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantBarcodes: async () => [
        { id: "v_a", sku: "A", ean: "4006381333931", upc: null },
        { id: "v_b", sku: "B", ean: null, upc: null },
        { id: "v_c", sku: "C", ean: null, upc: null },
      ],
      updateVariantBarcode: async (_p: string, id: string, patch: unknown) => {
        if (id === "v_c") throw new Error("unique violation");
        irasok.push([id, patch]);
      },
    });
    const outcome = await f.service.project(
      {
        ...product,
        variantBarcodes: [
          { sku: "A", field: "ean" as const, value: "4006381333931" },
          { sku: "B", field: "upc" as const, value: "036000291452" },
          { sku: "C", field: "ean" as const, value: "4260507580214" },
          { sku: "X", field: "ean" as const, value: "5999999999993" },
        ],
      },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.deepEqual(irasok, [["v_b", { upc: "036000291452" }]]);
    assert.deepEqual(
      [
        outcome.barcodes?.written,
        outcome.barcodes?.unchanged,
        outcome.barcodes?.missing,
        outcome.barcodes?.failed.map((x) => x.sku),
      ],
      [["B"], 1, ["X"], ["C"]],
    );
  });

  /*
    MEZOVALTAS (barracuda, #1591 atvetel): a masik mezo ELTERO kodja urul, kulonben
    egy valtozatnak ket kulonbozo kodja allna a boltban. MI PIROSIT: a regi upc
    ott marad az uj ean mellett (vagy forditva); egy ures masik mezot is "urit";
    a helyes kod mellett allo regi kod miatt nem ir, mert a fo mezo mar jo.
  */
  it("mezovaltasnal a masik mezo eltero kodja urul, mindket iranyban; az ures nem", async () => {
    const f = fakes({ link, found: [] });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantBarcodes: async () => [
        { id: "v_a", sku: "A", ean: null, upc: "036000291452" },
        { id: "v_b", sku: "B", ean: "4006381333931", upc: null },
        { id: "v_c", sku: "C", ean: "4260507580214", upc: "036000291452" },
        { id: "v_d", sku: "D", ean: null, upc: null },
      ],
      updateVariantBarcode: async (_p: string, id: string, patch: unknown) => {
        irasok.push([id, patch]);
      },
    });
    await f.service.project(
      {
        ...product,
        variantBarcodes: [
          { sku: "A", field: "ean" as const, value: "4006381333931" },
          { sku: "B", field: "upc" as const, value: "036000291452" },
          // a fo mezo mar jo, de mellette regi upc all: urul
          { sku: "C", field: "ean" as const, value: "4260507580214" },
          { sku: "D", field: "ean" as const, value: "5999999999993" },
        ],
      },
      now,
    );
    assert.deepEqual(irasok, [
      ["v_a", { ean: "4006381333931", upc: null }],
      ["v_b", { upc: "036000291452", ean: null }],
      ["v_c", { ean: "4260507580214", upc: null }],
      ["v_d", { ean: "5999999999993" }],
    ]);
  });

  /*
    UGYANAZ A GTIN MAS ALAKBAN (barracuda, 27732). MI PIROSIT: a 12 jegyu upc
    mellett a vezeto nullas 13 jegyu ean kivanasa irast vagy uritest okoz,
    pedig a bolt mar viseli ugyanazt a nyomtatott kodot.
  */
  it("ugyanaz a GTIN a masik mezoben, masik alakban: nincs iras, nincs urites", async () => {
    const f = fakes({ link, found: [] });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantBarcodes: async () => [
        { id: "v_a", sku: "A", ean: null, upc: "036000291452" },
        { id: "v_b", sku: "B", ean: "0036000291452", upc: "036000291452" },
      ],
      updateVariantBarcode: async (_p: string, id: string, patch: unknown) => {
        irasok.push([id, patch]);
      },
    });
    const outcome = await f.service.project(
      {
        ...product,
        variantBarcodes: [
          { sku: "A", field: "ean" as const, value: "0036000291452" },
          { sku: "B", field: "ean" as const, value: "0036000291452" },
        ],
      },
      now,
    );
    assert.deepEqual(irasok, []);
    assert.equal(
      outcome.action === "updated" && outcome.barcodes?.unchanged,
      2,
    );
  });

  it("ures listanal nem fordul a bolthoz, es nincs jelentes", async () => {
    const f = fakes({ link, found: [] });
    let kerdezte = false;
    Object.assign(f.medusa, {
      listVariantBarcodes: async () => {
        kerdezte = true;
        return [];
      },
    });
    const outcome = await f.service.project({ ...product }, now);
    assert.equal(kerdezte, false);
    assert.equal(outcome.action === "updated" && "barcodes" in outcome, false);
  });
});

/*
  AZ OMNIBUS HIVATKOZASI AR A VALTOZATOKON (V0.2, 2. szelet). MI PIROSIT: ha a kulcs nelkul is
  hivna a bolt valtozat-listajat (a kapcsolo nem kapcsol ki semmit); ha a patch mas kulcsot is
  vinne (a bolt tobbi valtozat-metaadata a boltae); ha az azonos ertek ujra kimenne; ha az ures
  ertek nem uritene a kulcsot, vagy ha uritene egy meg sem levo kulcsot; ha a hianyzo es az
  elbukott valtozat nem a jelentesbe menne, vagy a bukas megallitana a tobbit.
*/
describe("MedusaProductProjectionService -- az Omnibus hivatkozasi ar a valtozatokon", () => {
  const link = { productId: "prod-os-1", medusaProductId: "prod_medusa_1" };
  const KEY = "omnibus_lowest_price_30d";
  const value = (amount: string) =>
    JSON.stringify({ amount, currency: "huf", complete: true });

  it("kapcsolo nelkul (nincs variantOmnibus) a valtozat-listat sem kerdezi le", async () => {
    const f = fakes({ link, found: [] });
    let hivasok = 0;
    Object.assign(f.medusa, {
      listVariantMetadata: async () => {
        hivasok += 1;
        return [];
      },
      updateVariantMetadata: async () => {
        hivasok += 1;
      },
    });
    const outcome = await f.service.project(product, now);
    assert.equal(outcome.action, "updated");
    assert.equal(hivasok, 0);
    if (outcome.action === "updated") assert.equal(outcome.omnibus, undefined);
  });

  it("csak a sajat kulcsot irja, csak az eltero erteket; az ures urit; a hianyzo es az elbukott a jelentesbe megy", async () => {
    const f = fakes({ link, found: [] });
    const irasok: unknown[] = [];
    Object.assign(f.medusa, {
      listVariantMetadata: async () => [
        { id: "v_a", sku: "A", metadata: { [KEY]: value("1000"), mas: "x" } },
        { id: "v_b", sku: "B", metadata: { mas: "y" } },
        { id: "v_c", sku: "C", metadata: { [KEY]: value("900") } },
        { id: "v_d", sku: "D", metadata: null },
        { id: "v_e", sku: "E", metadata: { mas: "z" } },
      ],
      updateVariantMetadata: async (_p: string, id: string, patch: unknown) => {
        if (id === "v_d") throw new Error("boom");
        irasok.push([id, patch]);
      },
    });
    const outcome = await f.service.project(
      {
        ...product,
        variantOmnibus: [
          { sku: "A", value: value("1000") }, // ugyanaz: nem irunk
          { sku: "B", value: value("1200") }, // uj: irjuk
          { sku: "C", value: "" }, // a csokkentes veget ert: urit
          { sku: "D", value: value("700") }, // elbukik
          { sku: "E", value: "" }, // nincs mit uriteni: nem nyulunk hozza
          { sku: "X", value: value("500") }, // nincs a boltban
        ],
      },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.deepEqual(irasok, [
      ["v_b", { [KEY]: value("1200") }],
      ["v_c", { [KEY]: "" }],
    ]);
    assert.deepEqual(
      [
        outcome.omnibus?.written,
        outcome.omnibus?.cleared,
        outcome.omnibus?.unchanged,
        outcome.omnibus?.missing,
        outcome.omnibus?.failed.map((x) => x.sku),
      ],
      [["B"], ["C"], 2, ["X"], ["D"]],
    );
    assert.deepEqual(outcome.omnibus?.gaps, []);
  });

  it("ha a valtozat-lista lekerdezese elbukik, a termek akkor is frissul, es a jelentes megmondja", async () => {
    const f = fakes({ link, found: [] });
    Object.assign(f.medusa, {
      listVariantMetadata: async () => {
        throw new Error("down");
      },
    });
    const outcome = await f.service.project(
      { ...product, variantOmnibus: [{ sku: "A", value: value("1") }] },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.equal(outcome.omnibus?.failed[0]?.sku, "*");
  });

  it("a gap variant is reported by name even when nothing else happens (its key is already empty)", async () => {
    const f = fakes({ link, found: [] });
    Object.assign(f.medusa, {
      listVariantMetadata: async () => [{ id: "v_a", sku: "A", metadata: {} }],
      updateVariantMetadata: async () => {
        throw new Error("nothing should be written");
      },
    });
    const outcome = await f.service.project(
      { ...product, variantOmnibus: [{ sku: "A", value: "", gap: true }] },
      now,
    );
    assert.equal(outcome.action, "updated");
    if (outcome.action !== "updated") return;
    assert.deepEqual(outcome.omnibus?.gaps, ["A"]);
    assert.deepEqual(outcome.omnibus?.written, []);
  });
});

/**
 * A KIFUTOTT JELOLO (V4.2, kartya 9d0523fa). MI PIROSIT: ha egy inaktiv vagy nem
 * webshopos, UNAS-lapos termek NEM kapja meg; ha egy UNAS-lap nelkuli (keszulo
 * OS-) termek, egy ertekesitheto termek vagy egy mas okbol visszatartott termek
 * megkapja.
 */
describe("a kifutott termek jeloloje a metaadatban", () => {
  const now = new Date("2026-11-04T12:00:00Z");
  async function metaadat(
    overrides: Partial<ProjectableProduct>,
  ): Promise<Record<string, unknown>> {
    const f = fakes({ link: null, found: [] });
    await f.service.project({ ...product, ...overrides }, now);
    const torzs = f.createdWith[0];
    assert.ok(torzs, "a create nem futott le");
    return (torzs.metadata ?? {}) as Record<string, unknown>;
  }
  const lap = { unasProductUrl: "https://bolt.test/regi-lap" };

  it("az inaktiv es a nem webshopos, UNAS-lapos termek kifutott", async () => {
    for (const publication of [
      { ...product.publication, isActive: false },
      { ...product.publication, webshopSellable: false },
    ]) {
      const m = await metaadat({ ...lap, publication });
      assert.equal(m[DISCONTINUED_KEY], "true", JSON.stringify(publication));
    }
  });

  it("a UNAS-lap nelkuli, az ertekesitheto es a mas okbol visszatartott termek nem", async () => {
    for (const [nev, overrides] of [
      [
        "UNAS-lap nelkul",
        { publication: { ...product.publication, webshopSellable: false } },
      ],
      ["ertekesitheto", { ...lap }],
      [
        "nincs aktiv valtozat",
        {
          ...lap,
          publication: { ...product.publication, activeVariantCount: 0 },
        },
      ],
    ] as const) {
      const m = await metaadat(overrides as Partial<ProjectableProduct>);
      assert.equal(DISCONTINUED_KEY in m, false, nev);
    }
  });

  it("a kulcs a mienk: a termek visszaterese utan az osszefesules leveszi", () => {
    assert.equal(isOwnedMetadataKey(DISCONTINUED_KEY), true);
    assert.equal(DISCONTINUED_KEY, "discontinued");
  });
});

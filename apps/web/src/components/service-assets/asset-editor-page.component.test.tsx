import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  AssetDetail,
  AssetOwnerListResponse,
  Session,
} from "@acropora/types";
import http from "node:http";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { listedSelect } from "@/test/listed-option";
import { answered } from "@/test/answered";

import {
  savotMond,
  setOnLine,
} from "@/components/service/service-offline-notice.testing";

import { AssetEditorPage } from "./asset-editor-page";

/**
 * A TULAJDONOS, AKI MÁR OTT VAN, NEM ESHET KI.
 *
 * A választható tulajdonosok listája mostantól a szerviz-jelölt partnereké
 * (Balázs bejelentése, 2026-08-25: az űrlap első mezőjében webshopos vevők
 * jöttek fel). Egy MEGLÉVŐ eszköz tulajdonosa viszont lehet olyan, aki ma nem
 * lenne választható, és a mező kötelező: ha a lista nem tartalmazza, a
 * szerkesztő üres mezőt mutat, a mentés pedig vagy elakad, vagy csendben más
 * tulajdonost ír oda. Ez a fájl azt méri, hogy a szerkesztő MEGMONDJA a
 * szervernek, kit kell mindenképp visszaadnia.
 */

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const api = vi.hoisted(() => ({
  owners: vi.fn(),
  detail: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  nameCheck: vi.fn(),
}));
const suppliers = vi.hoisted(() => ({ units: vi.fn() }));
const unitsOfMeasure = vi.hoisted(() => ({ list: vi.fn() }));
const categories = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/szerviz/eszkozok/uj",
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/navigation-history", () => ({
  useReturnTo: () => ({ href: "/szerviz/eszkozok", fromWithinApp: false }),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));
vi.mock("@/lib/api/assets", () => ({ assetsApi: api }));
/**
 * A KET MASIK KLIENS IS MOCKOLVA -- ES EZ NEM OVATOSSAG, HANEM MERT VALODI
 * HIVAS MENT EL.
 *
 * Merve 2026-09-16: ez a spec HAROM `ECONNREFUSED 127.0.0.1:3000` hibat
 * hagyott maga utan, mert a `suppliersApi` nem volt mockolva. A relativ
 * `/api/...` ut a teszt-kornyezetben a `localhost:3000`-re oldodik fel: aki
 * kozben `pnpm dev`-et futtat, annak a SAJAT szerverere megy a keres.
 *
 * ES A ZOLD NEM MONDTA MEG. A hivas eredmenye egy elnyelt `catch`-be fut, a
 * teszt pedig a MEGHIUSULT hivas utani allapotot merte -- vagyis nem azt, amit
 * hitt: egy ures partnerlista ugyanugy nez ki, mint egy halott hivas.
 */
vi.mock("@/lib/api/suppliers", () => ({ suppliersApi: suppliers }));
vi.mock("@/lib/api/units-of-measure", () => ({
  unitsOfMeasureApi: unitsOfMeasure,
}));
/*
  A KATEGORIA-KLIENS IS MOCKOLVA, ugyanabbol az okbol, amit a fenti jegyzet
  leir: enelkul VALODI hivas megy a `127.0.0.1:3000` cimre, es a zold nem
  mondja meg -- egy ures kategoria-lista pontosan ugy nez ki, mint egy halott
  hivas.
*/
vi.mock("@/lib/api/asset-categories", () => ({
  assetCategoriesApi: categories,
}));
/*
  NO NETWORK IN THIS FILE (card e0ef2124; barracuda's sweep 2026-11-26): the functions list (`assetFunctionsApi.list`) went to
  localhost:3000 on every render. An empty list here; the last test below fails if any request goes out.
*/
vi.mock("@/lib/api/asset-functions", () => ({
  assetFunctionsApi: { list: vi.fn().mockResolvedValue({ items: [] }) },
}));
const outgoing = vi.spyOn(http, "request");
afterAll(() => {
  expect(
    outgoing.mock.calls.map(([target]) => {
      const to = target as unknown as { href?: string; path?: string } | string;
      return typeof to === "string" ? to : (to.href ?? to.path ?? "?");
    }),
  ).toEqual([]);
});

const session: Session = {
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "balazs@acropora.local",
    displayName: "Balázs",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};

const servicePartner = {
  type: "SUPPLIER" as const,
  id: "supplier-1",
  code: "FANK",
  displayName: "Fánk Kft.",
  isActive: true,
  addresses: [],
};

const inheritedCustomer = {
  type: "CUSTOMER" as const,
  id: "customer-9",
  code: "VEVO-9",
  displayName: "Webshopos Vevő",
  isActive: true,
  addresses: [],
  outsideServiceScope: true,
};

const asset = {
  id: "asset-1",
  assetNumber: "ESZ-0001",
  name: "Cápasuli kompresszor",
  kind: "EQUIPMENT",
  status: "ACTIVE",
  criticality: "NORMAL",
  qrToken: "qr-1",
  childCount: 0,
  updatedAt: "2026-08-25T10:00:00.000Z",
  createdAt: "2026-08-25T10:00:00.000Z",
  owner: {
    type: "CUSTOMER",
    id: "customer-9",
    code: "VEVO-9",
    displayName: "Webshopos Vevő",
  },
  ancestors: [],
  children: [],
  events: [],
  documents: [],
} as unknown as AssetDetail;

function owners(items: AssetOwnerListResponse["items"]) {
  return { items };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue({
    items: [],
    pagination: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 },
  });
  suppliers.units.mockResolvedValue({ items: [] });
  unitsOfMeasure.list.mockResolvedValue({ items: [WATT, KILOWATT] });
  categories.list.mockResolvedValue({ items: [SZIVATTYU] });
  // ALAPÉRTELMEZÉSBEN NINCS ÜTKÖZÉS: a legtöbb teszt nem a név-ütközésről
  // szól, tehát a normál, akadálytalan mentést kapja, nem a "hiba a
  // lekérdezésben, mentés mégis" kerülőutat.
  api.nameCheck.mockResolvedValue([]);
});

/** A ket teljesitmeny-egyseg, amit a valaszto kinal. */
const WATT = {
  id: "uom-w",
  code: "W",
  name: "watt",
  kind: "PERFORMANCE" as const,
  isActive: true,
  sortOrder: 0,
};
const KILOWATT = { ...WATT, id: "uom-kw", code: "kW", name: "kilowatt" };

/** A valaszto EGYETLEN aktiv kategoriaja. A kivezetett szandekosan hianyzik. */
const SZIVATTYU = {
  id: "cat-szivattyu",
  name: "Szivattyú",
  isActive: true,
  sortOrder: 0,
};

/**
 * A KIVEZETETT KATEGORIA, AMI MAR OTT ALL AZ ESZKOZON.
 *
 * Ugyanaz az alak, mint a tulajdonosnal a fajl fejlecében: a VALASZTO listaja
 * szukebb, mint ami egy MEGLEVO eszkozon allhat. A kivezetes a valasztot
 * szukiti, nem a mar rogzitett erteket tunteti el.
 *
 * MI PIROSIT: ha a `select` csak az aktiv sorokat kapja. Akkor a `value` olyan
 * azonosito, amihez nincs `option`, a bongeszo ureset mutat, es a kezelo azt
 * hiszi, nincs kategoria beallitva -- majd valaszt egyet, es egy ervenyes
 * erteket ir felul vakon. Ez a matricakod hibaja, masodszor.
 */
describe("AssetEditorPage kategória-választója", () => {
  const kivezetettel = {
    ...asset,
    categoryId: "cat-regi",
    category: "Régi világítás",
  } as unknown as AssetDetail;

  it("KONTROLL: az aktív kategória sima sorként jelenik meg", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      categoryId: "cat-szivattyu",
      category: "Szivattyú",
    } as unknown as AssetDetail);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    expect(
      await screen.findByRole("option", { name: "Szivattyú" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /kivezetett/ }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByLabelText("Kategória")).toHaveProperty(
        "value",
        "cat-szivattyu",
      ),
    );
  });

  it("a kivezetett kategória saját sort kap, megjelölve", async () => {
    api.detail.mockResolvedValue(kivezetettel);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    expect(
      await screen.findByRole("option", {
        name: "Régi világítás (kivezetett)",
      }),
    ).toBeInTheDocument();
  });

  /**
   * ES A MEZO TENYLEGESEN EZT AZ ERTEKET VISELI, nem uresen all.
   *
   * KULON ALLITAS, es nem ismetles: az `option` LETEZHET ugy is, hogy a
   * `select` erteke mellette ures marad (rossz `value`, rossz sorrend). A
   * tulajdonos-mezonel ugyanez ket allitasban all, ugyanezert.
   */
  it("a mező a kivezetett kategóriát viseli, nem üres", async () => {
    api.detail.mockResolvedValue(kivezetettel);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    await waitFor(() =>
      expect(screen.getByLabelText("Kategória")).toHaveProperty(
        "value",
        "cat-regi",
      ),
    );
  });

  /**
   * NEV NELKUL IS SOR KELETKEZIK.
   *
   * Regi mentett lapon vagy egy meg le nem toltott valaszon a nev hianyozhat.
   * Egy ures `option` ugyanolyan nema lenne, mint a hianyzo: a „Kivezetett
   * kategória" legalabb megmondja, hogy VAN ertek.
   */
  it("név nélkül is sor keletkezik, általános felirattal", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      categoryId: "cat-regi",
    } as unknown as AssetDetail);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    expect(
      await screen.findByRole("option", { name: "Kivezetett kategória" }),
    ).toBeInTheDocument();
  });
});

describe("AssetEditorPage tulajdonos-listája", () => {
  it("asks the server to keep the owner the asset already has", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    await waitFor(() => expect(api.owners).toHaveBeenCalled());
    // A HARMADIK argumentum a lényeg: enélkül a lista a szerviz-partnereké, és
    // ennek az eszköznek a tulajdonosa nem lenne benne.
    expect(api.owners.mock.calls[0]?.[2]).toEqual({
      type: "CUSTOMER",
      id: "customer-9",
    });
  });

  it("shows the inherited owner as inherited, not as an offer", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    const option = await screen.findByRole("option", {
      name: /Webshopos Vevő/,
    });
    expect(option.textContent).toMatch(/nem szerviz partner/);
    // És a mező tényleg ezt az értéket viseli, nem üresen áll.
    await waitFor(() =>
      expect(screen.getByLabelText("Partner")).toHaveProperty(
        "value",
        "CUSTOMER:customer-9",
      ),
    );
  });

  /**
   * ÚJ ESZKÖZNÉL NINCS MIT MEGTARTANI, és ez sem mindegy: ha a szerkesztő
   * ilyenkor is küldene egy tulajdonost, a szűrés mellé bekerülne egy sor, amit
   * senki nem tett oda.
   */
  it("asks for the plain service list when there is no asset yet", async () => {
    api.owners.mockResolvedValue(owners([servicePartner]));

    render(<AssetEditorPage />);

    await waitFor(() => expect(api.owners).toHaveBeenCalled());
    expect(api.owners.mock.calls[0]?.[2]).toBeNull();
    expect(api.detail).not.toHaveBeenCalled();
  });
});

/**
 * A KIUT AZ URLAP VEGEN, Balazs 2026-09-15-i designjabol.
 *
 * A kilepes eddig CSAK a lap tetejen allt, gombkent a cim mellett. A cim fole
 * kerult hivatkozaskent -- de az urlap vegen, a kitoltes utan az ember a mentes
 * MELLETT keresi, amikor meggondolja magat, es a leggorgetett allapotbol a lap
 * teteje nem latszik. Ezert all most mind a ket helyen.
 *
 * AZ ALLITAS A CELT IS MERI, NEM CSAK A LETEZEST: egy "Megsem" felirat, ami
 * sehova nem visz, pontosan ugyanugy nez ki, mint egy mukodo.
 */
describe("AssetEditorPage kiút", () => {
  it("a mentés mellett is van kiút, és oda visz, ahonnan jöttünk", async () => {
    api.owners.mockResolvedValue({ items: [] });
    render(<AssetEditorPage />);

    const megsem = await screen.findByRole("link", { name: "Mégsem" });
    expect(megsem.getAttribute("href")).toBe("/szerviz/eszkozok");
  });
});

/**
 * AZ URLAP EGYETLEN ALLAPOTBA TUD KERULNI, TEHAT ITT EGY ALLITAS A HELYES SZAM.
 *
 * A lista- es adatlapoknal ketto all (`loaded` es `empty`), mert azok ket
 * allapotba kerulhetnek. Itt a sav feltetel nelkul `form`-ot kap -- egy
 * masodik allitas nem szigor lenne, hanem DISZ: nem tudna elbukni.
 *
 * Amit ez MEGIS mer, es amiert nem elhagyhato: a `savotMond` a masik ket
 * mondat HIANYAT is allitja, tehat egy rogzult vagy elcsuszott valasztas
 * (peldaul ha valaki a lista alakjat masolna ide) ITT pirosodik ki.
 */
describe("AssetEditorPage kapcsolat nélkül", () => {
  beforeEach(() => setOnLine(false));

  afterEach(() => setOnLine(true));

  it("az űrlapon kimondja, hogy a mentés nem fog sikerülni", async () => {
    render(<AssetEditorPage />);

    expect(await savotMond("form")).toBeTruthy();
  });
});

/**
 * A MATRICAKOD A WEBES URLAPON.
 *
 * MIERT KELLETT, ES MIT NEM MER EZ A FAJL. Ket kulonbozo azonosito van: az
 * `Asset.qrToken` az ADATBAZIS alapertelmezese, tehat minden eszkoz kap egyet,
 * barhonnan is viszik fel -- az `AssetLabel` ezzel szemben az elore KINYOMTATOTT
 * matricak keszlete. A szerver oldal es a MOBIL urlap ota kesz, a webes urlapon
 * viszont egyaltalan nem volt mezo ra (merve 2026-09-16: a `labelCode` mintara
 * az `apps/web` fa alatt nulla talalat), tehat webrol felvitt eszkozhoz
 * nyomtatott matricat semmilyen uton nem lehetett rendelni.
 *
 * AZ ITTENI ALLITASOK A HIVAS TARTALMARA SZOLNAK, NEM A FOGLALASRA. Hogy a kod
 * tenyleg lefoglalodik es ketszer nem oszthato ki, azt az
 * `asset-label.integration.spec.ts` meri az adatbazison. Ha csak az allna, a mai
 * hiba akkor is zold maradna: ott a kod ELMEGY a szerverig, itt eppen az volt a
 * baj, hogy el sem indult.
 */
describe("AssetEditorPage matricakód", () => {
  beforeEach(() => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    api.create.mockResolvedValue({ ...asset, id: "asset-uj" });
    // A helyszín SUPPLIER-tulajdonosnál kötelező (lásd lent, külön describe
    // blokk) -- enélkül ezek az állítások a "kötelező helyszín" hibát
    // kapnák, nem a matricakód-ét.
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
  });

  /** A TAROLT ALAK NAGYBETUS (`AssetLabel_code_shape_check`), a bemenet
   * szandekosan megengedobb. Ha a lap a begepelt alakot kuldene, a mentes a
   * tablan bukna el, es a kezelo egy ertelmezhetetlen hibat latna. */
  it("a begépelt kódot normalizálva küldi el", async () => {
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Kompresszor");
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.type(screen.getByLabelText("Matrica kódja"), " v2196 ");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]?.labelCode).toBe("V2196");
  });

  /**
   * TESTVER-KONTROLL, ES NEM DISZ: az elso allitas AKKOR IS zold lenne, ha a
   * mezot MINDIG elkuldenenk. Az ures szoveg viszont nem "nincs matrica", hanem
   * ervenytelen kod -- a szerver `normalizeAssetLabelCode` hivasa `null`-t adna
   * ra, es a felvitel elbukna azon, hogy a kezelo NEM adott meg kodot. A
   * matrica pedig szandekosan elhagyhato (`ASSET_LABEL_REQUIRED_ON_CREATE`).
   */
  it("üres mezőnél a kulcs el sem megy", async () => {
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Kompresszor");
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]?.labelCode).toBeUndefined();
  });

  /** A ROSSZ ALAK ITT All MEG, NEM A SZERVERNEL: ugyanabbol a fuggvenybol, mint
   * a telefone es a szervere. Az allitas a MENTES ELMARADASAT is meri, nem csak
   * a mondatot -- egy hibauzenet, ami mellett a hivas megis elmegy, rosszabb a
   * semminel. */
  it("a rossz alakú kód megállítja a mentést, és megnevezi az alakot", async () => {
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Kompresszor");
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.type(screen.getByLabelText("Matrica kódja"), "ROSSZ");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    /**
     * A MEZO LEIRASA IS TARTALMAZZA AZ ALAKOT, tehat egy tag minta KET elemet
     * talal, es a `findByText` ilyenkor HIBAT dob -- nem azert, mert a
     * hibauzenet hianyzik. Merve: ez a sor elobb tag mintaval allt, es ugy
     * bukott el, hogy a javitando viselkedes kozben rendben volt.
     */
    expect(
      await screen.findByText(/^A matrica kódja egy betű és négy szám/),
    ).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
  });

  /**
   * MEGLEVO ESZKOZON IS OTT A MEZO -- ES EZ AZ ALLITAS AZ ELLENKEZOJET MONDTA.
   *
   * Itt korabban az allt, hogy a mezo szerkeszteskor NINCS ott, es az INDOKA is
   * ki volt irva: a szerver `UpdateAssetDto`-ja nem ismert `labelCode` mezot,
   * tehat a kitoltott mezo csendben elveszett volna. Az indok Balazs 2026-09-16-i
   * kerese nyoman megszunt, tehat az allitas is atirodik -- nem torlodik.
   *
   * Azert atiras es nem torles, mert a KERDES ugyanaz maradt: mi tortenik a
   * matricaval a szerkeszto lapon. Egy torolt allitas helyen senki nem latna,
   * hogy ezt valaha vegiggondoltuk.
   */
  it("meglévő eszköz szerkesztésekor OTT a mező, a MOSTANI kóddal", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({ ...asset, labelCode: "V2196" });
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const mezo = await screen.findByLabelText("Matrica kódja");
    // AZ ELOTOLTES A LENYEG, nem a mezo letezese: egy URES doboz azt allitana,
    // hogy nincs matrica, es a kezelo egy MUKODO kodot irna felul anelkul,
    // hogy latna. A szerver ezt cserekent vegre is hajtana.
    expect((mezo as HTMLInputElement).value).toBe("V2196");
  });

  /**
   * A LAP KIMONDJA, AMIT A MEZO NEM TUD MEGTENNI.
   *
   * A kiurites nem szedi le a matricat (a szerver `string`-et var, nem
   * `string | null`). Ha ezt a leiras elhallgatna, a kezelo kiurítene a mezot,
   * mentene, es azt hinne, leszedte -- kozben semmi nem tortenne. Egy nema
   * no-op rosszabb egy hibauzenetnel.
   *
   * ES A KET AG MAST MOND: a felvitelen nincs mit leszedni, ott a mondat arrol
   * szol, hogy UTOLAG is potolhato. Korabban epp az ellenkezojet allitotta
   * ("utolag ezen a lapon mar nem potolhato") -- az a mondat Balazs
   * 2026-09-16-i keresevel elavult.
   */
  it("a szerkesztő leírása kimondja, hogy a kiürítés nem szedi le", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({ ...asset, labelCode: "V2196" });
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    await screen.findByLabelText("Matrica kódja");
    expect(screen.getByText(/kiürítése nem szedi le/)).toBeTruthy();
    // TESTVER-KONTROLL: a FELVITELI ag NEM ezt mondja, es nem is mondhatja --
    // ott nincs mit leszedni. Ha a ket mondat valaha egy lenne, ez pirosodik.
    expect(
      screen.queryByText(/utólag ezen a lapon már nem pótolható/),
    ).toBeNull();
  });

  it("a szerkesztő mentése FELVISZI a beírt kódot", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    api.update.mockResolvedValue({ ...asset, labelCode: "V2196" });
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Matrica kódja"), " v2196 ");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    // A NORMALIZALT ALAK MEGY EL, nem a begepelt: a tabla megkotese csak
    // nagybetut enged, a bemenet viszont szandekosan megengedobb.
    expect(api.update.mock.calls[0]?.[2]?.labelCode).toBe("V2196");
  });

  /**
   * A TESTVER-KONTROLL, ES ENELKUL A FENTI ALLITAS SEMMIT NEM ER.
   *
   * Egy mentes, ami MINDIG kuldene a mezot, a fentin is atmenne. Ez az egy
   * mondja ki, hogy az URES mezo nem torlest jelent: a matricat ezen az uton
   * nem lehet leszedni, es egy `null` a szerveren 400-zal bukna el.
   */
  it("üres mezőnél a kulcs EL SEM megy, nem törlést küld", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({ ...asset, labelCode: "V2196" });
    api.update.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.clear(await screen.findByLabelText("Matrica kódja"));
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    /**
     * A DROTON MERUNK, NEM AZ OBJEKTUMON -- ES EZT A TESZT TANITOTTA MEG.
     *
     * Eloszor `"labelCode" in kuldott` allt itt, es PIROS lett: az
     * objektum-literal a kulcsot MINDIG kiirja, `undefined` ertekkel. A
     * `JSON.stringify` viszont eldobja, tehat a szerver NEM latja -- a
     * viselkedes helyes volt, az allitasom mert rosszat.
     *
     * A szerializalt alak a helyes merce, mert az `undefined` (kulcs eltunik)
     * es a `null` (TORLES megy fel) kozotti kulonbseg pontosan itt dol el. A
     * felviteli ut tesztje `.toBeUndefined()`-et hasznal, ami MIND A KETTOT
     * atengedi -- ez a sor szigorubb nala.
     */
    const kuldott = JSON.parse(
      JSON.stringify(api.update.mock.calls[0]?.[2] ?? {}),
    );
    expect("labelCode" in kuldott).toBe(false);
    // ES A KONTRASZT UGYANITT: egy SZOVEGES mezo ugyanattol a mozdulattol
    // `null`-t kuld. Ha ez a ket sor valaha egyet mondana, a ket szabaly
    // osszecsuszott.
    expect(kuldott.notes).toBe(null);
  });

  /*
    A KARBANTARTÁS GYAKORISÁGA FAJTÁNKÉNT (kártya c8f4ec0c). MI PIROSÍT: ha a kapcsoló és a szám nem megy fel a mentéssel; ha a
    kikapcsolt fajta nem `null`-t küld (a hiányzó mező a szerveren nem kapcsol ki semmit); ha a bekapcsolt, de érvénytelen gyakoriság átmegy.
  */
  it("a mentés a bekapcsolt fajtát hónappal küldi, a kikapcsoltat null-lal", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({ ...asset, generalIntervalMonths: 12 });
    api.update.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    // az általános már be van kapcsolva a tárolt eszközön, a megelőzőt bekapcsoljuk (alap: 1)
    const general = await screen.findByLabelText("Általános karbantartás");
    expect((general as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByLabelText("Megelőző karbantartás"));
    await user.clear(
      screen.getByLabelText("Általános karbantartás: gyakoriság (hónap)"),
    );
    await user.type(
      screen.getByLabelText("Általános karbantartás: gyakoriság (hónap)"),
      "6",
    );
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const sent = api.update.mock.calls[0]?.[2];
    expect(sent?.preventiveIntervalMonths).toBe(1);
    expect(sent?.generalIntervalMonths).toBe(6);
  });

  it("a kikapcsolt fajta null-t küld, így a szerver ki is kapcsolja", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({ ...asset, preventiveIntervalMonths: 1 });
    api.update.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.click(await screen.findByLabelText("Megelőző karbantartás"));
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const kuldott = JSON.parse(
      JSON.stringify(api.update.mock.calls[0]?.[2] ?? {}),
    );
    expect(kuldott.preventiveIntervalMonths).toBe(null);
    expect(kuldott.generalIntervalMonths).toBe(null);
  });

  /*
    A RÉGI NAPOS ALAPADATOK ELREJTÉSE (acrobot 63934): bekapcsolt fajtánál a régi "Intervallum (nap)" és a kézi "Következő karbantartás" nem érvényes, a rendszer számolja, ezért nincs a lapon; a fajták nélkül
    a régi mezők ugyanúgy ott vannak. MI PIROSÍT: ha a két régi mező a bekapcsolt fajta mellett is látszik; ha a fajta nélküli eszközön eltűnnek.
  */
  it("bekapcsolt fajtánál a régi intervallum és a kézi dátum mező nincs a lapon, kikapcsolva újra ott van", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    expect(
      await screen.findByLabelText("Karbantartási intervallum"),
    ).toBeTruthy();
    expect(screen.getAllByLabelText("Következő karbantartás").length).toBe(1);

    await user.click(screen.getByLabelText("Megelőző karbantartás"));
    expect(screen.queryByLabelText("Karbantartási intervallum")).toBeNull();
    expect(screen.queryByLabelText("Következő karbantartás")).toBeNull();

    await user.click(screen.getByLabelText("Megelőző karbantartás"));
    expect(screen.getByLabelText("Karbantartási intervallum")).toBeTruthy();
    expect(screen.getAllByLabelText("Következő karbantartás").length).toBe(1);
  });

  it("a bekapcsolt fajta érvénytelen gyakorisága megállítja a mentést", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({ ...asset, generalIntervalMonths: 12 });
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    const months = await screen.findByLabelText(
      "Általános karbantartás: gyakoriság (hónap)",
    );
    // az üresen hagyott szám a böngésző saját ellenőrzésén átmegy, ezért ezt az űrlap őrzi (a 0 és a 121 a `min`/`max` miatt a böngészőnél áll meg)
    await user.clear(months);
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    expect(
      await screen.findByText(
        "Általános karbantartás: a gyakoriság 1 és 120 közötti egész hónap legyen.",
      ),
    ).toBeTruthy();
    expect(api.update).not.toHaveBeenCalled();
  });

  it("a rossz ALAK a szerkesztő ágon is megállítja a mentést", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Matrica kódja"), "ROSSZ");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    expect(
      await screen.findByText(/^A matrica kódja egy betű és négy szám/),
    ).toBeTruthy();
    expect(api.update).not.toHaveBeenCalled();
  });
});

/**
 * A NÉV-ÜTKÖZÉS FIGYELMEZTETÉSE, A MENTÉS ELŐTT (Balázs kérése, 2026-09-23).
 *
 * MI PIROSIT: ha a felvitel a lekérdezés nélkül, vagy a lekérdezés eredményét
 * figyelmen kívül hagyva egyenesen `create`-et hívna -- ekkor az első teszt
 * zöld maradna a `nameCheck` visszaadott találata ELLENÉRE is.
 */
describe("AssetEditorPage név-ütközés figyelmeztetése", () => {
  it("találat esetén megállítja a mentést, és nem hívja a create-et", async () => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
    api.nameCheck.mockResolvedValue([
      {
        id: "asset-masik",
        owner: {
          type: "SUPPLIER",
          id: "supplier-2",
          displayName: "Másik szállító",
        },
      },
    ]);
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Homokszűrő");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() =>
      expect(
        screen.getByText("Már létezik ilyen nevű eszköz"),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText("Másik szállító")).toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  it("„Mentés mégis”-re a lekérdezés megismétlése NÉLKÜL menti", async () => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
    api.nameCheck.mockResolvedValue([
      {
        id: "asset-masik",
        owner: {
          type: "SUPPLIER",
          id: "supplier-2",
          displayName: "Másik szállító",
        },
      },
    ]);
    api.create.mockResolvedValue({ ...asset, id: "asset-uj" });
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Homokszűrő");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );
    await waitFor(() =>
      expect(
        screen.getByText("Már létezik ilyen nevű eszköz"),
      ).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "Mentés mégis" }));

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    // A LEKÉRDEZÉS NEM FUT LE ÚJRA: a felhasználó épp az imént válaszolt.
    expect(api.nameCheck).toHaveBeenCalledTimes(1);
  });

  it("„Mégsem”-re a panel eltűnik, és create-et sem hív", async () => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
    api.nameCheck.mockResolvedValue([
      {
        id: "asset-masik",
        owner: {
          type: "SUPPLIER",
          id: "supplier-2",
          displayName: "Másik szállító",
        },
      },
    ]);
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Homokszűrő");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );
    await waitFor(() =>
      expect(
        screen.getByText("Már létezik ilyen nevű eszköz"),
      ).toBeInTheDocument(),
    );

    // A "MÉGSEM" NÉV NEM EGYEDI: az űrlap alján is áll egy, ami a
    // listára visz vissza -- ez a panelen (az `Alert` `role="status"`
    // eleme) belülit keresi, `within`-nel.
    const panel = screen.getByRole("status");
    await user.click(within(panel).getByRole("button", { name: "Mégsem" }));

    expect(
      screen.queryByText("Már létezik ilyen nevű eszköz"),
    ).not.toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  /**
   * A NÉV ÁTÍRÁSA ELÉVÍTI A FIGYELMEZTETÉST -- lásd a komponens
   * `useEffect`-jét. Enélkül egy megkerült figyelmeztetés csendben érvényben
   * maradna egy már megváltozott névhez.
   */
  it("a név átírása után a gomb ismét lekérdezi az ütközést", async () => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
    api.nameCheck.mockResolvedValue([
      {
        id: "asset-masik",
        owner: {
          type: "SUPPLIER",
          id: "supplier-2",
          displayName: "Másik szállító",
        },
      },
    ]);
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    const nameField = screen.getByLabelText("Eszköz neve");
    await user.type(nameField, "Homokszűrő");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );
    await waitFor(() =>
      expect(
        screen.getByText("Már létezik ilyen nevű eszköz"),
      ).toBeInTheDocument(),
    );

    await user.type(nameField, " 2");
    expect(
      screen.queryByText("Már létezik ilyen nevű eszköz"),
    ).not.toBeInTheDocument();

    api.nameCheck.mockResolvedValue([]);
    api.create.mockResolvedValue({ ...asset, id: "asset-uj" });
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.nameCheck).toHaveBeenCalledTimes(2);
  });

  /**
   * A LEKÉRDEZÉS HIBÁJA NEM ÁLLÍTJA MEG A MENTÉST -- ez figyelmeztetés, nem
   * kapu. Ha ez elbukna, a fenti négy teszt semmit nem bizonyítana a valódi
   * hálózati hibák ellen: az összes eddigi eset a lekérdezés SIKERES
   * válaszára épült.
   */
  it("ha a lekérdezés hibázik, a mentés változatlanul lefut", async () => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
    api.nameCheck.mockRejectedValue(new Error("hálózati hiba"));
    api.create.mockResolvedValue({ ...asset, id: "asset-uj" });
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Homokszűrő");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  });
});

/**
 * A TELJESITMENY ES A MERTEKEGYSEGE EGY ADAT, KET MEZOBEN.
 *
 * A tablan CHECK all rajta, a szerver mondatot ad, az urlap pedig a mezo
 * mellett szol. Harom reteg ugyanarra a szabalyra -- es itt azt merjuk, hogy a
 * legkulso is all.
 */
describe("AssetEditorPage teljesítmény-mezője", () => {
  /**
   * A MEZOK SORRENDJE, AHOGY BALAZS KERTE 2026-09-16-AN.
   *
   * MIERT ALLITAS ES NEM IZLES: az urlap KETOSZLOPOS racs, tehat a forrasbeli
   * sorrend donti el, mi all EGYMAS MELLETT a kepernyon. A `Leltari szam`
   * korabban a `Teljesitmeny` es a `Mertekegyseg` KOZOTT allt, es ezzel ket
   * kulonbozo sorba tolta a ket mezot, amik EGY adatot alkotnak. A forrasban
   * levo komment kozben vegig azt allitotta, hogy egymas mellett vannak.
   *
   * Egy szem nelkuli olvasonak (es egy kesobbi atrendezesnek) ez a sorrend
   * lathatatlan. Ezert all itt a DOM-beli sorrendre allitas: egy uj mezo
   * bekozekelese ezt pirosra viszi, a kepernyot pedig senki nem nezi meg
   * minden PR utan.
   */
  it("a sorozatszám mellett a partner belső kódja áll, a teljesítmény mellett a mértékegység", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);
    await screen.findByLabelText("Sorozatszám");

    const sorrend = [
      "Sorozatszám",
      "Partner belső kódja",
      "Teljesítmény",
      "Mértékegység",
    ].map((nev) => screen.getByLabelText(nev));

    // `reduce` kezdoertek NELKUL: igy a ket osszehasonlitott elem tipusa nem
    // `T | undefined`, tehat a `noUncheckedIndexedAccess` nem ker felkialtojelet
    // egy olyan indexre, amirol a ciklus maga garantalja, hogy letezik.
    sorrend.reduce((elozo, kovetkezo) => {
      expect(
        elozo.compareDocumentPosition(kovetkezo) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      return kovetkezo;
    });
  });

  it("a meglévő pár BETÖLTŐDIK, nem üres mezőt mutat", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      performance: "500",
      performanceUnit: { id: "uom-w", code: "W", name: "watt" },
    });
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    const mezo = await screen.findByLabelText("Teljesítmény");
    await waitFor(() => expect((mezo as HTMLInputElement).value).toBe("500"));
    const egyseg = screen.getByLabelText("Mértékegység") as HTMLSelectElement;
    expect(egyseg.value).toBe("uom-w");
  });

  /**
   * EZ AZ AZ ALLITAS, AMIERT A `performanceUnitOptions` LETEZIK.
   *
   * A valaszto az AKTIVAKAT kinalja. Ha az eszkozon egy azota KIVEZETETT
   * egyseg all, es a lista nem tartalmazza, a legordulo az elso elemre esne
   * vissza: a kezelo megnyitja a lapot, egy szot sem ir, ment -- es a
   * mertekegyseg megvaltozik. Nemán, es pont azon az uton, ahol senki nem
   * keresi.
   */
  it("a KIVEZETETT egység is látszik, ha az eszközön az áll", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      performance: "500",
      performanceUnit: { id: "uom-regi", code: "LE", name: "lóerő" },
    });
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    // A LISTA SZANDEKOSAN NEM TARTALMAZZA: ezt meri az allitas.
    unitsOfMeasure.list.mockResolvedValue({ items: [WATT, KILOWATT] });

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    const egyseg = (await screen.findByLabelText(
      "Mértékegység",
    )) as HTMLSelectElement;
    await waitFor(() => expect(egyseg.value).toBe("uom-regi"));
    expect([...egyseg.options].map((option) => option.value)).toContain(
      "uom-regi",
    );
  });

  it("szám mértékegység nélkül NEM megy el, és megmondja, miért", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    const user = userEvent.setup();
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    await user.type(await screen.findByLabelText("Teljesítmény"), "500");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await screen.findByText(/Válassz mértékegységet/);
    // A LENYEG A MASODIK ALLITAS: nem elég, hogy szol -- NEM is szabad
    // elkuldenie. Egy orzo, ami szol de atengedi a mentest, nem orzo.
    expect(api.update).not.toHaveBeenCalled();
  });

  it("a tizedesvesszőt pontra fordítva küldi el", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.update.mockResolvedValue({ ...asset, id: "asset-1" });

    const user = userEvent.setup();
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    await user.type(await screen.findByLabelText("Teljesítmény"), "0,5");
    await user.selectOptions(screen.getByLabelText("Mértékegység"), "uom-w");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalled());
    // MERVE a valodi `Prisma.Decimal`-on: a `"0,5"` DOB, es abbol 500 lenne.
    expect(api.update.mock.calls[0]?.[2]).toMatchObject({
      performance: "0.5",
      performanceUnitId: "uom-w",
    });
  });

  /**
   * A TORLES CSAK EGYUTT MEGY -- es a `null` ITT torlest jelent, a
   * matricakoddal ELLENTETBEN.
   */
  it("a két mező kiürítve EGYÜTT törli a párt", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      performance: "500",
      performanceUnit: { id: "uom-w", code: "W", name: "watt" },
    });
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.update.mockResolvedValue({ ...asset, id: "asset-1" });

    const user = userEvent.setup();
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    await user.clear(await screen.findByLabelText("Teljesítmény"));
    await user.selectOptions(screen.getByLabelText("Mértékegység"), "");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]?.[2]).toMatchObject({
      performance: null,
      performanceUnitId: null,
    });
  });
});

/**
 * A HIBA ES AZ URES TORZSADAT NEM UGYANAZ -- ES EDDIG UGYANUGY NEZETT KI.
 *
 * A mertekegyseg-legordulo mind a ket esetben csak a "Nincs megadva" sort
 * kinalja, es a kezelo abbol azt olvassa ki, hogy nincs mertekegyseg -- nem
 * azt, hogy most nem tudtuk lekerdezni. Offline ez lenne az ALAPHELYZET.
 *
 * A HAROM ALLITAS EGYUTT ER VALAMIT: az elso azt meri, hogy a hiba LATSZIK, a
 * masodik azt, hogy az URES eredmeny NEM ad hamis riasztast, a harmadik azt,
 * hogy a sajat lemondasunk nem szamit hibanak. Barmelyik nelkul a tobbi egy
 * olyan komponensen is teljesulne, ami mindig (vagy soha) kiirja.
 */
describe("a mértékegységek hibája megkülönböztethető az ürestől", () => {
  const UZENET = /A mértékegységek most nem tölthetők be/;

  it("HIBÁNÁL kiírja, hogy nem tölthetők be", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner]));
    unitsOfMeasure.list.mockRejectedValue(new Error("hálózati hiba"));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    expect(await screen.findByText(UZENET)).toBeTruthy();
  });

  it("ÜRES törzsadatnál NEM ír ki semmit", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner]));
    unitsOfMeasure.list.mockResolvedValue({ items: [] });

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    /*
      A RENDERRE VARUNK, NEM A HIVASRA (26162440).

      A `waitFor(... api.owners called)` arra vart, hogy a LEHIVAS
      megtortenjen. A tagado allitas viszont a KEPERNYOROL szol, es a render
      elott MINDEN null -- tehat trivialisan atment volna akkor is, ha az
      uzenet kesobb megjelenik. Itt semmilyen kontroll nem kovette, tehat a
      teszt CSENDBEN maradt zold.
    */
    expect(await screen.findByLabelText("Partner")).toBeTruthy();
    expect(screen.queryByText(UZENET)).toBeNull();
  });

  it("a saját LEMONDÁSUNK nem hiba", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner]));
    unitsOfMeasure.list.mockRejectedValue(
      new DOMException("megszakítva", "AbortError"),
    );

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    // UGYANAZ, MINT FENT: a renderre varunk, es csak azutan allitunk hianyt.
    expect(await screen.findByLabelText("Partner")).toBeTruthy();
    expect(screen.queryByText(UZENET)).toBeNull();
  });
});

/**
 * A "MAT KÓD" FELIRAT MÁSODSZOR VÁLTOZOTT MEG UGYANAZON A NAPON (2026-09-23).
 *
 * Balázs 18:59-kor eldöntötte, hogy az electricalCode mező felirata "FP /
 * Elektromos" legyen -- "MAT kód" csak az LSS-lapok forrás-oszlopneve, a
 * Biodom lapjai "FP kód"-ot használnak, és a mai rögzített eszközök mind a
 * Biodom területéről valók. Ez az állítás NEM csak azt méri, hogy az új
 * felirat ott van, hanem azt is, hogy a régi SEHOL nem maradt -- egy
 * kimaradt előfordulás enélkül zölden menne át.
 */
describe("AssetEditorPage electricalCode felirata", () => {
  it("az új felirat (FP / Elektromos) látszik, a régi (MAT kód) sehol", async () => {
    api.detail.mockResolvedValue(asset);
    api.owners.mockResolvedValue(owners([servicePartner]));

    render(<AssetEditorPage assetId="asset-1" />);

    await answered(api.detail, api.owners);

    expect(await screen.findByLabelText("FP / Elektromos")).toBeTruthy();
    expect(screen.queryByLabelText("MAT kód (elektromos)")).toBeNull();
    expect(screen.queryByText(/MAT kód/)).toBeNull();
  });
});

/**
 * SZERVIZ PARTNER TULAJDONOSNÁL AZ ALEGYSÉG KÖTELEZŐ.
 *
 * A mai felvitel (a döntés előtt) opcionálisnak kezelte ezt a mezőt, és a
 * mentés a szerver `NOT NULL` megkötésébe futott volna nyers hibával. Balázs
 * döntése (message_id 1552018256280162385, "1 legyen kotelezo") után a lap
 * a KÜLDÉS ELŐTT jelez, ugyanazzal a szabállyal, mint a szerver
 * (`assetDepartmentPresenceRefusal`).
 */
describe("AssetEditorPage helyszín kötelezősége", () => {
  beforeEach(() => {
    api.owners.mockResolvedValue(owners([servicePartner]));
    api.create.mockResolvedValue({ ...asset, id: "asset-uj" });
  });

  it("SUPPLIER tulajdonosnál helyszín nélkül a mentés el sem megy", async () => {
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Kompresszor");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    expect(
      await screen.findByText(
        "Szerviz partner eszközéhez helyszín megadása kötelező.",
      ),
    ).toBeTruthy();
    expect(api.create).not.toHaveBeenCalled();
  });

  /**
   * TESTVÉR-KONTROLL: a fenti állítás akkor is zöld lenne, ha a mentés
   * SUPPLIER tulajdonosnál MINDIG el lenne utasítva -- ez bizonyítja, hogy a
   * feltétel valóban a helyszín HIÁNYÁN múlik, nem a tulajdonos típusán.
   */
  it("kontroll: helyszín kiválasztva a mentés elmegy, a departmentId benne van", async () => {
    suppliers.units.mockResolvedValue({
      items: [
        { id: "department-1", name: "Biodóm", parentId: null, code: "BIO" },
      ],
    });
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "SUPPLIER:supplier-1"),
      "SUPPLIER:supplier-1",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Kompresszor");
    await user.selectOptions(
      await listedSelect("Helyszín", "department-1"),
      "department-1",
    );
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]?.departmentId).toBe("department-1");
  });

  /** CUSTOMER-TULAJDONOSNÁL A MEZŐ EL SEM ÉRHETŐ, tehát a szabály rá nem
   * vonatkozhat -- ezt a `CUSTOMER_OWNER` fedi (lásd a szerver oldalát). */
  it("CUSTOMER tulajdonosnál a mentés helyszín nélkül is elmegy", async () => {
    api.owners.mockResolvedValue(owners([inheritedCustomer]));
    const user = userEvent.setup();
    render(<AssetEditorPage />);

    await user.selectOptions(
      await listedSelect("Partner", "CUSTOMER:customer-9"),
      "CUSTOMER:customer-9",
    );
    await user.type(screen.getByLabelText("Eszköz neve"), "Kompresszor");
    await user.click(
      screen.getByRole("button", { name: "Eszköz létrehozása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]?.departmentId).toBeUndefined();
  });
});

/*
  A SZÜLŐESZKÖZ A SZERKESZTŐN (Balázs, 2026-10-02 07:38 UTC; acrobot 26045).
  MI PIROSÍT: ha a lista nem zárná ki az eszközt és a leszármazottait; ha nem
  a helyszínre szűkítene (a régi „első száz” lista); ha a mostani szülő, amit
  a lista nem hoz, nem látszana kiválasztva (a mező „Önálló”-t mutatna,
  miközben a mentés a régi szülőt küldené).
*/
describe("AssetEditorPage szülőeszköz-választója", () => {
  const withParent = {
    ...asset,
    owner: {
      type: "SUPPLIER",
      id: servicePartner.id,
      code: servicePartner.code,
      displayName: servicePartner.displayName,
    },
    unit: { id: "unit-7", label: "A11" },
    parent: {
      id: "asset-parent",
      assetNumber: "ESZ-0099",
      name: "Gépház szivattyú",
      kind: "EQUIPMENT",
      status: "ACTIVE",
    },
  } as unknown as AssetDetail;

  it("asks for the unit's assets without itself and its subtree", async () => {
    api.detail.mockResolvedValue(withParent);
    api.owners.mockResolvedValue(owners([servicePartner]));
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);
    await waitFor(() =>
      expect(
        api.list.mock.calls.some(
          ([, query]) =>
            (query as URLSearchParams).get("excludeSubtreeOf") === "asset-1" &&
            (query as URLSearchParams).get("departmentId") === "unit-7",
        ),
      ).toBe(true),
    );
  });

  it("asks for 500 at once, and says so when there are more", async () => {
    api.detail.mockResolvedValue(withParent);
    api.owners.mockResolvedValue(owners([servicePartner]));
    api.list.mockResolvedValue({
      items: [
        {
          id: "asset-9",
          assetNumber: "ESZ-0900",
          name: "Növényvályú 1",
          kind: "EQUIPMENT",
          status: "ACTIVE",
        },
      ],
      pagination: { page: 1, pageSize: 500, totalItems: 640, totalPages: 2 },
    });
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);
    expect(
      await screen.findByText(
        "640 találatból az első 1 látszik. Szűkíts helyszínre vagy keresővel.",
      ),
    ).toBeInTheDocument();
    expect(
      api.list.mock.calls.some(
        ([, query]) => (query as URLSearchParams).get("pageSize") === "500",
      ),
    ).toBe(true);
  });

  it("shows the current parent chosen even when the list does not bring it", async () => {
    api.detail.mockResolvedValue(withParent);
    api.owners.mockResolvedValue(owners([servicePartner]));
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);
    const select = (await screen.findByLabelText(
      "Szülőeszköz",
    )) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("asset-parent"));
    expect(
      screen.getByRole("option", { name: "Gépház szivattyú (ESZ-0099)" }),
    ).toBeInTheDocument();
  });
});

/**
 * AZ ARAMFELVETEL ES A BEKOTES (Balazs, 2026-10-21, kanban 541e2716).
 *
 * Ket dolgot merunk: a mezok ott vannak, ahol Balazs kerte (az "Aramfelvetel"
 * a regi "Fogyasztas" helyen, a "Bekotes" az "eredeti bejegyzes" ALATT), es a
 * mentes a DROTON a helyes alakot kuldi -- szoveg, nem szam, es az urites
 * `null` (torles), mert a bekotes ures is lehet.
 */
describe("AssetEditorPage áramfelvétele és bekötése", () => {
  it("a betöltött értékeket mutatja, a régi „Fogyasztás” mező nincs többé", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({
      ...asset,
      currentDraw: "6,15/5,5",
      phaseConnection: "PHASE_3",
      powerConsumptionRaw: "0,75 kW",
    } as unknown as AssetDetail);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    expect(await screen.findByLabelText("Áramfelvétel")).toHaveProperty(
      "value",
      "6,15/5,5",
    );
    await waitFor(() =>
      expect(screen.getByLabelText("Bekötés")).toHaveProperty(
        "value",
        "PHASE_3",
      ),
    );
    expect(
      screen.getByLabelText("Fogyasztás (eredeti bejegyzés)"),
    ).toHaveProperty("value", "0,75 kW");
    // A régi, számként vezetett mező nem maradhat meg a felületen.
    expect(screen.queryByLabelText("Fogyasztás")).toBeNull();
    expect(
      screen
        .getAllByRole("option", { name: /fázis/ })
        .map((option) => option.textContent),
    ).toEqual(["I fázis", "III fázis"]);
  });

  it("a Bekötés az eredeti bejegyzés ALATT áll, az Áramfelvétel fölötte", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const aram = await screen.findByLabelText("Áramfelvétel");
    const eredeti = screen.getByLabelText("Fogyasztás (eredeti bejegyzés)");
    const bekotes = screen.getByLabelText("Bekötés");
    const kovetkezik = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(aram.compareDocumentPosition(eredeti) & kovetkezik).toBeTruthy();
    expect(eredeti.compareDocumentPosition(bekotes) & kovetkezik).toBeTruthy();
  });

  it("a mentés szövegként küldi az áramfelvételt és a bekötés kódját", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    api.update.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Áramfelvétel"), " 6,15/5,5 ");
    await user.selectOptions(screen.getByLabelText("Bekötés"), "III fázis");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const kuldott = api.update.mock.calls[0]?.[2];
    expect(kuldott?.currentDraw).toBe("6,15/5,5");
    expect(kuldott?.phaseConnection).toBe("PHASE_3");
    // A régi kulcs el sem mehet: a szerver kivezette.
    expect("powerConsumption" in (kuldott ?? {})).toBe(false);
  });

  it("az üres mező törlést küld: a bekötés és az áramfelvétel is null", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({
      ...asset,
      currentDraw: "3",
      phaseConnection: "PHASE_1",
    } as unknown as AssetDetail);
    api.update.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.clear(await screen.findByLabelText("Áramfelvétel"));
    await user.selectOptions(screen.getByLabelText("Bekötés"), "");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const kuldott = JSON.parse(
      JSON.stringify(api.update.mock.calls[0]?.[2] ?? {}),
    );
    expect(kuldott.currentDraw).toBe(null);
    expect(kuldott.phaseConnection).toBe(null);
  });
});

/**
 * A MEZO MELLETT KIIRT EGYSEG (Kelecsenyi Ferenc kerese, 2026-10-21): az
 * Aramfelvetel mellett "A", a Fogyasztas (eredeti bejegyzes) mellett "kW".
 */
describe("AssetEditorPage mezők egysége", () => {
  it("az egység a mező mellett áll, a mezővel egy sorban", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const aram = await screen.findByLabelText("Áramfelvétel");
    const fogyasztas = screen.getByLabelText("Fogyasztás (eredeti bejegyzés)");
    const aramEgyseg = aram.closest("div.flex")?.querySelector("span");
    const fogyasztasEgyseg = fogyasztas
      .closest("div.flex")
      ?.querySelector("span");
    expect(aramEgyseg?.textContent).toBe("A");
    expect(fogyasztasEgyseg?.textContent).toBe("kW");
  });

  it("az egység nem kerül a mentett értékbe", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    api.update.mockResolvedValue(asset);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.type(await screen.findByLabelText("Áramfelvétel"), "6,15/5,5");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0]?.[2]?.currentDraw).toBe("6,15/5,5");
  });

  /**
   * A perjeles Fogyasztás mellett NEM áll kW (acrobot döntése, barracuda
   * észrevétele): a megjelenítés sem írja ki, a mező melletti egység se
   * állítsa. Az Áramfelvételnél a perjeles alak is kap A-t.
   */
  it("perjeles fogyasztás mellett nincs kW, az áramfelvétel mellett marad az A", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({
      ...asset,
      currentDraw: "6,15/5,5",
      powerConsumptionRaw: "6,15/5,5",
    } as unknown as AssetDetail);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const aram = await screen.findByLabelText("Áramfelvétel");
    await waitFor(() => expect(aram).toHaveProperty("value", "6,15/5,5"));
    const fogyasztas = screen.getByLabelText("Fogyasztás (eredeti bejegyzés)");
    expect(aram.closest("div.flex")?.querySelector("span")?.textContent).toBe(
      "A",
    );
    expect(fogyasztas.closest("div.flex")?.querySelector("span")).toBeNull();
  });

  it("tiszta számnál a kW látszik", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue({
      ...asset,
      powerConsumptionRaw: "1,5",
    } as unknown as AssetDetail);
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const fogyasztas = await screen.findByLabelText(
      "Fogyasztás (eredeti bejegyzés)",
    );
    await waitFor(() => expect(fogyasztas).toHaveProperty("value", "1,5"));
    expect(
      fogyasztas.closest("div.flex")?.querySelector("span")?.textContent,
    ).toBe("kW");
  });
});

describe("AssetEditorPage visszalépés", () => {
  it("a nyíl az eszközök listájára visz, a közös nyíl-linkkel", async () => {
    api.detail.mockResolvedValue(asset as unknown as AssetDetail);
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));

    render(<AssetEditorPage assetId="asset-1" />);

    const back = await screen.findByRole("link", { name: "Eszközök" });
    expect(back.getAttribute("href")).toBe("/szerviz/eszkozok");
  });
});

/**
 * EGY MENTÉS (Picasso 3.20-a): az adatlap oldalsávja már nem ír, tehát a státusz, a következő karbantartás és a belső
 * megjegyzés csak itt módosítható. Ami pirosra fordítja: ha a szerkesztő mentése bármelyiket nem viszi el, vagy kettéválik.
 */
describe("AssetEditorPage: a státusz a többi adattal egy mentésben", () => {
  it("a státusz és a belső megjegyzés egy frissítésben megy el, a többi mezővel együtt", async () => {
    api.owners.mockResolvedValue(owners([servicePartner, inheritedCustomer]));
    api.detail.mockResolvedValue(asset);
    api.update.mockResolvedValue({ ...asset, status: "IN_REPAIR" });
    render(<AssetEditorPage assetId="asset-1" />);
    await answered(api.detail, api.owners);

    const user = userEvent.setup();
    await user.selectOptions(
      await screen.findByLabelText("Eszköz státusza"),
      "IN_REPAIR",
    );
    await user.type(screen.getByLabelText("Belső megjegyzés"), "szűrőcsere");
    await user.click(
      screen.getByRole("button", { name: "Módosítások mentése" }),
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const body = api.update.mock.calls[0]?.[2];
    expect([body?.status, body?.notes, body?.name]).toEqual([
      "IN_REPAIR",
      "szűrőcsere",
      asset.name,
    ]);
  });
});

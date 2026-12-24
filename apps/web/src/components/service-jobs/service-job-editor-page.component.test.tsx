import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Session,
  WorksheetSelectablePartnerListResponse,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answered } from "@/test/answered";
import { listedSelect } from "@/test/listed-option";

import {
  savotMond,
  setOnLine,
} from "@/components/service/service-offline-notice.testing";
import { ApiError } from "@/lib/api/client";
import { ServiceJobEditorPage } from "./service-job-editor-page";

const api = vi.hoisted(() => ({
  create: vi.fn(),
  uploadDocument: vi.fn(),
  updateFields: vi.fn(),
  setAssignees: vi.fn(),
}));
const contracts = vi.hoisted(() => ({ list: vi.fn() }));
const orders = vi.hoisted(() => ({ createContractJob: vi.fn() }));
/**
 * AZ ESZKOZ-VEGPONT IS MOCKOT KAP, ES EZ NEM TELJESSEG-KEDVEERT VAN.
 *
 * A lap az eszkoz-valasztot a `JobAssetPicker`-en at rajzolja, az pedig a
 * `@/lib/api/assets`-et hivja -- egy MASIK modult, mint amit a lap maga
 * importal. Mock nelkul a hivas VALODI `fetch` lett, a relativ `/api` elotag
 * pedig a futtato dokumentum-cimehez oldodik fel.
 *
 * MERVE 2026-09-15: `document.location.href` = `http://localhost:3000/`, tehat
 * a keres cime `http://localhost:3000/api/assets` -- A NEXT DEV SZERVER PORTJA.
 *
 * Ket kovetkezmenye volt, es a masodik a rosszabb:
 *   - ahol semmi nem figyel (CI, es a legtobb gep), a hivas ECONNREFUSED-del
 *     elhal, a valaszto a HIBA-agara esik, es minden ilyen futas egy
 *     elromlott valasztot rajzol -- csendben, mert egyik allitas sem nezi;
 *   - ahol viszont EPP FUT a `pnpm dev`, ott VALODI keres megy a fejleszto
 *     sajat szerverere. A teszt viselkedese igy nem a kodtol fugg, hanem
 *     attol, mi fut meg a gepen.
 */
const assets = vi.hoisted(() => ({ list: vi.fn(), maintenanceStart: vi.fn() }));

const sheets = vi.hoisted(() => ({
  selectablePartners: vi.fn(),
  departments: vi.fn(),
  assignableUsers: vi.fn(),
}));
const navigation = vi.hoisted(() => ({
  push: vi.fn(),
  params: new URLSearchParams(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

// the form stands in the Pilot theme root now (the shared form scaffold), which loads a local font
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
  useSearchParams: () => navigation.params,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/lib/api/service-jobs", () => ({ serviceJobsApi: api }));
vi.mock("@/lib/api/worksheets", () => ({ worksheetsApi: sheets }));
vi.mock("@/lib/api/assets", () => ({ assetsApi: assets }));
vi.mock("@/lib/api/contracts", () => ({ contractsApi: contracts }));
vi.mock("@/lib/api/maintenance-orders", () => ({
  maintenanceOrdersApi: orders,
}));

function sessionAs(role: Session["user"]["role"]): Session {
  return {
    id: "session-1",
    token: "token-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "user-sanyi",
      email: "sanyi@acropora.local",
      displayName: "Szerelő Sándor",
      nickname: "Sanyi",
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

/**
 * A VALASZTO A SZERVIZPARTNEREKET KINALJA, nem a vevoket (Balazs dontese,
 * 2026-09-03). A fixtura ezert a `selectable-partners` valaszanak alakjaban all,
 * es TELJES tipussal: egy `as unknown as` epp azt az egy ellenorzest kapcsolna
 * ki, amiert a varrat letezik.
 */
const partnerList: WorksheetSelectablePartnerListResponse = {
  items: [
    {
      customerId: "vevo-1",
      name: "Fővárosi Állat- És Növénykert",
      partnerCode: "FANK",
    },
  ],
};

describe("ServiceJobEditorPage", () => {
  beforeEach(() => {
    auth.session = sessionAs("SERVICE");
    api.uploadDocument.mockReset().mockResolvedValue([]);
    navigation.params = new URLSearchParams();
    assets.maintenanceStart.mockReset();
    /*
      AZ ESZKOZ-LISTA ALAPBOL URES, DE LETEZIK. A valaszto csak helyszin
      valasztasa utan hiv; ha a dupla nem adna valaszt, a `response.items`
      dobna, es a valaszto ugyanugy a HIBA-agara esne, mint mock nelkul --
      csak akkor mar csendben, halozati zaj nelkul. Az az allapot rosszabb
      lenne a mainal, mert semmi nem arulna el.
    */
    assets.list.mockReset().mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 },
    });
    /*
      A VALASZTHATO KOLLEGAK MOCKJA MINDIG ALL, akkor is, ha az adott allitas
      nem delegal. A `useAssignableUsers` a `canManage` agon AZONNAL hiv, es
      egy hianyzo dupla nem "ures listat" adna, hanem a komponens indulasat
      vinne el.
    */
    sheets.assignableUsers.mockReset().mockResolvedValue({
      items: [
        { id: "user-sanyi", name: "Sanyi" },
        { id: "user-eva", name: "Éva" },
      ],
    });
    api.create.mockReset().mockResolvedValue({
      id: "job-uj",
      jobNumber: "HJ-2026-009",
    });
    sheets.selectablePartners.mockReset().mockResolvedValue(partnerList);
    // A HELYSZIN-LISTA ALAPBOL URES: a legtobb allitas nem rola szol, es egy
    // ures lista ott a mai valosag is. Amelyik allitas a helyszinrol szol, az
    // sajat valaszt ad.
    sheets.departments.mockReset().mockResolvedValue({ items: [] });
    navigation.push.mockReset();
  });

  /**
   * A KÉT KIÚT KÜLÖN ÁLL, ÉS NEM HELYETTESÍTIK EGYMÁST.
   *
   * A láblécben álló „Mégsem" akkor kell, ha valaki végigolvasta az űrlapot; a
   * cím fölötti hivatkozás akkor, ha rossz lapra jött, és nem akar végiggörgetni
   * a mezők mellett. Egy állítás, ami csak az egyiket méri, zöld maradna akkor
   * is, ha a másik eltűnik - és a hiányt épp az venné észre, akinek kellett
   * volna.
   */
  it("a cím fölött és a gombsorban is van kiút, és nem ugyanaz", async () => {
    navigation.push.mockReset();
    render(<ServiceJobEditorPage />);
    await screen.findByText("Kinek és hol?");

    // a bal felső nyíl-link (a közös visszalépés, picasso R12) és a Mégse (a gombsorban) két külön vezérlő, ugyanoda visznek
    const fentre = screen.getByRole("link", { name: "Hibajegyek" });
    const megse = screen.getByRole("button", { name: "Mégse" });
    expect(fentre).not.toBe(megse);
    expect(fentre.getAttribute("href")).toBe("/szerviz/hibajegyek");
    fireEvent.click(megse);
    expect(navigation.push.mock.calls).toEqual([["/szerviz/hibajegyek"]]);
  });

  /*
    A KARBANTARTÁSI LAP ŰRLAPJA SAJÁT NEVÉN ÁLL (UI-áttekintés, Single-page P1, 2026-11-03): a
    /szerviz/karbantartas/uj eddig az "Új hibajegy" címet és a hibajegy-listára vivő kiutakat mutatta.
    MI PIROSÍT: ha a karbantartási űrlap címe újra "Új hibajegy", vagy ha a kilépés (fent és a láblécben)
    a hibajegy-listára vezet; és ha a hibajegy-űrlap megváltozna.
  */
  it("a karbantartási űrlap a saját nevét és a saját listáját mutatja", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await screen.findByText("Kinek és hol?");

    expect(
      screen.getByRole("heading", { name: "Új karbantartási lap" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Új hibajegy" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Karbantartás" }).getAttribute("href"),
    ).toBe("/szerviz/karbantartas");
    fireEvent.click(screen.getByRole("button", { name: "Mégse" }));
    expect(navigation.push).toHaveBeenLastCalledWith("/szerviz/karbantartas");
  });

  /*
    A KARBANTARTÁS SZAVAI (Balázs 2026-11-18 11:31: "a karbantartásnak semmi köze a hibajegyekhez"; a stage-végigjárás találta, acrobot 56068): a karbantartási űrlap a hibajegy
    szavait használta ("Hibajegy megnyitása", "A hiba leírása", "Mi a baj?", "értesítést kapnak a jegyről"), és a létrehozás után a hibajegyek útvonalára vitt. MI PIROSÍT: ha a
    karbantartási űrlap bármely szövegében újra megjelenik a "jegy" szó; ha a gomb nem "Karbantartási lap megnyitása"; ha a címke újra "Mi a baj?"; ha a létrehozás után nem a
    karbantartási lap útvonalára visz; és ha a hibajegy-űrlap szavai megváltoznak.
  */
  it("a karbantartási űrlap egyetlen szövegében sincs hibajegy-szó, a gomb és a címke a karbantartásé", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await screen.findByText("Kinek és hol?");

    const leftover = (document.body.textContent ?? "").match(
      /.{0,30}(hiba|(?<![a-zé])jegy).{0,30}/i,
    )?.[0];
    if (leftover) throw new Error(`LEFTOVER<<${leftover}>>`);
    expect(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    ).toBeTruthy();
    expect(screen.getByLabelText(/^Mi a feladat\?/)).toBeTruthy();
    expect(screen.queryByLabelText(/^Mi a baj\?/)).toBeNull();
    expect(screen.getByText("Mi a munka?")).toBeTruthy();
  });

  it("a karbantartási lap létrehozása után a karbantartási lap útvonalára visz", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    fireEvent.change(await screen.findByLabelText(/^Mi a feladat\?/), {
      target: { value: "Havi szűrőtisztítás" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    fireEvent.change(screen.getByLabelText(/^Karbantartás fajtája/), {
      target: { value: "PREVENTIVE" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-uj",
      ),
    );
  });

  /*
    A KARBANTARTÁS FAJTÁJA (kártya c8f4ec0c): a lapon megelőző vagy általános, és a létrehozás a kiválasztottat küldi. MI PIROSÍT: ha a
    választó eltűnik; ha a fajta nélküli lap elmegy; ha a kiválasztott fajta nem kerül a kérésbe; ha a hibajegy-űrlap is megkapja.
  */
  it("a karbantartási lap a kiválasztott fajtával jön létre, fajta nélkül nem megy el", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    api.create.mockResolvedValue({ id: "job-uj", jobNumber: "KB-2026-001" });
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    fireEvent.change(await screen.findByLabelText(/^Mi a feladat\?/), {
      target: { value: "Éves általános" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    const kindSelect = screen.getByLabelText(/^Karbantartás fajtája/);
    expect(
      Array.from((kindSelect as HTMLSelectElement).options).map(
        (option) => option.textContent,
      ),
    ).toEqual([
      "Válassz fajtát",
      "Megelőző karbantartás",
      "Általános karbantartás",
    ]);

    // fajta nélkül a mentés nem indul
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    expect(api.create).not.toHaveBeenCalled();

    fireEvent.change(kindSelect, { target: { value: "GENERAL" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]![1]).toMatchObject({
      kind: "MAINTENANCE",
      maintenanceKind: "GENERAL",
    });
  });

  /*
    A KARBANTARTÁS INDÍTÁSA AZ ESZKÖZBŐL (kártya c8f4ec0c): az `?assetId=&kind=` előtölti a partnert, a helyszínt, az eszközt és a fajtát; a sorrend kötött (a partnerváltás
    a helyszínt, a helyszínváltás az eszközöket nullázza). MI PIROSÍT: ha a partner, a helyszín vagy az eszköz kimarad a kérésből; ha az URL fajtája nem nyer a javasolttal szemben;
    ha az előtöltés nélküli űrlap is hív; ha a nem választható partner csendben marad.
  */
  const startOf = (over: Record<string, unknown> = {}) => ({
    assetId: "asset-9",
    assetNumber: "ESZ-0009",
    assetName: "Külső szűrő",
    partner: {
      customerId: "vevo-1",
      name: "Fővárosi Állat- És Növénykert",
      partnerCode: "FANK",
    },
    departmentId: "unit-1",
    suggestedKind: "PREVENTIVE",
    ...over,
  });
  const nagyFokamedence = {
    id: "unit-1",
    parentId: null,
    code: "NAG",
    name: "Nagy fókamedence",
    isActive: true,
  };

  it("az eszközből indítva a partner, a helyszín, az eszköz és a fajta előtöltődik, és a kérés ezt küldi", async () => {
    navigation.params = new URLSearchParams("assetId=asset-9&kind=GENERAL");
    assets.maintenanceStart.mockResolvedValue(startOf());
    sheets.departments.mockResolvedValue({ items: [nagyFokamedence] });
    // az eszköz a helyszín listáján áll: a kijelölését a jelölőnégyzet mutatja, tehát a teszt arra vár, nem az időzítésre
    assets.list.mockResolvedValue({
      items: [
        {
          id: "asset-9",
          assetNumber: "ESZ-0009",
          name: "Külső szűrő",
          kind: "EQUIPMENT",
          status: "ACTIVE",
          criticality: "NORMAL",
          owner: {
            type: "SUPPLIER",
            id: "sup-1",
            code: "P-001",
            displayName: "Fővárosi Állat- És Növénykert",
          },
        },
      ],
      pagination: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1 },
    });
    api.create.mockResolvedValue({ id: "job-uj", jobNumber: "KT-2026-001" });
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);

    // a lánc (partner, helyszínek, helyszín) egymás után késő válaszokra vár: a keresés ideje a terhelt futón is elég hosszú
    expect(
      await screen.findByText(
        "Fővárosi Állat- És Növénykert",
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    await waitFor(
      () =>
        expect(
          (screen.getByLabelText(/^Karbantartás fajtája/) as HTMLSelectElement)
            .value,
        ).toBe("GENERAL"),
      { timeout: 5000 },
    );
    await waitFor(
      () =>
        expect(
          (document.getElementById("hibajegy-helyszin") as HTMLSelectElement)
            .value,
        ).toBe("unit-1"),
      { timeout: 5000 },
    );
    expect(
      (screen.getByLabelText(/^Mi a feladat\?/) as HTMLInputElement).value,
    ).toBe("Általános karbantartás: Külső szűrő");
    await waitFor(
      () =>
        expect(
          (
            screen.getByRole("checkbox", {
              name: /Külső szűrő/,
            }) as HTMLInputElement
          ).checked,
        ).toBe(true),
      { timeout: 5000 },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1), {
      timeout: 5000,
    });
    expect(api.create.mock.calls[0]![1]).toMatchObject({
      kind: "MAINTENANCE",
      maintenanceKind: "GENERAL",
      customerId: "vevo-1",
      departmentId: "unit-1",
      assetIds: ["asset-9"],
    });
    expect(assets.maintenanceStart).toHaveBeenCalledWith(
      "token-1",
      "asset-9",
      expect.anything(),
    );
  });

  it("fajta nélküli linknél a szerver javasolta fajta áll be", async () => {
    navigation.params = new URLSearchParams("assetId=asset-9");
    assets.maintenanceStart.mockResolvedValue(
      startOf({ suggestedKind: "GENERAL" }),
    );
    sheets.departments.mockResolvedValue({ items: [nagyFokamedence] });
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await waitFor(
      () =>
        expect(
          (screen.getByLabelText(/^Karbantartás fajtája/) as HTMLSelectElement)
            .value,
        ).toBe("GENERAL"),
      { timeout: 5000 },
    );
  });

  it("ha az eszköz tulajdonosa nem választható partner, a többit nem találja ki, és kimondja", async () => {
    navigation.params = new URLSearchParams("assetId=asset-9&kind=PREVENTIVE");
    assets.maintenanceStart.mockResolvedValue(startOf({ partner: null }));
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);

    expect(await screen.findByText(/nem választható partner/)).toBeTruthy();
    expect(screen.queryByText("Fővárosi Állat- És Növénykert")).toBeNull();
    expect(
      (screen.getByLabelText(/^Karbantartás fajtája/) as HTMLSelectElement)
        .value,
    ).toBe("PREVENTIVE");
  });

  it("előtöltés nélküli űrlap nem hívja az eszköz-előtöltést", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await screen.findByText("Kinek és hol?");
    expect(assets.maintenanceStart).not.toHaveBeenCalled();
  });

  it("a hibajegy-űrlapon nincs fajta-választó", async () => {
    render(<ServiceJobEditorPage />);
    await screen.findByText("Kinek és hol?");
    expect(screen.queryByLabelText(/^Karbantartás fajtája/)).toBeNull();
  });

  it("a hibajegy-űrlap a hibajegy nevét és listáját mutatja", async () => {
    render(<ServiceJobEditorPage />);
    await screen.findByText("Kinek és hol?");

    expect(screen.getByRole("heading", { name: "Új hibajegy" })).toBeTruthy();
    navigation.push.mockReset();
    fireEvent.click(screen.getByRole("button", { name: "Mégse" }));
    expect(navigation.push).toHaveBeenLastCalledWith("/szerviz/hibajegyek");
  });

  /**
   * A PARTNER ÉS A HELYSZÍN KÖTELEZŐ (Balázs döntése, 2026-09-23): a gomb
   * TILTOTT marad, amíg mindkettő hiányzik, és a felvitel nem hívódik meg.
   * Ez a TESZTVER-KONTROLLJA a lenti "a kiválasztott partner azonosítóját
   * küldi el" esetnek: a kettő együtt mondja ki, hogy a gomb TÉNYLEG a
   * kiválasztástól függ, nem mindig engedi át.
   */
  it("partner és helyszín nélkül a gomb tiltva marad, és nem hív felvitelt", async () => {
    render(<ServiceJobEditorPage />);

    fireEvent.change(screen.getByLabelText(/^Mi a baj\?/), {
      target: { value: "A hármas medence szivattyúja nem indul" },
    });
    const gomb = screen.getByRole("button", { name: "Hibajegy megnyitása" });
    // halvány, de kattintható (aria-disabled): a kattintás a hibákat mutatja, hívás nincs
    expect(gomb.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(gomb);
    expect(api.create).not.toHaveBeenCalled();
  });

  /**
   * A VALASZTO A SZERVIZPARTNEREKBOL LISTAZ, es a KERESES INDOKA MEGSZUNT: a
   * vevo-lista lapozott volt, a `selectable-partners` nem az. Ez az allitas
   * NEV SZERINT nevezi meg a regi viselkedest, hogy egy visszalepes ne
   * csendben tortenjen.
   */
  it("a szervizpartnerek listájából választ, keresés nélkül", async () => {
    render(<ServiceJobEditorPage />);

    await waitFor(() =>
      expect(sheets.selectablePartners).toHaveBeenCalledTimes(1),
    );
    const valaszto = await screen.findByLabelText(/^Partner/);
    // the options come with the partners' answer, after the field
    expect(
      await within(valaszto).findByRole("option", {
        name: "Fővárosi Állat- És Növénykert (FANK)",
      }),
    ).toBeTruthy();
  });

  /**
   * A KIVALASZTOTT PARTNER AZONOSITOJA MEGY EL, NEM A NEVE.
   *
   * A testver-kontroll a fenti "gomb tiltva marad" allitas: az egyik SEMMIT
   * nem kuld, mert a gomb tiltva van; ez a masik a valodi ertekeket kuldi,
   * miutan partner ES helyszin is meg van adva. A ketto egyutt mondja ki,
   * hogy a mezo TENYLEG a valasztastol fugg, nem mindig ugyanazt kuldi.
   */
  it("a kiválasztott partner azonosítóját küldi el", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage />);
    await waitFor(() =>
      expect(sheets.selectablePartners).toHaveBeenCalledTimes(1),
    );

    fireEvent.change(screen.getByLabelText(/^Mi a baj\?/), {
      target: { value: "A hármas medence szivattyúja nem indul" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]).toEqual({
      title: "A hármas medence szivattyúja nem indul",
      description: null,
      customerId: "vevo-1",
      departmentId: "unit-1",
      assetIds: [],
      // AZ UJ MEZO URESEN IS ELMEGY, es ez szandekos: a szerver DTO-ja
      // elhagyhatonak veszi, de egy ures tomb KIMONDJA, hogy a felvivo nem
      // delegalt -- egy hianyzo mezo ugyanugy nezne ki, mint egy elveszett.
      assigneeIds: [],
      clientOperationId: expect.any(String),
    });
  });

  /**
   * URES LISTANAL MONDAT ALL, NEM URES LEGORDULO.
   *
   * Ez ma valos eset: a szerver ot feltetelre szur (szerviz, aktiv, nem torolt,
   * van munkalap-rovidites, van tukor-sor), es egy partner barmelyiken kieshet.
   * Egy ures legordulo ugy nezne ki, mint egy betoltesi hiba -- a mondat
   * megnevezi a FELTETELT, tehat a felhasznalo tudja, mit kell potolni.
   */
  it("üres listánál megnevezi, mitől jelenik meg egy partner", async () => {
    sheets.selectablePartners.mockResolvedValue({ items: [] });
    render(<ServiceJobEditorPage />);

    expect(
      await screen.findByText(/Nincs kiválasztható szervizpartner/),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^Partner/)).toBeNull();
  });

  /**
   * A SZŰKÍTÉST MÉRŐ ÁLLÍTÁS: olvasó jognál a felvitel nem nyílik meg.
   */
  it("olvasó jognál nem enged hibajegyet nyitni", () => {
    auth.session = sessionAs("VIEWER");
    render(<ServiceJobEditorPage />);

    expect(
      screen.getByText("Nincs jogosultságod hibajegyet nyitni"),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^Mi a baj\?/)).toBeNull();
  });
  /**
   * A SORREND ALLITASSAL VAN ROGZITVE, mert Balazs KERT egy sorrendet
   * (2026-09-14), es egy sorrend a legkonnyebben visszarendezodo dolog a
   * kepernyon: barmelyik kesobbi bovites a lap aljara vagy a tetejere teszi az
   * uj mezot, es senki nem veszi eszre, hogy a kert alak elveszett.
   *
   * A MERES A DOM SORRENDJEBOL JON, nem a forras szovegebol: az szamit, amit a
   * kezelo lat.
   */
  it("a mezok a kert sorrendben allnak, a csatolmany-valasztoval a vegen", async () => {
    render(<ServiceJobEditorPage />);
    await waitFor(() =>
      expect(sheets.selectablePartners).toHaveBeenCalledTimes(1),
    );
    // the delegation rows come with the assignable users' answer, not with the partners'
    await answered(
      sheets.selectablePartners,
      sheets.departments,
      sheets.assignableUsers,
    );

    // CSAK A NEVES FELIRATOK: az `Input` komponens sajat, ures `label` elemet is
    // rajzol, es az nem mezo-felirat. Ha azt is beleszamolnank, az allitas a
    // komponens BELSO alakjahoz kotodne, nem a kert sorrendhez.
    const feliratok = Array.from(document.querySelectorAll("label"))
      .map((elem) => elem.textContent?.trim())
      .filter((szoveg) => Boolean(szoveg));

    /*
      AZ "Érintett eszközök" NINCS A LISTABAN, es ez nem hiany: az a felirat
      `span`, nem `label` -- egy jelolonegyzet-listahoz tartozik, es a sajat
      feliratat minden sor viszi. Egy `htmlFor` nelkuli `label` csendben
      semmire nem mutatna.

      A "Fényképek és fájlok" viszont EGY mezohoz tartozik, tehat `label`, es a
      sorrend vegen all -- Balazs 2026-09-14-i listaja szerint a bizonyitek a
      hiba leirasa es az erintett eszkozok UTAN jon.
    */
    /*
      AZ UTOLSO KET ELEM NEM MEZO-FELIRAT, HANEM A DELEGALAS SORAI. A
      jelolonegyzeteket a `WorksheetAssigneePicker` rajzolja, es mindegyik a
      SAJAT feliratat viszi -- a csoport felirata ("Felelős") `span`,
      ugyanugy, mint az "Érintett eszközök"-e.

      ES EPP EZERT MER EZ TOBBET: a ket nev jelenlete a lista VEGEN azt
      bizonyitja, hogy a delegalas tenyleg a sorrend vegen all -- Balazs
      2026-09-14-i listaja szerint.
    */
    // a jelölés (csillag, "(kötelező)" a felolvasónak, "(nem kötelező)") a címke része: a sorrendhez a nevet vesszük
    const nevek = feliratok.map((szoveg) =>
      szoveg!.replace(/\*? ?\(kötelező\)|\(nem kötelező\)|\*/g, "").trim(),
    );
    expect(nevek).toEqual([
      "Partner",
      "Helyszín",
      "Mi a baj?",
      "Részletek",
      "Érintett eszközök",
      "Fényképek és fájlok",
      "Felelős",
      "Sanyi",
      "Éva",
    ]);
  });

  /**
   * PARTNER NELKUL A HELYSZIN NEM URES LEGORDULO, HANEM MONDAT.
   *
   * Ez a mobil oldalon MERT hiba tukre (2026-09-14): ott a valaszto ures
   * maradt, es semmi nem mondta meg, miert. Aki ures listat lat magyarazat
   * nelkul, a rossz helyen kezd keresni.
   */
  it("partner nelkul megmondja, hogy elobb partnert kell valasztani", async () => {
    render(<ServiceJobEditorPage />);

    // Picasso 3.7: the field stays in its place, disabled, saying what it waits for; the why is the field's small grey help
    const waiting = await screen.findByRole("option", {
      name: "Előbb válassz partnert",
    });
    expect(waiting.closest("select")).toBeDisabled();
    expect(screen.getByLabelText(/^Helyszín/)).toBeDisabled();
    expect(
      screen.getByText("A helyszínek a partner saját fájából jönnek.")
        .className,
    ).toBe("text-xs text-pilot-grey-600");
  });

  /**
   * A HELYSZIN NELKULI PARTNER SAJAT MONDATOT KAP, es ez MAS, mint a fenti.
   * A ket allapot teendoje kulonbozik: az egyiknel partnert kell valasztani, a
   * masiknal helyszint kell felvenni a partner torzsadatahoz.
   */
  it("helyszin nelkuli partnernel kimondja, hogy egyelore nem nyithato jegy ra", async () => {
    render(<ServiceJobEditorPage />);
    // A CIM MEG VAN ADVA, hogy a gomb tiltasat KIZAROLAG a hianyzo helyszin
    // okozza -- kulonben a tiltas a cim hianyat is bizonyithatna.
    fireEvent.change(screen.getByLabelText(/^Mi a baj\?/), {
      target: { value: "A hármas medence szivattyúja nem indul" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });

    expect(
      await screen.findByText(/Ehhez a partnerhez nincs felvéve helyszín/),
    ).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Hibajegy megnyitása" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  /**
   * A KIVALASZTOTT HELYSZIN ELMEGY, TELJES UTTAL A LISTABAN.
   *
   * Az ut azert szamit, mert a kod es a nev csak TESTVEREK kozott egyedi: ket
   * kulonbozo ag alatt ugyanaz a "Biodom" megengedett, es a kezelo a rosszat
   * valasztana.
   */
  /**
   * A POZITIV KONTROLL A MOCKRA -- ES NEM DISZ.
   *
   * A tobbi allitas ures eszkoz-listaval fut, es egy URES lista UGYANUGY NEZ
   * KI, mint egy elhalt hivas: mindket esetben nincs jelolonegyzet a lapon.
   * Vagyis ha a dupla holnap csendben megszunne (atnevezes, elirt modulnev),
   * egyetlen meglevo allitas sem venne eszre.
   *
   * Ez az egy allitas koveteli meg, hogy a valaszto TENYLEG BETOLTSON: kiirja
   * a helyszin egy eszkozet, nev es leltari szam szerint. Ha a hivas elhal, a
   * lap a "nem tolthetok be" mondatra esik, es ez pirosodik ki.
   */
  it("helyszín választása után kiírja a helyszín eszközeit", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "BIO",
          name: "Biodóm",
          isActive: true,
        },
      ],
    });
    assets.list.mockResolvedValue({
      items: [
        {
          id: "asset-1",
          assetNumber: "ESZK-000123",
          name: "Cápasuli kompresszor",
        },
      ],
      pagination: { page: 1, pageSize: 100, totalItems: 1, totalPages: 1 },
    });

    render(<ServiceJobEditorPage />);
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });

    expect(await screen.findByText("Cápasuli kompresszor")).toBeTruthy();
    expect(screen.getByText("ESZK-000123")).toBeTruthy();
    // ES NEM A HIBA-AGON ALL: a ket mondat kozul pontosan az egyik igaz.
    expect(screen.queryByText(/nem tölthetők be/)).toBeNull();
  });

  it("a kivalasztott helyszint elkuldi, es teljes uttal kinalja", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
        {
          id: "unit-2",
          parentId: "unit-1",
          code: "BIO",
          name: "Biodóm",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage />);
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });

    const helyszin = await screen.findByLabelText(/^Helyszín/);
    expect(
      within(helyszin).getByText("Nagy fókamedence / Biodóm (BIO)"),
    ).toBeTruthy();

    fireEvent.change(helyszin, { target: { value: "unit-2" } });
    fireEvent.change(screen.getByLabelText(/^Mi a baj\?/), {
      target: { value: "A hármas medence szivattyúja nem indul" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]).toMatchObject({
      customerId: "vevo-1",
      departmentId: "unit-2",
    });
  });

  /**
   * PARTNERVALTASKOR A HELYSZIN ELESIK.
   *
   * Enelkul az elozo partner egysege maradna kivalasztva, a valasztoban
   * viszont mar nem szerepelne: a mezo URESNEK latszana, kozben ertek allna
   * benne, es a szerver utasitana el a felvitelt egy olyan hibaval, amit a
   * kepernyon semmi nem magyaraz.
   */
  it("partnervaltaskor a kivalasztott helyszin elesik", async () => {
    // KET PARTNER KELL HOZZA. Egyetlen partnerrel a masodik valasztas meg sem
    // tortenne, es a mezo azert lenne ures, amiert merni akarjuk -- az allitas
    // zold lenne akkor is, ha a kod semmit nem torolne.
    sheets.selectablePartners.mockResolvedValue({
      items: [
        ...partnerList.items,
        {
          customerId: "vevo-2",
          name: "Másik Partner Kft.",
          partnerCode: "MASI",
        },
      ],
    });
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage />);
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    const helyszin = await screen.findByLabelText(/^Helyszín/);
    fireEvent.change(helyszin, { target: { value: "unit-1" } });
    expect((helyszin as HTMLSelectElement).value).toEqual("unit-1");

    fireEvent.click(screen.getByRole("button", { name: "Másik partner" }));
    fireEvent.change(await listedSelect(/^Partner/, "vevo-2"), {
      target: { value: "vevo-2" },
    });

    const ujHelyszin = await screen.findByLabelText(/^Helyszín/);
    expect((ujHelyszin as HTMLSelectElement).value).toEqual("");
  });

  /**
   * A CSATOLMANY A JEGY LETREJOTTE UTAN MEGY FEL.
   *
   * A jegy a mentes pillanataban meg NEM LETEZIK, tehat nincs mihez kotni a
   * fajlt. Ez az allitas a SORRENDET meri: a feltoltes az `create` valaszabol
   * kapott azonositora megy, nem valami elore kitalalt ertekre.
   */
  async function urlapKitoltve(fajlok: File[]) {
    // PARTNER ES HELYSZIN IS KELL, MERT MOSTANTOL KOTELEZO: enelkul a gomb
    // tiltva maradna, es ez a segedfuggveny minden felviteli tesztet aluliroana.
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage />);
    fireEvent.change(await screen.findByLabelText(/^Mi a baj\?/), {
      target: { value: "Nem indul a szivattyú" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    fireEvent.change(screen.getByLabelText(/^Fényképek és fájlok/), {
      target: { files: fajlok },
    });
  }

  it("a fájlokat a LÉTREJÖTT jegy azonosítójára tölti fel", async () => {
    await urlapKitoltve([new File(["a"], "kep.jpg", { type: "image/jpeg" })]);
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );

    await waitFor(() => expect(api.uploadDocument).toHaveBeenCalledTimes(1));
    expect(api.uploadDocument).toHaveBeenCalledWith(
      "token-1",
      "job-uj",
      "PHOTO",
      [expect.any(File)],
    );
    // ES CSAK AZUTAN VISZ TOVABB: a lapra, amin a feltoltott kep mar latszik.
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/hibajegyek/job-uj",
      ),
    );
  });

  /**
   * A KIVALASZTOTT FAJL NEM CSENDBEN VAR: a lap kimondja, hogy MENNYI van, es
   * hogy MIKOR megy fel. Enelkul egy lassu feltoltes ugy nezne ki, mintha a
   * felvitel akadt volna el.
   */
  it("kimondja, hogy a fájlok a megnyitás után mennek fel", async () => {
    await urlapKitoltve([
      new File(["a"], "kep.jpg", { type: "image/jpeg" }),
      new File(["b"], "szamla.pdf", { type: "application/pdf" }),
    ]);

    expect(
      await screen.findByText(
        "2 fájl feltöltésre vár. A hibajegy megnyitása után töltjük fel.",
      ),
    ).toBeTruthy();
  });

  /**
   * A RESZLEGES SIKER A LEGDRAGABB CSEND.
   *
   * Ha a jegy letrejott es a feltoltes bukott, es a kepernyo csak annyit
   * mondana, hogy "nem sikerult", a kezelo ujra megnyomna a gombot -- es egy
   * MASODIK jegy szuletne ugyanarrol a hibarol. Ez az allitas HARMAT mer
   * egyszerre: hogy a jegy SZAMA elhangzik, hogy NEM viszunk tovabb, es hogy a
   * masodik nyomas mar NEM felvitel.
   */
  it("a feltöltés bukásakor megnevezi a létrejött jegyet, és nem nyit másodikat", async () => {
    api.uploadDocument.mockRejectedValue(new Error("A tároló nem érhető el."));
    await urlapKitoltve([new File(["a"], "kep.jpg", { type: "image/jpeg" })]);
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );

    expect(
      await screen.findByText(/HJ-2026-009 hibajegy LÉTREJÖTT/),
    ).toBeTruthy();
    expect(navigation.push).not.toHaveBeenCalled();
    expect(api.create).toHaveBeenCalledTimes(1);

    // A GOMB MOSTANTOL UJRAPROBALAS, ES EGY MASODIK NYOMAS NEM NYIT JEGYET.
    const ujra = await screen.findByRole("button", {
      name: "Csatolmányok feltöltése újra",
    });
    api.uploadDocument.mockResolvedValue([]);
    fireEvent.click(ujra);

    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/hibajegyek/job-uj",
      ),
    );
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  /**
   * FAJL NELKUL EGYETLEN FELTOLTO HIVAS SEM MEGY EL. Egy ures keres a
   * szerveren 400-at adna ("A feltöltendő fájl kötelező."), es a kezelo egy
   * hibauzenetet latna egy urlapon, ahol nem is valasztott fajlt.
   */
  /**
   * A DELEGALAS A FELVITEL RESZE, EGY TRANZAKCIOBAN.
   *
   * Kulon lepesre bizva a felvivo azt hinne, kiadta a munkat, kozben a jegy
   * senki listajan nem jelenne meg -- es errol semmi nem szolna, mert a
   * delegalatlan jegy NEM hibas allapot.
   */
  /*
    AZ ELVESZETT VÁLASZ A SIMA FELVITELNÉL (card 82f375ec): the sheet or ticket may exist, so the next press is the SAME request. WHAT
    TURNS RED: no key or a new key on the retry (a second record), or fields open under a kept key (the change would be dropped silently).
  */
  it("elveszett válasz után ugyanaz a kulcs megy újra, a mezők zárva; elutasítás után nyitva", async () => {
    api.create
      .mockReset()
      .mockRejectedValueOnce(new ApiError("A szerver nem érhető el.", 0))
      .mockResolvedValue({ id: "job-uj", jobNumber: "HJ-2026-009" });
    await urlapKitoltve([]);
    const open = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Hibajegy megnyitása" }),
      );
    open();
    expect(
      await screen.findByText("Nem tudni, létrejött-e a hibajegy"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Mi a baj\?/)).toBeDisabled();
    open();
    await waitFor(() => expect(navigation.push).toHaveBeenCalled());
    const keys = api.create.mock.calls.map(
      (call) => call[1].clientOperationId as string,
    );
    expect(keys[0]).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
    expect(keys[1]).toBe(keys[0]);
  });

  /* card 3adfd9e2: an edit made while the request runs would never be sent */
  it("küldés közben a mezők nem módosíthatók", async () => {
    api.create.mockReset().mockReturnValue(new Promise(() => {}));
    await urlapKitoltve([]);
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText(/^Mi a baj\?/)).toBeDisabled(),
    );
  });

  it("a szerver elutasítása után a sima felvitel mezői javíthatók", async () => {
    api.create
      .mockReset()
      .mockRejectedValue(new ApiError("A helyszín nem a partneré.", 400));
    await urlapKitoltve([]);
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );
    expect(await screen.findByText("Nem sikerült")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Mi a baj\?/)).not.toBeDisabled();
  });

  it("a kiválasztott kollégákat a felvitellel együtt küldi", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage />);
    fireEvent.change(await screen.findByLabelText(/^Mi a baj\?/), {
      target: { value: "Nem indul a szivattyú" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    fireEvent.click(await screen.findByLabelText("Éva"));
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.create.mock.calls[0]?.[1]).toMatchObject({
      assigneeIds: ["user-eva"],
    });
  });

  /**
   * A DELEGALAS EGYETLEN SZAKASZ AZ URLAPON, AMI A KIVALASZTAS PILLANATABAN
   * PARTNER NELKUL IS MUKODIK -- meg akkor is, ha a VEGSO felvitelhez ma mar
   * partner es helyszin is kell (Balazs dontese, 2026-09-23).
   *
   * A helyszin es az eszkoz a partnertol fugg; a kollega-jeloloneget viszont
   * meg lehet pipalni, mielott a tobbi mezot kitoltenenk -- ez a UI-sorrend
   * szabadsaga, nem a KULDES szabalya. A fenti "a kivalasztott kollegakat a
   * felvitellel egyutt kuldi" eset ma mar partnerrel es helyszinnel egyutt
   * fut (a gomb kulonben tiltva lenne), ez az allitas pedig kulon mondja ki,
   * hogy a jeloloneget MAR partner elott is el lehet erni.
   */
  it("partner nélkül is lehet kollégát választani, mielőtt a partnert kiválasztanánk", async () => {
    render(<ServiceJobEditorPage />);

    expect(await screen.findByText(/Előbb válassz partnert/)).toBeTruthy();

    const eva = await screen.findByLabelText("Éva");
    fireEvent.click(eva);
    expect((eva as HTMLInputElement).checked).toBe(true);
  });

  it("fájl nélkül nem hív feltöltést", async () => {
    sheets.departments.mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    render(<ServiceJobEditorPage />);
    fireEvent.change(await screen.findByLabelText(/^Mi a baj\?/), {
      target: { value: "Nem indul a szivattyú" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Hibajegy megnyitása" }),
    );

    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(api.uploadDocument).not.toHaveBeenCalled();
  });

  /**
   * AZ URLAPON A TET NEM A FRISSITES, HANEM A MENTES.
   *
   * Itt nincs "betoltott adat", amit a felhasznalo nezhetne: egy ures urlap
   * all. A ket megjelenito lap mondata (hogy a legutobb betoltott adatokat
   * latod) ezen a lapon MINDIG hamis lenne, kapcsolattal is. Ez az allitas
   * pontosan azt a tevesztest fogja meg.
   */
  it("kapcsolat nélkül az űrlapon a mentésről beszél, nem a frissítésről", async () => {
    setOnLine(false);
    render(<ServiceJobEditorPage />);

    expect(await savotMond("form")).toBeTruthy();
  });
});

/**
 * A KAPCSOLATOT VISSZA KELL ADNI, PEDIG A FAJL UTOLSO TESZTJEI OFFLINE FUTNAK.
 *
 * MERVE 2026-09-15: amikor ez a sor egy atalakitas kozben kiesett, a keszlet
 * ZOLD MARADT -- mert az offline tesztek eppen a fajl vegen allnak, tehat nem
 * fut utanuk semmi. A lyuk nem ma latszana, hanem annak, aki ide egy uj
 * tesztet ir: az halozat nelkuli vilagban indulna, es a pirosa nem arrol
 * szolna, amit megirt.
 */
afterEach(() => setOnLine(true));

/**
 * KARBANTARTÁSI LAP SZERZŐDÉSBŐL (karbantartási felmérés S7): a partner után
 * a szerződés, utána a tételek; a helyszín és az eszközök a szerződésből
 * jönnek, az űrlapon nem választhatók.
 */
describe("ServiceJobEditorPage -- karbantartási lap szerződésből", () => {
  const contractItem = (
    id: string,
    position: number,
    description: string,
    departmentId: string | null,
  ) => ({
    id,
    position,
    description,
    unitNet: "1000",
    quantity: "1",
    occasionsPerYear: 4,
    vatRatePercent: "27",
    unitOfMeasureId: null,
    unitOfMeasure: null,
    departmentId,
    assets: departmentId
      ? [{ assetId: "asset-1" }, { assetId: "asset-2" }]
      : [],
    repairFeeWorkdayHours: null,
    repairFeeWorkdayOffHours: null,
    repairFeeHoliday: null,
    repairWeight: null,
    repairTotal: null,
  });
  const contract = (overrides: Record<string, unknown>) => ({
    id: "contract-1",
    customerId: "vevo-1",
    customer: { id: "vevo-1", displayName: "FANK" },
    number: "SZ-2026-001",
    title: "Éves karbantartás",
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: null,
    status: "ACTIVE",
    kind: "MAINTENANCE",
    _count: { maintenanceOrders: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    documents: [],
    items: [
      contractItem("item-1", 1, "Szűrőcsere", "unit-1"),
      contractItem("item-2", 2, "Vízcsere", "unit-1"),
      contractItem("item-3", 3, "Világítás", null),
    ],
    ...overrides,
  });

  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    auth.session = sessionAs("OWNER");
    api.create.mockReset();
    api.uploadDocument.mockReset().mockResolvedValue([]);
    api.updateFields.mockReset().mockResolvedValue({});
    api.setAssignees.mockReset().mockResolvedValue({});
    assets.list.mockReset().mockResolvedValue({
      items: [],
      pagination: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 },
    });
    sheets.assignableUsers.mockReset().mockResolvedValue({
      items: [{ id: "user-eva", name: "Éva" }],
    });
    sheets.selectablePartners.mockReset().mockResolvedValue(partnerList);
    sheets.departments.mockReset().mockResolvedValue({
      items: [
        {
          id: "unit-1",
          parentId: null,
          code: "NAG",
          name: "Nagy fókamedence",
          isActive: true,
        },
      ],
    });
    contracts.list.mockReset().mockResolvedValue([
      contract({}),
      contract({
        id: "other-customer",
        customerId: "vevo-2",
        number: "SZ-X",
      }),
      contract({ id: "purchase", kind: "PURCHASE", number: "SZ-BESZ" }),
      contract({ id: "draft", status: "DRAFT", number: "SZ-PISZK" }),
    ]);
    orders.createContractJob
      .mockReset()
      .mockResolvedValue({ serviceJobId: "job-szerz" });
    navigation.push.mockReset();
  });

  const pickContract = async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    fireEvent.change(await screen.findByLabelText(/^Mi a feladat\?/), {
      target: { value: "Negyedéves karbantartás" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    fireEvent.change(await listedSelect("Szerződés", "contract-1"), {
      target: { value: "contract-1" },
    });
  };

  it("WEB-JOB-CONTRACT-LIST: csak a partner aktív karbantartási szerződéseit kínálja", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    const select = (await screen.findByLabelText(
      "Szerződés",
    )) as HTMLSelectElement;
    expect(Array.from(select.options).map((option) => option.value)).toEqual([
      "",
      "contract-1",
    ]);
  });

  it("WEB-JOB-CONTRACT-ITEMS: a helyszínes tételek kijelölve, a helyszín nélküli nem választható, helyszín- és eszközválasztó nincs", async () => {
    await pickContract();

    const elso = screen.getByRole("checkbox", { name: /1\. Szűrőcsere/ });
    const harmadik = screen.getByRole("checkbox", { name: /3\. Világítás/ });
    expect((elso as HTMLInputElement).checked).toBe(true);
    expect((harmadik as HTMLInputElement).checked).toBe(false);
    expect(harmadik.hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByText(/Helyszín: Nagy fókamedence/)).toHaveLength(2);
    expect(screen.getAllByText(/2 eszköz/)).toHaveLength(2);
    expect(screen.queryByLabelText(/^Helyszín/)).toBeNull();
    expect(
      screen.getByText(/A kijelölt szerződéstételek eszközei kerülnek a lapra/),
    ).toBeTruthy();
  });

  it("WEB-JOB-CONTRACT-SUBMIT: a szerződés végpontján nyit, a leírás és a delegálás a létrejött lapra megy", async () => {
    await pickContract();
    fireEvent.click(screen.getByRole("checkbox", { name: /2\. Vízcsere/ }));
    fireEvent.change(screen.getByLabelText(/^Részletek/), {
      target: { value: "Mindkét medence." },
    });
    fireEvent.click(await screen.findByLabelText("Éva"));
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );

    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-szerz",
      ),
    );
    expect(api.create).not.toHaveBeenCalled();
    expect(orders.createContractJob.mock.calls[0]?.[1]).toMatchObject({
      contractId: "contract-1",
      itemIds: ["item-1"],
      title: "Negyedéves karbantartás",
    });
    expect(api.updateFields).toHaveBeenCalledWith("token-1", "job-szerz", {
      description: "Mindkét medence.",
    });
    expect(api.setAssignees).toHaveBeenCalledWith("token-1", "job-szerz", {
      userIds: ["user-eva"],
    });
  });

  it("WEB-JOB-CONTRACT-EMPTY: tétel nélkül a gomb tiltva", async () => {
    await pickContract();
    fireEvent.click(screen.getByRole("checkbox", { name: /1\. Szűrőcsere/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /2\. Vízcsere/ }));
    expect(
      screen
        .getByRole("button", { name: "Karbantartási lap megnyitása" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("WEB-JOB-CONTRACT-RETRY: ha a leírás mentése bukik, kimondja, hogy a lap létrejött, és az újrapróbálás nem nyit másodikat", async () => {
    api.updateFields
      .mockReset()
      .mockRejectedValueOnce(new Error("A szerver nem érhető el."))
      .mockResolvedValueOnce({});
    await pickContract();
    fireEvent.change(screen.getByLabelText(/^Részletek/), {
      target: { value: "Mindkét medence." },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );

    expect(
      await screen.findByText(/A karbantartási lap LÉTREJÖTT/),
    ).toBeTruthy();
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Befejezés újra" }));

    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-szerz",
      ),
    );
    expect(orders.createContractJob).toHaveBeenCalledTimes(1);
    expect(api.updateFields).toHaveBeenCalledTimes(2);
  });

  it("WEB-JOB-CONTRACT-UNRESOLVED: válasz nélküli hiba után a partner, a szerződés, a tételek és a cím zárolva, az újrapróba ugyanazzal a kulccsal megy", async () => {
    orders.createContractJob.mockReset();
    // through the REAL client: a broken connection is an ApiError with status 0 there, not a TypeError
    const real = await vi.importActual<
      typeof import("@/lib/api/maintenance-orders")
    >("@/lib/api/maintenance-orders");
    orders.createContractJob.mockImplementation(
      real.maintenanceOrdersApi.createContractJob,
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ serviceJobId: "job-szerz" }), {
            status: 201,
          }),
        ),
    );
    await pickContract();
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );

    expect(
      await screen.findByText(/Az előző kérés eredménye ismeretlen/),
    ).toBeTruthy();
    // a kulcs és a zár a lap állapota: frissítés után elvész (barracuda, #1712)
    expect(screen.getByText(/ne frissítsd az oldalt/)).toBeTruthy();
    expect(screen.getByLabelText("Szerződés").hasAttribute("disabled")).toBe(
      true,
    );
    expect(
      screen
        .getByRole("checkbox", { name: /1\. Szűrőcsere/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen.getByLabelText(/^Mi a feladat\?/).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Másik partner" })
        .hasAttribute("disabled"),
    ).toBe(true);

    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-szerz",
      ),
    );
    const [first, second] = orders.createContractJob.mock.calls.map(
      (call) => call[1] as { clientOperationId: string; itemIds: string[] },
    );
    expect(second?.clientOperationId).toBe(first?.clientOperationId);
    expect(second?.itemIds).toEqual(first?.itemIds);
  });

  it("WEB-JOB-CONTRACT-PARTLY-DONE: részben kész válasznál nincs 'ismeretlen' és 'ne frissítsd', a kulcs és a zár marad; kód nélküli 503-nál a figyelmeztetés visszajön", async () => {
    // through the REAL client: the code has to get here from the response body
    const real = await vi.importActual<
      typeof import("@/lib/api/maintenance-orders")
    >("@/lib/api/maintenance-orders");
    orders.createContractJob
      .mockReset()
      .mockImplementation(real.maintenanceOrdersApi.createContractJob);
    const message =
      "Félbemaradt, tétel nélkül áll: KT-2026-001 („Szűrőcsere”).";
    const answers = [
      [503, { code: "CONTRACT_JOB_PARTLY_DONE", message }],
      [503, { message: "A szolgáltatás nem érhető el." }],
      [201, { serviceJobId: "job-szerz" }],
    ] as const;
    const fetchMock = vi.fn();
    for (const [status, body] of answers)
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(body), { status }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await pickContract();
    const press = () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
      );
    const locked = () =>
      screen
        .getByRole("checkbox", { name: /1\. Szűrőcsere/ })
        .hasAttribute("disabled");
    press();

    await screen.findByText(message);
    expect(
      screen.getByText(/a részletek és a teendő a hibaüzenetben/),
    ).toBeTruthy();
    expect(screen.queryByText(/eredménye ismeretlen/)).toBeNull();
    expect(screen.queryByText(/ne frissítsd/)).toBeNull();
    expect(locked()).toBe(true);

    press();
    await screen.findByText(/eredménye ismeretlen/);
    expect(screen.getByText(/ne frissítsd az oldalt/)).toBeTruthy();
    expect(
      screen.queryByText(/a részletek és a teendő a hibaüzenetben/),
    ).toBeNull();
    expect(locked()).toBe(true);

    press();
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-szerz",
      ),
    );
    const keys = orders.createContractJob.mock.calls.map(
      (sent) => (sent[1] as { clientOperationId: string }).clientOperationId,
    );
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it("WEB-JOB-CONTRACT-REFUSED: 4xx elutasítás után nincs zár, a kijelölés módosítható", async () => {
    orders.createContractJob
      .mockReset()
      .mockRejectedValueOnce(new ApiError("Elfogyott az alkalom.", 409));
    await pickContract();
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );

    await screen.findByText("Elfogyott az alkalom.");
    expect(
      screen.queryByText(/Az előző kérés eredménye ismeretlen/),
    ).toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: /1\. Szűrőcsere/ })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.getByLabelText("Szerződés").hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("WEB-JOB-CONTRACT-NONE: szerződés nélkül a régi út marad, a helyszín választható", async () => {
    api.create.mockResolvedValue({ id: "job-uj", jobNumber: "KB-2026-001" });
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    fireEvent.change(await screen.findByLabelText(/^Mi a feladat\?/), {
      target: { value: "Negyedéves karbantartás" },
    });
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    await screen.findByLabelText("Szerződés");
    fireEvent.change(await listedSelect(/^Helyszín/, "unit-1"), {
      target: { value: "unit-1" },
    });
    fireEvent.change(screen.getByLabelText(/^Karbantartás fajtája/), {
      target: { value: "PREVENTIVE" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    expect(orders.createContractJob).not.toHaveBeenCalled();
  });

  it("WEB-JOB-CONTRACT-PERMISSION: partners.manage nélkül, és hibajegynél nincs szerződésválasztó", async () => {
    auth.session = sessionAs("SERVICE");
    const { unmount } = render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    await screen.findByLabelText(/^Helyszín/);
    expect(screen.queryByLabelText("Szerződés")).toBeNull();
    unmount();

    auth.session = sessionAs("OWNER");
    render(<ServiceJobEditorPage />);
    fireEvent.change(await listedSelect(/^Partner/, "vevo-1"), {
      target: { value: "vevo-1" },
    });
    await screen.findByLabelText(/^Helyszín/);
    expect(screen.queryByLabelText("Szerződés")).toBeNull();
    expect(contracts.list).not.toHaveBeenCalled();
  });
});

/**
 * A KARBANTARTÁS (ÉS A RÉGI HIBAJEGY) ŰRLAP A KÖZÖS VÁZON (picasso leltár 3.7, acrobot 2026-11-25): ugyanazok a csoport-címek, ugyanaz a jelölés és összesítő,
 * mint az új hibajegy és az új munkalap űrlapon (a "Mikor?" csoport itt nincs: nincs dátum-mező). MI PIROSÍT: ha a csoportok címe vagy sorrendje eltér; ha a
 * kötelező mező csillag nélkül, a nem kötelező "(nem kötelező)" nélkül marad; ha az összesítő más alakú; ha a halvány mentésre kattintva nem a mező hibái
 * jelennek meg (vagy mégis mentene); ha a szerződéses úton a helyszín kötelező marad. A kötelezőségi szabály és a hívások a fenti tesztek.
 */
describe("ServiceJobEditorPage: a közös űrlap-váz", () => {
  it("a csoportok kérdés-című kártyák: Kinek és hol? / Mi a munka? / Ki felel érte?", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await screen.findByText("Kinek és hol?");
    const titles = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent)
      .filter((text) => text !== "Mi történik ezután");
    expect(titles).toEqual(["Kinek és hol?", "Mi a munka?", "Ki felel érte?"]);
  });

  it("a kötelező mezők csillagosak, a többi '(nem kötelező)'", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await screen.findByText("Kinek és hol?");
    for (const name of ["Partner", "Mi a feladat?"]) {
      const label = screen.getByText(name, { selector: "label" });
      expect(label.textContent, name).toContain("*");
    }
    for (const name of [
      "Részletek",
      "Érintett eszközök",
      "Fényképek és fájlok",
      "Felelős",
    ]) {
      const label = screen.getByText(name, { selector: "label" });
      expect(label.textContent, name).toContain("(nem kötelező)");
    }
  });

  it("az összesítő egy alakban; a halvány mentésre a hibák a mezőknél jelennek meg, és nem ment", async () => {
    render(<ServiceJobEditorPage kind="MAINTENANCE" />);
    await screen.findByText("Kinek és hol?");
    expect(screen.getByRole("status").textContent).toBe(
      "Hiányzik: Partner, Helyszín, Mi a feladat?, Karbantartás fajtája",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Karbantartási lap megnyitása" }),
    );
    expect(
      screen.getAllByRole("alert").map((alert) => alert.textContent),
    ).toEqual([
      "Válassz partnert.",
      "Válassz helyszínt.",
      "Írd le röviden, mi a feladat.",
      "Válaszd ki, megelőző vagy általános karbantartás ez.",
    ]);
    expect(api.create).not.toHaveBeenCalled();
  });
});

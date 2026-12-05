/*
  CARRIED OVER (kanban 0baba3b9, acrobot 44748): this spec measured the old `asset-detail-page.tsx`, which no route drew
  (the asset route draws `PilotAssetDetailPage`). It now runs on the live pilot page, unchanged where the behaviour is
  the same. The two "an empty field stays" tests came back with the pilot empty mark (acrobot 44775): the category and the
  label code are drawn empty too.
*/
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AssetDetail, AssetQrCode, Session } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  savotMond,
  setOnLine,
} from "@/components/service/service-offline-notice.testing";
import { ApiError } from "@/lib/api/client";
import { PilotAssetDetailPage as AssetDetailPage } from "./pilot-asset-detail-page";

/**
 * A MEGERŐSÍTÉS MEGMONDJA, MI TÖRTÉNIK.
 *
 * Ez az oldal két visszafordíthatatlan műveletet kínál, és mindkettő a
 * böngésző `window.confirm` ablakán ment: a dokumentum törlésénél a teljes
 * kérdés annyi volt, hogy „Biztosan törlöd ezt a dokumentumot?". Az a mondat
 * nem mondja meg, hogy a fájl a tárolóból is eltűnik, és azt sem, hogy nincs
 * visszaút. Ez a fájl azt méri, hogy a kérdés MEGNEVEZI a következményt, és
 * hogy a „Mégsem" tényleg nem csinál semmit.
 */

const navigation = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
const api = vi.hoisted(() => ({
  neighbors: vi.fn().mockResolvedValue({ previous: null, next: null }),
  detail: vi.fn(),
  qr: vi.fn(),
  update: vi.fn(),
  rotateQr: vi.fn(),
  deleteDocument: vi.fn(),
  uploadDocument: vi.fn(),
  documentUrl: vi.fn(),
  downloadDocument: vi.fn(),
  downloadDocumentThumbnail: vi.fn(),
  setDocumentCaption: vi.fn(),
}));

// the pilot page pulls the pilot font through PilotThemeRoot; vitest has no Next build
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/szerviz/eszkozok/asset-1",
  useRouter: () => navigation,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/navigation-history", () => ({
  useReturnTo: () => ({ href: "/szerviz/eszkozok", fromWithinApp: false }),
  useListHref: (listPath: string) => listPath,
  useStepTo: () => () => undefined,
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));
vi.mock("@/lib/api/assets", () => ({ assetsApi: api }));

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
    type: "SUPPLIER",
    id: "supplier-1",
    code: "FANK",
    displayName: "Fánk Kft.",
  },
  ancestors: [],
  children: [],
  events: [],
  documents: [
    {
      id: "doc-1",
      type: "INVOICE",
      fileName: "szamla-2026-08.pdf",
      contentType: "application/pdf",
      sizeBytes: 12345,
      sha256: "abc",
      createdAt: "2026-08-25T10:00:00.000Z",
      uploadedBy: { id: "user-1", displayName: "Balázs" },
    },
  ],
} as unknown as AssetDetail;

const qr = {
  assetId: "asset-1",
  assetNumber: "ESZ-0001",
  value: "acropora-os://assets/scan/qr-1",
  svg: "<svg />",
  labelSizeMm: 30,
} as AssetQrCode;

beforeEach(() => {
  vi.clearAllMocks();
  api.detail.mockResolvedValue(asset);
  api.qr.mockResolvedValue(qr);
  api.documentUrl.mockReturnValue("https://pelda.invalid/doc-1");
  api.downloadDocument.mockResolvedValue(new Blob(["kep"]));
  /*
    A CSEMPE A BELYEGKEP-AGAT HIVJA (2026-09-18 ota), a `downloadDocument`
    pedig a MENTESE marad. Mind a kettot fel kell venni: egy hianyzo mock
    ugyanugy ures csempet adna, mint a valodi hiba.
  */
  api.downloadDocumentThumbnail.mockResolvedValue(new Blob(["kep"]));
  api.setDocumentCaption.mockResolvedValue({ ok: true });
});

/**
 * A FENYKEP KEPKENT, A PDF LETOLTHETOKENT.
 *
 * Balazs kerese (2026-09-17): a feltoltott fenykepeket sehol nem lehet
 * megnezni. Ezen a lapon eddig egy `Letoltes` gomb allt minden csatolmany
 * mellett -- a telefonrol feltoltott fenykepet csak letoltes utan lehetett
 * megnezni.
 *
 * A KETTOT EGY FIXTURABAN merjuk, mert a hiba pont a SZETVALASZTASBAN lenne:
 * ha a lap mindenre kepet rajzolna, a PDF-bol torott csempe lenne (ami ugyanugy
 * nez ki, mint egy be nem toltott fenykep); ha semmire, akkor nincs galeria.
 */
const ketCsatolmany = {
  ...asset,
  documents: [
    {
      id: "doc-2",
      type: "OTHER",
      fileName: "medence.jpg",
      contentType: "image/jpeg",
      sizeBytes: 204800,
      sha256: "def",
      caption: null,
      createdAt: "2026-09-17T09:00:00.000Z",
    },
    ...(asset.documents ?? []),
  ],
} as unknown as AssetDetail;

describe("AssetDetailPage csatolmány-galéria", () => {
  it("a fénykép képként látszik, a PDF letölthető marad", async () => {
    api.detail.mockResolvedValue(ketCsatolmany);
    render(<AssetDetailPage assetId="asset-1" />);

    const kep = await screen.findByAltText("medence.jpg");
    expect(kep.getAttribute("src")).toMatch(/^blob:/);
    // A PDF-BOL NEM LESZ KEP...
    expect(screen.queryByAltText("szamla-2026-08.pdf")).toBeNull();
    // ...ES A NEVEN MEGTALALHATO MARAD.
    expect(screen.getByText("szamla-2026-08.pdf")).toBeTruthy();
  });

  /**
   * A FAJTA NEM TUNHET EL A GALERIAVAL.
   *
   * A korabbi, kezzel rajzolt lista kiirta (`Szamla · szamla-2026-08.pdf`), es
   * az eszkozon NEGY fajta all: a fajlnev nem kulonbozteti meg oket. Egy szamla
   * es egy garancialevel ugyanugy `szamla-2026.pdf` lehet.
   */
  it("a dokumentum fajtája a galériában is kiírva marad", async () => {
    api.detail.mockResolvedValue(ketCsatolmany);
    render(<AssetDetailPage assetId="asset-1" />);

    await screen.findByAltText("medence.jpg");
    expect(screen.getByText(/Számla ·/)).toBeTruthy();
    // A MASIK CSATOLMANY FAJTAJA IS, a kep-csempen.
    expect(screen.getByText(/Egyéb ·/)).toBeTruthy();
  });

  /**
   * A FELIRAT A SZERVERRE MEGY, ES A LAP UTANA UJRATOLT.
   *
   * MIERT A UJRATOLTES IS ALLITAS: a csempe a SZERVER szerinti allapotot
   * mutassa. Ha csak a helyi allapotot irnank at, egy elutasitott mentes utan a
   * kepernyo a begepelt szoveget mutatna tovabb, mintha mentve lenne.
   */
  it("a felirat mentése a szerverre megy, és utána újratölt", async () => {
    /**
     * CSAK A FENYKEP ALL A FIXTURABAN, ES EZT EGY KALIBRACIO KENYSZERITETTE KI.
     *
     * A ket csatolmanyos fixturaval ez az allitas AKKOR IS pirosra valtott,
     * amikor a kep/nem-kep szetvalasztast rontottam el: ott a PDF-bol is csempe
     * lett, tehat KET "Felirat" gomb allt a lapon, es a valaszto ezen hasalt el.
     * Egy allitas, ami MAS hibatol is pirosodik, nem mondja meg, mit mert.
     */
    api.detail.mockResolvedValue({
      ...asset,
      documents: [ketCsatolmany.documents[0]],
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByAltText("medence.jpg");
    expect(api.detail).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Felirat" }));
    fireEvent.change(screen.getByPlaceholderText("Mit látunk a képen?"), {
      target: { value: "A hármas medence" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Mentés" }));

    await waitFor(() =>
      expect(api.setDocumentCaption).toHaveBeenCalledWith(
        "token-1",
        "asset-1",
        "doc-2",
        "A hármas medence",
      ),
    );
    await waitFor(() => expect(api.detail).toHaveBeenCalledTimes(2));
  });
});

async function openDocumentConfirm() {
  render(<AssetDetailPage assetId="asset-1" />);
  const remove = await screen.findByRole("button", { name: "Törlés" });
  fireEvent.click(remove);
  return await screen.findByRole("dialog");
}

describe("AssetDetailPage megerősítései", () => {
  it("names what is lost and whether it can be recovered", async () => {
    const dialog = await openDocumentConfirm();

    // A fájl NEVE benne van: nem „ezt a dokumentumot", hanem melyiket.
    expect(dialog.textContent).toMatch(/szamla-2026-08\.pdf/);
    // MI VÉSZ EL: nem csak a listáról tűnik el.
    expect(dialog.textContent).toMatch(/tárolóból is törlődik/);
    // HONNAN SZEREZHETŐ VISSZA: itt sehonnan, és ezt ki is mondja.
    expect(dialog.textContent).toMatch(/Nem vonható vissza/);
  });

  /**
   * A KÉRDÉS ÖNMAGÁBAN NEM TÖRÖL. Ez a `window.confirm`-nál magától értetődő
   * volt, egy saját ablaknál viszont ez az a hiba, amit könnyű bevinni: a
   * gomb megnyitja a kérdést ÉS elindítja a műveletet.
   */
  it("does not delete anything just by asking", async () => {
    await openDocumentConfirm();

    expect(api.deleteDocument).not.toHaveBeenCalled();
  });

  /**
   * A MERET KIIRASAT SEMMI NEM MERTE, ES EZT EGY KALIBRACIO TALALTA MEG.
   *
   * A `formatFileSize` 2026-09-14 ota KOZOS fuggveny (`lib/format/file-size`),
   * mert a hibajegy csatolmanyainak ugyanez kellett. A kozos alakot egy
   * kalibracio igazolta volna: a kerekites elrontasakor MINDKET kepernyo
   * allitasanak pirosra kellene valtania.
   *
   * MERVE: csak az EGYIK valtott (a hibajegye). Ez a lap a `sizeBytes: 12345`
   * erteket MAR a fixturaban hordozta, de a KIIRT alakrol nem allitott semmit
   * -- vagyis a kozos fuggveny itteni hasznalata meretlen volt. Egy elmozdulo
   * kerekites ezen a kepernyon csendben valtoztatott volna.
   *
   * 12345 / 1024 = 12.06, kerekitve 12.
   */
  it("shows the file size in the shared format", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText(/12 kB/)).toBeTruthy();
  });

  it("does nothing when the answer is no", async () => {
    await openDocumentConfirm();

    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(api.deleteDocument).not.toHaveBeenCalled();
  });

  it("deletes exactly the document that was named", async () => {
    api.deleteDocument.mockResolvedValue(undefined);
    await openDocumentConfirm();

    fireEvent.click(screen.getByRole("button", { name: "Végleges törlés" }));

    await waitFor(() =>
      // no reason: an ordinary deletion sends no body (an administrator's reason is the second step, t-20261205-dokumodell-torlo)
      expect(api.deleteDocument).toHaveBeenCalledWith(
        "token-1",
        "asset-1",
        "doc-1",
        undefined,
      ),
    );
  });

  /**
   * A QR-CSERE a másik visszafordíthatatlan művelet ugyanezen az oldalon, és a
   * következménye MÁS: nem adat vész el, hanem a kinyomtatott matrica válik
   * használhatatlanná. A két kérdés szövege ezért nem lehet ugyanaz.
   */
  it("says something different about the QR label, because the loss is different", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    const rotate = await screen.findByRole("button", {
      name: "QR-kód lecserélése",
    });
    fireEvent.click(rotate);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/matricán lévő kód azonnal érvénytelen/);
    expect(dialog.textContent).toMatch(/ki kell nyomtatni/);
    expect(api.rotateQr).not.toHaveBeenCalled();
  });
});

/**
 * AZ ADATLAP FEJLECE, Balazs 2026-09-15-i designjabol.
 *
 * Ket dolgot merunk, es mind a ketto olyan, aminek az elromlasa NEMA lenne.
 */
/*
  A KARBANTARTÁS FAJTÁI AZ ESZKÖZ LAPJÁN (kártya c8f4ec0c): a bekapcsolt fajta gyakorisága, utolsó elvégzése és esedékessége látszik; a ki nem kapcsolt fajta nem. MI PIROSÍT: ha a
  sor eltűnik; ha a ki nem kapcsolt fajta is megjelenik; ha a még el nem végzett fajta nem mondja ki, hogy azonnal esedékes.
*/
/*
  A "SZERVIZBEN" JELZÉS (kártya e8d15fd8): az általános karbantartás miatt kiszerelt eszköz lapján látszik, a lapra mutató linkkel; enélkül a jelzés hiányzik.
*/
describe("AssetDetailPage szervizben jelzés", () => {
  it("a szervizben lévő eszköz jelzést kap a karbantartási lap linkjével", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      atService: {
        serviceJobId: "job-9",
        jobNumber: "KT-2026-009",
        since: "2026-11-30T10:00:00.000Z",
      },
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);
    expect(await screen.findByText("Szervizben")).toBeInTheDocument();
    expect(screen.getByText(/KT-2026-009/)).toBeInTheDocument();
    expect(
      screen
        .getByRole("link", { name: "Ugrás a karbantartási lapra" })
        .getAttribute("href"),
    ).toBe("/szerviz/karbantartas/job-9");
  });

  it("jelzés nélkül nincs Szervizben felirat", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText("Szervizben")).toBeNull();
  });
});

describe("AssetDetailPage karbantartási fajták", () => {
  it("a bekapcsolt fajta gyakorisága és esedékessége látszik, a ki nem kapcsolt fajta nem", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      preventiveIntervalMonths: 1,
      preventiveLastDoneAt: "2020-01-10T10:00:00.000Z",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    const label = await screen.findByText("Megelőző karbantartás");
    expect(label).toBeInTheDocument();
    expect(screen.getByText(/1 hónaponként\. Utolsó:/)).toBeInTheDocument();
    expect(screen.getByText(/\(esedékes\)/)).toBeInTheDocument();
    expect(screen.queryByText("Általános karbantartás")).toBeNull();
  });

  it("a Karbantartás indítása gomb az eszközt és a legsürgősebb fajtát viszi az űrlapra", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      preventiveIntervalMonths: 1,
      preventiveLastDoneAt: "2999-01-01T00:00:00.000Z",
      generalIntervalMonths: 12,
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    const link = await screen.findByRole("link", {
      name: /Karbantartás indítása/,
    });
    // a megelőzőt a távoli jövőben végezték, az általános még nem volt: az általános a sürgősebb
    expect(link.getAttribute("href")).toBe(
      "/szerviz/karbantartas/uj?assetId=asset-1&kind=GENERAL",
    );
  });

  it("fajta nélküli eszköznél a gomb csak az eszközt viszi", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    const link = await screen.findByRole("link", {
      name: /Karbantartás indítása/,
    });
    expect(link.getAttribute("href")).toBe(
      "/szerviz/karbantartas/uj?assetId=asset-1",
    );
  });

  it("a még el nem végzett fajta azonnal esedékes", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      generalIntervalMonths: 12,
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(
      await screen.findByText(
        "12 hónaponként. Még nem volt elvégezve, azonnal esedékes.",
      ),
    ).toBeInTheDocument();
  });
});

describe("AssetDetailPage fejléc", () => {
  /**
   * A LAP CIME AZ ESZKOZ NEVE, a szama a folotte allo kis sor. Forditva volt.
   * Az allitas a SZEREPRE megy (`heading`), nem arra, hogy a szoveg valahol
   * megjelenik: az eszkozszam tovabbra is ott all, csak nem cimkent.
   */
  it("a lap címe az eszköz neve, az eszközszám a fölötte álló sor", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    const cim = await screen.findByRole("heading", { level: 1 });
    expect(cim.textContent).toBe("Cápasuli kompresszor");
    expect(screen.getAllByText("ESZ-0001").length).toBeGreaterThan(0);
  });

  /**
   * AZ ALLAPOT-JELVENY PONTOSAN EGYSZER all a lapon.
   *
   * A fejlecbe kerult, es a lenti kartyabol ezert ki kellett venni. Ket jelveny
   * egy kepernyon nem hiba, amig ugyanabbol a mezobol jon -- de ha az egyik
   * valaha mas forrasra allna at, a ketto ellentmondana egymasnak, es semmi nem
   * szolna rola.
   *
   * A VALASZTO SORAIT KI KELL HAGYNI, ES EZ NEM A MERES GYENGITESE. Az
   * allapot-allito legordulo felsorolja MIND A NEGY allapotot, koztuk az
   * aktualisat -- az egy MASIK dolog: nem azt mondja, mi az eszkoz allapota,
   * hanem azt, mire lehet allitani. Az elso valtozatom ezt is beleszamolta, es
   * ezert bukott el egy helyes lapon.
   */
  it("az állapot-jelvény pontosan egyszer szerepel a lapon", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByRole("heading", { level: 1 });

    const jelvenyek = screen
      .getAllByText("Aktív")
      .filter((elem) => elem.tagName !== "OPTION");
    expect(jelvenyek).toHaveLength(1);
  });

  /**
   * A TELJESITMENY AZ ADATLAPON, A MERTEKEGYSEGEVEL EGYUTT (Balazs kerese,
   * 2026-09-16). A mezo eddig csak a SZERKESZTOBEN letezett: be lehetett irni,
   * es utana sehol nem latszott.
   *
   * EGY MEZO, NEM KETTO: az ertek es a jele egy adat. Ket kulon soron a szam
   * elszakadna a jeletol, es egy "500" onmagaban talalgatasra hivas.
   */
  it("kiírja a teljesítményt a mértékegységével, egy mezőben", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      performance: "500",
      performanceUnit: { id: "uom-1", code: "m3/h", name: "köbméter per óra" },
    });

    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("500 m3/h")).toBeTruthy();
  });

  /**
   * ES A MERTEKEGYSEG NELKULI ERTEK NEM ESIK EL.
   *
   * A tablan parositasi feltetel all, tehat ez a kombinacio ma nem tud
   * keletkezni -- egy regebbi sor vagy egy kozvetlen adatbazis-iras viszont
   * eloallithatja. Olyankor a puszta szam TOBBET er a gondolatjelnel: a kezelo
   * legalabb latja, hogy van ertek, es hogy hianyos. Az elnyelt adat csendben
   * tunne el, es epp azt nem venne eszre senki.
   */
  it("a mértékegység nélküli értéket is kiírja, nem nyeli el", async () => {
    api.detail.mockResolvedValue({ ...asset, performance: "500" });

    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("500")).toBeTruthy();
  });
});

/**
 * A SAV A LAP ALLAPOTAROL BESZEL, NEM A KAPCSOLATROL -- ES A HELYES SZAM NEM
 * EGY, HANEM ANNYI, AHANY ALLAPOTBA A LAP BE TUD KERULNI.
 *
 * Ez a lap kettobe: `asset ? loaded : empty`. A ket allitas EGYUTT fogja meg a
 * rogzult valasztast; kulon-kulon egyik sem. Egy adatlap, ami mindig
 * `loaded`-ot ad, a tipusellenorzesen ES az elso allitason is atmegy, es hideg
 * betolteskor azt mondana, hogy "a legutobb betoltott adatokat latod",
 * miközben a kepernyo ures.
 */
describe("AssetDetailPage kapcsolat nélkül", () => {
  beforeEach(() => setOnLine(false));

  afterEach(() => setOnLine(true));

  it("betöltött eszközlapon a frissítésről beszél", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByText("Cápasuli kompresszor");

    expect(await savotMond("loaded")).toBeTruthy();
  });

  it("üres képernyőn azt mondja, hogy ezért nincs adat", async () => {
    // SOHA NEM TELJESULO valasz: a lap a "meg semmi nem toltodott be"
    // allapotban marad, vagyis pont abban, amirol a masodik mondat szol.
    api.detail.mockReturnValue(new Promise(() => {}));
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await savotMond("empty")).toBeTruthy();
  });
});

/**
 * A MATRICAKOD LATSZIK AZ ADATLAPON.
 *
 * A MERT HIANY (nautilus, 2026-09-17): a matricat FEL lehetett vinni -- a
 * szerkesztoben van mezo, es a mentes el is kuldi --, de aki ranezett egy gepre,
 * amin ott a matrica, a rendszerben NEM tudta szemre visszakeresni. Egyetlen
 * adatlapon sem jelent meg. Beolvasassal mar mukodott, szemre nem.
 *
 * EZ NEM DONTES VOLT, HANEM HIANY: nem kepzelheto olyan olvasat, amiben
 * szandekos, hogy egy felvitt azonosito sehol nem latszik.
 */
/**
 * A KATEGORIA AZ ADATLAPON.
 *
 * A MERT HIANY (2026-09-22): a torzsadat-munka (#987) ota a kategoria egy
 * `AssetCategory` sorbol jon, a szerkeszto legordulomenube keri, es a szerver
 * ki is adja -- az adatlap viszont EGYETLEN helyen sem irta ki. Be lehetett
 * allitani, es utana csak a szerkesztot UJRANYITVA latszott.
 *
 * Ugyanaz az alak, mint a matricakodnal harom nappal korabban: a mezo IRHATO
 * volt, es nem volt OLVASHATO.
 */
describe("az eszköz kategóriája az adatlapon", () => {
  it("kiírja a kategóriát", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      category: "Szivattyú",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("Kategória")).toBeTruthy();
    const cimke = screen.getByText("Kategória");
    expect(cimke.nextElementSibling?.textContent).toBe("Szivattyú");
  });

  /**
   * KATEGORIA NELKUL A MEZO OTT MARAD, A PILOT URES-JELOLESSEL ("Nincs megadva"; a regi lapon gondolatjel).
   *
   * MI PIROSIT: ha a mezot csak akkor rajzolnank ki, amikor van erteke. Az
   * elrejtes ugyanugy nez ki, mint a mai hiba -- a kezelo nem tudna megmondani,
   * hogy ezen az eszkozon NINCS kategoria, vagy a lap nem mutatja.
   *
   * ES EZ NEM ELMELETI ESET: az atvezeto migracio SZANDEKOSAN hagy `NULL`-on
   * minden olyan sort, aminek a regi szoveges erteke egyetlen kategoriara sem
   * illeszkedett. Az a halmaz az, amit at kell nezni, tehat pont ott nem szabad
   * elrejteni a mezot (barracuda 44772, acrobot 44775).
   *
   * AZ ALLITAS A CIMKE UTANI ELEMRE MEGY, nem a jelolesre magara: a puszta
   * „van Nincs megadva" allitas akkor is zold lenne, ha EZ a mezo hianyozna.
   */
  it("kategória nélkül a mező ott marad, a pilot üres-jelöléssel", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("Kategória")).toBeTruthy();
    const cimke = screen.getByText("Kategória");
    expect(cimke.nextElementSibling?.textContent).toBe("Nincs megadva");
  });
});

describe("az eszköz matricakódja az adatlapon", () => {
  it("kiírja a matricakódot a többi azonosító közé", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      labelCode: "V2196",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("Matricakód")).toBeTruthy();
    // the pilot page shows it twice: among the identifiers and on the label panel
    expect(screen.getAllByText("V2196").length).toBeGreaterThan(0);
  });

  /**
   * MATRICA NELKUL A MEZO OTT MARAD, A PILOT URES-JELOLESSEL.
   *
   * MI PIROSIT: ha a mezot csak akkor rajzolnank ki, amikor van erteke. Az
   * ELREJTES ugyanugy nez ki, mint a mai hiba: a kezelo nem tudna megmondani,
   * hogy ezen a gepen NINCS matrica, vagy a lap nem mutatja.
   */
  it("matrica nélkül a mező ott marad, a pilot üres-jelöléssel", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("Matricakód")).toBeTruthy();
    const cimke = screen.getByText("Matricakód");
    expect(cimke.nextElementSibling?.textContent).toBe("Nincs megadva");
  });

  /**
   * A QR-PANEL A SAJAT KODJAT MUTATJA, NEM A MATRICAKODOT.
   *
   * A lapon KET kod all. A QR a `qrToken`-en (128 bit), a matricakod egy kiadott
   * keszletbol jon -- 260 ezer lehetoseg, amit egy belepett partner
   * vegigprobalhatna. Ezert nem cserelheto fel a ketto.
   *
   * MI PIROSIT: ha valaki a QR-panelbe teszi ki a matricakodot, vagy a
   * kirajzolt kodot arra csereli. Kivulrol mind a ketto ugy nez ki, mintha a
   * lap rendben lenne.
   *
   * === ES AZ ELSO VALTOZATA HALOTT VOLT, EZERT ALL ITT MASKEPP ===
   *
   * Eloszor a `assetsApi.qr(...)` ARGUMENTUMAIRA allitottam, hogy a matricakod
   * nem megy at. Lemertem: a QR-hivas AKKOR indul, amikor az eszkoz MEG NINCS
   * betoltve, tehat ott a matricakod nem is letezik -- egy szandekos "szivarogtato"
   * rontas is `undefined`-ot adott volna at, es az allitas ZOLD maradt. Nem a
   * kod volt jo: az allitas nem tudott elbukni.
   */
  it("a QR-panel a saját kódját mutatja, nem a matricakódot", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      labelCode: "V2196",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    const panel = await screen.findByLabelText("ESZ-0001 QR-kódja");
    // POZITIV KONTROLL: a panel a VEGPONT valaszat rajzolja ki. Enelkul az alabbi
    // tagadas egy URES panelre is teljesulne.
    expect(panel.querySelector("svg")).toBeTruthy();
    expect(panel.textContent).not.toContain("V2196");
  });
});

/**
 * KEPET IS FEL LEHET TOLTENI, NEM CSAK PDF-ET.
 *
 * Balazs kerese, 2026-09-22: "A webes feluleten szeretnem ha egy eszkoznel fel
 * lehetne tolteni kepet".
 *
 * AMIT EZ MER, ES AMIT NEM. A szerver a JPEG-et es a PNG-t MAR elfogadta
 * (`uploaded-file-type.ts`, a bajtok alairasat is nezi), a galeria pedig a kepet
 * MAR csempekent rajzolja -- arra a fenti "a fenykep kepkent latszik" allitas all.
 * Egyedul a FELTOLTO mezo zarta ki oket, es ez a harom allitas ott mer.
 *
 * A HARMADIK A KONTROLL, ES NEM DISZ: az elso ketto ZOLD LENNE akkor is, ha
 * valaki a PDF-et KICSERELTE volna kepre, ahelyett hogy melle vette volna. A
 * kerés bovites volt, nem csere.
 */
describe("AssetDetailPage csatolmány-feltöltés", () => {
  /*
    A MEZŐ MAGYARUL ÍR (UI-áttekintés, 3. csomag, 2026-11-03): a "Fénykép vagy PDF" mező natív `<input type="file">`
    volt, a böngésző nyelvén ("Choose File  No file chosen"). Most a közös magyar fájlmező rajzolja. MI PIROSÍT: ha a mező
    újra natív (a felirat nem magyar), vagy a kiválasztott fájl neve nem jelenik meg.
  */
  it("a fájlmező magyar felirattal áll, és kiírja a kiválasztott fájl nevét", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    const mezo = await screen.findByLabelText("Fénykép vagy PDF");
    expect(screen.getByText("Fájl kiválasztása")).toBeTruthy();
    expect(screen.getByText("Nincs kiválasztott fájl")).toBeTruthy();

    fireEvent.change(mezo, {
      target: {
        files: [new File(["bajtok"], "medence.jpg", { type: "image/jpeg" })],
      },
    });
    expect(await screen.findByText("medence.jpg")).toBeTruthy();
    expect(screen.queryByText("Nincs kiválasztott fájl")).toBeNull();
  });

  it("a fájlmező a képeket is elfogadja", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    const mezo = await screen.findByLabelText("Fénykép vagy PDF");
    const elfogadott = mezo.getAttribute("accept") ?? "";

    expect(elfogadott).toContain("image/jpeg");
    expect(elfogadott).toContain("image/png");
  });

  it("KONTROLL: a PDF-et továbbra is elfogadja", async () => {
    render(<AssetDetailPage assetId="asset-1" />);

    const mezo = await screen.findByLabelText("Fénykép vagy PDF");

    expect(mezo.getAttribute("accept") ?? "").toContain("application/pdf");
  });

  /**
   * ES AZ ATTRIBUTUM ONMAGABAN KEVES: az `accept` csak a BONGESZO valaszto
   * ablakat szukiti, a beküldest nem. Ez az allitas a teljes utat jarja vegig,
   * a mezotol a hivasig -- enelkul egy olyan urlap is atmenne, ami a kepet
   * elfogadja, de a kuldesnel eldobja.
   */
  it("a kiválasztott képet tényleg feltölti", async () => {
    api.uploadDocument.mockResolvedValue([]);
    render(<AssetDetailPage assetId="asset-1" />);

    const mezo = await screen.findByLabelText("Fénykép vagy PDF");
    const kep = new File(["bajtok"], "medence.jpg", { type: "image/jpeg" });
    fireEvent.change(mezo, { target: { files: [kep] } });
    fireEvent.click(screen.getByRole("button", { name: "Feltöltés" }));

    await waitFor(() => expect(api.uploadDocument).toHaveBeenCalledTimes(1));
    expect(api.uploadDocument.mock.calls[0]?.[3]).toBe(kep);
  });

  /*
    A MEZŐ A SIKERES FELTÖLTÉS UTÁN ÜRES (barracuda, 2063: régi viselkedés): az oldal a fájl-állapotot kiürítette, a
    valódi mezőt nem, így az tovább a feltöltött fájl nevét mutatta, és ugyanannak a fájlnak az újraválasztása nem
    váltott ki change eseményt. A happy-dom a fireEvent-tel beállított `files`-t megtartja, ezért itt az állítás a
    mező `value`-jának kiürítésére szól (egy böngészőben ez üríti a fájllistát). MI PIROSÍT: ha a mező a feltöltés után
    nem kap üres értéket, vagy ha ez egy SIKERTELEN feltöltés után is megtörténne (a fájl ott marad az újrapróbához).
  */
  it("a sikeres feltöltés után kiüríti a fájlmezőt, a sikertelen után nem", async () => {
    const beirasok: string[] = [];
    const figyel = (mezo: HTMLElement) =>
      Object.defineProperty(mezo, "value", {
        configurable: true,
        get: () => "",
        set: (v: string) => {
          beirasok.push(v);
        },
      });

    api.uploadDocument.mockRejectedValueOnce(new Error("Nem sikerült"));
    render(<AssetDetailPage assetId="asset-1" />);
    const mezo = await screen.findByLabelText("Fénykép vagy PDF");
    figyel(mezo);
    const kep = new File(["bajtok"], "medence.jpg", { type: "image/jpeg" });
    fireEvent.change(mezo, { target: { files: [kep] } });
    fireEvent.click(screen.getByRole("button", { name: "Feltöltés" }));
    await waitFor(() => expect(api.uploadDocument).toHaveBeenCalledTimes(1));
    await screen.findByText("Nem sikerült");
    expect(beirasok).toEqual([]);

    api.uploadDocument.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole("button", { name: "Feltöltés" }));
    await waitFor(() => expect(api.uploadDocument).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(beirasok).toEqual([""]));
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
describe("AssetDetailPage electricalCode felirata", () => {
  it("az új felirat (FP / Elektromos) látszik, a régi (MAT kód) sehol", async () => {
    // the pilot page draws a field only with a value
    api.detail.mockResolvedValue({
      ...asset,
      electricalCode: "FP-12",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("FP / Elektromos")).toBeTruthy();
    expect(screen.queryByText("MAT kód (elektromos)")).toBeNull();
    expect(screen.queryByText(/MAT kód/)).toBeNull();
  });
});

/**
 * AZ ARAMFELVETEL, A FOGYASZTAS (EREDETI BEJEGYZES) ES A BEKOTES AZ ADATLAPON
 * (Balazs, 2026-10-21, kanban 541e2716). A regi "Fogyasztas" sor (kW-szam)
 * megszunt; a "Fogyasztas (eredeti bejegyzes)" mostantol MINDIG kiiratik,
 * ahol van erteke -- a korabbi "csak ha elter a szamtol" feltetel a szam
 * kivezetesevel ertelmet vesztette.
 */
describe("AssetDetailPage áramfelvétele és bekötése", () => {
  it("kiírja az áramfelvételt, az eredeti bejegyzést és a bekötés feliratát", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      currentDraw: "6,15/5,5",
      powerConsumptionRaw: "0,75 kW",
      phaseConnection: "PHASE_1",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("Áramfelvétel")).toBeTruthy();
    // Az egység az érték MELLETT áll (Kelecsenyi Ferenc kérése): amper.
    expect(screen.getByText("6,15/5,5 A")).toBeTruthy();
    expect(screen.getByText("Fogyasztás (eredeti bejegyzés)")).toBeTruthy();
    expect(screen.getByText("0,75 kW")).toBeTruthy();
    expect(screen.getByText("Bekötés")).toBeTruthy();
    // A KÓD NEM SZIVÁROG KI: a felirat jelenik meg, nem a PHASE_1.
    expect(screen.getByText("I fázis")).toBeTruthy();
    expect(screen.queryByText("PHASE_1")).toBeNull();
    // A régi sor nincs többé.
    expect(screen.queryByText("Fogyasztás")).toBeNull();
  });
});

describe("AssetDetailPage fogyasztás-mezőinek egysége", () => {
  it("az egység nélküli érték megkapja: A az áramfelvételnél, kW a fogyasztásnál", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      currentDraw: "3",
      powerConsumptionRaw: "6,15/5,5",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("3 A")).toBeTruthy();
    // A perjeles Fogyasztás NEM kap egységet (acrobot döntése): a migráció
    // sem tudta, mi az, a kiírás se állítsa.
    expect(screen.getByText("6,15/5,5")).toBeTruthy();
    expect(screen.queryByText("6,15/5,5 kW")).toBeNull();
  });

  it("a tiszta számú Fogyasztás megkapja a kW-ot", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      powerConsumptionRaw: "1,5",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("1,5 kW")).toBeTruthy();
  });

  it("a már egységes érték nem kap másodikat", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      currentDraw: "3 A",
      powerConsumptionRaw: "0,75 kW",
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);

    expect(await screen.findByText("3 A")).toBeTruthy();
    expect(screen.getByText("0,75 kW")).toBeTruthy();
    expect(screen.queryByText("3 A A")).toBeNull();
    expect(screen.queryByText("0,75 kW kW")).toBeNull();
  });
});

/*
  A KARBANTARTÁS KÁRTYA ÜRESEN (Picasso 3.20): ha sem a telepítés, sem a garancia, sem az intervallum, sem a következő karbantartás nincs kitöltve, a kártya felirat nélküli üres doboz volt.
  MI PIROSÍT: ha üresen nem áll a mondat; ha kitöltött adatnál is ott áll; ha a kitöltött mező elvész.
*/
describe("AssetDetailPage karbantartás kártya", () => {
  it("üresen kimondja, hogy nincs karbantartási adat", async () => {
    api.detail.mockResolvedValue(asset);
    render(<AssetDetailPage assetId="asset-1" />);
    expect(
      await screen.findByText(/Még nincs karbantartási adat/),
    ).toBeTruthy();
  });

  it("kitöltött adatnál nincs ilyen mondat, és az adat látszik", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      serviceIntervalDays: 90,
    } as unknown as AssetDetail);
    render(<AssetDetailPage assetId="asset-1" />);
    expect(await screen.findByText("90 nap")).toBeTruthy();
    expect(screen.queryByText(/Még nincs karbantartási adat/)).toBeNull();
  });
});

/**
 * EGY MENTÉS (Picasso 3.20-a). Eddig az oldalsáv "Helyszíni állapot" kártyája a saját "Állapot mentése" gombjával írta a
 * státuszt, a következő karbantartást és a belső megjegyzést, a szerkesztő pedig ugyanezt a hármat a többivel. Most csak a
 * szerkesztő ír; az adatlap olvasva mutatja őket. Ami pirosra fordítja: egy második mentés-gomb vagy státusz-választó az
 * adatlapon, a szerkesztőre vivő út hiánya, vagy egy elnyelt belső megjegyzés.
 */
describe("AssetDetailPage: egy mentés, a szerkesztőben", () => {
  it("az adatlapon nincs külön állapot-mentés és státusz-választó; a módosítás a szerkesztőre visz", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByRole("heading", { level: 1 });
    expect(
      screen.queryByRole("button", { name: /Állapot mentése/ }),
    ).toBeNull();
    expect(screen.queryByText("Helyszíni állapot")).toBeNull();
    expect(screen.queryByText("Eszköz státusza")).toBeNull();
    expect(screen.queryAllByRole("option", { name: "Aktív" })).toHaveLength(0);
    const edit = screen.getByRole("link", { name: /Eszköz módosítása/ });
    expect(edit.getAttribute("href")).toBe(
      "/szerviz/eszkozok/asset-1/szerkesztes",
    );
    expect(api.update).not.toHaveBeenCalled();
  });

  it("a belső megjegyzés olvasva látszik; üresen megmondja, hol adható meg", async () => {
    api.detail.mockResolvedValue({ ...asset, notes: "A szűrő\nnegyedévente" });
    const { unmount } = render(<AssetDetailPage assetId="asset-1" />);
    expect(await screen.findByText(/A szűrő/)).toBeTruthy();
    expect(
      screen.queryByRole("textbox", { name: "Belső megjegyzés" }),
    ).toBeNull();
    unmount();

    api.detail.mockResolvedValue({ ...asset, notes: null });
    render(<AssetDetailPage assetId="asset-1" />);
    expect(
      await screen.findByText(
        "Nincs belső megjegyzés; az Eszköz módosítása lapon adható meg.",
      ),
    ).toBeTruthy();
  });
});

/**
 * A VESZÉLYES SZAKASZ A LEGUTOLSÓ (acrobot 63509, murena 390 px-es képe): telefonon a két oszlop egymás alá kerül, és az Eszköz
 * kivezetése eddig a QR-kártya és a Belső megjegyzés ELŐTT állt. A happy-dom nem rendez el: a telefonos sorrend a DOM-sorrend, a széles
 * képernyős hely a rács-osztályokból olvasható. MI PIROSÍT: a kivezetés a QR, a megjegyzés vagy a hierarchia elé kerül; széles képernyőn
 * nem a bal oszlop alatt áll.
 */
describe("AssetDetailPage: a kivezetés a lap végén", () => {
  it("a DOM-ban (telefonon) az Eszköz kivezetése a QR, a Belső megjegyzés és a hierarchia UTÁN áll", async () => {
    api.detail.mockResolvedValue({
      ...asset,
      ancestors: [{ id: "p1", assetNumber: "ESZ-0000", name: "Főegység" }],
    });
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByRole("heading", { level: 1 });
    const retire = screen.getByRole("heading", { name: "Eszköz kivezetése" });
    for (const title of [
      "QR-azonosító",
      "Belső megjegyzés",
      "Eszközhierarchia",
    ]) {
      const card = screen.getAllByText(title).at(-1)!;
      expect(
        card.compareDocumentPosition(retire) & Node.DOCUMENT_POSITION_FOLLOWING,
        title,
      ).toBeTruthy();
    }
  });

  it("széles képernyőn a bal oszlop alatt: a második sor első oszlopa, a jobb oszlop két sort fog át", async () => {
    render(<AssetDetailPage assetId="asset-1" />);
    await screen.findByRole("heading", { level: 1 });
    const retireBox = screen
      .getByRole("heading", { name: "Eszköz kivezetése" })
      .closest("div.empty\\:hidden") as HTMLElement;
    expect(retireBox.className).toMatch(/lg:col-start-1/);
    expect(retireBox.className).toMatch(/lg:row-start-2/);
    const grid = retireBox.parentElement as HTMLElement;
    expect(grid.className).toMatch(/lg:grid-rows-\[auto_1fr\]/);
    const right = screen
      .getAllByText("QR-azonosító")
      .at(-1)!
      .closest("div.lg\\:row-span-2");
    expect(right).not.toBeNull();
  });
});

/**
 * A MEGŐRZÉS ALATT ÁLLÓ DOKUMENTUM (task t-20261205-dokumodell-torlo; az API: #3219).
 *
 * Egy PERMANENT vagy még le nem járt dokumentum törlésére a szerver 409-et ad. Ha a kódja
 * `DOCUMENT_RETAINED_OVERRIDABLE`, egy belső OWNER vagy ADMIN indokkal mégis törölheti: a lap ekkor
 * egy második kérdést nyit, ami bekéri az indokot, és a törlést az indokkal ismétli meg. Mindenki
 * más, és a visszatartott dokumentum (`DOCUMENT_RETAINED_HELD`) a szerver mondatát kapja, második
 * kérdés nélkül.
 */
describe("AssetDetailPage: megőrzés alatt álló dokumentum", () => {
  const RETAINED =
    // the server's sentence as it is built since acrobot 66517: the Hungarian class name, no code and no raw id
    "A dokumentum megőrzés alatt áll, ezért nem törölhető: „szamla-2026-08.pdf” (örök megőrzésű, nem jár le). Tulajdonos vagy adminisztrátor indok megadásával törölheti.";
  const originalUser = { ...session.user };
  afterEach(() => {
    session.user = { ...originalUser };
  });

  async function firstAnswer(code: string) {
    api.deleteDocument.mockRejectedValueOnce(new ApiError(RETAINED, 409, code));
    await openDocumentConfirm();
    fireEvent.click(screen.getByRole("button", { name: "Végleges törlés" }));
  }

  it("az adminisztrátortól indokot kér, és az indokkal ismétli a törlést", async () => {
    await firstAnswer("DOCUMENT_RETAINED_OVERRIDABLE");
    const dialog = await screen.findByRole("dialog", {
      name: "Megőrzés alatt álló dokumentum törlése",
    });
    expect(dialog.textContent).toMatch(/örök megőrzésű/);
    // said once, by the server's sentence: the dialog does not repeat it (t-20261205-dokumodell-kepek)
    expect(dialog.textContent).toMatch(/indok megadásával törölheti/);
    expect(dialog.textContent).not.toMatch(/indokkal törölheted/);
    expect(dialog.textContent).toMatch(/szamla-2026-08\.pdf/);
    expect(api.deleteDocument).toHaveBeenCalledTimes(1);

    const submit = screen.getByRole("button", { name: "Törlés indokkal" });
    const field = screen.getByLabelText("A törlés indoka");
    // a szerver határa 5 karakter: a rövidebb indokot a gomb el sem küldi
    fireEvent.change(field, { target: { value: "  abc  " } });
    expect(submit).toBeDisabled();
    expect(dialog.textContent).toMatch(/legalább 5 karakter/);

    api.deleteDocument.mockResolvedValueOnce({ ok: true });
    fireEvent.change(field, {
      target: { value: "  Téves feltöltés, rossz eszköz  " },
    });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);

    await waitFor(() =>
      expect(api.deleteDocument).toHaveBeenLastCalledWith(
        "token-1",
        "asset-1",
        "doc-1",
        "Téves feltöltés, rossz eszköz",
      ),
    );
    expect(await screen.findByText("A dokumentum törölve.")).toBeTruthy();
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", {
          name: "Megőrzés alatt álló dokumentum törlése",
        }),
      ).not.toBeInTheDocument(),
    );
  });

  it("a Mégsem nem töröl, és nem kér újra", async () => {
    await firstAnswer("DOCUMENT_RETAINED_OVERRIDABLE");
    await screen.findByRole("dialog", {
      name: "Megőrzés alatt álló dokumentum törlése",
    });
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(api.deleteDocument).toHaveBeenCalledTimes(1);
  });

  it("nem adminisztrátornak nem kér indokot, a szerver mondatát mutatja", async () => {
    session.user = { ...originalUser, role: "SERVICE" };
    await firstAnswer("DOCUMENT_RETAINED_OVERRIDABLE");
    expect(await screen.findByText(RETAINED)).toBeTruthy();
    expect(
      screen.queryByRole("dialog", {
        name: "Megőrzés alatt álló dokumentum törlése",
      }),
    ).not.toBeInTheDocument();
    expect(api.deleteDocument).toHaveBeenCalledTimes(1);
  });

  it("partnerhez kötött adminisztrátornak sem kér indokot", async () => {
    session.user = { ...originalUser, customerId: "customer-1" };
    await firstAnswer("DOCUMENT_RETAINED_OVERRIDABLE");
    expect(await screen.findByText(RETAINED)).toBeTruthy();
    expect(
      screen.queryByRole("dialog", {
        name: "Megőrzés alatt álló dokumentum törlése",
      }),
    ).not.toBeInTheDocument();
  });

  it("visszatartott dokumentumnál az adminisztrátortól sem kér indokot", async () => {
    await firstAnswer("DOCUMENT_RETAINED_HELD");
    expect(await screen.findByText(RETAINED)).toBeTruthy();
    expect(
      screen.queryByRole("dialog", {
        name: "Megőrzés alatt álló dokumentum törlése",
      }),
    ).not.toBeInTheDocument();
  });
});

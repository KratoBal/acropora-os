import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Session } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PilotContractDetailPage } from "./pilot-contract-detail-page";
import { readContractInvoiceHandoff } from "@/components/billing/contract-invoice-handoff";
import { ApiError } from "@/lib/api/client";
import type { ContractSummary } from "@/lib/api/contracts";

/**
 * ÁTMÁSOLVA A RÉGI `contract-detail-page.component.test.tsx`-BŐL
 * (2026-09-25, Figma 13. kör) -- az állítások nem változtak, csak a
 * komponens neve és egy kötelező `next/font/local` mock került hozzá (a
 * `PilotThemeRoot` ezen múlik, lásd a többi pilot-teszt fejlécét).
 */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  update: vi.fn(),
  quantityUnits: vi.fn(),
}));
const orderApi = vi.hoisted(() => ({
  list: vi.fn(),
  createContractJob: vi.fn(),
  createMissingSheet: vi.fn(),
  uploadCustomerForm: vi.fn(),
  uploadSignedDocument: vi.fn(),
}));
const worksheetsApi = vi.hoisted(() => ({ departments: vi.fn() }));
const assetsApi = vi.hoisted(() => ({ list: vi.fn(), scanLabel: vi.fn() }));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/lib/api/contracts", () => ({ contractsApi: api }));
vi.mock("@/lib/api/maintenance-orders", () => ({
  maintenanceOrdersApi: orderApi,
}));
vi.mock("@/lib/api/worksheets", () => ({ worksheetsApi }));
// A JobAssetPicker sajat API-t hasznal (assetsApi) -- mockolva, hogy a
// teszt ne induljon valodi halozati hivast.
vi.mock("@/lib/api/assets", () => ({ assetsApi }));

function session(token: string | undefined): Session {
  return {
    id: "session-1",
    token,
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
}

function contract(): ContractSummary {
  return {
    id: "contract-1",
    customerId: "customer-1",
    customer: { id: "customer-1", displayName: "Fővárosi Állatkert" },
    number: "SZ2026/0000019",
    title: "Éves karbantartás",
    validFrom: "2026-01-01T00:00:00.000Z",
    validTo: null,
    status: "ACTIVE",
    kind: "MAINTENANCE",
    _count: { maintenanceOrders: 0 },
    notes: null,
    organizationalUnitName: null,
    contactPersonName: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    documents: [],
    items: [],
  };
}

/**
 * BALÁZS ÉLES HIBÁJA, 2026-09-24 17:39: az adatlap örökre "Szerződés
 * betöltése…" állapotban maradt, mert az effektus `if (token)` mögé volt
 * zárva, és éles (jelszavas, süti-alapú) bejelentkezésnél a
 * `Session.token` MINDIG `undefined` -- a kliens oldalon nincs olvasható
 * token, a böngésző httpOnly sütije hitelesít. Ez a teszt PONTOSAN ezt a
 * kalibrációt méri: üres tokennel renderelve is le kell futnia a
 * betöltésnek.
 */
describe("PilotContractDetailPage -- betöltés token nélkül (éles, süti-alapú bejelentkezés)", () => {
  beforeEach(() => {
    api.detail.mockReset();
    api.update.mockReset();
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
  });

  it("üres (undefined) tokennel is elindítja a betöltést, nem marad örökre 'betöltés…' állapotban", async () => {
    auth.session = session(undefined);
    api.detail.mockResolvedValue(contract());

    render(<PilotContractDetailPage contractId="contract-1" />);

    await screen.findByText("SZ2026/0000019");
    expect(api.detail).toHaveBeenCalledWith("", "contract-1");
    expect(orderApi.list).toHaveBeenCalledWith("", "contract-1");
  });

  /*
    POZITÍV KONTROLL: a fejlesztői (Bearer-tokenes) bejelentkezésnél is
    ugyanígy fusson le -- e nélkül egy jövőbeli "csak akkor töltsön be, ha
    VAN token" visszaállítás is zölden menne át a fenti egyetlen eseten.
  */
  it("valódi tokennel is lefut a betöltés", async () => {
    auth.session = session("dev-token");
    api.detail.mockResolvedValue(contract());

    render(<PilotContractDetailPage contractId="contract-1" />);

    await screen.findByText("SZ2026/0000019");
    expect(api.detail).toHaveBeenCalledWith("dev-token", "contract-1");
  });
});

const DEPARTMENT: import("@acropora/types").WorksheetDepartmentSummary = {
  id: "department-1",
  parentId: null,
  code: "CAP",
  name: "Cápasuli",
  isActive: true,
};

/**
 * ACROBOT KÉRÉSE, 2026-09-24 20:36 (élesben blokkoló): a szerver mindig is
 * tudta a tétel helyszínét és eszközeit, a webes felületen sehol nem volt
 * hozzá mező. Ezek a tesztek a szerkesztő oldal ÚJ részét mérik.
 */
describe("PilotContractDetailPage -- tétel helyszíne és eszközei", () => {
  beforeEach(() => {
    auth.session = session("dev-token");
    api.update.mockReset();
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments
      .mockReset()
      .mockResolvedValue({ items: [DEPARTMENT] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  function contractWithItem(): ContractSummary {
    return {
      ...contract(),
      items: [
        {
          id: "item-1",
          position: 1,
          description: "Cápasuli RO karbantartás",
          unitNet: "410000",
          quantity: "1",
          occasionsPerYear: 4,
          vatRatePercent: "27",
          unitOfMeasureId: null,
          unitOfMeasure: null,
          departmentId: null,
          assets: [],
          repairFeeWorkdayHours: null,
          repairFeeWorkdayOffHours: null,
          repairFeeHoliday: null,
          repairWeight: null,
          repairTotal: null,
        },
      ],
    };
  }

  it("felkínálja a partner helyszíneit a tétel alatt", async () => {
    api.detail.mockResolvedValue(contractWithItem());

    render(<PilotContractDetailPage contractId="contract-1" />);
    // A "Cápasuli RO karbantartás" szöveg KÉT helyen is szerepel (a
    // "Szerződéses tételek" kártyán ÉS a "Megrendelőlapok" kártya
    // jelölőnégyzet-listáján), ezért az árat keressük, ami csak az elsőn.
    await screen.findByText(/410000 Ft/);

    expect(
      await screen.findByRole("option", { name: "Cápasuli (CAP)" }),
    ).toBeTruthy();
  });

  it("a tétel archivált helyszíne névvel és (archivált) jelzéssel látszik, nem választható, más archivált nincs a listában", async () => {
    const archived = { ...DEPARTMENT, id: "old-1", code: "OLD", name: "Régi" };
    worksheetsApi.departments.mockResolvedValue({
      items: [
        DEPARTMENT,
        { ...archived, isActive: false },
        { ...archived, id: "old-2", code: "OL2", isActive: false },
      ],
    });
    const stored = contractWithItem();
    stored.items[0]!.departmentId = "old-1";
    api.detail.mockResolvedValue(stored);

    render(<PilotContractDetailPage contractId="contract-1" />);
    const option = (await screen.findByRole("option", {
      name: "Régi (OLD) (archivált)",
    })) as HTMLOptionElement;

    expect(option.disabled).toBe(true);
    expect(option.selected).toBe(true);
    expect(screen.queryByRole("option", { name: /OL2/ })).toBeNull();
  });

  it("ha a partnernek csak archivált helyszíne van, a lap kimondja, hogy nincs választható", async () => {
    worksheetsApi.departments.mockResolvedValue({
      items: [{ ...DEPARTMENT, isActive: false }],
    });
    api.detail.mockResolvedValue(contractWithItem());

    render(<PilotContractDetailPage contractId="contract-1" />);

    expect(
      await screen.findByText("Ehhez a partnerhez nincs felvéve helyszín."),
    ).toBeTruthy();
  });

  it("az aláírt PDF feltöltésének elutasítása után a lista újra betöltődik", async () => {
    const issued = {
      id: "order-1",
      number: "MR-1",
      status: "ISSUED",
      source: "GENERATED",
      serviceJobId: null,
      missingSheetReason: null,
      occasionYear: 2026,
      contract: { id: "contract-1", number: "SZ", title: "T" },
      items: [],
      documents: [],
    };
    orderApi.list
      .mockResolvedValueOnce([issued])
      .mockResolvedValue([{ ...issued, status: "REVOKED" }]);
    orderApi.uploadSignedDocument
      .mockReset()
      .mockRejectedValue(new ApiError("Közben visszavonták.", 409));
    api.detail.mockResolvedValue(contractWithItem());

    render(<PilotContractDetailPage contractId="contract-1" />);
    const input = (
      await screen.findByText("Aláírt PDF feltöltése")
    ).querySelector("input") as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(["x"], "a.pdf", { type: "application/pdf" })],
      },
    });

    expect(await screen.findByText("Közben visszavonták.")).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByText("Aláírt PDF feltöltése")).toBeNull(),
    );
    expect(orderApi.list).toHaveBeenCalledTimes(2);
  });

  it("a kiválasztott helyszínt elküldi a mentéskor, a tétel többi adatával együtt", async () => {
    api.detail.mockResolvedValue(contractWithItem());
    api.update.mockResolvedValue(contractWithItem());

    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText(/410000 Ft/);
    // A helyszín-lista KÜLÖN, a tétel-lekéréstől független hívásból töltődik
    // be (worksheetsApi.departments) -- teli csomagfutásnál lassabb is lehet
    // az árnál, ezért a mezőt magát is meg kell várni, nem elég az árra.
    const departmentField = await screen.findByLabelText("Helyszín");

    fireEvent.change(departmentField, {
      target: { value: "department-1" },
    });
    fireEvent.click(screen.getByText("Módosítások mentése"));

    await waitFor(() =>
      expect(api.update).toHaveBeenCalledWith(
        "dev-token",
        "contract-1",
        expect.objectContaining({
          items: [
            expect.objectContaining({
              id: "item-1",
              description: "Cápasuli RO karbantartás",
              departmentId: "department-1",
              assetIds: [],
            }),
          ],
        }),
      ),
    );
  });

  /**
   * Balázs éles hibája (2026-09-24 21:48, Állatkert): a mentés után a
   * kijelölt tételek listája ("Megrendelőlap kiállítása (N tétel)") a
   * RÉGI tétel-számot mutatta, mert a `save()` csak a `contract` state-et
   * frissítette a szerver válaszából, a kijelölés-állapotot nem. Ez a
   * teszt a `applyContractDetail` közös inicializálást méri: a mentés
   * utáni válaszban egy ÚJ tétellel bővült listának a kijelölés-száma is
   * ehhez igazodjon, ne a mentés előtti tétel-számhoz.
   */
  it("mentés után a kijelölt tételek száma a szerver ÚJ válaszához igazodik, nem a réginek", async () => {
    api.detail.mockResolvedValue(contractWithItem());
    api.update.mockResolvedValue({
      ...contractWithItem(),
      items: [
        ...contractWithItem().items,
        {
          id: "item-2",
          position: 2,
          description: "Új tétel",
          unitNet: "5000",
          quantity: "1",
          occasionsPerYear: 1,
          vatRatePercent: "27",
          unitOfMeasureId: null,
          unitOfMeasure: null,
          departmentId: null,
          assets: [],
          repairFeeWorkdayHours: null,
          repairFeeWorkdayOffHours: null,
          repairFeeHoliday: null,
          repairWeight: null,
          repairTotal: null,
        },
      ],
    });

    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText(/410000 Ft/);
    expect(screen.getByText("Megrendelőlap kiállítása (1 tétel)")).toBeTruthy();

    fireEvent.click(screen.getByText("Módosítások mentése"));

    await waitFor(() =>
      expect(
        screen.getByText("Megrendelőlap kiállítása (2 tétel)"),
      ).toBeTruthy(),
    );
  });
});

/**
 * BALÁZS ÉLES HIBÁJA, 2026-09-24 20:31 (acrobot kártyája 31f8c5b4): egy
 * duplikált szerződésszámmal mentett, és csak egy általános "A kérés
 * feldolgozása nem sikerült" jelent meg -- a mező alatt semmi. A 409-es
 * választ mostantól a MEZŐ alatt kell mutatni, nem egy általános dobozban.
 */
describe("PilotContractDetailPage -- duplikált szerződésszám (409)", () => {
  beforeEach(() => {
    api.detail.mockReset().mockResolvedValue(contract());
    api.update.mockReset();
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
    auth.session = session("dev-token");
  });

  it("a szerződésszám mező alatt mutatja a 409 üzenetét, nem egy általános dobozban", async () => {
    api.update.mockRejectedValue(
      new ApiError("Ez a szerződésszám már létezik (SZ2026/0000019).", 409),
    );

    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText("SZ2026/0000019");

    fireEvent.click(screen.getByText("Módosítások mentése"));

    await screen.findByText("Ez a szerződésszám már létezik (SZ2026/0000019).");
    expect(screen.queryByText("Mentési hiba")).toBeNull();
  });

  it("a mező szerkesztése törli a korábbi 409-hibát", async () => {
    api.update.mockRejectedValue(
      new ApiError("Ez a szerződésszám már létezik (SZ2026/0000019).", 409),
    );

    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText("SZ2026/0000019");
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await screen.findByText("Ez a szerződésszám már létezik (SZ2026/0000019).");

    fireEvent.change(screen.getByLabelText("Szerződésszám *"), {
      target: { value: "SZ2026/0000020" },
    });

    await waitFor(() =>
      expect(
        screen.queryByText("Ez a szerződésszám már létezik (SZ2026/0000019)."),
      ).toBeNull(),
    );
  });

  it("egy nem-409 hibát a régi, általános dobozban mutatja", async () => {
    api.update.mockRejectedValue(new Error("VALAMI MÁS HIBA"));

    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText("SZ2026/0000019");

    fireEvent.click(screen.getByText("Módosítások mentése"));

    await screen.findByText("Mentési hiba");
    expect(screen.getByText("VALAMI MÁS HIBA")).toBeTruthy();
  });
});

/*
  A MEGLÉVŐ TÉTEL TÖRLÉSE AZ ADATLAPON (kártya c014db6f). A szerver a listából
  kimaradó tételt törli, a megmaradók azonosítója marad
  (`contracts.repository.ts` `update()`); a megrendelőlap-tétel `Restrict`-tel
  mutat rá, tehat egy megrendelőlapban szereplő tétel törlése 409-et adna. MI
  PIROSÍT: ha a törölt tétel mégis elmegy, vagy a megmaradó más azonosítóval;
  ha egy megrendelőlapban szereplő tétel törölhető; ha a betöltés alatt is az.
*/
describe("PilotContractDetailPage -- tétel törlése", () => {
  const item = (id: string, position: number, description: string) => ({
    id,
    position,
    description,
    unitNet: `${position}000`,
    quantity: "1",
    occasionsPerYear: 1,
    vatRatePercent: "27",
    unitOfMeasureId: null,
    unitOfMeasure: null,
    departmentId: null,
    assets: [],
    repairFeeWorkdayHours: null,
    repairFeeWorkdayOffHours: null,
    repairFeeHoliday: null,
    repairWeight: null,
    repairTotal: null,
  });
  const twoItems = (): ContractSummary => ({
    ...contract(),
    items: [item("item-1", 1, "Szűrőcsere"), item("item-2", 2, "Vízcsere")],
  });

  beforeEach(() => {
    auth.session = session("dev-token");
    api.detail.mockReset().mockResolvedValue(twoItems());
    api.update.mockReset();
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  it("a törölt tétel nem megy a mentéskor, a megmaradó a saját azonosítójával megy, és utána eltűnik", async () => {
    api.update.mockResolvedValue({
      ...contract(),
      items: [item("item-1", 1, "Szűrőcsere")],
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const torles = await screen.findByRole("button", {
      name: "2. tétel törlése",
    });
    await waitFor(() => expect(torles.hasAttribute("disabled")).toBe(false));

    fireEvent.click(torles);
    fireEvent.click(screen.getByText("Módosítások mentése"));

    await waitFor(() => expect(api.update).toHaveBeenCalled());
    const items = api.update.mock.calls[0]![2].items as { id: string }[];
    expect(items.map((sent) => sent.id)).toEqual(["item-1"]);
    await waitFor(() => expect(screen.queryByText(/2000 Ft/)).toBeNull());
    expect(screen.getByText(/1000 Ft × 1 db/)).toBeTruthy();
  });

  it("WEB-CONTRACT-ORDER-NO-SHEET: az aláírt, lap nélküli megrendelőlap megmondja, miért, és a gombbal pótolható", async () => {
    const signed = {
      id: "order-1",
      number: "MR-1",
      status: "SIGNED",
      source: "GENERATED",
      serviceJobId: null,
      missingSheetReason: "Archivált helyszínre nem nyitható munkalap: „A”.",
      occasionYear: 2026,
      contract: { id: "contract-1", number: "SZ", title: "T" },
      items: [],
      documents: [],
    };
    orderApi.list
      .mockResolvedValueOnce([signed])
      .mockResolvedValue([{ ...signed, serviceJobId: "job-9" }]);
    orderApi.createMissingSheet.mockReset().mockResolvedValue({});
    render(<PilotContractDetailPage contractId="contract-1" />);

    expect(
      await screen.findByText(/A karbantartási lap nem készült el/),
    ).toBeTruthy();
    expect(screen.getByText(/Archivált helyszínre nem nyitható/)).toBeTruthy();
    const button = screen.getByRole("button", {
      name: "Karbantartási lap elkészítése",
    });
    fireEvent.click(button);
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);

    expect(
      await screen.findByRole("link", { name: "Karbantartási lap" }),
    ).toBeTruthy();
    expect(orderApi.createMissingSheet).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/nem készült el/)).toBeNull();
  });

  it("megrendelőlapban szereplő tétel nem törölhető, és ki van írva, miért", async () => {
    orderApi.list.mockResolvedValue([
      {
        id: "order-1",
        number: "MR-1",
        status: "REVOKED",
        occasionYear: 2026,
        issuedAt: "2026-10-01T00:00:00.000Z",
        issuedByName: null,
        signedAt: null,
        revokedAt: "2026-10-02T00:00:00.000Z",
        revokedByName: null,
        revokeReason: null,
        contract: { id: "contract-1", number: "SZ", title: "T" },
        items: [
          {
            id: "order-item-1",
            description: "Vízcsere",
            unitNet: "2000",
            quantity: "1",
            vatRatePercent: "27",
            contractItem: { id: "item-2", position: 2, departmentId: null },
          },
        ],
        documents: [],
      },
    ]);
    render(<PilotContractDetailPage contractId="contract-1" />);
    const zart = await screen.findByRole("button", {
      name: "2. tétel törlése",
    });
    await waitFor(() =>
      expect(
        screen.getByText(
          "Ehhez a tételhez már készült megrendelőlap, ezért nem törölhető.",
        ),
      ).toBeTruthy(),
    );
    expect(zart.hasAttribute("disabled")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "1. tétel törlése" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("amíg a megrendelőlapok nem töltődtek be, nem törölhető", async () => {
    orderApi.list.mockReturnValue(new Promise(() => {}));
    render(<PilotContractDetailPage contractId="contract-1" />);
    const gomb = await screen.findByRole("button", {
      name: "1. tétel törlése",
    });
    expect(gomb.hasAttribute("disabled")).toBe(true);
  });
});

/*
  A TÉTEL SZERKESZTÉSE ÉS FELVÉTELE AZ ADATLAPON (kártya c014db6f, Ág Luca,
  2026-10-05 07:47 UTC: mentés és újranyitás után is szerkeszthetők legyenek).
  Mérve előtte: az újranyitott szerződés tételei csak olvashatók voltak, csak a
  helyszín és az eszközök változtak. MI PIROSÍT: ha a módosítás nem megy el,
  vagy más azonosítóval; ha az új tétel azonosítót kap a kliensen; ha egy
  kiürített mezővel menteni lehet; ha a még el nem mentett tétel
  megrendelőlapra kijelölhető.
*/
describe("PilotContractDetailPage -- tétel szerkesztése és felvétele", () => {
  const item = (id: string, position: number, description: string) => ({
    id,
    position,
    description,
    unitNet: `${position}000`,
    quantity: "1",
    occasionsPerYear: 1,
    vatRatePercent: "27",
    unitOfMeasureId: null,
    unitOfMeasure: null,
    departmentId: null,
    assets: [],
    repairFeeWorkdayHours: null,
    repairFeeWorkdayOffHours: null,
    repairFeeHoliday: null,
    repairWeight: null,
    repairTotal: null,
  });
  const twoItems = (): ContractSummary => ({
    ...contract(),
    items: [item("item-1", 1, "Szűrőcsere"), item("item-2", 2, "Vízcsere")],
  });

  beforeEach(() => {
    auth.session = session("dev-token");
    api.detail.mockReset().mockResolvedValue(twoItems());
    api.update.mockReset().mockResolvedValue(twoItems());
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  it("a módosított tétel a saját azonosítójával, az új értékekkel megy", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.change(await screen.findByLabelText("1. tétel leírása"), {
      target: { value: "Szűrőcsere és mosás" },
    });
    fireEvent.change(screen.getByLabelText("1. tétel nettó egységára"), {
      target: { value: "1500" },
    });
    fireEvent.change(screen.getByLabelText("1. tétel alkalma évente"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByText("Módosítások mentése"));

    await waitFor(() => expect(api.update).toHaveBeenCalled());
    const items = api.update.mock.calls[0]![2].items as Record<
      string,
      unknown
    >[];
    expect(items[0]).toMatchObject({
      id: "item-1",
      description: "Szűrőcsere és mosás",
      unitNet: "1500",
      occasionsPerYear: 4,
    });
    expect(items[1]).toMatchObject({ id: "item-2", description: "Vízcsere" });
  });

  it("az új tétel azonosító nélkül, a végére kerül; a meglévők azonosítója marad", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText("1. tétel leírása");
    fireEvent.click(screen.getByText("Tétel hozzáadása"));
    fireEvent.change(screen.getByLabelText("3. tétel leírása"), {
      target: { value: "Pumpacsere" },
    });
    fireEvent.change(screen.getByLabelText("3. tétel nettó egységára"), {
      target: { value: "9000" },
    });
    fireEvent.click(screen.getByText("Módosítások mentése"));

    await waitFor(() => expect(api.update).toHaveBeenCalled());
    const items = api.update.mock.calls[0]![2].items as Record<
      string,
      unknown
    >[];
    expect(items.map((sent) => sent.id)).toEqual([
      "item-1",
      "item-2",
      undefined,
    ]);
    expect("id" in items[2]!).toBe(false);
    expect(items[2]).toMatchObject({
      description: "Pumpacsere",
      unitNet: "9000",
    });
  });

  it("kiürített leírással nem menthető, és kiírja, mi hiányzik", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.change(await screen.findByLabelText("2. tétel leírása"), {
      target: { value: "  " },
    });
    // a hiány a lap tetején ÉS a tételek alatti mentés mellett is megjelenik
    expect(screen.getAllByText(/minden tétel kitöltése/)).toHaveLength(2);
    expect(
      screen
        .getByText("Módosítások mentése")
        .closest("button")!
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Szerződés mentése" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("a még el nem mentett tétel nem jelölhető ki megrendelőlapra", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText("1. tétel leírása");
    const before = screen.getAllByRole("checkbox").length;
    fireEvent.click(screen.getByText("Tétel hozzáadása"));
    expect(screen.getAllByRole("checkbox")).toHaveLength(before);
  });
});

/*
  A JAVÍTÁSI DÍJAK AZ ADATLAPON (kártya 3d80a18d): ha ki vannak töltve,
  látszanak, és szerkeszthetők. MI PIROSÍT: ha a kitöltött díj nem látszik; ha
  a módosítás vagy a törlés (üres mező -> null) nem megy el.
*/
describe("PilotContractDetailPage -- javítási díjak", () => {
  const withFees = (): ContractSummary => ({
    ...contract(),
    items: [
      {
        id: "item-1",
        position: 1,
        description: "Óradíj - technikus",
        unitNet: "0",
        quantity: "1",
        occasionsPerYear: 1,
        vatRatePercent: "27",
        unitOfMeasureId: null,
        unitOfMeasure: null,
        departmentId: null,
        assets: [],
        repairFeeWorkdayHours: "9000",
        repairFeeWorkdayOffHours: "13000",
        repairFeeHoliday: "14500",
        repairWeight: "90",
        repairTotal: "10125000",
      },
    ],
  });

  beforeEach(() => {
    auth.session = session("dev-token");
    api.detail.mockReset().mockResolvedValue(withFees());
    api.update.mockReset().mockResolvedValue(withFees());
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  it("a kitöltött díjak látszanak a tétel alatt", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    expect(
      await screen.findByText(
        /Javítási díjak \(nettó\): munkaidőben 9000 Ft · munkaidőn kívül 13\s000 Ft · munkaszüneti és ünnepnapon 14\s500 Ft · súlyszám 90 · összesen 10\s125\s000 Ft/,
      ),
    ).toBeTruthy();
  });

  it("a módosított díj elmegy, a kiürített nullként", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.change(
      await screen.findByLabelText(
        "1. tétel Munkanapon, munkaidőben (nettó Ft)",
      ),
      { target: { value: "9500" } },
    );
    fireEvent.change(screen.getByLabelText("1. tétel Összesen (nettó Ft)"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2].items[0]).toMatchObject({
      id: "item-1",
      repairFeeWorkdayHours: "9500",
      repairFeeWorkdayOffHours: "13000",
      repairTotal: null,
    });
  });
});

/*
  A SZERZŐDÉS FAJTÁJA AZ ADATLAPON (hétfői lista M4). MI PIROSÍT: ha egy
  megrendelőlappal bíró szerződésnél a „Beszerzés” választható maradna, vagy
  nem mondaná meg, miért nem; ha a beszerzési szerződés megrendelőlap-kártyát,
  alkalom mezőt vagy helyszínt mutatna; ha a mentés nem a fajtát és a
  beszerzés mezőit küldené.
*/
describe("PilotContractDetailPage -- a szerződés fajtája", () => {
  const item = {
    id: "item-1",
    position: 1,
    description: "Tengeri só, 25 kg",
    unitNet: "18000",
    quantity: "4",
    occasionsPerYear: null,
    vatRatePercent: "27",
    unitOfMeasureId: "uom-zsak",
    unitOfMeasure: { id: "uom-zsak", code: "zsák", name: "zsák" },
    departmentId: null,
    assets: [],
    repairFeeWorkdayHours: null,
    repairFeeWorkdayOffHours: null,
    repairFeeHoliday: null,
    repairWeight: null,
    repairTotal: null,
  };
  beforeEach(() => {
    auth.session = session("dev-token");
    api.update.mockReset();
    api.quantityUnits
      .mockReset()
      .mockResolvedValue([{ id: "uom-zsak", code: "zsák", name: "zsák" }]);
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments
      .mockReset()
      .mockResolvedValue({ items: [DEPARTMENT] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  it("WEB-CONTRACT-SWITCH-BLOCKED: megrendelőlap után a Beszerzés nem választható, és megmondja, miért", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      _count: { maintenanceOrders: 1 },
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const purchase = await screen.findByRole("radio", { name: "Beszerzés" });
    const repair = screen.getByRole("radio", { name: "Javítás" });
    expect(
      [
        (purchase as HTMLInputElement).disabled,
        (repair as HTMLInputElement).disabled,
        screen.queryByText(
          "Ehhez a szerződéshez már készült karbantartási megrendelőlap, ezért nem állítható át Beszerzésre vagy Javításra.",
        ) !== null,
      ],
      "WEB-CONTRACT-SWITCH-BLOCKED",
    ).toEqual([true, true, true]);
  });

  it("WEB-CONTRACT-REPAIR: megrendelőlap nélkül a Javítás választható, és nem zár semmit", async () => {
    api.detail.mockReset().mockResolvedValue(contract());
    render(<PilotContractDetailPage contractId="contract-1" />);
    const repair = await screen.findByRole("radio", { name: "Javítás" });
    expect(
      [
        (repair as HTMLInputElement).disabled,
        (screen.getByRole("radio", { name: "Beszerzés" }) as HTMLInputElement)
          .disabled,
      ],
      "WEB-CONTRACT-REPAIR",
    ).toEqual([false, false]);
  });

  it("WEB-CONTRACT-DETAIL-PURCHASE: a beszerzési adatlap egységgel, megrendelőlap nélkül, és a fajtát menti", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      items: [item],
    });
    api.update.mockImplementation(async (_token, _id, input) => ({
      ...contract(),
      ...input,
      items: [item],
    }));
    render(<PilotContractDetailPage contractId="contract-1" />);
    const unit = (await screen.findByLabelText(
      "1. tétel mennyiségi egysége",
    )) as HTMLSelectElement;
    await screen.findByRole("option", { name: "zsák (zsák)" });
    const shown = [
      unit.value,
      screen.queryByText("Megrendelőlapok"),
      screen.queryByLabelText("1. tétel alkalma évente"),
      screen.queryByLabelText("Helyszín"),
    ];
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const sent = api.update.mock.calls[0]![2];
    expect(
      [shown, sent.kind, sent.items],
      "WEB-CONTRACT-DETAIL-PURCHASE",
    ).toEqual([
      ["uom-zsak", null, null, null],
      "PURCHASE",
      [
        {
          id: "item-1",
          description: "Tengeri só, 25 kg",
          unitNet: "18000",
          quantity: "4",
          vatRatePercent: "27",
          occasionsPerYear: null,
          unitOfMeasureId: "uom-zsak",
        },
      ],
    ]);
  });

  /*
    t19 (Balázs, 2026-10-13, élesben): Beszerzésre állított szerződés tételénél
    nem lehetett egységet választani, mert egyetlen mennyiségi egység sem volt
    felvéve. MI PIROSÍT: ha az üres lista nem mondja meg, mi hiányzik és hol
    kell felvenni; ha a felirat nem „Menny. egység”; ha egy Karbantartásból
    Beszerzésre állított szerződés tételén a választott egység nem menne el.
  */
  it("WEB-CONTRACT-UNIT-EMPTY: üres egységlistánál kimondja, hogy nincs felvett egység, és hol kell felvenni", async () => {
    api.quantityUnits.mockReset().mockResolvedValue([]);
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      items: [{ ...item, unitOfMeasureId: null, unitOfMeasure: null }],
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByRole("option", { name: "Nincs mennyiségi egység" });
    expect(
      [
        screen.queryByText(
          "Nincs felvett mennyiségi egység. Beállítások → Mértékegységek, Fajta: Mennyiség.",
        ) !== null,
        screen.queryByText("Menny. egység") !== null,
        screen.queryByText("Mennyiségi egység"),
      ],
      "WEB-CONTRACT-UNIT-EMPTY",
    ).toEqual([true, true, null]);
  });

  it("WEB-CONTRACT-SWITCH-UNIT: Karbantartásból Beszerzésre állítva a tétel egysége választható, és elmegy", async () => {
    api.quantityUnits
      .mockReset()
      .mockResolvedValue([{ id: "uom-db", code: "db", name: "darab" }]);
    // a meglévő karbantartási tétel: egység nélkül, alkalommal
    const maintenance = {
      ...item,
      occasionsPerYear: 2,
      unitOfMeasureId: null,
      unitOfMeasure: null,
    };
    api.detail
      .mockReset()
      .mockResolvedValue({ ...contract(), items: [maintenance] });
    api.update.mockImplementation(async (_token, _id, input) => ({
      ...contract(),
      ...input,
      items: [maintenance],
    }));
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.click(await screen.findByRole("radio", { name: "Beszerzés" }));
    await screen.findByRole("option", { name: "db (darab)" });
    const unit = screen.getByLabelText(
      "1. tétel mennyiségi egysége",
    ) as HTMLSelectElement;
    fireEvent.change(unit, { target: { value: "uom-db" } });
    const chosen = unit.value;
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const sent = api.update.mock.calls[0]![2];
    expect(
      [chosen, sent.kind, sent.items[0].unitOfMeasureId],
      "WEB-CONTRACT-SWITCH-UNIT",
    ).toEqual(["uom-db", "PURCHASE", "uom-db"]);
  });

  it("WEB-CONTRACT-ITEM-DESCRIPTION: a leírás többsoros, a tartalomhoz nő, és sortörést nem tárol", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      items: [item],
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const field = await screen.findByLabelText("1. tétel leírása");
    fireEvent.change(field, { target: { value: "Tengeri só\n25 kg" } });
    expect(
      [field.tagName, (field as HTMLTextAreaElement).value],
      "WEB-CONTRACT-ITEM-DESCRIPTION",
    ).toEqual(["TEXTAREA", "Tengeri só 25 kg"]);
  });

  /*
    A „SZÁMLA” GOMB (hétfői lista M4). MI PIROSÍT: ha nem a mentett beszerzési
    szerződés tételeivel, vevőjével és számával nyitná az Új számlát; ha egy még
    karbantartásiként mentett szerződésből is nyitható lenne; ha számla után a
    szerződés visszaállhatna karbantartásira (barracuda, #1661).
  */
  it("WEB-CONTRACT-INVOICE-BLOCKED: tiltott webhely-adatnál a Számla nem nyit, és megmondja miért", async () => {
    navigation.push.mockReset();
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      items: [item],
    });
    const blocked = vi
      .spyOn(window, "sessionStorage", "get")
      .mockImplementation(() => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      });
    try {
      render(<PilotContractDetailPage contractId="contract-1" />);
      fireEvent.click(await screen.findByRole("button", { name: "Számla" }));
      expect(navigation.push).not.toHaveBeenCalled();
      expect(
        await screen.findByText(/A böngésző nem engedi a webhely-adatot/),
      ).toBeInTheDocument();
    } finally {
      blocked.mockRestore();
    }
  });

  it("WEB-CONTRACT-INVOICE-OPEN: a mentett beszerzési szerződésből kitöltött Új számla nyílik", async () => {
    window.sessionStorage.clear();
    navigation.push.mockReset();
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      items: [item],
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Számla" }));
    const target = new URL(
      navigation.push.mock.calls[0]![0] as string,
      "http://localhost",
    );
    expect(
      [
        target.pathname,
        readContractInvoiceHandoff(
          () => window.sessionStorage,
          target.searchParams.get("szerzodes")!,
        ),
      ],
      "WEB-CONTRACT-INVOICE-OPEN",
    ).toEqual([
      "/penzugy/szamlazas/uj",
      {
        contractId: "contract-1",
        customerId: "customer-1",
        contractNumber: "SZ2026/0000019",
        lines: [
          {
            contractItemId: "item-1",
            description: "Tengeri só, 25 kg",
            quantity: "4",
            unit: "zsák",
            unitNet: "18000",
            vatRatePercent: "27",
          },
        ],
      },
    ]);
  });

  /*
    A RÉSZTELJESÍTÉS (feladat d510). MI PIROSÍT: a részben számlázott szerződés
    a teljes mennyiséggel nyitja az Új számlát, nem jelzi a számlázást, vagy a
    teljesen kiszámlázott szerződésből még nyitható számla.
  */
  it("WEB-CONTRACT-INVOICE-REMAINDER: részben számlázva a számla csak a maradékkal nyílik, és a lap jelzi", async () => {
    window.sessionStorage.clear();
    navigation.push.mockReset();
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      invoiceCount: 1,
      items: [item],
      billing: {
        state: "PARTIAL",
        items: [
          {
            contractItemId: "item-1",
            quantity: "4",
            invoicedQuantity: "3",
            remainingQuantity: "1",
            overInvoiced: false,
          },
        ],
      },
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    expect(await screen.findByText("Részben számlázva")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Számla" }));
    const target = new URL(
      navigation.push.mock.calls[0]![0] as string,
      "http://localhost",
    );
    const handoff = readContractInvoiceHandoff(
      () => window.sessionStorage,
      target.searchParams.get("szerzodes")!,
    );
    expect(
      handoff?.lines.map((l) => [l.contractItemId, l.quantity]),
      "WEB-CONTRACT-INVOICE-REMAINDER",
    ).toEqual([["item-1", "1"]]);
  });

  it("WEB-CONTRACT-INVOICE-FULL: teljesen számlázva lezárt, a Számla gomb nem nyit", async () => {
    navigation.push.mockReset();
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      invoiceCount: 2,
      items: [item],
      billing: {
        state: "FULL",
        items: [
          {
            contractItemId: "item-1",
            quantity: "4",
            invoicedQuantity: "4",
            remainingQuantity: "0",
            overInvoiced: false,
          },
        ],
      },
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    expect(await screen.findByText("Lezárva: teljesen számlázva")).toBeTruthy();
    const button = screen.getByRole("button", {
      name: "Számla",
    }) as HTMLButtonElement;
    expect(
      [
        button.disabled,
        screen.queryByText(
          "A szerződés teljesen ki van számlázva: lezárva, új számla nem készül belőle.",
        ) !== null,
      ],
      "WEB-CONTRACT-INVOICE-FULL",
    ).toEqual([true, true]);
  });

  it("WEB-CONTRACT-INVOICE-UNSAVED: karbantartásiként mentett szerződésből nincs számla", async () => {
    api.detail.mockReset().mockResolvedValue(contract());
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.click(await screen.findByRole("radio", { name: "Beszerzés" }));
    expect(
      [
        (screen.getByRole("button", { name: "Számla" }) as HTMLButtonElement)
          .disabled,
        screen.queryByText("Előbb mentsd a szerződést Beszerzésként.") !== null,
      ],
      "WEB-CONTRACT-INVOICE-UNSAVED",
    ).toEqual([true, true]);
  });

  it("WEB-CONTRACT-BACK-BLOCKED: számla után a Karbantartás nem választható", async () => {
    api.detail.mockReset().mockResolvedValue({
      ...contract(),
      kind: "PURCHASE",
      invoiceCount: 1,
      items: [item],
    });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const back = await screen.findByRole("radio", {
      name: "Karbantartás",
    });
    expect(
      [
        (back as HTMLInputElement).disabled,
        screen.queryByText(
          "Ebből a szerződésből már készült számla, ezért nem állítható vissza Karbantartásra vagy Javításra.",
        ) !== null,
      ],
      "WEB-CONTRACT-BACK-BLOCKED",
    ).toEqual([true, true]);
  });
});

/**
 * KARBANTARTÁSI FELMÉRÉS S7: a két új út a szerződés oldaláról, ugyanarról a
 * tétel-kijelölésről, amiből a megrendelőlap is kiáll.
 */
describe("PilotContractDetailPage -- lap megrendelőlap nélkül és vevői megrendelőlap", () => {
  const item = (id: string, position: number, description: string) => ({
    id,
    position,
    description,
    unitNet: `${position}000`,
    quantity: "1",
    occasionsPerYear: 2,
    vatRatePercent: "27",
    unitOfMeasureId: null,
    unitOfMeasure: null,
    departmentId: "department-1",
    assets: [],
    repairFeeWorkdayHours: null,
    repairFeeWorkdayOffHours: null,
    repairFeeHoliday: null,
    repairWeight: null,
    repairTotal: null,
  });
  const twoItems = (kind: ContractSummary["kind"] = "MAINTENANCE") => ({
    ...contract(),
    kind,
    items: [item("item-1", 1, "Szűrőcsere"), item("item-2", 2, "Vízcsere")],
  });
  const order = (overrides: Record<string, unknown> = {}) => ({
    id: "order-7",
    number: "MR-2026-0007",
    status: "SIGNED",
    source: "CUSTOMER_FORM",
    serviceJobId: "job-7",
    occasionYear: 2026,
    issuedAt: "2026-10-15T00:00:00.000Z",
    issuedByName: "Balázs",
    signedAt: "2026-10-15T00:00:00.000Z",
    revokedAt: null,
    revokedByName: null,
    revokeReason: null,
    contract: { id: "contract-1", number: "SZ", title: "T" },
    items: [],
    documents: [],
    ...overrides,
  });

  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    auth.session = session("dev-token");
    api.detail.mockReset().mockResolvedValue(twoItems());
    api.update.mockReset();
    orderApi.list.mockReset().mockResolvedValue([]);
    orderApi.createContractJob.mockReset();
    orderApi.uploadCustomerForm.mockReset();
    navigation.push.mockReset();
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  const createContractJob = () => orderApi.createContractJob;
  const uploadCustomerForm = () => orderApi.uploadCustomerForm;

  it("WEB-CONTRACT-JOB-SEPARATE-RETRY: a külön lapok sikeres újrapróbálása után nem marad figyelmeztetés és zár", async () => {
    const real = await vi.importActual<
      typeof import("@/lib/api/maintenance-orders")
    >("@/lib/api/maintenance-orders");
    createContractJob()
      .mockReset()
      .mockImplementation(real.maintenanceOrdersApi.createContractJob);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              serviceJobId: "job-1",
              serviceJobIds: ["job-1", "job-2"],
            }),
            { status: 201 },
          ),
        ),
    );
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Tételenként külön lap és munkalap",
      }),
    );
    const press = () =>
      fireEvent.click(
        screen.getByRole("button", {
          name: /Karbantartási lap megrendelőlap nélkül/,
        }),
      );
    press();
    expect(
      await screen.findByText(/Az előző kérés eredménye ismeretlen/),
    ).toBeTruthy();

    press();
    expect(await screen.findByText(/önálló lap/)).toBeTruthy();
    expect(screen.queryByText(/eredménye ismeretlen/)).toBeNull();
    expect(
      screen
        .getByRole("checkbox", { name: /2\. Vízcsere/ })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("WEB-CONTRACT-JOB-SEPARATE-CLEARS: a külön lapok megnyitása után a kijelölés törlődik", async () => {
    createContractJob()
      .mockReset()
      .mockResolvedValue({
        serviceJobId: "job-1",
        serviceJobIds: ["job-1", "job-2"],
      });
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Tételenként külön lap és munkalap",
      }),
    );
    const button = () =>
      screen.getByRole("button", {
        name: /Karbantartási lap megrendelőlap nélkül/,
      });
    fireEvent.click(button());
    expect(await screen.findByText(/önálló lap/)).toBeTruthy();
    for (const name of [/1\. Szűrőcsere/, /2\. Vízcsere/])
      expect(
        (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked,
      ).toBe(false);
    expect(button().hasAttribute("disabled")).toBe(true);
  });

  it("WEB-CONTRACT-JOB: a kijelölt tételekből lapot nyit, és a lapra visz", async () => {
    createContractJob().mockResolvedValue({ serviceJobId: "job-9" });
    render(<PilotContractDetailPage contractId="contract-1" />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Karbantartási lap megrendelőlap nélkül (2 tétel)",
      }),
    );

    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-9",
      ),
    );
    const [token, input] = createContractJob().mock.calls[0]!;
    expect(token).toBe("dev-token");
    expect(input).toMatchObject({
      contractId: "contract-1",
      itemIds: ["item-1", "item-2"],
    });
    expect(typeof input.clientOperationId).toBe("string");
  });

  it("WEB-CONTRACT-JOB-KEY: 5xx után ugyanazzal a kulccsal próbál újra, 4xx után újjal, és a hibát kiírja", async () => {
    createContractJob()
      .mockRejectedValueOnce(new ApiError("Belső hiba", 500))
      .mockRejectedValueOnce(
        new ApiError("A 2026. évi alkalomkeret elfogyott.", 409),
      )
      .mockResolvedValueOnce({ serviceJobId: "job-9" });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const button = await screen.findByRole("button", {
      name: "Karbantartási lap megrendelőlap nélkül (2 tétel)",
    });

    fireEvent.click(button);
    await screen.findByText("Belső hiba");
    fireEvent.click(button);
    await screen.findByText("A 2026. évi alkalomkeret elfogyott.");
    fireEvent.click(button);
    await waitFor(() => expect(navigation.push).toHaveBeenCalled());

    const keys = createContractJob().mock.calls.map(
      (call) => (call[1] as { clientOperationId: string }).clientOperationId,
    );
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });

  it("WEB-CONTRACT-JOB-UNRESOLVED: válasz nélküli hiba után a kijelölés zárolva; egy mentés sem írja át, az újrapróba ugyanazt a kulcsot és tételeket küldi", async () => {
    // through the REAL client: a broken connection is an ApiError with status 0 there, not a TypeError
    const real = await vi.importActual<
      typeof import("@/lib/api/maintenance-orders")
    >("@/lib/api/maintenance-orders");
    createContractJob().mockImplementation(
      real.maintenanceOrdersApi.createContractJob,
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ serviceJobId: "job-9" }), {
            status: 201,
          }),
        ),
    );
    api.update.mockResolvedValue(twoItems());
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText(/Karbantartási lap megrendelőlap nélkül/);
    // csak az első tétel marad kijelölve
    fireEvent.click(screen.getByRole("checkbox", { name: /2\. Vízcsere/ }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Karbantartási lap megrendelőlap nélkül (1 tétel)",
      }),
    );

    expect(
      await screen.findByText(/Az előző kérés eredménye ismeretlen/),
    ).toBeTruthy();
    // a kulcs és a zár a lap állapota: frissítés után elvész (barracuda, #1712)
    expect(screen.getByText(/ne frissítsd az oldalt/)).toBeTruthy();
    const masodik = screen.getByRole("checkbox", { name: /2\. Vízcsere/ });
    expect(masodik.hasAttribute("disabled")).toBe(true);
    expect((masodik as HTMLInputElement).checked).toBe(false);

    // a mentés a szerver válaszából MINDEN tételt kijelölne
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Karbantartási lap megrendelőlap nélkül (1 tétel)",
      }),
    );

    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(
        "/szerviz/karbantartas/job-9",
      ),
    );
    const [first, second] = createContractJob().mock.calls.map(
      (call) => call[1] as { clientOperationId: string; itemIds: string[] },
    );
    expect(second?.clientOperationId).toBe(first?.clientOperationId);
    expect(first?.itemIds).toEqual(["item-1"]);
    expect(second?.itemIds).toEqual(["item-1"]);
  });

  it("WEB-CONTRACT-JOB-PARTLY-DONE: részben kész válasznál nincs 'ismeretlen' és 'ne frissítsd', a kulcs és a zár marad; kód nélküli 503-nál a figyelmeztetés visszajön", async () => {
    // through the REAL client: the code has to get here from the response body
    const real = await vi.importActual<
      typeof import("@/lib/api/maintenance-orders")
    >("@/lib/api/maintenance-orders");
    createContractJob()
      .mockReset()
      .mockImplementation(real.maintenanceOrdersApi.createContractJob);
    const message =
      "Félbemaradt, tétel nélkül áll: KT-2026-001 („Szűrőcsere”).";
    const answers = [
      [503, { code: "CONTRACT_JOB_PARTLY_DONE", message }],
      [503, { message: "A szolgáltatás nem érhető el." }],
      [201, { serviceJobId: "job-9" }],
    ] as const;
    const fetchMock = vi.fn();
    for (const [status, body] of answers)
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(body), { status }),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText(/Karbantartási lap megrendelőlap nélkül/);
    const press = () =>
      fireEvent.click(
        screen.getByRole("button", {
          name: /Karbantartási lap megrendelőlap nélkül/,
        }),
      );
    const locked = () =>
      screen
        .getByRole("checkbox", { name: /2\. Vízcsere/ })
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
        "/szerviz/karbantartas/job-9",
      ),
    );
    const keys = createContractJob().mock.calls.map(
      (sent) => (sent[1] as { clientOperationId: string }).clientOperationId,
    );
    expect(keys).toHaveLength(3);
    expect(new Set(keys).size).toBe(1);
  });

  it("WEB-CONTRACT-JOB-REPAIR: javítási szerződésen nincs megrendelőlap nélküli lap", async () => {
    api.detail.mockResolvedValue(twoItems("REPAIR"));
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByText(/Megrendelőlap kiállítása/);
    expect(
      screen.queryByRole("button", {
        name: /Karbantartási lap megrendelőlap nélkül/,
      }),
    ).toBeNull();
  });

  it("WEB-CONTRACT-CUSTOMER-FORM: a vevő PDF-jét a kijelölt tételekkel tölti fel, és a lista a forrást és a lapot mutatja", async () => {
    uploadCustomerForm().mockResolvedValue(order());
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText(
      "Vevő megrendelőlapjának feltöltése (2 tétel)",
    );
    // csak az első tétel marad kijelölve
    fireEvent.click(screen.getByRole("checkbox", { name: /2\. Vízcsere/ }));
    orderApi.list.mockResolvedValue([order()]);

    const pdf = new File(["%PDF-1.4"], "vevo.pdf", {
      type: "application/pdf",
    });
    fireEvent.change(
      screen.getByLabelText("Vevő megrendelőlapjának feltöltése (1 tétel)"),
      { target: { files: [pdf] } },
    );

    await waitFor(() =>
      expect(uploadCustomerForm()).toHaveBeenCalledWith("dev-token", {
        contractId: "contract-1",
        itemIds: ["item-1"],
        file: pdf,
      }),
    );
    expect(await screen.findByText("Vevő megrendelőlapja")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Karbantartási lap" })
        .getAttribute("href"),
    ).toBe("/szerviz/karbantartas/job-7");
  });

  it("WEB-CONTRACT-CUSTOMER-FORM-EMPTY: kijelölés nélkül a feltöltés nem nyílik meg", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText(
      "Vevő megrendelőlapjának feltöltése (2 tétel)",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: /1\. Szűrőcsere/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /2\. Vízcsere/ }));

    const input = screen.getByLabelText(
      "Vevő megrendelőlapjának feltöltése (0 tétel)",
    );
    expect(input.hasAttribute("disabled")).toBe(true);
    expect(
      screen
        .getByRole("button", {
          name: "Karbantartási lap megrendelőlap nélkül (0 tétel)",
        })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});

/*
  AZ ELMENTETLEN VÁLTOZÁS JELZÉSE ÉS A MENTÉS A TÉTELEK ALATT (Luca, 2026-11-13: "nem
  egyértelmű, hogy ha új tételt viszek fel, akkor mikor menti el a változtatásokat").
  MI PIROSÍT: ha a tételek alatt nincs mentés-gomb; ha a felvitt sor mellett nem áll, hogy még
  nincs elmentve; ha a jelzés mentés után is megmarad; ha a böngésző kilépéskor nem kérdez rá.
*/
describe("PilotContractDetailPage -- elmentetlen változás", () => {
  const stored = (): ContractSummary => ({
    ...contract(),
    items: [
      {
        id: "item-1",
        position: 1,
        description: "Szűrőcsere",
        unitNet: "1000",
        quantity: "1",
        occasionsPerYear: 1,
        vatRatePercent: "27",
        unitOfMeasureId: null,
        unitOfMeasure: null,
        departmentId: null,
        assets: [],
        repairFeeWorkdayHours: null,
        repairFeeWorkdayOffHours: null,
        repairFeeHoliday: null,
        repairWeight: null,
        repairTotal: null,
      },
    ],
  });
  const afterSave = (): ContractSummary => {
    const base = stored();
    return {
      ...base,
      items: [
        ...base.items,
        {
          ...base.items[0]!,
          id: "item-2",
          position: 2,
          description: "Pumpacsere",
          unitNet: "9000",
        },
      ],
    };
  };

  beforeEach(() => {
    auth.session = session("dev-token");
    api.detail.mockReset().mockResolvedValue(stored());
    api.update.mockReset().mockResolvedValue(afterSave());
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  const addFilledItem = async () => {
    await screen.findByLabelText("1. tétel leírása");
    fireEvent.click(screen.getByText("Tétel hozzáadása"));
    fireEvent.change(screen.getByLabelText("2. tétel leírása"), {
      target: { value: "Pumpacsere" },
    });
    fireEvent.change(screen.getByLabelText("2. tétel nettó egységára"), {
      target: { value: "9000" },
    });
  };

  it("betöltés után nincs elmentetlen változás, és a tételek alatti gomb tiltva van", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText("1. tétel leírása");
    expect(screen.getByText("Minden változtatás el van mentve.")).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Szerződés mentése" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("a felvitt tétel után kimondja, hogy elmentetlen, és a tételek alatti gomb ment", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await addFilledItem();

    expect(screen.getByText(/Van elmentetlen változtatás/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Szerződés mentése" }));

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    const items = api.update.mock.calls[0]![2].items as Record<
      string,
      unknown
    >[];
    expect(items).toHaveLength(2);
    expect(items[1]).toMatchObject({
      description: "Pumpacsere",
      unitNet: "9000",
    });
    // a mentés után a jelzés elmúlik (a szerver válasza az új alap)
    expect(
      await screen.findByText("Minden változtatás el van mentve."),
    ).toBeTruthy();
  });

  it("a lap tetején lévő gomb ugyanazt menti, és a jelzés azután is elmúlik", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await addFilledItem();
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText("Minden változtatás el van mentve."),
    ).toBeTruthy();
  });

  it("egy meglévő mező átírása is elmentetlen változás, a visszaírás megszünteti", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    const field = await screen.findByLabelText("1. tétel nettó egységára");
    fireEvent.change(field, { target: { value: "1200" } });
    expect(screen.getByText(/Van elmentetlen változtatás/)).toBeTruthy();
    fireEvent.change(field, { target: { value: "1000" } });
    expect(screen.getByText("Minden változtatás el van mentve.")).toBeTruthy();
  });

  it("a Szerződések nyíl elmentetlen változásnál a saját kérdésünket nyitja, és csak megerősítésre lép ki", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await addFilledItem();
    navigation.push.mockClear();

    fireEvent.click(screen.getByRole("link", { name: "Szerződések" }));
    expect(
      screen.getByText("Kilépsz a mentetlen változtatásokkal?"),
    ).toBeTruthy();
    expect(navigation.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Kilépés mentés nélkül"));
    expect(navigation.push).toHaveBeenCalledWith("/partnerek/szerzodesek");
  });

  it("tiszta állapotban a Szerződések nyíl nem kérdez", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText("1. tétel leírása");
    fireEvent.click(screen.getByRole("link", { name: "Szerződések" }));
    expect(
      screen.queryByText("Kilépsz a mentetlen változtatásokkal?"),
    ).toBeNull();
  });

  it("elmentetlen változásnál a böngésző kilépés előtt rákérdez, tiszta állapotban nem", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByLabelText("1. tétel leírása");
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    await addFilledItem();
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });
});

/*
  A TÉTEL NEVE KIEMELVE (Luca, 2026-11-13: „a szerződési tételek neve legyen kiemelve, hogy a felsorolt
  tételek leírások és összegek között mégis átlátható legyen az adott tétel NEVE"). MI PIROSÍT: ha a név a
  számok és a leírások között ismét sima szöveg; ha a számsor is bekerül a kiemelésbe; ha a megrendelőlap
  tétellistájában a név nem kiemelt.
*/
describe("PilotContractDetailPage -- a tétel neve kiemelve", () => {
  const withItems = (): ContractSummary => ({
    ...contract(),
    items: [
      {
        id: "item-1",
        position: 1,
        description: "Cápasuli nagymedence karbantartás",
        unitNet: "410000",
        quantity: "1",
        occasionsPerYear: 4,
        vatRatePercent: "27",
        unitOfMeasureId: null,
        unitOfMeasure: null,
        departmentId: null,
        assets: [],
        repairFeeWorkdayHours: null,
        repairFeeWorkdayOffHours: null,
        repairFeeHoliday: null,
        repairWeight: null,
        repairTotal: null,
      },
    ],
  });

  beforeEach(() => {
    auth.session = session("dev-token");
    api.detail.mockReset().mockResolvedValue(withItems());
    api.update.mockReset();
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
  });

  it("a tételsorban a név külön, kiemelt elem, a számsor nincs benne", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    const name = await screen.findByTestId("contract-item-name");
    expect(name.tagName).toBe("STRONG");
    expect(name.textContent).toBe("1. Cápasuli nagymedence karbantartás");
    expect(name.textContent).not.toMatch(/Ft/);
    // a számsor ugyanabban a sorban, de a kiemelésen kívül
    expect(name.parentElement!.textContent).toMatch(
      /410000 Ft × 1 db × 4 alkalom/,
    );
  });

  it("a megrendelőlap tétellistájában is kiemelt a név", async () => {
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByTestId("contract-item-name");
    const label = screen
      .getAllByText("1. Cápasuli nagymedence karbantartás")
      .find(
        (node) =>
          node.className.includes("font-semibold") && node.tagName === "SPAN",
      );
    expect(label).toBeTruthy();
  });
});

/*
  A TÉTEL SZÁMOLT ÖSSZEGE ÉS AZ ÖSSZESEN MEZŐ AZ ADATLAPON (kártya 51898ed9, Luca 450 000 Ft-ja). MI PIROSÍT: ha a fejlécsorban
  nem látszik a számolt nettó és bruttó; ha az Összesen mező súlyszám nélkül szerkeszthető; ha a súlyszám nélküli, meglévő kézi
  összeg eltűnik a mezőből vagy egy mentés törli; ha súlyszámmal tiltott; ha a magyarázat hiányzik.
*/
describe("PilotContractDetailPage -- a tétel összege és az Összesen mező", () => {
  const lucaItem = (extra: Record<string, unknown> = {}) => ({
    id: "item-1",
    position: 1,
    description: "Cápasuli nagymedence",
    unitNet: "15000",
    quantity: "10",
    occasionsPerYear: 3,
    vatRatePercent: "27",
    unitOfMeasureId: null,
    unitOfMeasure: null,
    departmentId: null,
    assets: [],
    ...extra,
  });
  const arrange = (extra: Record<string, unknown> = {}) => {
    const value = {
      ...contract(),
      items: [lucaItem(extra)],
    } as unknown as ContractSummary;
    api.detail.mockReset().mockResolvedValue(value);
    api.update.mockReset().mockResolvedValue(value);
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
    auth.session = session("dev-token");
  };
  const TOTAL = "1. tétel Összesen (nettó Ft)";

  it("a fejlécsorban a számolt nettó és bruttó áll: 450 000 és 571 500", async () => {
    arrange();
    render(<PilotContractDetailPage contractId="contract-1" />);
    const line = await screen.findByTestId("contract-item-amounts");
    expect(line.textContent).toMatch(
      /^Összesen: nettó 450\s000 Ft, bruttó 571\s500 Ft$/,
    );
  });

  it("súlyszám nélkül az Összesen mező tiltott, magyarázattal; a meglévő kézi összeg látszik", async () => {
    arrange({ repairTotal: "450000" });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const field = (await screen.findByLabelText(TOTAL)) as HTMLInputElement;
    expect(field.disabled).toBe(true);
    expect(field.value).toBe("450000");
    expect(screen.getByTestId("repair-total-hint").textContent).toMatch(
      /megmarad/,
    );
  });

  it("súlyszám nélkül és érték nélkül is tiltott, a magyarázat a számolt nettóra mutat", async () => {
    arrange();
    render(<PilotContractDetailPage contractId="contract-1" />);
    const field = (await screen.findByLabelText(TOTAL)) as HTMLInputElement;
    expect(field.disabled).toBe(true);
    expect(screen.getByTestId("repair-total-hint").textContent).toMatch(
      /számolt nettó/,
    );
  });

  it("súlyszámmal az Összesen szerkeszthető, magyarázat nélkül", async () => {
    arrange({ repairWeight: "90", repairTotal: "10125000" });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const field = (await screen.findByLabelText(TOTAL)) as HTMLInputElement;
    expect(field.disabled).toBe(false);
    expect(screen.queryByTestId("repair-total-hint")).toBeNull();
  });

  it("a súlyszám beírása szerkeszthetővé teszi, a kitörlése újra tiltja, az érték marad", async () => {
    arrange({ repairTotal: "450000" });
    render(<PilotContractDetailPage contractId="contract-1" />);
    const weight = await screen.findByLabelText("1. tétel Súlyszám");
    fireEvent.change(weight, { target: { value: "90" } });
    expect((screen.getByLabelText(TOTAL) as HTMLInputElement).disabled).toBe(
      false,
    );
    fireEvent.change(weight, { target: { value: "" } });
    const field = screen.getByLabelText(TOTAL) as HTMLInputElement;
    expect(field.disabled).toBe(true);
    expect(field.value).toBe("450000");
  });

  it("egy mentés a súlyszám nélküli, meglévő kézi összeget nem törli", async () => {
    arrange({ repairTotal: "450000" });
    render(<PilotContractDetailPage contractId="contract-1" />);
    fireEvent.change(
      await screen.findByLabelText(
        "1. tétel Munkanapon, munkaidőben (nettó Ft)",
      ),
      { target: { value: "9500" } },
    );
    fireEvent.click(screen.getByText("Módosítások mentése"));
    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0]![2].items[0]).toMatchObject({
      repairFeeWorkdayHours: "9500",
      repairTotal: "450000",
    });
  });

  it("a díjak felirata kimondja, hogy nettó", async () => {
    arrange();
    render(<PilotContractDetailPage contractId="contract-1" />);
    await screen.findByTestId("contract-item-amounts");
    for (const label of [
      "1. tétel Munkanapon, munkaidőben (nettó Ft)",
      "1. tétel Munkanapon, munkaidőn kívül (nettó Ft)",
      "1. tétel Munkaszüneti és ünnepnapon (nettó Ft)",
      TOTAL,
    ])
      expect(screen.getByLabelText(label)).toBeTruthy();
  });

  it("beszerzési szerződésnél az alkalom nem szerepel a szorzatban", async () => {
    const value = {
      ...contract(),
      kind: "PURCHASE",
      items: [
        lucaItem({
          occasionsPerYear: null,
          unitOfMeasureId: "unit-kg",
          unitOfMeasure: { id: "unit-kg", code: "kg", name: "kilogramm" },
        }),
      ],
    } as unknown as ContractSummary;
    api.detail.mockReset().mockResolvedValue(value);
    api.quantityUnits.mockReset().mockResolvedValue({ units: [] });
    orderApi.list.mockReset().mockResolvedValue([]);
    worksheetsApi.departments.mockReset().mockResolvedValue({ items: [] });
    assetsApi.list.mockReset().mockResolvedValue({ items: [] });
    auth.session = session("dev-token");
    render(<PilotContractDetailPage contractId="contract-1" />);
    const line = await screen.findByTestId("contract-item-amounts");
    expect(line.textContent).toMatch(/nettó 150\s000 Ft, bruttó 190\s500 Ft/);
  });
});

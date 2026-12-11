import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Session, WorksheetDetail } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PilotWorksheetDetailPage } from "./pilot-worksheet-detail-page";

/**
 * THE WORKSHEET DETAIL OF THE SERVICE REDESIGN (Figma 423:662, Balázs,
 * 2026-10-04). The Pilot page had no render test; this one measures what the
 * redesign moved or must not lose: no price, the lines with people and
 * hours, the assignees in the sheet data, and "Helyszíni lezárás", whose
 * facts never gate the close (decision E7).
 *
 * The embedded widgets are stubbed: each has its own spec, and this one is
 * about the page around them.
 */
// the Mediatar images card (os-mediatar-szerviz-foto) asks the Mediatar API: its own spec covers it, the page tests leave it out
vi.mock("@/components/mediatar/service-record-media-card", () => ({
  ServiceRecordMedia: ({
    subjectType,
    subjectId,
  }: {
    subjectType: string;
    subjectId: string;
  }) => (
    <div
      data-testid="service-record-media"
      data-subject={`${subjectType}:${subjectId}`}
    />
  ),
}));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
vi.mock("../worksheet-entries", () => ({
  WorksheetEntries: ({ canWrite }: { canWrite: boolean }) => (
    <div data-testid="entries-stub" data-can-write={String(canWrite)} />
  ),
}));
vi.mock("../worksheet-material-requests", () => ({
  WorksheetMaterialRequests: ({ canWrite }: { canWrite: boolean }) => (
    <div data-testid="material-stub" data-can-write={String(canWrite)} />
  ),
}));
vi.mock("../worksheet-asset-editor", () => ({
  // the stubs report whether the page lets them write (the real editors are tested on their own)
  WorksheetAssetEditor: ({ canManage }: { canManage: boolean }) => (
    <div data-testid="assets-stub" data-can-manage={String(canManage)} />
  ),
}));
vi.mock("../worksheet-assignee-editor", () => ({
  WorksheetAssigneeEditor: ({ canManage }: { canManage: boolean }) => (
    <div data-testid="assignees-stub" data-can-manage={String(canManage)} />
  ),
}));
vi.mock("../worksheet-documents", () => ({
  WorksheetDocuments: ({ canUpload }: { canUpload?: boolean }) => (
    <div data-testid="documents-stub" data-can-upload={String(canUpload)} />
  ),
}));

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  signers: vi.fn(),
  close: vi.fn(),
  setHandedOver: vi.fn(),
  setHidden: vi.fn(),
  continueFrom: vi.fn(),
  sendForSignature: vi.fn(),
  sign: vi.fn(),
}));
const auth = vi.hoisted(() => ({ session: null as Session | null }));

// Üzenetek 4. fázis: a „Beszélgetés” gombnak saját tesztje van; itt csak a helye és a tárgya
vi.mock("@/components/messages/context-conversation-button", () => ({
  ContextConversationButton: ({
    kind,
    objectId,
  }: {
    kind: string;
    objectId: string;
  }) => (
    <span
      data-testid="context-conversation-button"
      data-kind={kind}
      data-object={objectId}
    />
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session: auth.session }),
}));
vi.mock("@/components/navigation-history", () => ({
  useReturnTo: (fallbackHref: string) => ({
    href: fallbackHref,
    fromWithinApp: false,
  }),
}));
vi.mock("@/lib/api/worksheets", () => ({ worksheetsApi: api }));

function sessionAs(role: Session["user"]["role"]): Session {
  return {
    id: "session-1",
    token: "token-1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    user: {
      id: "user-1",
      email: "teszt@example.invalid",
      displayName: "Teszt Szerelő",
      nickname: null,
      role,
      customerId: null,
      supplierId: null,
    },
  };
}

function sheet(overrides: Partial<WorksheetDetail> = {}): WorksheetDetail {
  const base: WorksheetDetail = {
    id: "ws-1",
    number: null,
    numberYear: null,
    sequence: null,
    serviceJob: { id: "job-1", jobNumber: "HJ-2026-0001" },
    customer: {
      id: "customer-1",
      customerNumber: "VEVO-000001",
      displayName: "Kitalált Partner Kft.",
      worksheetPartnerCode: "KIT",
    },
    department: {
      id: "department-1",
      parentId: null,
      code: "KIT",
      name: "Gépház",
      isActive: true,
      path: ["Gépház", "Fő keringetés"],
    },
    createdByName: "Teszt Szerelő",
    handedOverAt: null,
    handedOverByName: null,
    assignees: [],
    assets: [],
    createdAt: "2026-10-04T08:00:00.000Z",
    updatedAt: "2026-10-04T08:00:00.000Z",
    continues: null,
    continuedBy: [],
    currentVersion: {
      id: "version-1",
      version: 1,
      label: null,
      status: "DRAFT",
      changeReason: null,
      createdByName: "Teszt Szerelő",
      createdAt: "2026-10-04T08:00:00.000Z",
      closedAt: null,
      closedByName: null,
      sentForSignatureAt: null,
      sentForSignatureToName: null,
      netAmount: "30000",
      vatAmount: "8100",
      grossAmount: "38100",
      signature: null,
      subject: "Tömítéscsere és ellenőrzés",
      unitName: "Fő keringetés",
      description: "Szivárgás feltárása és tömítéscsere.",
      issueDate: "2026-10-04",
      fulfillmentDate: null,
      dueDate: null,
      currency: "HUF",
      laborHours: "3",
      lines: [
        {
          id: "line-1",
          position: 1,
          description: "Hiba feltárása",
          detail: null,
          assetId: null,
          assetNumber: null,
          partnerInternalCode: null,
          quantity: "1.5",
          unit: "óra",
          kind: "LABOR",
          workerCount: 2,
          laborHours: "3",
          unitNet: "10000",
          vatRatePercent: "27",
          netAmount: "30000",
          vatAmount: "8100",
          grossAmount: "38100",
        },
      ],
    },
    versions: [],
    hidden: false,
  };
  return { ...base, ...overrides };
}

beforeEach(() => {
  auth.session = sessionAs("SERVICE");
  for (const fn of Object.values(api)) fn.mockReset();
  api.signers.mockResolvedValue({ items: [], emptyReason: null });
});

describe("PilotWorksheetDetailPage -- redesign", () => {
  it("carries the Mediatar images card for THIS worksheet (os-mediatar-szerviz-foto)", async () => {
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    await screen.findByText("Hiba feltárása");
    expect(
      screen.getByTestId("service-record-media").getAttribute("data-subject"),
    ).toBe("WORKSHEET:ws-1");
  });

  it("shows no price anywhere on the sheet", async () => {
    api.detail.mockResolvedValue(sheet());
    const { container } = render(
      <PilotWorksheetDetailPage worksheetId="ws-1" />,
    );
    await screen.findByText("Hiba feltárása");
    expect(container.textContent).not.toMatch(
      /30\s?000|38\s?100|10\s?000|HUF|\bFt\b|nettó|bruttó|ÁFA/i,
    );
  });

  it("shows each line with quantity, people and hours, and the total", async () => {
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    expect(await screen.findByText("1,5 óra")).toBeTruthy();
    expect(screen.getByText("2 fő")).toBeTruthy();
    expect(screen.getByText("3 munkaóra")).toBeTruthy();
    expect(screen.getAllByText("3 óra").length).toBeGreaterThan(0);
  });

  it("a Törlés blokk csak a törlési joggal és csak az önálló lapon látszik", async () => {
    for (const [role, serviceJob, shown] of [
      ["ADMIN", null, true],
      ["ADMIN", { id: "job-1", jobNumber: "HJ-2026-0001" }, false],
      ["SERVICE", null, false],
    ] as const) {
      auth.session = sessionAs(role);
      api.detail.mockResolvedValue(sheet({ serviceJob }));
      const { unmount } = render(
        <PilotWorksheetDetailPage worksheetId="ws-1" />,
      );
      await screen.findByText("Hiba feltárása");
      expect(
        screen.queryByRole("button", { name: "Törlés" }) !== null,
        `${role} ${serviceJob === null ? "önálló" : "jegy alatti"}`,
      ).toBe(shown);
      unmount();
    }
  });

  it("the sheet carries the Beszélgetés button for itself", async () => {
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const button = await screen.findByTestId("context-conversation-button");
    expect(button.getAttribute("data-kind")).toBe("worksheet");
    expect(button.getAttribute("data-object")).toBe("ws-1");
  });

  it("names the assignees in the sheet data, or says nobody is assigned", async () => {
    api.detail.mockResolvedValue(
      sheet({
        assignees: [
          { userId: "u-1", name: "Ádám", assignedAt: "2026-10-04T08:00:00Z" },
          { userId: "u-2", name: "Péter", assignedAt: "2026-10-04T08:00:00Z" },
        ],
      }),
    );
    const { unmount } = render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    expect(await screen.findByText("Ádám, Péter")).toBeTruthy();
    unmount();
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    expect(await screen.findByText("Nincs kiosztva")).toBeTruthy();
  });

  it("lets a draft be closed although the hand-over is not recorded", async () => {
    api.detail.mockResolvedValue(sheet());
    api.close.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const panel = await screen.findByRole("region", {
      name: "Következő lépés",
    });
    expect(panel.textContent).toContain("Átadás: még nincs rögzítve");
    const close = screen.getByRole("button", { name: "Kiállítás és lezárás" });
    expect((close as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(close);
    await waitFor(() =>
      expect(api.close).toHaveBeenCalledWith("token-1", "ws-1"),
    );
  });

  it("records the hand-over from the next-step box, behind Továbbiak on a draft", async () => {
    api.detail.mockResolvedValue(sheet());
    api.setHandedOver.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    // on a draft the main step is the close: the hand-over is a secondary step
    fireEvent.click(await screen.findByRole("button", { name: "Továbbiak" }));
    fireEvent.click(screen.getByRole("button", { name: "Átadás rögzítése" }));
    await waitFor(() =>
      expect(api.setHandedOver).toHaveBeenCalledWith("token-1", "ws-1", true),
    );
  });

  it("offers no close on a sheet that is already issued", async () => {
    api.detail.mockResolvedValue(
      sheet({
        number: "ML-2026-00001",
        currentVersion: {
          ...sheet().currentVersion,
          label: "ML-2026-00001/1",
          status: "SIGNED",
        },
      }),
    );
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const panel = await screen.findByRole("region", {
      name: "Következő lépés",
    });
    // a signed sheet under a ticket: the hand-over is the next step, and the box says why it matters
    expect(panel.textContent).toContain(
      "A HJ-2026-0001 hibajegy csak az átadás rögzítése után zárható le.",
    );
    expect(
      screen.queryByRole("button", { name: "Kiállítás és lezárás" }),
    ).toBeNull();
    const primary = Array.from(panel.querySelectorAll("button")).filter(
      (button) => button.className.includes("bg-pilot-aqua-600"),
    );
    expect(primary.map((button) => button.textContent)).toEqual([
      "Átadás rögzítése",
    ]);
  });

  /*
    LEZÁRT (ALÁÍRT) LAPON A FELELŐSÖK ÉS AZ ESZKÖZÖK CSAK OLVASHATÓK (picasso 3.1/4, acrobot 2026-11-25). MI PIROSÍT: ha az aláírt lapon is ott
    marad a kereső, a jelölőnégyzet-lista és a mentés-gomb (szerkesztő vezérlők egy lezárt lapon); ha a lista maga (a nevek, az eszközök)
    eltűnik a szerkesztő vezérlőkkel együtt; ha a piszkozaton hiányoznak (a kontroll, enélkül egy üres oldal is zöld lenne).
  */
  /*
    A VERZIÓK KÁRTYA TELJES SZÉLES, A KÉT OSZLOP ALATT (picasso 3.1/2): a bal oszlopban 1280-on 600, 1024-en 344 px jutott neki, és az Aláírás oszlop
    levágódott. MI PIROSÍT: ha a kártya visszakerül a kétoszlopos rácsba (a kontroll: az "Összesítés" kártya benne van).
  */
  it("renders the versions card below the two columns, not inside them", async () => {
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const versions = await screen.findByText("Verziók");
    const summary = screen.getByText("Összesítés");
    const columns = '[class*="lg:grid-cols-"]';
    expect(summary.closest(columns)).not.toBeNull();
    expect(versions.closest(columns)).toBeNull();
  });

  // a verziótörténet az ok nélkül nem mondhatja az elutasított változatot (barracuda, #2984): ugyanaz a lap két helyen ugyanazt mondja
  it("a verziótörténet a közös szavakat mondja az okkal: Folyamatban · elutasítva, Elkészült · aláírásra vár, Lezárt", async () => {
    const version = (n: number, status: string) =>
      ({
        id: `v${n}`,
        version: n,
        label: `ML-1/${n}`,
        status,
        changeReason: null,
        createdByName: "Készítő",
        createdAt: "2026-10-01T08:00:00.000Z",
        closedAt: null,
        closedByName: null,
        sentForSignatureAt: null,
        sentForSignatureToName: null,
        netAmount: "0",
        vatAmount: "0",
        grossAmount: "0",
        laborHours: "0",
        signature: null,
      }) as never;
    api.detail.mockResolvedValue(
      sheet({
        versions: [
          version(3, "REJECTED"),
          version(2, "AWAITING_SIGNATURE"),
          version(1, "SIGNED"),
        ],
      }),
    );
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const card = (await screen.findByText("Verziók")).closest(
      "section, div",
    )!.parentElement!;
    expect(card.textContent).toContain("Folyamatban · elutasítva");
    expect(card.textContent).toContain("Elkészült · aláírásra vár");
    expect(card.textContent).toContain("Lezárt");
    expect(card.textContent).not.toContain("Lezárva");
  });

  it("a signed sheet gives its assignee, asset, log and material editors NO write right, a draft does", async () => {
    api.detail.mockResolvedValue(sheet());
    const draft = render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const writes = async () => [
      (await screen.findByTestId("assignees-stub")).getAttribute(
        "data-can-manage",
      ),
      (await screen.findByTestId("assets-stub")).getAttribute(
        "data-can-manage",
      ),
      (await screen.findByTestId("entries-stub")).getAttribute(
        "data-can-write",
      ),
      (await screen.findByTestId("material-stub")).getAttribute(
        "data-can-write",
      ),
    ];
    expect(await writes()).toEqual(["true", "true", "true", "true"]);
    draft.unmount();

    api.detail.mockResolvedValue(
      sheet({
        number: "ML-2026-00001",
        currentVersion: {
          ...sheet().currentVersion,
          label: "ML-2026-00001/1",
          status: "SIGNED",
        },
      }),
    );
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    await screen.findByRole("region", { name: "Következő lépés" });
    expect(await writes()).toEqual(["false", "false", "false", "false"]);
  });

  /*
    A WEBES FELTÖLTÉS JOGA (Luca, 2026-12-11). MI PIROSÍT: ha a kezelő nem kapja meg a canUpload-ot (a gomb sosem jelenne meg); ha a csak olvasó megkapja;
    ha az aláírt lapon eltűnik (a szerver ott is fogad, és Luca épp egy folytatott lapon kereste).
  */
  it("gives the documents card the upload right to a manager, on a draft and a signed sheet alike, and not to a reader", async () => {
    api.detail.mockResolvedValue(sheet());
    const draft = render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    expect(
      (await screen.findByTestId("documents-stub")).getAttribute(
        "data-can-upload",
      ),
    ).toBe("true");
    draft.unmount();

    api.detail.mockResolvedValue(
      sheet({
        number: "ML-2026-00001",
        currentVersion: {
          ...sheet().currentVersion,
          label: "ML-2026-00001/1",
          status: "SIGNED",
        },
      }),
    );
    const signed = render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    await screen.findByRole("region", { name: "Következő lépés" });
    expect(
      (await screen.findByTestId("documents-stub")).getAttribute(
        "data-can-upload",
      ),
    ).toBe("true");
    signed.unmount();

    auth.session = sessionAs("VIEWER");
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    expect(
      (await screen.findByTestId("documents-stub")).getAttribute(
        "data-can-upload",
      ),
    ).toBe("false");
  });

  it("shows no closing panel to a reader without the manage permission", async () => {
    auth.session = sessionAs("VIEWER");
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    expect(await screen.findByText("Hiba feltárása")).toBeTruthy();
    expect(
      screen.queryByRole("region", { name: "Helyszíni lezárás" }),
    ).toBeNull();
    expect(screen.queryByText("Tételek szerkesztése")).toBeNull();
  });

  it("links the service job from the sheet data", async () => {
    api.detail.mockResolvedValue(sheet());
    render(<PilotWorksheetDetailPage worksheetId="ws-1" />);
    const link = await screen.findByRole("link", { name: "HJ-2026-0001" });
    expect(link.getAttribute("href")).toBe("/szerviz/hibajegyek/job-1");
  });
});

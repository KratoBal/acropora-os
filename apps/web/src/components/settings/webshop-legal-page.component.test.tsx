import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { WebshopLegalOverview } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WebshopLegalPage } from "./webshop-legal-page";

/*
  A WEBSHOP JOGI SZÖVEGEK LAPJA (acrobot 77757). MI PIROSÍT: ha a mentés nem a szerkesztett verzió és dokumentum végpontjára, nem a beírt szöveggel megy;
  ha a Mentés gomb változatlan szövegnél is él; ha egy hiányzó dokumentum "kitöltve"-nek látszik (vagy a kész verzió "hiányzik"-nak); ha a hiány neve nem
  látszik a verzión; ha a teszt verziója hiányzónak (leállítónak) látszik; ha az üresre mentés nem mondja ki, hogy újra helyőrző áll; ha a cégadatok
  nem látszanak; ha egy elutasított mentés után a beírt szöveg elvész; ha a beállítások joga nélkül a lap betölt.
*/
const api = vi.hoisted(() => ({
  get: vi.fn(),
  save: vi.fn(),
  createVersion: vi.fn(),
  activate: vi.fn(),
}));
const auth = vi.hoisted(() => ({ role: "OWNER" as "OWNER" | "WAREHOUSE" }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      token: "token",
      user: {
        id: "u",
        email: "u@acropora.local",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    },
    isLoading: false,
  }),
}));
vi.mock("@/lib/api/webshop-legal", () => ({ webshopLegalApi: api }));

const BLOCKS = [
  ["aszf", "Általános szerződési feltételek"],
  ["elallasi-tajekoztato", "Tájékoztató az elállási jogról"],
  ["elallasi-nyilatkozat", "Elállási nyilatkozat (minta)"],
  ["adatkezeles", "Adatkezelési tájékoztató"],
] as const;

const version = (
  id: string,
  label: string,
  filled: number,
  testShop = false,
  extra: {
    active?: boolean;
    firstUsedAt?: string | null;
    builtIn?: boolean;
  } = {},
) => ({
  version: id,
  label,
  testShop,
  active: extra.active ?? false,
  locked: Boolean(extra.firstUsedAt),
  firstUsedAt: extra.firstUsedAt ?? null,
  builtIn: extra.builtIn ?? true,
  complete: filled === 4,
  missing: BLOCKS.slice(filled).map(([, title]) => title),
  blocks: BLOCKS.map(([blockId, title], i) => ({
    id: blockId,
    title,
    text: i < filled ? `A(z) ${blockId} szövege.` : "",
    filled: i < filled,
    open: false,
    updatedAt: i < filled ? "2026-12-22T12:00:00.000Z" : null,
  })),
});

const overview = (): WebshopLegalOverview => ({
  versions: [
    version("unas-shop-2026-09-29", "a mai bolt feltételei", 0),
    version(
      "fogyasztobarat-JPNFMVH0",
      "a Fogyasztóbarát dokumentumai",
      3,
      false,
      { active: true },
    ),
    version("teszt-mod", "teszt kirakat", 0, true),
  ],
  company: [
    { label: "Név", value: "Acropora Kft." },
    { label: "Adószám", value: "23916229-2-42" },
    { label: "Cégjegyzékszám", value: "01-09-984032" },
  ],
});

const card = (id: string) =>
  screen
    .getAllByTestId("legal-version")
    .find((c) => c.getAttribute("data-version") === id)!;

beforeEach(() => {
  auth.role = "OWNER";
  api.get.mockReset().mockResolvedValue(overview());
  api.save.mockReset();
  api.createVersion.mockReset();
  api.activate.mockReset();
});
afterEach(cleanup);

describe("WebshopLegalPage", () => {
  it("shows every version with what it lacks, the finished state, the test shop's exemption and the seller's numbers", async () => {
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    expect(api.get).toHaveBeenCalledWith("token");
    expect(card("unas-shop-2026-09-29").textContent).toContain(
      "Hiányzik: Általános szerződési feltételek, Tájékoztató az elállási jogról, Elállási nyilatkozat (minta), Adatkezelési tájékoztató",
    );
    expect(card("fogyasztobarat-JPNFMVH0").textContent).toContain(
      "Hiányzik: Adatkezelési tájékoztató",
    );
    const test = card("teszt-mod").textContent ?? "";
    expect(test).toContain("Helyőrzővel megy (teszt)");
    expect(test).not.toContain("Hiányzik: Általános");
    expect(
      within(card("fogyasztobarat-JPNFMVH0")).getAllByText("Kitöltve"),
    ).toHaveLength(3);
    const company = screen.getByTestId("legal-company").textContent ?? "";
    expect(company).toContain("23916229-2-42");
    expect(company).toContain("01-09-984032");
  });

  it("the save button waits for a change, then saves exactly that version's document with the typed text", async () => {
    api.save.mockResolvedValue({
      ...overview(),
      versions: [
        version("unas-shop-2026-09-29", "a mai bolt feltételei", 0),
        version("fogyasztobarat-JPNFMVH0", "a Fogyasztóbarát dokumentumai", 4),
        version("teszt-mod", "teszt kirakat", 0, true),
      ],
    });
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    const save = screen.getByRole("button", {
      name: "a Fogyasztóbarát dokumentumai: Adatkezelési tájékoztató, mentés",
    });
    expect(save).toBeDisabled();
    fireEvent.change(
      screen.getByLabelText(
        "a Fogyasztóbarát dokumentumai: Adatkezelési tájékoztató",
      ),
      { target: { value: "Az adatkezelő az Acropora Kft.\n\nMásodik." } },
    );
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() =>
      expect(api.save).toHaveBeenCalledWith(
        "token",
        "fogyasztobarat-JPNFMVH0",
        "adatkezeles",
        "Az adatkezelő az Acropora Kft.\n\nMásodik.",
      ),
    );
    expect(
      await screen.findByText(/Adatkezelési tájékoztató: elmentve\./),
    ).toBeTruthy();
    expect(card("fogyasztobarat-JPNFMVH0").textContent).toContain(
      "Kész, a levél kimegy",
    );
  });

  it("an empty save says the block is a placeholder again", async () => {
    api.save.mockResolvedValue(overview());
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    fireEvent.change(
      screen.getByLabelText(
        "a Fogyasztóbarát dokumentumai: Általános szerződési feltételek",
      ),
      { target: { value: "  " } },
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "a Fogyasztóbarát dokumentumai: Általános szerződési feltételek, mentés",
      }),
    );
    expect(
      await screen.findByText(/a szöveg törölve, a levélben újra helyőrző áll/),
    ).toBeTruthy();
    expect(api.save).toHaveBeenCalledWith(
      "token",
      "fogyasztobarat-JPNFMVH0",
      "aszf",
      "  ",
    );
  });

  it("a refused save leaves the typed text in the editor and shows the reason", async () => {
    api.save.mockRejectedValue(new Error("A szöveg túl hosszú."));
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    const editor = screen.getByLabelText(
      "a mai bolt feltételei: Általános szerződési feltételek",
    ) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "Hosszú szöveg" } });
    fireEvent.click(
      screen.getByRole("button", {
        name: "a mai bolt feltételei: Általános szerződési feltételek, mentés",
      }),
    );
    expect(await screen.findByText("A szöveg túl hosszú.")).toBeTruthy();
    expect(editor.value).toBe("Hosszú szöveg");
  });

  it("a saved text with an open mark shows that it does not count", async () => {
    const base = overview();
    const o: WebshopLegalOverview = {
      ...base,
      versions: base.versions.map((v) =>
        v.version === "fogyasztobarat-JPNFMVH0"
          ? {
              ...v,
              blocks: v.blocks.map((b, i) =>
                i === 0
                  ? {
                      ...b,
                      text: "Vázlat. [KITÖLTENDŐ: jogi ellenőrzés]",
                      filled: false,
                      open: true,
                    }
                  : b,
              ),
            }
          : v,
      ),
    };
    api.get.mockResolvedValue(o);
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    expect(
      within(card("fogyasztobarat-JPNFMVH0")).getAllByText(
        "Helyőrző van benne: nem számít kitöltöttnek",
      ),
    ).toHaveLength(1);
    expect(
      within(card("unas-shop-2026-09-29")).queryByText(
        "Helyőrző van benne: nem számít kitöltöttnek",
      ),
    ).toBeNull();
  });

  it("without the settings right the page does not load", async () => {
    auth.role = "WAREHOUSE";
    render(<WebshopLegalPage />);
    expect(
      await screen.findByText("Nincs hozzáférésed a webshop jogi szövegeihez."),
    ).toBeTruthy();
    expect(api.get).not.toHaveBeenCalled();
  });

  /*
    THE ACTIVE VERSION AND THE LOCK (acrobot 77794, 77796). What turns these red: a locked version's editors still writable (or its Save live); the active and locked states
    not shown; the "Aktívvá teszem" button live for an incomplete version, shown on the active or the test shop's version, or sending the wrong version; the new-version form
    sending the wrong source, or live without both fields; a refused creation clearing what was typed.
  */
  const lockedOverview = (): WebshopLegalOverview => ({
    ...overview(),
    versions: [
      version("unas-shop-2026-09-29", "a mai bolt feltételei", 4),
      version(
        "fogyasztobarat-JPNFMVH0",
        "a Fogyasztóbarát dokumentumai",
        4,
        false,
        {
          active: true,
          firstUsedAt: "2026-12-23T07:00:00.000Z",
        },
      ),
      version("teszt-mod", "teszt kirakat", 0, true),
    ],
  });

  it("shows the active and the locked states, and a locked version's editors are read-only with Save off", async () => {
    api.get.mockResolvedValue(lockedOverview());
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    const live = card("fogyasztobarat-JPNFMVH0");
    expect(live.textContent).toContain("Aktív: a kassza ezt rögzíti");
    expect(live.textContent).toContain("ment ki vele levél");
    expect(live.textContent).toContain("hozz létre belőle új verziót");
    const editor = screen.getByLabelText(
      "a Fogyasztóbarát dokumentumai: Általános szerződési feltételek",
    ) as HTMLTextAreaElement;
    expect(editor.readOnly).toBe(true);
    expect(
      screen.getByRole("button", {
        name: "a Fogyasztóbarát dokumentumai: Általános szerződési feltételek, mentés",
      }),
    ).toBeDisabled();
    // the free, complete version stays editable
    expect(
      (
        screen.getByLabelText(
          "a mai bolt feltételei: Általános szerződési feltételek",
        ) as HTMLTextAreaElement
      ).readOnly,
    ).toBe(false);
    expect(
      within(card("unas-shop-2026-09-29")).queryByText(/Zárolva/),
    ).toBeNull();
  });

  it("makes a complete version active (that exact one), refuses the button for an incomplete one, and shows none on the active or the test shop's version", async () => {
    api.get.mockResolvedValue(lockedOverview());
    api.activate.mockResolvedValue({
      ...lockedOverview(),
      versions: lockedOverview().versions.map((v) => ({
        ...v,
        active: v.version === "unas-shop-2026-09-29",
      })),
    });
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    expect(
      within(card("fogyasztobarat-JPNFMVH0")).queryByText("Aktívvá teszem"),
    ).toBeNull();
    expect(within(card("teszt-mod")).queryByText("Aktívvá teszem")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "a mai bolt feltételei: aktívvá tétel",
      }),
    );
    await waitFor(() =>
      expect(api.activate).toHaveBeenCalledWith(
        "token",
        "unas-shop-2026-09-29",
      ),
    );
    expect(
      await screen.findByText(/a mai bolt feltételei: ez az aktív verzió/),
    ).toBeTruthy();
    expect(card("unas-shop-2026-09-29").textContent).toContain(
      "Aktív: a kassza ezt rögzíti",
    );
    // an incomplete version cannot be made active
    cleanup();
    api.get.mockResolvedValue(overview());
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    expect(
      screen.getByRole("button", {
        name: "a mai bolt feltételei: aktívvá tétel",
      }),
    ).toBeDisabled();
  });

  it("creates a new version from this one: the form needs both fields, sends the source, and a refusal keeps what was typed", async () => {
    api.createVersion.mockRejectedValueOnce(
      new Error("Már van ilyen azonosítójú jogi verzió."),
    );
    api.createVersion.mockResolvedValueOnce(overview());
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    fireEvent.click(
      screen.getByRole("button", {
        name: "a Fogyasztóbarát dokumentumai: új verzió ebből",
      }),
    );
    const create = screen.getByRole("button", {
      name: "a Fogyasztóbarát dokumentumai: új verzió létrehozása",
    });
    expect(create).toBeDisabled();
    const id = screen.getByLabelText(
      "Az új verzió azonosítója",
    ) as HTMLInputElement;
    fireEvent.change(id, { target: { value: "fogyasztobarat-r2" } });
    expect(create).toBeDisabled();
    const label = screen.getByLabelText("Megnevezése") as HTMLInputElement;
    fireEvent.change(label, { target: { value: "Tavaszi módosítás" } });
    expect(create).toBeEnabled();
    fireEvent.click(create);
    expect(
      await screen.findByText("Már van ilyen azonosítójú jogi verzió."),
    ).toBeTruthy();
    expect(api.createVersion).toHaveBeenCalledWith("token", {
      id: "fogyasztobarat-r2",
      label: "Tavaszi módosítás",
      copyFrom: "fogyasztobarat-JPNFMVH0",
    });
    expect(id.value).toBe("fogyasztobarat-r2");
    fireEvent.click(create);
    expect(
      await screen.findByText(/Új verzió: fogyasztobarat-r2/),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Az új verzió azonosítója")).toBeNull();
  });

  it("offers no 'new version' or 'activate' on the test shop's version", async () => {
    render(<WebshopLegalPage />);
    await screen.findAllByTestId("legal-version");
    expect(within(card("teszt-mod")).queryByText("Új verzió ebből")).toBeNull();
    expect(within(card("teszt-mod")).queryByText("Aktívvá teszem")).toBeNull();
  });
});

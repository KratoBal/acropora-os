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
const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn() }));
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
) => ({
  version: id,
  label,
  testShop,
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
    version("fogyasztobarat-JPNFMVH0", "a Fogyasztóbarát dokumentumai", 3),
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
});

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { LoyaltyCardWalletRefreshPreview } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import {
  DEFAULT_REFRESH_BEFORE,
  DEFAULT_REFRESH_FROM,
  LoyaltyCardWalletRefresh,
  WALLET_REFRESH_CONFIRMATION,
} from "./loyalty-card-wallet-refresh";

/*
  A RÉGI APPLE KÁRTYÁK ÉS AZ ÚJRAKÜLDÉS A LAPON (ec749b25; acrobot 65936). MI PIROSÍT: a szám nem mondja ki, hogy felső korlát, vagy hogy a
  régi levél linkje is az új kártyát adja; a küldés gomb a begépelt szó nélkül (vagy nulla vevőnél, vagy a limit felett) élő; a gomb
  egyből küld a megerősítő ablak nélkül; a küldés nem a megmutatott számot és a begépelt szót viszi; az alapablak nem az acrobot által
  megadott (2026-12-03 08:26:00Z és 15:45:18Z); a "Számolás" nem az átírt ablakkal kérdez; a kikapcsolt kártya (404) elrontja a lapot
  ahelyett, hogy a szekció kimaradna; a hibás levelek nem látszanak az eredményben.
*/
const api = vi.hoisted(() => ({ preview: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/api/loyalty-card-refresh", () => ({
  loyaltyCardRefreshApi: api,
}));

const preview = (
  over: Partial<LoyaltyCardWalletRefreshPreview> = {},
): LoyaltyCardWalletRefreshPreview => ({
  from: DEFAULT_REFRESH_FROM,
  before: DEFAULT_REFRESH_BEFORE,
  mailsInWindow: 14,
  customersInWindow: 12,
  withRegisteredDevice: 2,
  mailedAfter: 1,
  alreadyResent: 0,
  candidates: 9,
  list: [
    {
      customerId: "c1",
      customerNumber: "VEVO-1",
      displayName: "Első Vevő",
      sentAt: "2026-12-03T09:00:00.000Z",
    },
    {
      customerId: "c2",
      customerNumber: "VEVO-2",
      displayName: "Második Vevő",
      sentAt: "2026-12-03T09:10:00.000Z",
    },
  ],
  limit: 200,
  ...over,
});

beforeEach(() => {
  api.preview.mockReset().mockResolvedValue(preview());
  api.send.mockReset();
});

const mount = () => {
  const onError = vi.fn();
  const onSaved = vi.fn();
  render(
    <LoyaltyCardWalletRefresh
      token="tok"
      onError={onError}
      onSaved={onSaved}
    />,
  );
  return { onError, onSaved };
};
const sendButton = () =>
  screen.getByRole("button", { name: /Kártya-levél újraküldése/ });
const type = (text: string) =>
  fireEvent.change(screen.getByLabelText("Megerősítő szó az újraküldéshez"), {
    target: { value: text },
  });

describe("LoyaltyCardWalletRefresh", () => {
  it("counts on opening with the window acrobot gave, and shows who is left out and why", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    const query = api.preview.mock.calls[0]![1] as URLSearchParams;
    expect(query.get("from")).toBe(DEFAULT_REFRESH_FROM);
    expect(query.get("before")).toBe(DEFAULT_REFRESH_BEFORE);
    expect(DEFAULT_REFRESH_FROM).toBe("2026-12-03T08:26:00.000Z");
    expect(DEFAULT_REFRESH_BEFORE).toBe("2026-12-03T15:45:18.000Z");
    const numbers = within(screen.getByTestId("ujrakuldes-szamok"));
    expect(
      numbers.getByText("Nem kell: van regisztrált telefonja").nextSibling,
    ).toHaveTextContent("2");
    expect(screen.getByTestId("ujrakuldes-jeloltek")).toHaveTextContent("9");
    expect(sendButton()).toHaveTextContent("(9)");
  });

  it("says it in words: the number is an upper bound, and the old mail's link already gives the new card", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    expect(
      screen.getByText(/FELSŐ KORLÁT, nem pontos érték/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/nem tároljuk, hogy a vevő megnyitotta-e/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /a régi levél linkje is már az új, frissíthető kártyát adja/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/A küldés Balázs döntése/)).toBeInTheDocument();
  });

  it("lists the first customers by number and name", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    expect(screen.getByText("VEVO-1, Első Vevő")).toBeInTheDocument();
    expect(screen.getByText("VEVO-2, Második Vevő")).toBeInTheDocument();
  });

  it("the send button stays off without the typed word, with a wrong word, and with no customer to send to", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    expect(sendButton()).toBeDisabled();
    for (const wrong of ["igen", "ujrakuldes", "UJRAKULDES "]) {
      type(wrong);
      expect(sendButton(), wrong).toBeDisabled();
    }
    type(WALLET_REFRESH_CONFIRMATION);
    expect(sendButton()).not.toBeDisabled();
  });

  it("with zero candidates, or above the limit, the button is off even with the word", async () => {
    api.preview.mockResolvedValue(preview({ candidates: 0, list: [] }));
    const first = render(
      <LoyaltyCardWalletRefresh
        token="tok"
        onError={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await screen.findByTestId("ujrakuldes-szamok");
    type(WALLET_REFRESH_CONFIRMATION);
    expect(sendButton()).toBeDisabled();
    first.unmount();
    api.preview.mockResolvedValue(preview({ candidates: 250 }));
    render(
      <LoyaltyCardWalletRefresh
        token="tok"
        onError={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await screen.findByText(/legfeljebb 200 vevőnek megy: szűkítsd az ablakot/);
    type(WALLET_REFRESH_CONFIRMATION);
    expect(sendButton()).toBeDisabled();
  });

  it("the button opens the confirmation and sends nothing until it is confirmed; cancelling sends nothing", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    type(WALLET_REFRESH_CONFIRMATION);
    fireEvent.click(sendButton());
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(/Elküldöd a kártya-levelet 9 vevőnek\?/),
    ).toBeInTheDocument();
    expect(api.send).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Mégsem" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.send).not.toHaveBeenCalled();
  });

  it("a confirmed send carries the window, the count that was shown and the typed word, then shows the result and counts again", async () => {
    api.send.mockResolvedValue({
      requested: 9,
      sent: 8,
      skipped: 0,
      failed: [{ customerNumber: "VEVO-2", kind: "Error" }],
    });
    const { onSaved } = mount();
    await screen.findByTestId("ujrakuldes-szamok");
    type(WALLET_REFRESH_CONFIRMATION);
    fireEvent.click(sendButton());
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Elküldöm",
      }),
    );
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(api.send).toHaveBeenCalledWith("tok", {
      from: DEFAULT_REFRESH_FROM,
      before: DEFAULT_REFRESH_BEFORE,
      expectedCount: 9,
      confirm: WALLET_REFRESH_CONFIRMATION,
    });
    const result = await screen.findByTestId("ujrakuldes-eredmeny");
    expect(result).toHaveTextContent("Elküldve: 8 a 9-ból.");
    expect(result).toHaveTextContent("VEVO-2");
    expect(onSaved).toHaveBeenCalledWith("Elküldve: 8 a 9-ból, 1 nem ment ki.");
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
    // the word is cleared: the next send needs it again
    expect(sendButton()).toBeDisabled();
  });

  it("a send the server refuses (the list changed) is shown by the server's own words, and nothing is claimed as sent", async () => {
    api.send.mockRejectedValue(
      new Error(
        "A lista közben megváltozott: nézd meg újra, és erősítsd meg az új számot.",
      ),
    );
    const { onError, onSaved } = mount();
    await screen.findByTestId("ujrakuldes-szamok");
    type(WALLET_REFRESH_CONFIRMATION);
    fireEvent.click(sendButton());
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Elküldöm",
      }),
    );
    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        "A lista közben megváltozott: nézd meg újra, és erősítsd meg az új számot.",
      ),
    );
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByTestId("ujrakuldes-eredmeny")).toBeNull();
  });

  it("'Számolás' asks again with the window as it was typed", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    fireEvent.change(screen.getByLabelText("Eddig: a frissítő kiadás ideje"), {
      target: { value: "2026-12-03T17:00:00" },
    });
    expect(api.preview).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Számolás" }));
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
    const query = api.preview.mock.calls[1]![1] as URLSearchParams;
    expect(query.get("before")).toBe(
      new Date("2026-12-03T17:00:00").toISOString(),
    );
    expect(query.get("from")).toBe(DEFAULT_REFRESH_FROM);
  });

  it("with the card off (404) or an older API the section stays out, and the rest of the page is not touched", async () => {
    api.preview.mockRejectedValue(
      new Error("A digitális törzskártya ezen a rendszeren ki van kapcsolva."),
    );
    render(
      <LoyaltyCardWalletRefresh
        token="tok"
        onError={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    await waitFor(() => expect(api.preview).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId("torzskartya-ujrakuldes")).toBeNull(),
    );
  });

  it("with the Wallet not set up (409) it says so in the server's words, and offers neither a count nor a send", async () => {
    api.preview.mockRejectedValue(
      new ApiError(
        "A Wallet ki van kapcsolva, vagy nincs teljes Apple-beállítás: az újraküldött levélben nem lenne gomb, ezért nem küldünk.",
        409,
      ),
    );
    render(
      <LoyaltyCardWalletRefresh
        token="tok"
        onError={vi.fn()}
        onSaved={vi.fn()}
      />,
    );
    expect(
      await screen.findByText(
        /A Wallet ki van kapcsolva, vagy nincs teljes Apple-beállítás/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("ujrakuldes-szamok")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Kártya-levél újraküldése/ }),
    ).toBeNull();
  });

  it("a send that left customers to another send says how many it skipped", async () => {
    api.send.mockResolvedValue({
      requested: 9,
      sent: 6,
      skipped: 3,
      failed: [],
    });
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    type(WALLET_REFRESH_CONFIRMATION);
    fireEvent.click(sendButton());
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Elküldöm",
      }),
    );
    const result = await screen.findByTestId("ujrakuldes-eredmeny");
    expect(result).toHaveTextContent("Elküldve: 6 a 9-ból.");
    expect(result).toHaveTextContent("Kihagyva: 3 (másik küldés tartja).");
  });

  it("a window typed after the count is not sent: the button stays off until it is counted again, and the send carries the window the number is for", async () => {
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    type(WALLET_REFRESH_CONFIRMATION);
    expect(sendButton()).not.toBeDisabled();
    // the boundary is moved without counting again
    fireEvent.change(screen.getByLabelText("Eddig: a frissítő kiadás ideje"), {
      target: { value: "2026-12-03T17:00:00" },
    });
    expect(sendButton()).toBeDisabled();
    expect(
      screen.getByText(/Az ablak megváltozott: a szám a régi ablakra szól/),
    ).toBeInTheDocument();
    // counting again makes it the shown window, and the send is allowed again
    fireEvent.click(screen.getByRole("button", { name: "Számolás" }));
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
  });

  it("the send carries the previewed window even if the fields were set back after a change (never the text typed in between)", async () => {
    api.send.mockResolvedValue({
      requested: 9,
      sent: 9,
      skipped: 0,
      failed: [],
    });
    mount();
    await screen.findByTestId("ujrakuldes-szamok");
    const field = screen.getByLabelText("Eddig: a frissítő kiadás ideje");
    const original = (field as HTMLInputElement).value;
    fireEvent.change(field, { target: { value: "2026-12-03T17:00:00" } });
    fireEvent.change(field, { target: { value: original } });
    type(WALLET_REFRESH_CONFIRMATION);
    fireEvent.click(sendButton());
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Elküldöm",
      }),
    );
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(api.send.mock.calls[0]![1]).toMatchObject({
      from: DEFAULT_REFRESH_FROM,
      before: DEFAULT_REFRESH_BEFORE,
    });
  });
});

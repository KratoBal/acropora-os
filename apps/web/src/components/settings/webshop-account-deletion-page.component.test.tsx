import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WebshopAccountToDelete } from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { WebshopAccountDeletionPage } from "./webshop-account-deletion-page";

/*
  WEBSHOP-FIÓK TÖRLÉSE A VEVŐ KÉRÉSÉRE (kártya 73bc282f). MI PIROSÍT: a gomb a kérés eredetének kipipálása vagy a pontos cím nélkül él; a tiltás
  vagy a pontok nem látszanak előtte; a vendég sora kiválasztható; másik fiókra váltva a pipa vagy a begépelt cím megmarad; a bolt hallgatása után a
  lap sikert vagy sima hibát mond, és nem kínálja az újraindítást; a lap nem mondja ki, hogy a vevőnek nem ment levél; jog nélkül működik.
*/
const api = vi.hoisted(() => ({
  search: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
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
vi.mock("@/lib/api/webshop-accounts", () => ({ webshopAccountsApi: api }));

const ANNA: WebshopAccountToDelete = {
  id: "cus_01JABCDEF123",
  email: "anna@example.test",
  name: "Teszt Anna",
  hasAccount: true,
  blocked: false,
  points: 1340,
};
const BELA = { ...ANNA, id: "cus_01JBBBBBBB99", email: "bela@example.test" };
const DONE = {
  repeated: false,
  pointsForfeited: 1340,
  newsletterLeft: true,
  mail: "sent" as const,
};

beforeEach(() => {
  auth.role = "OWNER";
  api.search.mockReset().mockResolvedValue([
    ANNA,
    BELA,
    {
      ...ANNA,
      id: "cus_01JCCCCCCC99",
      email: "v@example.test",
      hasAccount: false,
    },
  ]);
  api.get
    .mockReset()
    .mockImplementation(async (_token: string, id: string) =>
      id === ANNA.id ? ANNA : BELA,
    );
  api.delete.mockReset().mockResolvedValue(DONE);
});

const typed = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = async (email = ANNA.email) => {
  render(<WebshopAccountDeletionPage />);
  typed("A vevő e-mail-címe vagy neve", "example");
  fireEvent.click(screen.getByRole("button", { name: "Keresés" }));
  fireEvent.click(
    await screen.findByRole("button", { name: `Kiválasztás: ${email}` }),
  );
  await screen.findByRole("checkbox");
};
const button = (name: string | RegExp = "Fiók végleges törlése") =>
  screen.getByRole("button", { name }) as HTMLButtonElement;
const confirm = () => {
  fireEvent.click(screen.getByRole("checkbox"));
  typed("A fiók e-mail-címe", " Anna@Example.test ");
};

describe("WebshopAccountDeletionPage", () => {
  it("deletes only with the owner's request ticked and the account's own address typed", async () => {
    await open();
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(button().disabled).toBe(true);
    typed("A fiók e-mail-címe", "bela@example.test");
    expect(button().disabled).toBe(true);
    typed("A fiók e-mail-címe", " Anna@Example.test ");
    expect(button().disabled).toBe(false);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button());
    expect(
      await screen.findByText("anna@example.test: a fiók törölve."),
    ).toBeTruthy();
    expect(api.delete).toHaveBeenCalledExactlyOnceWith("token", ANNA.id, {
      email: "Anna@Example.test",
      askedByOwner: true,
    });
    expect(screen.getByText(/A vevő levelet kapott/)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("shows the points and what stays; a blocked customer's block is said to be lost", async () => {
    await open();
    expect(document.body.textContent).toMatch(/most 1\s?340 pont/);
    expect(screen.getByText(/a rendelései és a számlái/)).toBeTruthy();
    expect(screen.queryByText(/Tiltott vevő/)).toBeNull();
    api.get.mockResolvedValue({ ...BELA, blocked: true, points: null });
    fireEvent.click(button("Kiválasztás: bela@example.test"));
    expect(await screen.findByText(/újra regisztrálhat/)).toBeTruthy();
    expect(screen.getByText(/most nem olvasható/)).toBeTruthy();
  });

  it("another account starts without the tick and the address of the one before", async () => {
    await open();
    confirm();
    fireEvent.click(button("Kiválasztás: bela@example.test"));
    await screen.findByRole("heading", { name: /bela@example.test/ });
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(
      false,
    );
    expect(
      (screen.getByLabelText("A fiók e-mail-címe") as HTMLInputElement).value,
    ).toBe("");
  });

  it("a guest's record cannot be chosen", async () => {
    await open();
    expect(screen.getByText(/v@example.test/).textContent).toMatch(/vendég/);
    expect(
      screen.queryByRole("button", { name: "Kiválasztás: v@example.test" }),
    ).toBeNull();
  });

  it.each([
    [
      "the shop did not answer",
      new ApiError("Nem tudni.", 503, "deletion_uncertain"),
    ],
    ["the request got no answer", new ApiError("Nincs kapcsolat.", 0)],
    // the OS's own server gave up on the request, or the api restarted meanwhile: the common text would advise a reload
    ["an error without a code", new ApiError("Töltsd újra az oldalt.", 502)],
    ["an internal error", new ApiError("Töltsd újra az oldalt.", 500)],
  ])("%s: it says so and offers to start again", async (_name, failure) => {
    api.delete.mockRejectedValueOnce(failure);
    await open();
    confirm();
    fireEvent.click(button());
    const said = (await screen.findByRole("alert")).textContent;
    expect(said).toMatch(/^Nem jött válasz.*Indítsd újra itt/);
    expect(said).toMatch(/ne töltsd újra és ne zárd be/);
    // beside the button, not at the top of the page
    expect(screen.getByRole("alert").nextElementSibling).toBe(
      button("Törlés újraindítása"),
    );
    expect(screen.queryByText(/a fiók törölve/)).toBeNull();
    // the open account is the only way to finish it: nothing may close it
    expect(button("Keresés").disabled).toBe(true);
    expect(button("Kiválasztás: bela@example.test").disabled).toBe(true);
    expect(button("Kiválasztás: anna@example.test").disabled).toBe(true);
    fireEvent.click(button("Törlés újraindítása"));
    expect(await screen.findByText(/a fiók törölve/)).toBeTruthy();
    expect(button("Keresés").disabled).toBe(false);
  });

  it("a refusal is an error, and the button stays what it was", async () => {
    api.delete.mockRejectedValueOnce(new ApiError("Ez nem a fiók címe.", 409));
    await open();
    confirm();
    fireEvent.click(button());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Ez nem a fiók címe.",
    );
    expect(button().disabled).toBe(false);
    expect(button("Keresés").disabled).toBe(false);
  });

  it.each([
    ["queued", /pár percen belül kimegy/],
    ["address_gone", /Nem tudni, ment-e levél/],
    ["address_not_known", /nem ment levél: írd meg neki te/],
    ["other", /írd meg neki te/],
    ["live_account", /van élő fiók/],
  ] as const)("the letter's state %s is said", async (mail, text) => {
    api.delete.mockResolvedValue({ ...DONE, mail });
    await open();
    confirm();
    fireEvent.click(button());
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("without the settings right there is no search", async () => {
    auth.role = "WAREHOUSE";
    render(<WebshopAccountDeletionPage />);
    expect(screen.getByRole("status").textContent).toMatch(
      /Nincs hozzáférésed/,
    );
    expect(screen.queryByRole("button")).toBeNull();
    await waitFor(() => expect(api.search).not.toHaveBeenCalled());
  });
});

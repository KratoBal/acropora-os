import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { WebshopMplDayCloseEntry } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MplDayCloses } from "./mpl-day-closes";

/*
  THE EARLIER MPL DAY CLOSES (card 0588e52b). RED WHEN: a close does not say when, who, how many parcels and for how much; a list that could
  not be saved, or a close in part, is not said; the PDF opens only after the download (a blocked popup); a failed download leaves an empty
  tab or says nothing; a page loaded again shows a close twice; a failed first load has no way to try again.
*/
const api = vi.hoisted(() => ({ mplDayCloses: vi.fn(), mplManifest: vi.fn() }));
vi.mock("@/lib/api/webshop-orders", () => ({ webshopOrdersApi: api }));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "font-pilot" }),
}));

const close = (
  over: Partial<WebshopMplDayCloseEntry> = {},
): WebshopMplDayCloseEntry => ({
  id: "mdc_1",
  closedAt: "2026-12-28T15:00:00.000Z",
  closedBy: "Kiss Emese",
  parcels: [
    { trackingNumber: "PNRB250000092", price: 12500 },
    { trackingNumber: "PNRB250000093", price: null },
  ],
  refused: 0,
  manifests: [{ id: "m1", position: 1 }],
  manifestsMissing: 0,
  ...over,
});
const answer = (items: WebshopMplDayCloseEntry[], total: number) => ({
  items,
  total,
  page: 1,
  pageSize: 10,
});
const show = () => render(createElement(MplDayCloses, { token: "token" }));

describe("the earlier MPL day closes", () => {
  beforeEach(() => {
    api.mplDayCloses.mockReset();
    api.mplManifest.mockReset();
  });

  it("says when, who, how many parcels, and the indicative price with how many it covers", async () => {
    api.mplDayCloses.mockResolvedValue(answer([close()], 1));
    const { container } = show();
    await screen.findByText(/Kiss Emese/);
    const text = container.textContent!.replace(/\s/g, " ");
    expect(text).toMatch(/2026.*12.*28.*16:00/);
    expect(text).toMatch(/2 csomag · tájékoztató ár 12 500 Ft, 1 csomagra/);
    expect(text).toMatch(/PNRB250000092 · 12 500 Ft/);
    expect(text).not.toMatch(/részleges|nem sikerült/);
    expect(screen.queryByRole("button", { name: "Továbbiak" })).toBeNull();
  });

  it("says a close in part and a list that was not saved", async () => {
    api.mplDayCloses.mockResolvedValue(
      answer([close({ refused: 2, manifests: [], manifestsMissing: 1 })], 1),
    );
    show();
    expect(await screen.findByText(/a Posta 2 hibát jelzett/)).toBeTruthy();
    expect(
      screen.getByText(/1 feladójegyzék mentése nem sikerült/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Feladójegyzék/ })).toBeNull();
  });

  it("opens the tab on the click, then puts the PDF in it; a failed download closes it and says why", async () => {
    api.mplDayCloses.mockResolvedValue(answer([close()], 1));
    const tab = { location: { href: "" }, close: vi.fn() };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValue(tab as unknown as Window);
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn(() => "blob:jegyzek"),
      configurable: true,
    });
    let finish: (blob: Blob) => void = () => {};
    api.mplManifest.mockReturnValueOnce(
      new Promise<Blob>((resolve) => (finish = resolve)),
    );
    show();
    const button = await screen.findByRole("button", {
      name: "Feladójegyzék 1 (PDF)",
    });
    fireEvent.click(button);
    expect(open).toHaveBeenCalledTimes(1);
    expect(tab.location.href).toBe("");
    finish(new Blob(["%PDF"]));
    await waitFor(() => expect(tab.location.href).toBe("blob:jegyzek"));
    expect(api.mplManifest).toHaveBeenCalledWith("token", "mdc_1", "m1");
    expect(tab.close).not.toHaveBeenCalled();

    api.mplManifest.mockRejectedValueOnce(new Error("nem érhető el"));
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /nem érhető el/,
    );
    expect(tab.close).toHaveBeenCalledTimes(1);
    open.mockRestore();
  });

  it("loads the next page after the first, a shifted row once", async () => {
    api.mplDayCloses
      .mockResolvedValueOnce(answer([close()], 2))
      .mockResolvedValueOnce(
        answer([close(), close({ id: "mdc_0", closedBy: "Nagy Pál" })], 2),
      );
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Továbbiak" }));
    expect(await screen.findByText(/Nagy Pál/)).toBeTruthy();
    expect(screen.getAllByText(/Kiss Emese/)).toHaveLength(1);
    expect(api.mplDayCloses).toHaveBeenLastCalledWith("token", 2);
    expect(screen.queryByRole("button", { name: "Továbbiak" })).toBeNull();
  });

  it("a failed first load says why and can be tried again", async () => {
    api.mplDayCloses
      .mockRejectedValueOnce(new Error("nincs kapcsolat"))
      .mockResolvedValueOnce(answer([close()], 1));
    show();
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /nincs kapcsolat/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Újra" }));
    expect(await screen.findByText(/Kiss Emese/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

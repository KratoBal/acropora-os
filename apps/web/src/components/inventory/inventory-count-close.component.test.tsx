import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  InventoryCountClosePreview,
  InventoryCountDetail,
  InventoryCountLineDetail,
  InventoryCountMovedLine,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { closeSummary } from "./inventory-count-close-dialog";
import { InventoryCountDetailPage } from "./inventory-count-detail-page";

/*
  MEGERŐSÍTÉS A LEZÁRÁS ELŐTT (leltár-átnézés 16. pont). MI PIROSÍT: a „Korrekció indítása” kérdés nélkül lezár; a megerősítés nem
  mondja meg, hány tételnél és mennyivel változik a készlet; az elírás-gyanús legnagyobb eltérés nincs elöl; a mégse is lezár.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  apply: vi.fn(),
  closePreview: vi.fn(),
  updateLineCount: vi.fn(),
}));
vi.mock("@/lib/api/inventory", () => ({ inventoryApi: api }));

const session: Session = {
  id: "session-1",
  token: "token-1",
  expiresAt: "2099-01-01T00:00:00.000Z",
  user: {
    id: "user-1",
    email: "raktar@acropora.local",
    displayName: "Raktáros",
    role: "OWNER",
    customerId: null,
    supplierId: null,
  },
};
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({ session }),
}));

const line = (
  n: number,
  expectedQty: string,
  countedQty: string,
): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku: `SKU-${String(n).padStart(4, "0")}`,
  productName: `Termék ${n}`,
  expectedQty,
  countedQty,
  differenceQty: String(Number(countedQty) - Number(expectedQty)),
  syncStatus: "PENDING",
  syncError: null,
});

// a typo (5000 for 50), a small shortage, an unchanged line
const lines = [line(1, "10", "8"), line(2, "50", "5000"), line(3, "4", "4")];

const detail: InventoryCountDetail = {
  id: "count-1",
  countNumber: "LELT-2026-001",
  status: "UPLOADED",
  warehouseId: "wh-1",
  warehouseName: "Bolt",
  startedByName: "Raktáros",
  createdAt: "2026-11-25T10:00:00.000Z",
  uploadedAt: "2026-11-25T11:00:00.000Z",
  correctedAt: null,
  lines,
};

/** What the server says of the count; the typo is its one suspicious line unless the case says otherwise. */
const preview = (
  zeroedLines: number,
  suspicious: InventoryCountLineDetail[] = [],
  moved: InventoryCountMovedLine[] = [],
): InventoryCountClosePreview => ({
  zeroedLines,
  suspiciousLines: suspicious.map((row) => ({
    lineId: row.id,
    sku: row.sku,
    productName: row.productName,
    expectedQty: row.expectedQty,
    countedQty: row.countedQty!,
  })),
  movedLines: moved,
});

beforeEach(() => {
  api.detail.mockReset().mockResolvedValue(detail);
  api.closePreview.mockReset().mockResolvedValue(preview(0, [lines[1]!]));
  localStorage.clear();
  api.updateLineCount.mockReset().mockResolvedValue({
    ...detail,
    lines: [line(1, "10", "7"), lines[1]!, lines[2]!],
  });
  api.apply.mockReset().mockResolvedValue({
    detail: { ...detail, status: "CORRECTED" },
    movementNumber: "MOZG-1",
    successCount: 2,
    failedCount: 0,
  });
});

const closeButton = () =>
  screen.getByRole<HTMLButtonElement>("button", { name: "Lezárás" });

/** The typo in the lines is on the suspicious list: the window asks for its tick. */
const tickSuspicious = () =>
  fireEvent.click(screen.getByLabelText("Megnéztem ezeket, a számuk jó."));

async function openCloseWindow() {
  render(<InventoryCountDetailPage countId="count-1" />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Korrekció indítása" }),
  );
}

describe("the close asks first, with the largest differences", () => {
  it("names how many lines change and by how much, the typo first, and closes only on confirm", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Korrekció indítása" }),
    );
    expect(api.apply).not.toHaveBeenCalled();
    expect(screen.getByText("Lezárod a leltárt?")).toBeTruthy();
    expect(
      screen.getByText(
        /2 tételnél van eltérés: többlet \+4\u00a0?950, hiány -2/,
      ),
    ).toBeTruthy();
    const first = within(screen.getByTestId("close-largest")).getAllByRole(
      "listitem",
    )[0]!;
    expect(first.textContent).toContain("SKU-0002");
    expect(first.textContent).toContain("50 → 5000 (+4950)");

    await waitFor(() =>
      expect(screen.queryByText(/Megszámolom, hány tétel/)).toBeNull(),
    );
    tickSuspicious();
    expect(closeButton().disabled).toBe(false);
    expect(screen.queryByTestId("close-zeroed")).toBeNull();
    fireEvent.click(closeButton());
    // the tick goes with the number it was about
    expect(api.apply).toHaveBeenCalledWith("token-1", "count-1", {
      confirmedSuspicious: ["line-2:5000"],
    });
    expect(
      await screen.findByText("Korrekció mozgásszám: MOZG-1"),
    ).toBeTruthy();
    expect(screen.queryByText("Lezárod a leltárt?")).toBeNull();
  });

  it("lists the suspiciously large number apart, and does not close until it is ticked", async () => {
    await openCloseWindow();
    const box = await screen.findByTestId("close-suspicious");
    expect(within(box).getAllByRole("listitem")).toHaveLength(1);
    expect(box.textContent).toContain("SKU-0002 Termék 2: 50 → 5000");
    await waitFor(() =>
      expect(screen.queryByText(/Megszámolom, hány tétel/)).toBeNull(),
    );
    expect(closeButton().disabled).toBe(true);
    tickSuspicious();
    expect(closeButton().disabled).toBe(false);
  });

  it("lists every one of them, and what the other counter wrote since the page was opened", async () => {
    const many = Array.from({ length: 40 }, (_, n) =>
      line(100 + n, "1", String(500 - n)),
    );
    api.closePreview.mockResolvedValue(preview(0, many));
    render(<InventoryCountDetailPage countId="count-1" />);
    const start = await screen.findByRole("button", {
      name: "Korrekció indítása",
    });
    api.detail.mockResolvedValue({
      ...detail,
      lines: [line(1, "10", "900"), lines[1]!, lines[2]!],
    });
    fireEvent.click(start);
    const box = await screen.findByTestId("close-suspicious");
    expect(within(box).getAllByRole("listitem")).toHaveLength(40);
    expect(screen.getByTestId("close-largest").textContent).toContain(
      "10 → 900",
    );
  });

  it("asks again when the server finds a suspicious number that was not ticked", async () => {
    api.closePreview
      .mockResolvedValueOnce(preview(0, [lines[1]!]))
      .mockResolvedValueOnce(preview(0, [lines[1]!, line(3, "4", "500")]));
    api.apply.mockRejectedValueOnce(
      new ApiError(
        "A leltár nem zárult le: 1 tétel száma gyanúsan nagy.",
        409,
        "INVENTORY_COUNT_SUSPICIOUS_NOT_CONFIRMED",
      ),
    );
    await openCloseWindow();
    await screen.findByTestId("close-suspicious");
    tickSuspicious();
    fireEvent.click(closeButton());
    await waitFor(() =>
      expect(screen.getByTestId("close-suspicious").textContent).toContain(
        "4 → 500",
      ),
    );
    expect(screen.getByRole("alert").textContent).toContain("nem zárult le");
    expect(closeButton().disabled).toBe(true);
    tickSuspicious();
    fireEvent.click(closeButton());
    expect(api.apply).toHaveBeenLastCalledWith("token-1", "count-1", {
      confirmedSuspicious: ["line-2:5000", "line-3:500"],
    });
  });

  /*
    WHAT MOVED SINCE THE START (acrobot 88688). MI PIROSÍT: a mozgott termék nem látszik, pipa nélkül zár, a pipa nem viszi a számot és a
    mozgásokat, az „Újraszámolom” nem a tétel mezőjébe visz, vagy egy közben jött eladás után a régi pipa megmarad.
  */
  const sold: InventoryCountMovedLine = {
    lineId: "line-1",
    sku: "SKU-0001",
    productName: "Termék 1",
    countedQty: "8",
    countedAt: "2027-01-04T09:00:00.000Z",
    countedByName: "Anna",
    movedAfterCount: true,
    moves: [
      {
        at: "2027-01-04T10:05:00.000Z",
        quantity: "-1",
        kind: "ORDER",
        reference: "UNAS-1",
      },
    ],
  };

  it("lists what moved since the start, and closes only with its tick", async () => {
    api.closePreview.mockResolvedValue(preview(0, [], [sold]));
    await openCloseWindow();
    const box = await screen.findByTestId("close-moved");
    expect(box.textContent).toContain("1 termék készlete mozgott");
    expect(box.textContent).toContain(
      "Leltározva: 8 (2027. 01. 04. 10:00, Anna) Azóta is mozgott",
    );
    expect(box.textContent).toContain(
      "2027. 01. 04. 11:05: -1, webshop-rendelés (UNAS-1)",
    );
    expect(closeButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/a mostani polcot mutatja/));
    fireEvent.click(closeButton());
    expect(api.apply).toHaveBeenCalledWith("token-1", "count-1", {
      confirmedMoved: ["line-1:8:1"],
    });
  });

  it("goes to the line to count it again, and the new number replaces the old one without a question", async () => {
    api.closePreview.mockResolvedValue(preview(0, [], [sold]));
    await openCloseWindow();
    fireEvent.click(
      await screen.findByRole("button", { name: "Újraszámolom: Termék 1" }),
    );
    expect(screen.queryByText("Lezárod a leltárt?")).toBeNull();
    const field = await screen.findByLabelText<HTMLInputElement>(
      /Leltározott mennyiség.*SKU-0001/,
    );
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(field.value).toBe("8");
    fireEvent.change(field, { target: { value: "7" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.blur(field);
    await waitFor(() =>
      expect(api.updateLineCount).toHaveBeenCalledWith(
        "token-1",
        "count-1",
        "line-1",
        expect.objectContaining({ countedQty: 7, seenCountedQty: 8 }),
      ),
    );
    expect(screen.queryByText(/már meg van számolva/)).toBeNull();
  });

  it("goes to a line of another page, past a search and a filter", async () => {
    const many = Array.from({ length: 120 }, (_, n) => line(n + 1, "4", "4"));
    api.detail.mockResolvedValue({ ...detail, lines: many });
    const far = { ...sold, lineId: "line-90", productName: "Termék 90" };
    api.closePreview.mockResolvedValue(preview(0, [], [far]));
    await openCloseWindow();
    await screen.findByTestId("close-moved");
    fireEvent.change(screen.getByPlaceholderText(/^Cikkszám, vonalkód/), {
      target: { value: "SKU-0001" },
    });
    fireEvent.click(screen.getByLabelText("Csak a meg nem számoltak"));
    expect(screen.queryByLabelText(/Leltározott.*SKU-0090/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Újraszámolom: Termék 90" }),
    );
    const field = await screen.findByLabelText(/Leltározott.*SKU-0090/);
    await waitFor(() => expect(document.activeElement).toBe(field));
    expect((field as HTMLInputElement).value).toBe("4");
  });

  it("asks again when something moved after the window was opened", async () => {
    api.closePreview
      .mockResolvedValueOnce(preview(0, [], [sold]))
      .mockResolvedValueOnce(
        preview(
          0,
          [],
          [
            {
              ...sold,
              moves: [
                ...sold.moves,
                {
                  at: "2027-01-04T10:30:00.000Z",
                  quantity: "-2",
                  kind: "POS_SALE",
                  reference: "POS-7",
                },
              ],
            },
          ],
        ),
      );
    api.apply.mockRejectedValueOnce(
      new ApiError(
        "A leltár nem zárult le: 1 termék készlete mozgott.",
        409,
        "INVENTORY_COUNT_MOVED_NOT_CONFIRMED",
      ),
    );
    await openCloseWindow();
    fireEvent.click(await screen.findByLabelText(/a mostani polcot mutatja/));
    fireEvent.click(closeButton());
    await waitFor(() =>
      expect(screen.getByTestId("close-moved").textContent).toContain(
        "-2, pénztári eladás (POS-7)",
      ),
    );
    expect(closeButton().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/a mostani polcot mutatja/));
    fireEvent.click(closeButton());
    expect(api.apply).toHaveBeenLastCalledWith("token-1", "count-1", {
      confirmedMoved: ["line-1:8:2"],
    });
  });

  it("does not close on cancel", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Korrekció indítása" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByText("Lezárod a leltárt?")).toBeNull();
    expect(api.apply).not.toHaveBeenCalled();
  });

  it("sums the plus and the minus apart, and leaves out the unchanged lines", () => {
    expect(closeSummary(lines)).toMatchObject({
      changed: 2,
      plus: 4950,
      minus: -2,
    });
    expect(closeSummary(lines).largest.map((row) => row.id)).toEqual([
      "line-2",
      "line-1",
    ]);
  });
});

/*
  HÁNY TÉTEL LESZ NULLA (ffe35453). MI PIROSÍT: az ablak nem mondja meg a szerver számát; tíz fölött pipa nélkül is zár; a pipa nem
  viszi el a számot, amire szólt; a szerver elutasítása után a régi szám és a régi pipa marad; szám nélkül is le lehet zárni.
*/
describe("the close window says how many stocked lines become zero (ffe35453)", () => {
  // no typo here: only the zeroed lines hold the window back
  beforeEach(() => {
    api.detail.mockResolvedValue({
      ...detail,
      lines: [line(1, "10", "8"), line(2, "50", "52")],
    });
  });

  it("shows the server's number from the first one, and asks for no tick up to ten", async () => {
    api.closePreview.mockResolvedValue(preview(10));
    await openCloseWindow();
    expect(
      await screen.findByText(
        "10 tételnek most van készlete, és a lezárás után 0 lesz.",
      ),
    ).toBeTruthy();
    expect(api.closePreview).toHaveBeenCalledWith("token-1", "count-1");
    expect(
      within(screen.getByRole("dialog")).queryByRole("checkbox"),
    ).toBeNull();
    fireEvent.click(closeButton());
    expect(api.apply).toHaveBeenCalledWith("token-1", "count-1", {});
  });

  it("above ten closes only with the tick, and sends the number the tick was about", async () => {
    api.closePreview.mockResolvedValue(preview(11));
    await openCloseWindow();
    const tick = await screen.findByRole("checkbox", {
      name: "Megnéztem, ez a 11 tétel tényleg 0.",
    });
    expect(closeButton().disabled).toBe(true);
    fireEvent.click(closeButton());
    expect(api.apply).not.toHaveBeenCalled();

    fireEvent.click(tick);
    fireEvent.click(closeButton());
    expect(api.apply).toHaveBeenCalledWith("token-1", "count-1", {
      confirmedZeroedLines: 11,
    });
  });

  it("when the server refuses, the window stays with the new number and an empty tick", async () => {
    api.closePreview
      .mockResolvedValueOnce(preview(11))
      .mockResolvedValueOnce(preview(14));
    api.apply.mockRejectedValueOnce(
      new ApiError(
        "A leltár nem zárult le: 14 tétel készlete lenne 0.",
        409,
        "INVENTORY_COUNT_ZEROED_NOT_CONFIRMED",
      ),
    );
    await openCloseWindow();
    fireEvent.click(
      await screen.findByRole("checkbox", {
        name: "Megnéztem, ez a 11 tétel tényleg 0.",
      }),
    );
    fireEvent.click(closeButton());

    const tick = await screen.findByRole<HTMLInputElement>("checkbox", {
      name: "Megnéztem, ez a 14 tétel tényleg 0.",
    });
    expect(tick.checked).toBe(false);
    expect(closeButton().disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toBe(
      "A leltár nem zárult le: 14 tétel készlete lenne 0.",
    );

    fireEvent.click(tick);
    fireEvent.click(closeButton());
    expect(api.apply).toHaveBeenLastCalledWith("token-1", "count-1", {
      confirmedZeroedLines: 14,
    });
  });

  it("does not close without the number", async () => {
    api.closePreview.mockRejectedValue(new Error("network"));
    await openCloseWindow();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Nem sikerült megnézni",
    );
    expect(closeButton().disabled).toBe(true);
  });
});

// one mistaken number does not need another whole count: for a count only the new shop gets, the product's page puts it right
describe("the close says how a mistaken number is put right afterwards", () => {
  it.each([
    [true, /a termék lapján, a készlet javításánál írható át/],
    [false, /Egy hibás számot egy új leltár javít/],
  ])("newShopOnly %s", async (newShopOnly, sentence) => {
    api.detail.mockResolvedValue({ ...detail, newShopOnly });
    await openCloseWindow();
    expect(await screen.findByText(sentence)).toBeTruthy();
  });
});

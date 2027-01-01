import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";
import { parseCount, readCountEntry } from "./inventory-count-scan";

/*
  COUNTING WITH A HAND SCANNER (the dress rehearsal on the test OS, 2027-01-01). The reader types where the focus is. WHAT TURNS IT RED:
  the focus stays in the count field after Enter; the next barcode is saved as the previous product's count; a number the server did
  not take disappears without a word.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({ detail: vi.fn(), updateLineCount: vi.fn() }));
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

const SALT = "4260119450486";
const PUMP = "036000291452";
const line = (
  n: number,
  sku: string,
  barcodes: string[],
): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku,
  productName: `Termék ${n}`,
  expectedQty: "5",
  countedQty: null,
  differenceQty: null,
  syncStatus: "PENDING",
  syncError: null,
  barcodes,
});
const lines = [
  line(1, "SALT", [SALT]),
  line(2, "PUMP", [PUMP]),
  // a short all-number SKU, as the shop has them: a count of 12 must stay a count
  line(3, "12", []),
];
const detailWith = (counted: Record<string, string>): InventoryCountDetail => ({
  id: "count-1",
  countNumber: "LELT-2027-001",
  status: "DRAFT",
  warehouseId: "wh-1",
  warehouseName: "Bolt",
  startedByName: "Raktáros",
  createdAt: "2027-01-04T10:00:00.000Z",
  uploadedAt: null,
  correctedAt: null,
  lines: lines.map((row) => ({
    ...row,
    countedQty: counted[row.id] ?? null,
    differenceQty:
      counted[row.id] === undefined
        ? null
        : String(Number(counted[row.id]) - 5),
  })),
});

let stored: Record<string, string>;
beforeEach(() => {
  localStorage.clear();
  stored = {};
  api.detail.mockReset().mockImplementation(async () => detailWith(stored));
  api.updateLineCount
    .mockReset()
    .mockImplementation(
      async (_t: string, _c: string, lineId: string, value: number) => {
        stored = { ...stored, [lineId]: String(value) };
        return detailWith(stored);
      },
    );
});
afterEach(() => vi.unstubAllGlobals());

const scannerField = () =>
  screen.getByLabelText<HTMLInputElement>("Vonalkód vagy cikkszám beolvasása");
const countField = (sku: string) =>
  screen.getByLabelText<HTMLInputElement>(`Leltározott mennyiség – ${sku}`);

/** Keys go to whatever has the focus, as with a reader: nothing here picks a field. */
function keys(text: string) {
  const field = document.activeElement as HTMLInputElement;
  expect(field.tagName).toBe("INPUT");
  fireEvent.change(field, { target: { value: text } });
}
function enter() {
  const field = document.activeElement as HTMLInputElement;
  const goesOn = fireEvent.keyDown(field, { key: "Enter" });
  if (goesOn && field.form) fireEvent.submit(field.form);
}

async function open() {
  render(<InventoryCountDetailPage countId="count-1" />);
  await screen.findByLabelText("Leltározott mennyiség – SALT");
  act(() => scannerField().focus());
}

describe("scan, number, Enter, and the next scan, without touching the mouse", () => {
  it("gives the focus back to the scanner, so each number lands on its own product", async () => {
    await open();
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    keys("5");
    enter();
    expect(document.activeElement).toBe(scannerField());
    keys(PUMP);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    keys("2");
    enter();
    await waitFor(() =>
      expect(stored).toEqual({ "line-1": "5", "line-2": "2" }),
    );
    expect(
      await screen.findByText("Megszámolva: Termék 2 – 2"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Megszámolva 2 tétel, még 1 hiányzik."),
    ).toBeInTheDocument();
  });

  it("takes the next barcode scanned into the count field as a scan, and keeps the number before it", async () => {
    await open();
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    // 7, no Enter, and the next product is scanned
    keys(`7${PUMP}`);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    await waitFor(() => expect(stored).toEqual({ "line-1": "7" }));
    // and alone, over the empty field
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    expect(stored).toEqual({ "line-1": "7" });
    await waitFor(() => expect(countField("PUMP").value).toBe(""));
  });

  it("does not save an unknown code as a count, and says so on the line", async () => {
    await open();
    act(() => countField("SALT").focus());
    keys("5998200310010");
    enter();
    expect(
      await screen.findByText(/„5998200310010” nem darabszám, nem mentettük/),
    ).toBeInTheDocument();
    expect(api.updateLineCount).not.toHaveBeenCalled();
    expect(countField("SALT").value).toBe("");
  });

  it("finds the product when the reader types ö for 0", async () => {
    await open();
    keys("426ö11945ö486");
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
  });

  it("starts in the scanner field on a computer, and leaves the phone keyboard closed", async () => {
    const pointer = (kind: string) =>
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query === `(pointer: ${kind})`,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));
    pointer("fine");
    const computer = render(<InventoryCountDetailPage countId="count-1" />);
    await waitFor(() => expect(document.activeElement).toBe(scannerField()));
    computer.unmount();
    pointer("coarse");
    render(<InventoryCountDetailPage countId="count-1" />);
    await screen.findByLabelText("Leltározott mennyiség – SALT");
    expect(document.activeElement).not.toBe(scannerField());
  });
});

describe("a number the server did not take", () => {
  it("is named by the scanner until it is saved, and the scanner keeps the focus", async () => {
    await open();
    api.updateLineCount.mockRejectedValueOnce(new Error("Nincs hálózat."));
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    keys("9");
    enter();
    expect(
      await screen.findByText("1 tétel száma nincs elmentve"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Termék 1 \(SALT\): 9\. Nincs hálózat/),
    ).toBeTruthy();
    expect(document.activeElement).toBe(scannerField());
    expect(countField("SALT").value).toBe("9");
    fireEvent.click(screen.getByRole("button", { name: "Mentés újra" }));
    await waitFor(() => expect(stored).toEqual({ "line-1": "9" }));
    await waitFor(() =>
      expect(screen.queryByText("1 tétel száma nincs elmentve")).toBeNull(),
    );
  });

  it("keeps the later line when an overtaken answer arrives after it", async () => {
    await open();
    let answerFirst: (detail: InventoryCountDetail) => void = () => undefined;
    api.updateLineCount.mockImplementationOnce(
      () =>
        new Promise<InventoryCountDetail>((resolve) => {
          answerFirst = resolve;
        }),
    );
    keys(SALT);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("SALT")),
    );
    keys("5");
    enter();
    keys(PUMP);
    enter();
    await waitFor(() =>
      expect(document.activeElement).toBe(countField("PUMP")),
    );
    keys("2");
    enter();
    await screen.findByText("Megszámolva: Termék 2 – 2");
    // the first save's answer was made before the second line was counted
    await act(async () => answerFirst(detailWith({ "line-1": "5" })));
    await screen.findByText("Megszámolva: Termék 1 – 5");
    expect(countField("SALT").value).toBe("5");
    expect(countField("PUMP").value).toBe("2");
  });
});

describe("what was written into a count field", () => {
  it("reads a count with a comma or a point, and nothing that is not one", () => {
    expect(parseCount(" 2,5 ")).toBe(2.5);
    expect(parseCount("0")).toBe(0);
    expect(parseCount("99999")).toBe(99_999);
    for (const text of ["", "-1", "1e3", "100000", "96385074", "3 db"])
      expect(parseCount(text)).toBeNull();
  });

  it("tells a count, a scan and a scan after a count apart", () => {
    expect(readCountEntry("12", lines)).toEqual({ kind: "count", value: 12 });
    expect(readCountEntry(SALT, lines)).toMatchObject({
      kind: "scan",
      count: null,
      line: { sku: "SALT" },
    });
    expect(readCountEntry(`2,5${PUMP}`, lines)).toMatchObject({
      kind: "scan",
      count: 2.5,
      line: { sku: "PUMP" },
    });
    expect(readCountEntry("99999999999", lines)).toEqual({ kind: "refused" });
  });
});

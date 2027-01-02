import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";
import { barcodeKey, findScannedLine } from "./inventory-count-scan";

/*
  VONALKÓD A LELTÁR LAPJÁN (os-leltar-s4, acrobot 75490). MI PIROSÍT: a beolvasott kód nem a tételre ugrik, vagy nem a számolás
  mezőjére fókuszál; a vezető nulla nélküli írásmód (UPC-A) nem találja meg a 13 jegyű EAN-t; a vonalkód nélküli sor nem kapja meg
  a jelet vagy a beolvasó mezőt; a sorban beírt kód nem megy el; az ismeretlen kód nem kínálja a hozzárendelést.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({
  detail: vi.fn(),
  addLineBarcode: vi.fn(),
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

const line = (n: number, barcodes: string[]): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku: `SKU-${String(n).padStart(4, "0")}`,
  productName: `Termék ${n}`,
  expectedQty: "5",
  countedQty: "5",
  differenceQty: "0",
  syncStatus: "PENDING",
  syncError: null,
  barcodes,
});

// 120 lines over three pages; line 77 (page 2) carries its EAN with the padding zero, line 2 has none
const lines = Array.from({ length: 120 }, (_, i) =>
  i + 1 === 77
    ? line(77, ["0012345678905"])
    : line(i + 1, i + 1 === 2 ? [] : [`BELSO${i + 1}`]),
);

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

beforeEach(() => {
  api.detail.mockReset().mockResolvedValue(detail);
  api.addLineBarcode.mockReset().mockResolvedValue(detail);
});

async function scan(code: string) {
  const input = await screen.findByLabelText(
    "Vonalkód vagy cikkszám beolvasása",
  );
  // the reader types into the focused scanner field: the focus is there, as on the till
  (input as HTMLInputElement).focus();
  fireEvent.change(input, { target: { value: code } });
  fireEvent.submit(input.closest("form")!);
}

describe("barcodeKey and findScannedLine", () => {
  it("matches an EAN with and without its padding zero, and falls back to the SKU", () => {
    expect(barcodeKey("012345678905")).toBe(barcodeKey("0012345678905"));
    expect(barcodeKey(" belso42 ")).toBe("BELSO42");
    expect(findScannedLine(lines, "012345678905")?.id).toBe("line-77");
    expect(findScannedLine(lines, "sku-0003")?.id).toBe("line-3");
    expect(findScannedLine(lines, "9999999999994")).toBeNull();
    // an older API's line without the list
    expect(
      findScannedLine([{ ...line(5, []), barcodes: undefined }], "SKU-0005")
        ?.id,
    ).toBe("line-5");
  });
});

describe("the scanner on the count page", () => {
  it("jumps to the scanned line on its page and focuses its count", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    await scan("012345678905\n");
    const count = await screen.findByLabelText(
      "Leltározott mennyiség – SKU-0077",
    );
    await waitFor(() => expect(document.activeElement).toBe(count));
    expect(
      screen.queryByLabelText("Leltározott mennyiség – SKU-0001"),
    ).toBeNull();
  });

  it("focuses the count again when the same line is scanned twice in a row (measured on the test, 2026-12-17)", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    await scan("sku-0003");
    const count = await screen.findByLabelText(
      "Leltározott mennyiség – SKU-0003",
    );
    await waitFor(() => expect(document.activeElement).toBe(count));
    // the counter is back on the scanner field, and scans the same product again
    await scan("SKU-0003");
    await waitFor(() => expect(document.activeElement).toBe(count));
  });

  it("marks a line without a barcode and adds the code typed on it", async () => {
    const added = {
      ...detail,
      lines: lines.map((row) =>
        row.id === "line-2" ? { ...row, barcodes: ["5998200310010"] } : row,
      ),
    };
    api.addLineBarcode.mockResolvedValue(added);
    render(<InventoryCountDetailPage countId="count-1" />);
    expect(await screen.findByText("Vonalkód hiányzik")).toBeInTheDocument();
    // only the line without one has the field
    expect(screen.queryByLabelText("Vonalkód – SKU-0001")).toBeNull();
    const field = screen.getByLabelText("Vonalkód – SKU-0002");
    fireEvent.change(field, { target: { value: "5998200310010" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(api.addLineBarcode).toHaveBeenCalledWith(
      "token-1",
      "count-1",
      "line-2",
      "5998200310010",
    );
    expect(await screen.findByText("5998200310010")).toBeInTheDocument();
    expect(screen.queryByText("Vonalkód hiányzik")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText("Leltározott mennyiség – SKU-0002"),
      ),
    );
  });

  it("asks which line an unknown code belongs to, and adds it to the one chosen", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    await scan("4006381333931");
    expect(
      await screen.findByText("A(z) 4006381333931 kód egyik tételnél sincs"),
    ).toBeInTheDocument();
    const [first] = screen.getAllByRole("button", { name: "Hozzárendelés" });
    fireEvent.click(first!);
    expect(api.addLineBarcode).toHaveBeenCalledWith(
      "token-1",
      "count-1",
      "line-1",
      "4006381333931",
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Hozzárendelés" }),
      ).toBeNull(),
    );
  });

  it("shows the server's refusal and keeps the line as it was", async () => {
    api.addLineBarcode.mockRejectedValue(
      new Error(
        "Ez a vonalkód már a(z) SKU-0077 cikkszámú változathoz tartozik.",
      ),
    );
    render(<InventoryCountDetailPage countId="count-1" />);
    const field = await screen.findByLabelText("Vonalkód – SKU-0002");
    fireEvent.change(field, { target: { value: "0012345678905" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(
      await screen.findByText(/SKU-0077 cikkszámú változathoz tartozik/),
    ).toBeInTheDocument();
    expect(screen.getByText("Vonalkód hiányzik")).toBeInTheDocument();
  });
});

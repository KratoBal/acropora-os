import { fireEvent, render, screen } from "@testing-library/react";
import type {
  InventoryCountDetail,
  InventoryCountLineDetail,
  Session,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InventoryCountDetailPage } from "./inventory-count-detail-page";

/*
  A LAP NEM ÍRTA FELÜL, AMIT KÖZBEN MÁS BEÍRT (os-leltar-s1, acrobot 75427): a visszatöltés megnevezi a sorokat, amelyekhez a lapon nem
  nyúltak, de a letöltés óta valaki beírta a számukat. MI PIROSÍT: a felület ezt nem mondja ki, vagy a sor nevét és helyét nem adja.
*/
vi.mock(
  "next/navigation",
  async () => (await import("@/test/url-navigation")).nextNavigationModule,
);

const api = vi.hoisted(() => ({ detail: vi.fn(), uploadCounts: vi.fn() }));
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

const line = (n: number, counted: boolean): InventoryCountLineDetail => ({
  id: `line-${n}`,
  variantId: `variant-${n}`,
  sku: `SKU-${String(n).padStart(4, "0")}`,
  productName: n === 77 ? "Korallsó 20 kg" : `Termék ${n}`,
  expectedQty: "5",
  countedQty: counted ? "5" : null,
  differenceQty: counted ? "0" : null,
  syncStatus: "PENDING",
  syncError: null,
});

// 120 lines, every third one not counted yet
const lines = Array.from({ length: 120 }, (_, i) => line(i + 1, i % 3 !== 0));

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
  api.uploadCounts.mockReset().mockResolvedValue({
    detail,
    unmatchedRows: [],
    keptRows: [{ sku: "SKU-0007", row: 8 }],
  });
});

describe("the upload of a filled sheet", () => {
  it("names the rows the sheet left untouched while someone else counted them since", async () => {
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = (await screen.findByLabelText(
      "Kitöltött leltár feltöltése",
    )) as HTMLInputElement;
    const file = new File(["x"], "leltar.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Feltöltés" }));
    expect(
      await screen.findByText("Néhány sort a lap nem írt felül"),
    ).toBeInTheDocument();
    expect(screen.getByText(/SKU-0007 \(8\. sor\)/)).toBeInTheDocument();
  });

  it("says how many barcodes the sheet added and names the ones it refused, with the reason", async () => {
    api.uploadCounts.mockResolvedValue({
      detail,
      unmatchedRows: [],
      keptRows: [],
      addedBarcodes: [
        { sku: "SKU-0003", row: 4, code: "5998200310010" },
        { sku: "SKU-0004", row: 5, code: "BELSO4" },
      ],
      rejectedBarcodes: [
        {
          sku: "SKU-0009",
          row: 10,
          code: "0012345678905",
          reason:
            "Ez a vonalkód már a(z) SKU-0077 cikkszámú változathoz tartozik.",
        },
      ],
    });
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = (await screen.findByLabelText(
      "Kitöltött leltár feltöltése",
    )) as HTMLInputElement;
    const file = new File(["x"], "leltar.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Feltöltés" }));
    expect(
      await screen.findByText("2 vonalkód felvéve a lapról"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /SKU-0009 \(10\. sor\), 0012345678905: Ez a vonalkód már a\(z\) SKU-0077/,
      ),
    ).toBeInTheDocument();
  });

  it("names a SKU the sheet had on two rows, with the rows and the sum (review point 8)", async () => {
    api.uploadCounts.mockResolvedValue({
      detail,
      unmatchedRows: [],
      keptRows: [],
      summedRows: [{ sku: "SKU-0003", rows: [4, 130], countedQty: "7" }],
    });
    render(<InventoryCountDetailPage countId="count-1" />);
    const input = (await screen.findByLabelText(
      "Kitöltött leltár feltöltése",
    )) as HTMLInputElement;
    const file = new File(["x"], "leltar.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Feltöltés" }));
    expect(
      await screen.findByText("Több sorban álló cikkszámok összeadva"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/SKU-0003 \(4, 130\. sor\): 7/),
    ).toBeInTheDocument();
  });
});

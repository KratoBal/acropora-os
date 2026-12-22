import { fireEvent, render, screen } from "@testing-library/react";
import type {
  InventoryCountLineDetail,
  InventoryCountStatus,
} from "@acropora/types";
import { PilotDataTable } from "@acropora/ui";
import { describe, expect, it, vi } from "vitest";

import {
  COUNT_LINE_TABLE_MIN_WIDTH,
  countLineColumns,
  countedByLabel,
  isPendingLine,
  lineDifference,
} from "./inventory-count-detail-page";

/*
  A LELTÁR TÉTELTÁBLÁJA A KÖZÖS TÁBLÁN (UI-áttekintés, 3. csomag, 2026-11-03). MI PIROSÍT: ha egy
  oszlop elveszti a feliratát (telefonon a cella felirat nélkül maradna), ha a "UNAS szinkron" oszlop
  a nem korrigált leltárra is kikerül, ha a számláló mező a nem kezelőnek is megjelenik, vagy ha az
  eltérés a begépelt értéktől függetlenül marad, és ha a fix szélességek összege nem fér a tábla
  minimális szélességébe.
*/
function line(
  overrides: Partial<InventoryCountLineDetail> = {},
): InventoryCountLineDetail {
  return {
    id: "line-1",
    variantId: "variant-1",
    sku: "SKU-1",
    productName: "Teszt termék",
    expectedQty: "10",
    countedQty: null,
    differenceQty: null,
    syncStatus: "PENDING",
    syncError: null,
    ...overrides,
  };
}

function renderTable({
  status = "UPLOADED",
  newShopOnly,
  canManage = true,
  lines = [line()],
  lineDrafts = {},
  saveLineCount = vi.fn(),
  setDraft = vi.fn(),
}: {
  status?: InventoryCountStatus;
  newShopOnly?: boolean;
  canManage?: boolean;
  lines?: InventoryCountLineDetail[];
  lineDrafts?: Record<string, string>;
  saveLineCount?: (lineId: string, raw: string) => void;
  setDraft?: (lineId: string, value: string) => void;
} = {}) {
  return render(
    <PilotDataTable
      columns={countLineColumns({
        status,
        newShopOnly,
        canManage,
        lineDrafts,
        savingLineId: null,
        setDraft,
        saveLineCount,
      })}
      rows={lines}
      rowKey={(row) => row.id}
      rowTestId="count-line-row"
      minWidth={COUNT_LINE_TABLE_MIN_WIDTH}
    />,
  );
}

describe("countLineColumns", () => {
  it("names who counted the line and when, editable or not (review point 7)", () => {
    const counted = line({
      countedQty: "9",
      differenceQty: "-1",
      countedByName: "Kiss Anna",
      countedAt: "2026-12-16T19:05:00.000Z",
    });
    expect(countedByLabel(counted)).toBe("12. 16. 20:05 · Kiss Anna");
    const view = renderTable({ status: "UPLOADED", lines: [counted] });
    const label = screen.getByText("12. 16. 20:05 · Kiss Anna");
    // one line, cut with the full text in its title (seen wrapping to three lines on the test, 2026-12-17)
    expect(label.className).toContain("whitespace-nowrap");
    expect(label.className).toContain("truncate");
    expect(label.getAttribute("title")).toBe("12. 16. 20:05 · Kiss Anna");
    view.unmount();
    renderTable({ status: "CORRECTED", lines: [counted] });
    expect(screen.getByText("12. 16. 20:05 · Kiss Anna")).toBeTruthy();
    // no name, no label (not counted yet, or an older API)
    expect(countedByLabel(line({ countedQty: "9" }))).toBeNull();
  });

  it("shows the primary barcode, marks a missing one, and offers no field to a viewer or a closed count", () => {
    renderTable({
      lines: [
        line({ id: "line-1", sku: "SKU-1", barcodes: ["5998200310010", "B2"] }),
        line({ id: "line-2", sku: "SKU-2", barcodes: [] }),
        // an older API's line: no list, so no claim that it is missing
        line({ id: "line-3", sku: "SKU-3" }),
      ],
    });
    expect(screen.getByText("5998200310010 +1")).toBeInTheDocument();
    expect(screen.getAllByText("Vonalkód hiányzik")).toHaveLength(1);
    // no actions handed in: no field
    expect(screen.queryByLabelText("Vonalkód – SKU-2")).toBeNull();
  });

  it("labels every cell with its column for the phone card view", () => {
    renderTable();
    const row = screen.getAllByTestId("count-line-row")[0]!;
    const labels = [...row.querySelectorAll("td")].map((td) =>
      td.getAttribute("data-label"),
    );
    expect(labels).toEqual([
      "Cikkszám",
      "Termék",
      "Vonalkód",
      "Jelenlegi",
      "Leltározott",
      "Eltérés",
    ]);
  });

  it("adds the UNAS sync column only for a corrected count", () => {
    const corrected = renderTable({
      status: "CORRECTED",
      lines: [
        line({ countedQty: "9", syncStatus: "FAILED", syncError: "hiba" }),
      ],
    });
    expect(screen.getByText("UNAS szinkron")).toBeTruthy();
    expect(screen.getByText("Hiba")).toBeTruthy();
    expect(screen.getByText("hiba")).toBeTruthy();
    corrected.unmount();
    const open = renderTable({ status: "UPLOADED" });
    expect(screen.queryByText("UNAS szinkron")).toBeNull();
    open.unmount();
    // a count kept out of the old shop has no sync to show
    renderTable({ status: "CORRECTED", newShopOnly: true });
    expect(screen.queryByText("UNAS szinkron")).toBeNull();
  });

  it("marks an uncounted line next to its SKU, only after the upload", () => {
    const uploaded = renderTable({ status: "UPLOADED" });
    expect(screen.getByText("Nincs megszámolva")).toBeTruthy();
    uploaded.unmount();
    renderTable({ status: "DRAFT" });
    expect(screen.queryByText("Nincs megszámolva")).toBeNull();
  });

  it("offers the count input to a manager only", () => {
    const manager = renderTable({ canManage: true });
    expect(screen.getByLabelText("Leltározott mennyiség – SKU-1")).toBeTruthy();
    manager.unmount();
    renderTable({ canManage: false });
    expect(screen.queryByLabelText("Leltározott mennyiség – SKU-1")).toBeNull();
  });

  it("types into the draft and saves on blur", () => {
    const setDraft = vi.fn();
    const saveLineCount = vi.fn();
    renderTable({ setDraft, saveLineCount });
    const input = screen.getByLabelText("Leltározott mennyiség – SKU-1");
    fireEvent.change(input, { target: { value: "7" } });
    expect(setDraft).toHaveBeenCalledWith("line-1", "7");
    fireEvent.blur(input, { target: { value: "7" } });
    expect(saveLineCount).toHaveBeenCalledWith("line-1", "7");
  });

  it("shows the live difference of a typed draft", () => {
    renderTable({ lineDrafts: { "line-1": "7" } });
    expect(screen.getByText("-3")).toBeTruthy();
  });

  it("leaves the flexible product column at least 200 px at the table minimum", () => {
    for (const status of ["UPLOADED", "CORRECTED"] as const) {
      const sum = countLineColumns({
        status,
        canManage: true,
        lineDrafts: {},
        savingLineId: null,
        setDraft: vi.fn(),
        saveLineCount: vi.fn(),
      })
        .map((column) => Number.parseInt(column.width ?? "0", 10))
        .reduce((a, b) => a + b, 0);
      // The product name is the one flexible column: at the minimum it still needs room.
      expect(sum + 200).toBeLessThanOrEqual(COUNT_LINE_TABLE_MIN_WIDTH);
    }
  });

  /*
    A SZÁMOLT TÉTEL IS JAVÍTHATÓ, FELTÖLTÉS NÉLKÜL IS (os-leltar-s1). MI PIROSÍT: a már számolt sor nem szerkeszthető; a piszkozatban
    nem lehet beírni; a mező nem a tárolt számot mutatja; a lezárt leltárban szerkeszthető marad.
  */
  it("lets a manager correct a counted line and count in a draft, until the count is closed", () => {
    const counted = renderTable({
      status: "UPLOADED",
      lines: [line({ countedQty: "9", differenceQty: "-1" })],
    });
    expect(
      (
        screen.getByLabelText(
          "Leltározott mennyiség – SKU-1",
        ) as HTMLInputElement
      ).value,
    ).toBe("9");
    counted.unmount();
    const draft = renderTable({ status: "DRAFT" });
    expect(screen.getByLabelText("Leltározott mennyiség – SKU-1")).toBeTruthy();
    draft.unmount();
    renderTable({
      status: "CORRECTED",
      lines: [line({ countedQty: "9", differenceQty: "-1" })],
    });
    expect(screen.queryByLabelText("Leltározott mennyiség – SKU-1")).toBeNull();
    expect(screen.getByText("9")).toBeTruthy();
  });
});

describe("lineDifference and isPendingLine", () => {
  it("follows a valid draft only for a pending line", () => {
    expect(lineDifference(line(), "12", true)).toEqual({
      label: "2",
      value: 2,
    });
    expect(lineDifference(line(), "abc", true).label).toBe("—");
    expect(
      lineDifference(
        line({ countedQty: "9", differenceQty: "-1" }),
        "12",
        false,
      ),
    ).toEqual({ label: "-1", value: -1 });
  });

  it("calls a line pending only after the upload and without a count", () => {
    expect(isPendingLine("DRAFT", line())).toBe(false);
    expect(isPendingLine("UPLOADED", line())).toBe(true);
    expect(isPendingLine("UPLOADED", line({ countedQty: "1" }))).toBe(false);
  });
});

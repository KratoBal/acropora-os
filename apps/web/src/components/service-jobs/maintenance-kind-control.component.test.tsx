import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MaintenanceKindControl } from "./maintenance-kind-control";

const api = vi.hoisted(() => ({ setMaintenanceKind: vi.fn() }));
vi.mock("@/lib/api/service-jobs", () => ({ serviceJobsApi: api }));

// kapcsos törzs: a visszaadott mock Vitest 4-ben takarító hookként a teszt UTÁN meghívódna
beforeEach(() => {
  api.setMaintenanceKind.mockReset();
});
afterEach(cleanup);

/*
  A KARBANTARTÁSI LAP FAJTÁJA AZ ADATLAPON (kártya c8f4ec0c). MI PIROSÍT: ha a választás nem ment; ha az aláírás utáni elutasítás okát nem mutatja (a szerver mondata, nem egy saját);
  ha a szerkeszthetetlen lapon is választó áll; ha a fajta nélküli lap hamis fajtát mutat.
*/
describe("MaintenanceKindControl", () => {
  it("a választás azonnal ment, és az átadott lapot visszaadja", async () => {
    const updated = { id: "job-1", maintenanceKind: "GENERAL" };
    api.setMaintenanceKind.mockResolvedValue(updated);
    const onSaved = vi.fn();
    render(
      <MaintenanceKindControl
        jobId="job-1"
        token="token-1"
        value="PREVENTIVE"
        editable
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByLabelText("Karbantartás fajtája"), {
      target: { value: "GENERAL" },
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(updated));
    expect(api.setMaintenanceKind).toHaveBeenCalledWith(
      "token-1",
      "job-1",
      "GENERAL",
    );
  });

  it("az aláírás utáni elutasítás okát a szerver mondatával mutatja, és nem ment", async () => {
    api.setMaintenanceKind.mockRejectedValue(
      new Error(
        "A lap munkalapját már aláírták, ezért a karbantartás fajtája nem módosítható.",
      ),
    );
    const onSaved = vi.fn();
    render(
      <MaintenanceKindControl
        jobId="job-1"
        token="token-1"
        value="PREVENTIVE"
        editable
        onSaved={onSaved}
      />,
    );
    fireEvent.change(screen.getByLabelText("Karbantartás fajtája"), {
      target: { value: "GENERAL" },
    });
    expect(await screen.findByText(/már aláírták/)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("szerkeszthetetlen lapon csak szöveg, fajta nélkül kimondja, hogy nincs megadva", () => {
    const { rerender } = render(
      <MaintenanceKindControl
        jobId="job-1"
        token="token-1"
        value="GENERAL"
        editable={false}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/Általános karbantartás/)).toBeTruthy();
    rerender(
      <MaintenanceKindControl
        jobId="job-1"
        token="token-1"
        value={null}
        editable={false}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText(/nincs megadva/)).toBeTruthy();
  });

  it("a fajta nélküli, szerkeszthető lapon a választó üres opcióval indul", () => {
    render(
      <MaintenanceKindControl
        jobId="job-1"
        token="token-1"
        value={null}
        editable
        onSaved={vi.fn()}
      />,
    );
    expect(
      (screen.getByLabelText("Karbantartás fajtája") as HTMLSelectElement)
        .value,
    ).toBe("");
  });
});

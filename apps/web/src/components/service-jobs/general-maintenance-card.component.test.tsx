import type { ServiceJobDetail } from "@acropora/types";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GeneralMaintenanceCard } from "./general-maintenance-card";

const jobs = vi.hoisted(() => ({
  recordMaintenanceStep: vi.fn(),
  detail: vi.fn(),
}));
const assets = vi.hoisted(() => ({
  uploadDocument: vi.fn(),
  downloadDocument: vi.fn(),
}));
vi.mock("@/lib/api/service-jobs", () => ({ serviceJobsApi: jobs }));
vi.mock("@/lib/api/assets", () => ({ assetsApi: assets }));
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const job = (over: Partial<ServiceJobDetail> = {}): ServiceJobDetail =>
  ({
    id: "job-1",
    kind: "MAINTENANCE",
    maintenanceKind: "GENERAL",
    maintenanceSteps: {
      removedAt: "2026-11-30T09:00:00.000Z",
      atServiceAt: null,
      reinstalledAt: null,
      commissionedAt: null,
    },
    serviceWorksheets: [],
    assets: [
      {
        id: "l1",
        assetId: "asset-1",
        assetNumber: "ESZ-1",
        assetName: "Szűrő",
      },
    ],
    ...over,
  }) as unknown as ServiceJobDetail;

beforeEach(() => {
  jobs.recordMaintenanceStep.mockReset();
  jobs.detail.mockReset();
  assets.uploadDocument.mockReset();
  assets.downloadDocument.mockReset();
});
afterEach(cleanup);

/*
  AZ ÁLTALÁNOS KARBANTARTÁS KÁRTYÁJA (kártya e8d15fd8). MI PIROSÍT: ha a rögzített lépés ideje nem látszik; ha nem a következő lépés gombja áll ott; ha a gomb nem a megfelelő lépést küldi; ha a szerviz
  munkalap nem SERVICE_WORKSHEET fajtával és a lappal megy fel; ha a szerkeszthetetlen lapon gomb vagy feltöltés áll; ha a nem általános lapon is megjelenik.
*/
describe("GeneralMaintenanceCard", () => {
  it("a rögzített lépés idejét mutatja, és csak a következő lépés gombját kínálja", () => {
    render(
      <GeneralMaintenanceCard
        job={job()}
        token="t"
        editable
        onChanged={vi.fn()}
      />,
    );
    expect(screen.getByText("Kiszerelve")).toBeTruthy();
    expect(screen.getByText(/2026\./)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Rögzítem: szervizben" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /visszaszerelve/ })).toBeNull();
  });

  it("a gomb a megfelelő lépést küldi, és a visszakapott lapot átadja", async () => {
    const updated = job({
      maintenanceSteps: {
        removedAt: "2026-11-30T09:00:00.000Z",
        atServiceAt: "2026-11-30T10:00:00.000Z",
        reinstalledAt: null,
        commissionedAt: null,
      },
    });
    jobs.recordMaintenanceStep.mockResolvedValue(updated);
    const onChanged = vi.fn();
    render(
      <GeneralMaintenanceCard
        job={job()}
        token="t"
        editable
        onChanged={onChanged}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Rögzítem: szervizben" }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(updated));
    expect(jobs.recordMaintenanceStep).toHaveBeenCalledWith(
      "t",
      "job-1",
      "AT_SERVICE",
    );
  });

  it("a szerviz munkalap SERVICE_WORKSHEET fajtával és a lappal megy fel, utána a lap újratöltődik", async () => {
    assets.uploadDocument.mockResolvedValue([]);
    const reloaded = job({ serviceWorksheets: [] });
    jobs.detail.mockResolvedValue(reloaded);
    const onChanged = vi.fn();
    render(
      <GeneralMaintenanceCard
        job={job()}
        token="t"
        editable
        onChanged={onChanged}
      />,
    );
    const file = new File(["pdf"], "szerviz.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Szerviz munkalap feltöltése"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(reloaded));
    expect(assets.uploadDocument).toHaveBeenCalledWith(
      "t",
      "asset-1",
      "SERVICE_WORKSHEET",
      file,
      "job-1",
    );
  });

  it("a feltöltött munkalap listában áll, és letölthető", async () => {
    assets.downloadDocument.mockResolvedValue(new Blob(["x"]));
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    render(
      <GeneralMaintenanceCard
        job={job({
          serviceWorksheets: [
            {
              documentId: "doc-1",
              assetId: "asset-1",
              assetNumber: "ESZ-1",
              assetName: "Szűrő",
              fileName: "szerviz.pdf",
              contentType: "application/pdf",
              sizeBytes: 10,
              createdAt: "2026-11-30T10:00:00.000Z",
            },
          ],
        })}
        token="t"
        editable
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "szerviz.pdf" }));
    await waitFor(() =>
      expect(assets.downloadDocument).toHaveBeenCalledWith(
        "t",
        "asset-1",
        "doc-1",
      ),
    );
  });

  it("szerkeszthetetlen lapon nincs gomb és nincs feltöltés", () => {
    render(
      <GeneralMaintenanceCard
        job={job()}
        token="t"
        editable={false}
        onChanged={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /Rögzítem/ })).toBeNull();
    expect(screen.queryByLabelText("Szerviz munkalap feltöltése")).toBeNull();
  });

  it("a szerver elutasításának okát mutatja", async () => {
    jobs.recordMaintenanceStep.mockRejectedValue(
      new Error("A lezárt karbantartási lapon a lépések már nem rögzíthetők."),
    );
    render(
      <GeneralMaintenanceCard
        job={job()}
        token="t"
        editable
        onChanged={vi.fn()}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Rögzítem: szervizben" }),
    );
    expect(await screen.findByText(/lezárt karbantartási lapon/)).toBeTruthy();
  });

  it("a nem általános lapon (nincs lépés) semmit nem rajzol", () => {
    const { container } = render(
      <GeneralMaintenanceCard
        job={job({ maintenanceSteps: null })}
        token="t"
        editable
        onChanged={vi.fn()}
      />,
    );
    expect(container.textContent).toBe("");
  });
});

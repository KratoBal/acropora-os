import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AquariumDocumentSummary } from "@acropora/types";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  OwnedDocumentsCard,
  type OwnedDocumentsApi,
} from "./owned-documents-card";

// the card uses the pilot-ui select (Inter, `next/font/local`)
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

type Role = "ICP_RESULT" | "LOG";

// invented data
const icp: AquariumDocumentSummary = {
  id: "doc-1",
  role: "ICP_RESULT",
  fileName: "icp-2026-12.pdf",
  contentType: "application/pdf",
  sizeBytes: 1200,
  sha256: "a".repeat(64),
  caption: null,
  createdAt: "2026-12-05T08:00:00.000Z",
};

function makeApi(): Omit<OwnedDocumentsApi<Role>, "rereadIcp"> & {
  [K in Exclude<keyof OwnedDocumentsApi<Role>, "rereadIcp">]: ReturnType<
    typeof vi.fn
  >;
} & { rereadIcp?: ReturnType<typeof vi.fn> } {
  return {
    list: vi.fn().mockResolvedValue({ items: [icp] }),
    upload: vi.fn().mockResolvedValue([]),
    download: vi.fn().mockResolvedValue(new Blob()),
    thumbnail: vi.fn().mockResolvedValue(new Blob()),
    setCaption: vi.fn().mockResolvedValue({ ok: true }),
    remove: vi.fn().mockResolvedValue({ removed: true }),
  };
}

const roles = [
  { value: "ICP_RESULT", label: "ICP-eredmény" },
  { value: "LOG", label: "Akvárium-napló" },
] as const;

function renderCard(api: ReturnType<typeof makeApi>, canManage = true) {
  return render(
    createElement(OwnedDocumentsCard<Role>, {
      api: api as unknown as OwnedDocumentsApi<Role>,
      roles,
      canManage,
      ownerLabel: "az akváriumról",
      emptyText: "Nincs dokumentum.",
    }),
  );
}

describe("OwnedDocumentsCard", () => {
  let api: ReturnType<typeof makeApi>;
  beforeEach(() => {
    api = makeApi();
  });

  it("betolti es kiirja a gazda dokumentumait", async () => {
    renderCard(api);
    expect(await screen.findByText("icp-2026-12.pdf")).toBeTruthy();
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("a feltoltes a kivalasztott szereppel megy", async () => {
    renderCard(api);
    await screen.findByText("icp-2026-12.pdf");
    fireEvent.change(
      screen.getByLabelText("A feltöltendő dokumentum fajtája"),
      { target: { value: "LOG" } },
    );
    const file = new File(["%PDF-1.4"], "naplo.pdf", {
      type: "application/pdf",
    });
    const input = document.querySelector(
      'input[type="file"]',
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(api.upload).toHaveBeenCalledWith("LOG", [file]));
    // the list reloads after the upload
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  it("a torles csak a megerosites utan hivja az API-t", async () => {
    renderCard(api);
    await screen.findByText("icp-2026-12.pdf");
    fireEvent.click(screen.getByRole("button", { name: "Törlés" }));
    expect(api.remove).not.toHaveBeenCalled();
    expect(await screen.findByText("Törlöd ezt a dokumentumot?")).toBeTruthy();
    const confirm = screen.getAllByRole("button", { name: "Törlés" }).at(-1)!;
    fireEvent.click(confirm);
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith("doc-1"));
  });

  it("kezelesi jog nelkul nincs feltoltes es torles", async () => {
    renderCard(api, false);
    await screen.findByText("icp-2026-12.pdf");
    expect(
      screen.queryByLabelText("A feltöltendő dokumentum fajtája"),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Törlés" })).toBeNull();
  });

  describe("az ICP-kiolvasas allapotsora", () => {
    const unreadable = {
      ...icp,
      icpRead: {
        status: "UNREADABLE" as const,
        reasonCode: "UNKNOWN_LAB" as const,
        report: null,
      },
    };

    it("a sikertelen kiolvasas lathato az okaval, es az Ujra gomb a dokumentumra hivja a kiolvasast", async () => {
      api.list.mockResolvedValue({ items: [unreadable] });
      api.rereadIcp = vi.fn().mockResolvedValue({});
      renderCard(api);
      expect(
        await screen.findByText("Az értékek nem olvashatók ki."),
      ).toBeTruthy();
      expect(screen.getByText(/Ismeretlen labor/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Újra" }));
      await waitFor(() => expect(api.rereadIcp).toHaveBeenCalledWith("doc-1"));
      // the list reloads: the new state shows without a page reload
      await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    });

    it("ha a jelentes nem irja ki a mintavetel napjat, a kartya elkeri, es azzal olvastatja be", async () => {
      api.list.mockResolvedValue({
        items: [
          {
            ...unreadable,
            icpRead: {
              ...unreadable.icpRead,
              reasonCode: "SAMPLING_DATE_NEEDED" as const,
            },
          },
        ],
      });
      api.rereadIcp = vi.fn().mockResolvedValue({});
      renderCard(api);
      const button = await screen.findByRole("button", { name: "Beolvasás" });
      expect(button.hasAttribute("disabled")).toBe(true);
      // asked, not reported as a failure
      expect(screen.getByText("Add meg a mintavétel napját")).toBeTruthy();
      expect(screen.queryByText("Az értékek nem olvashatók ki.")).toBeNull();
      expect(
        screen.getByTestId("icp-read-status").getAttribute("role"),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Újra" })).toBeNull();
      fireEvent.change(screen.getByLabelText("Mintavétel napja"), {
        // the shared date field takes the day as typed and hands on the ISO form
        target: { value: "20261102" },
      });
      fireEvent.click(button);
      await waitFor(() =>
        expect(api.rereadIcp).toHaveBeenCalledWith("doc-1", "2026-11-02"),
      );
    });

    it("kezelesi jog nelkul az ok latszik, de nincs Ujra gomb", async () => {
      api.list.mockResolvedValue({ items: [unreadable] });
      api.rereadIcp = vi.fn();
      renderCard(api, false);
      await screen.findByText("Az értékek nem olvashatók ki.");
      expect(screen.queryByRole("button", { name: "Újra" })).toBeNull();
    });

    it("az ujraolvasas hibaja a kartyan latszik, nem nyelodik el", async () => {
      api.list.mockResolvedValue({ items: [unreadable] });
      api.rereadIcp = vi.fn().mockRejectedValue(new Error("Hálózati hiba"));
      renderCard(api);
      fireEvent.click(await screen.findByRole("button", { name: "Újra" }));
      expect(await screen.findByText("Hálózati hiba")).toBeTruthy();
    });

    it("az olvasott dokumentum mellett nincs Ujra gomb", async () => {
      api.list.mockResolvedValue({
        items: [
          {
            ...icp,
            icpRead: {
              status: "READ" as const,
              reasonCode: null,
              report: {
                laboratoryCode: "FAUNAMARIN",
                reportNumber: "341777",
                sampleNumber: null,
                sampledAt: "2026-11-02",
              },
            },
          },
        ],
      });
      api.rereadIcp = vi.fn();
      renderCard(api);
      await screen.findByText("Az értékek kiolvasva.");
      expect(screen.queryByRole("button", { name: "Újra" })).toBeNull();
    });

    it("a gazda, amelynek nincs rereadIcp hivasa, nem kap Ujra gombot", async () => {
      api.list.mockResolvedValue({ items: [unreadable] });
      renderCard(api);
      await screen.findByText("Az értékek nem olvashatók ki.");
      expect(screen.queryByRole("button", { name: "Újra" })).toBeNull();
    });
  });
});

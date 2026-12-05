import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { OwnedDocumentSummary } from "@acropora/types";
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
const icp: OwnedDocumentSummary = {
  id: "doc-1",
  role: "ICP_RESULT",
  fileName: "icp-2026-12.pdf",
  contentType: "application/pdf",
  sizeBytes: 1200,
  sha256: "a".repeat(64),
  caption: null,
  createdAt: "2026-12-05T08:00:00.000Z",
};

function makeApi(): OwnedDocumentsApi<Role> & {
  [K in keyof OwnedDocumentsApi<Role>]: ReturnType<typeof vi.fn>;
} {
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
      api,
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
});

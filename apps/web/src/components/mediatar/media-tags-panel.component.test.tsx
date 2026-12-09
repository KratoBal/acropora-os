import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaTagView, MediaTagVocabulary } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaTagsPanel } from "./media-tags-panel";

/** Egy kép címkéi (os-mediatar-menu; a szerződés: nautilus 68088 és 68107). A szerver válaszai a szerződés alakjában állnak. */
const api = vi.hoisted(() => ({
  assetTags: vi.fn(),
  addTag: vi.fn(),
  rejectTag: vi.fn(),
  restoreTag: vi.fn(),
  removeTag: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const ASSET = "00000000-0000-4000-8000-000000000001";
const vocabulary: MediaTagVocabulary = {
  version: "media-vocabulary/v1",
  taxon: {
    selection: "multi",
    entries: [
      {
        key: "ACROPORA_MILLEPORA",
        labelHu: "Acropora millepora",
        labelLatin: "Acropora millepora",
        level: "SPECIES",
      },
      { key: "ACROPORA", labelHu: "Acropora", level: "GENUS" },
    ],
  },
  equipment: {
    selection: "multi",
    entries: [{ key: "VILAGITAS", labelHu: "Világítás" }],
  },
  scene: { selection: "single", entries: [] },
  quality: { selection: "single", entries: [] },
  person: {
    selection: "single",
    entries: [{ key: "NONE", labelHu: "Nincs ember a képen" }],
  },
};
const tag = (over: Partial<MediaTagView> = {}): MediaTagView => ({
  id: "t1",
  kind: "TAXON",
  key: "ACROPORA_MILLEPORA",
  level: "SPECIES",
  confidence: "HIGH",
  source: "AI",
  rejected: false,
  ...over,
});

beforeEach(() => {
  api.assetTags.mockResolvedValue([]);
  // the real answer of POST /mediatar/assets/:id/tags (measured on the stage): the tag and whether this call made it
  api.addTag.mockResolvedValue({
    tag: tag({ id: "n1", source: "HUMAN" }),
    created: true,
  });
  api.rejectTag.mockResolvedValue(tag({ rejected: true }));
  api.restoreTag.mockResolvedValue(tag());
  api.removeTag.mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderPanel = (canTag = true) =>
  render(
    <MediaTagsPanel
      token="t"
      assetId={ASSET}
      vocabulary={vocabulary}
      canTag={canTag}
    />,
  );

describe("MediaTagsPanel: a címkék", () => {
  it("magyar névvel és forrással mutatja őket: az AI-címke a bizonyosságával, a kézi 'kézi'-ként, a latin név súgóként", async () => {
    api.assetTags.mockResolvedValue([
      tag(),
      tag({
        id: "t2",
        kind: "EQUIPMENT",
        key: "VILAGITAS",
        level: null,
        confidence: null,
        source: "HUMAN",
      }),
    ]);
    renderPanel();
    // the latin name is the hint of the chip (the same words are also an option of the add list, so look it up by the hint)
    const name = await screen.findByTitle("Acropora millepora");
    expect(name.textContent).toBe("Acropora millepora");
    expect(screen.getByText("AI, biztos")).toBeTruthy();
    expect(screen.getByText("Világítás")).toBeTruthy();
    expect(screen.getByText("kézi")).toBeTruthy();
    expect(api.assetTags).toHaveBeenCalledWith("t", ASSET, expect.anything());
  });

  it("a címke nélküli képre ezt mondja, és egy szótárban nem szereplő kulcs nem tűnik el", async () => {
    renderPanel();
    expect(
      await screen.findByText("Ennek a képnek még nincs címkéje."),
    ).toBeTruthy();
    cleanup();
    api.assetTags.mockResolvedValue([tag({ key: "UJ_FAJ_V2" })]);
    renderPanel();
    expect(await screen.findByText("UJ_FAJ_V2")).toBeTruthy();
  });

  it("az elutasított címke külön, áthúzva áll, és visszaállítható", async () => {
    api.assetTags.mockResolvedValue([tag({ rejected: true })]);
    renderPanel();
    await screen.findByText("Elutasított");
    expect(screen.getByText("Ennek a képnek még nincs címkéje.")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Visszaállítás: Acropora millepora" }),
    );
    await waitFor(() =>
      expect(api.restoreTag).toHaveBeenCalledWith("t", ASSET, "t1"),
    );
    await waitFor(() => expect(api.assetTags).toHaveBeenCalledTimes(2));
  });
});

describe("MediaTagsPanel: a javítás", () => {
  it("az AI-címke elutasítása kérdés nélkül megy (visszaállítható), és újraolvassa a listát", async () => {
    api.assetTags.mockResolvedValue([tag()]);
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Elutasítás: Acropora millepora",
      }),
    );
    await waitFor(() =>
      expect(api.rejectTag).toHaveBeenCalledWith("t", ASSET, "t1"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.removeTag).not.toHaveBeenCalled();
    await waitFor(() => expect(api.assetTags).toHaveBeenCalledTimes(2));
  });

  it("a kézi címke törlése előbb kérdez: a Mégsem semmit nem változtat, a Törlés a tag azonosítójával hív", async () => {
    api.assetTags.mockResolvedValue([
      tag({ id: "h1", source: "HUMAN", confidence: null }),
    ]);
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Törlés: Acropora millepora",
      }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Törlöd a címkét?",
    });
    expect(api.removeTag).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "Mégsem" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.removeTag).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Törlés: Acropora millepora" }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Törlés",
      }),
    );
    await waitFor(() =>
      expect(api.removeTag).toHaveBeenCalledWith("t", ASSET, "h1"),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("kézi címke hozzáadása: fajta, címke, Hozzáadás; a lista a választható kulcsokat a szótárból veszi, az üres fajta nem szerepel", async () => {
    renderPanel();
    await screen.findByText("Ennek a képnek még nincs címkéje.");
    const kind = screen.getByLabelText("Címke fajtája") as HTMLSelectElement;
    expect([...kind.options].map((o) => o.textContent)).toEqual([
      "Faj vagy csoport",
      "Eszköz",
      "Ember a képen",
    ]);
    const add = screen.getByRole("button", { name: "Hozzáadás" });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(kind, { target: { value: "equipment" } });
    fireEvent.change(screen.getByLabelText("Címke"), {
      target: { value: "VILAGITAS" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Hozzáadás" }));
    await waitFor(() =>
      expect(api.addTag).toHaveBeenCalledWith("t", ASSET, {
        kind: "EQUIPMENT",
        key: "VILAGITAS",
      }),
    );
    await waitFor(() => expect(api.assetTags).toHaveBeenCalledTimes(2));
  });

  it("jog nélkül nincs semmilyen író gomb és választó, de a címkék látszanak", async () => {
    api.assetTags.mockResolvedValue([tag(), tag({ id: "t2", rejected: true })]);
    renderPanel(false);
    await screen.findByText("Elutasított");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText("Címke fajtája")).toBeNull();
  });
});

describe("MediaTagsPanel: a hibák", () => {
  it("a hiba mondatban jelenik meg a státuszhoz, és a szerver szövege nem", async () => {
    api.assetTags.mockResolvedValue([tag()]);
    api.rejectTag.mockRejectedValue(
      new ApiError("raw english server text", 403),
    );
    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Elutasítás: Acropora millepora",
      }),
    );
    expect(
      await screen.findByText("Ehhez a művelethez nincs jogod."),
    ).toBeTruthy();
    expect(screen.queryByText(/raw english/)).toBeNull();
  });

  it("a betöltés hibája is mondat", async () => {
    api.assetTags.mockRejectedValue(new ApiError("x", 404));
    renderPanel();
    expect(
      await screen.findByText("Ez a kép vagy címke már nincs meg."),
    ).toBeTruthy();
  });
});

describe("MediaTagsPanel: egy videó címkéi (task os-mediatar-video-cimkezes)", () => {
  const NOTE = /egyetlen képkocka alapján készültek, a videó elejéről/;
  const renderFor = (assetType?: "IMAGE" | "VIDEO") =>
    render(
      <MediaTagsPanel
        token="t"
        assetId={ASSET}
        assetType={assetType}
        vocabulary={vocabulary}
        canTag
      />,
    );

  it("egy videó AI-címkéje mellett kimondja, hogy egy képkocka alapján, a videó elejéről készült", async () => {
    api.assetTags.mockResolvedValue([tag()]);
    renderFor("VIDEO");
    expect(await screen.findByText(NOTE)).toBeTruthy();
  });

  it("képnél, vagy ha a videónak csak kézi címkéje van, nem mondja", async () => {
    api.assetTags.mockResolvedValue([tag()]);
    renderFor("IMAGE");
    await screen.findByText(/AI/);
    expect(screen.queryByText(NOTE)).toBeNull();
    cleanup();
    api.assetTags.mockResolvedValue([
      tag({ source: "HUMAN", confidence: null }),
    ]);
    renderFor("VIDEO");
    await screen.findByText("kézi");
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("egy címke nélküli videóra videót mond, nem képet", async () => {
    renderFor("VIDEO");
    expect(
      await screen.findByText("Ennek a videónak még nincs címkéje."),
    ).toBeTruthy();
  });
});

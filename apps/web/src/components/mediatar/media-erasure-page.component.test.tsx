import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { UserRole } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import type { MediaErasureRecord } from "@/lib/api/mediatar-erasure";
import { MediaErasurePage } from "./media-erasure-page";

/*
  A TÖRLÉSI KÉRÉS KÉPERNYŐJE (kártya e3c2977b, barracuda P2 69298). Mitől piros: a kérés előnézet nélkül elmegy; nem az előnézet
  hash-ével, vagy nem az előnézet képeivel megy; a megerősítő kérdés nélkül megy; egy ismeretlen azonosító után a küldés engedett; a
  lista megváltoztatása után a régi előnézet megmarad; egy preview_changed után a régi előnézettel újra el lehet küldeni.
*/
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  request: vi.fn(),
  list: vi.fn(),
  immichDone: vi.fn(),
}));
vi.mock("@/lib/api/mediatar-erasure", () => ({ mediaErasureApi: api }));
// the thumbnail loads through the library: here only which picture it shows matters
vi.mock("./media-image", () => ({
  MediaImage: ({ assetId, alt }: { assetId: string; alt: string }) => (
    <img data-asset={assetId} alt={alt} />
  ),
}));

const auth = vi.hoisted(() => ({ role: "ADMIN" as UserRole }));
vi.mock("@/components/auth/auth-provider", () => ({
  useAuth: () => ({
    session: {
      id: "s",
      token: "token-1",
      expiresAt: "2099-01-01T00:00:00.000Z",
      user: {
        id: "u",
        email: "u@acropora.local",
        displayName: "U",
        role: auth.role,
        customerId: null,
        supplierId: null,
      },
    },
  }),
}));

const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const HASH = "b".repeat(64);
const PREVIEW = {
  assets: [
    {
      id: A1,
      shown: true,
      fileName: "IMG_0001.JPG",
      type: "IMAGE",
      takenAt: "2026-11-01T10:00:00.000Z",
    },
    {
      id: A2,
      shown: true,
      fileName: "IMG_0002.JPG",
      type: "IMAGE",
      takenAt: "2026-11-02T11:30:00.000Z",
    },
  ],
  confirmHash: HASH,
};
const record = (
  over: Partial<MediaErasureRecord> = {},
): MediaErasureRecord => ({
  id: "r1",
  reference: "T-17",
  assetIds: [A1],
  requestedAt: "2026-12-08T10:00:00.000Z",
  immichStepDueAt: "2026-12-11T10:00:00.000Z",
  state: "waiting_in_immich",
  overdue: false,
  immichDoneAt: null,
  linksPending: [],
  linksRevoked: [],
  linksFailed: [],
  answer: { backupNote: null, aiNote: "ai", complete: false },
  ...over,
});

const fill = (ids: string, reference = "T-17") => {
  fireEvent.change(screen.getByLabelText("Képazonosítók"), {
    target: { value: ids },
  });
  fireEvent.change(screen.getByLabelText("Hivatkozás"), {
    target: { value: reference },
  });
};
const sendButton = () =>
  screen.getByRole("button", {
    name: "Törlési kérés elküldése",
  }) as HTMLButtonElement;

beforeEach(() => {
  auth.role = "ADMIN";
  api.list.mockResolvedValue([]);
  api.preview.mockResolvedValue({ kind: "ok", preview: PREVIEW });
  api.request.mockResolvedValue({
    id: "r2",
    reference: "T-17",
    assetIds: [A1, A2],
    requestedAt: "2026-12-09T10:00:00.000Z",
    linksRevoked: ["L1"],
    linksFailed: [],
    immichStepDueAt: "2026-12-12T10:00:00.000Z",
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MediaErasurePage: nothing goes without the preview and the question", () => {
  it("the send button stays off until a preview showed the pictures; the preview shows each one with its name and date", async () => {
    render(<MediaErasurePage />);
    fill(`${A2}\n${A1.toUpperCase()}, ${A1}`);
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
    await screen.findByText("IMG_0001.JPG");
    // the ids are asked once each, lower case, in the typed order
    expect(api.preview).toHaveBeenCalledWith("token-1", [A2, A1]);
    expect(screen.getByText("IMG_0002.JPG")).toBeTruthy();
    expect(screen.getByText("2026. 11. 02. 11:30")).toBeTruthy();
    expect(
      [...document.querySelectorAll("img[data-asset]")].map((img) =>
        img.getAttribute("data-asset"),
      ),
    ).toEqual([A1, A2]);
    expect(sendButton().disabled).toBe(false);
  });

  it("sending asks first, and goes with the preview's pictures and hash, not with what is typed", async () => {
    render(<MediaErasurePage />);
    fill(`${A1}\n${A2}`);
    fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
    await screen.findByText("IMG_0001.JPG");
    fireEvent.click(sendButton());
    expect(api.request).not.toHaveBeenCalled();
    expect(screen.getByText("Törlöd ezt a 2 képet az OS-ből?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Végleges törlés" }));
    await waitFor(() => expect(api.request).toHaveBeenCalledTimes(1));
    expect(api.request).toHaveBeenCalledWith("token-1", {
      assetIds: [A1, A2],
      reference: "T-17",
      confirmHash: HASH,
    });
    expect(
      await screen.findByText(/A kérés elkészült \(T-17\): 2 kép törölve/),
    ).toBeTruthy();
  });

  it("an id neither the library nor the OS knows is named, and nothing can be sent", async () => {
    api.preview.mockResolvedValue({ kind: "unknown", unknownAssetIds: [A2] });
    render(<MediaErasurePage />);
    fill(`${A1}\n${A2}`);
    fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
    expect(
      await screen.findByText(
        new RegExp(`sem a fotótár, sem az OS nem ismeri.*${A2}`),
      ),
    ).toBeTruthy();
    expect(sendButton().disabled).toBe(true);
  });

  it("a picture the library no longer shows but the OS keeps traces of is shown as such, with its traces, and can be sent (barracuda on #3349)", async () => {
    api.preview.mockResolvedValue({
      kind: "ok",
      preview: {
        assets: [
          PREVIEW.assets[0],
          {
            id: A2,
            shown: false,
            traces: {
              fileName: "vevo-akvarium.jpg",
              facts: 1,
              tags: 2,
              runs: 0,
              links: 1,
              albumSightings: 1,
              missing: 1,
              shareLinks: 0,
            },
          },
        ],
        confirmHash: HASH,
      },
    });
    render(<MediaErasurePage />);
    fill(`${A1}\n${A2}`);
    fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
    expect(await screen.findByText("A fotótár már nem mutatja")).toBeTruthy();
    expect(screen.getByText("vevo-akvarium.jpg")).toBeTruthy();
    expect(
      screen.getByText("Az OS-ben: 2 címke, 1 kapcsolat rekordhoz, adatok"),
    ).toBeTruthy();
    // only the shown picture asks for a thumbnail
    expect(
      [...document.querySelectorAll("img[data-asset]")].map((img) =>
        img.getAttribute("data-asset"),
      ),
    ).toEqual([A1]);
    fireEvent.click(sendButton());
    fireEvent.click(screen.getByRole("button", { name: "Végleges törlés" }));
    await waitFor(() =>
      expect(api.request).toHaveBeenCalledWith("token-1", {
        assetIds: [A1, A2],
        reference: "T-17",
        confirmHash: HASH,
      }),
    );
  });

  it("changing the list after a preview drops it: the old preview cannot be sent for new ids", async () => {
    render(<MediaErasurePage />);
    fill(A1);
    fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
    await screen.findByText("IMG_0001.JPG");
    fireEvent.change(screen.getByLabelText("Képazonosítók"), {
      target: { value: `${A1}\n${A2}` },
    });
    expect(screen.queryByText("IMG_0001.JPG")).toBeNull();
    expect(sendButton().disabled).toBe(true);
  });

  it("a text that is not an id, or a reference that could be a name, keeps the buttons off", () => {
    render(<MediaErasurePage />);
    fill("nem-azonosito");
    expect(
      (screen.getByRole("button", { name: "Előnézet" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText("Nem képazonosító: nem-azonosito")).toBeTruthy();
    fill(A1, "Kovács Béla");
    expect(screen.getByText(/ügyazonosító, nem név/)).toBeTruthy();
  });

  it("a preview_changed answer drops the preview and says to ask again", async () => {
    api.request.mockRejectedValue(new ApiError("x", 409, "preview_changed"));
    render(<MediaErasurePage />);
    fill(A1);
    fireEvent.click(screen.getByRole("button", { name: "Előnézet" }));
    await screen.findByText("IMG_0001.JPG");
    fireEvent.click(sendButton());
    fireEvent.click(screen.getByRole("button", { name: "Végleges törlés" }));
    expect(
      await screen.findByText(/A képek változtak az előnézet óta/),
    ).toBeTruthy();
    expect(screen.queryByText("IMG_0001.JPG")).toBeNull();
    expect(sendButton().disabled).toBe(true);
  });
});

describe("MediaErasurePage: the earlier requests", () => {
  it("lists them with their state; the Immich step is marked from the row, and a not_done says what is left", async () => {
    api.list.mockResolvedValue([
      record(),
      record({
        id: "r0",
        reference: "T-16",
        state: "done",
        immichDoneAt: "2026-12-09T08:00:00.000Z",
      }),
    ]);
    api.immichDone.mockRejectedValue(new ApiError("x", 409, "not_done"));
    render(<MediaErasurePage />);
    expect(await screen.findByText("Az Immich-lépésre vár")).toBeTruthy();
    expect(screen.getByText("Kész")).toBeTruthy();
    const buttons = screen.getAllByRole("button", {
      name: "Immich-lépés kész",
    });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    await waitFor(() =>
      expect(api.immichDone).toHaveBeenCalledWith("token-1", "r1"),
    );
    expect(
      await screen.findByText(/Még nincs kész: a fotótár még mutat egy képet/),
    ).toBeTruthy();
  });

  it("a MANAGER, who has no share right, sees no form and asks for nothing", () => {
    auth.role = "MANAGER";
    render(<MediaErasurePage />);
    expect(screen.getByText("A törlési kérésekhez nincs jogod")).toBeTruthy();
    expect(screen.queryByLabelText("Képazonosítók")).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });
});

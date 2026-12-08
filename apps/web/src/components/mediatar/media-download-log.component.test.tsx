import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MediaDownloadLogEntry,
  MediaDownloadLogResponse,
  UserRole,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaDownloadLog } from "./media-download-log";

/** A letöltések naplója (39bb3232): a szűk jog, a sorok, a lapozás. */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({ downloadLog: vi.fn() }));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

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

const entry = (
  over: Partial<MediaDownloadLogEntry> = {},
): MediaDownloadLogEntry => ({
  id: "d1",
  assetId: "0b6f3b8e-1c2d-4e5f-8a9b-0123456789ab",
  variant: "CLEANED",
  size: "original",
  bytes: 2_621_440,
  at: "2026-12-08T10:00:00.000Z",
  actorId: "u1",
  actorName: "Teszt Admin",
  ...over,
});
const page = (
  items: MediaDownloadLogEntry[],
  over: Partial<MediaDownloadLogResponse> = {},
): MediaDownloadLogResponse => ({
  items,
  page: 1,
  size: 50,
  total: items.length,
  ...over,
});

beforeEach(() => {
  auth.role = "ADMIN";
  api.downloadLog.mockResolvedValue(page([]));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MediaDownloadLog: a szűk jog", () => {
  it("a mediatar.share nélküli szerep (MANAGER) a napló helyett a tiltást látja, és a napló kérése el sem indul", () => {
    auth.role = "MANAGER";
    render(<MediaDownloadLog />);
    expect(
      screen.getByText("A letöltések naplójához nincs jogod"),
    ).toBeTruthy();
    expect(api.downloadLog).not.toHaveBeenCalled();
  });
});

describe("MediaDownloadLog: a sorok", () => {
  it("egy sor: mikor (budapesti idő), ki, melyik kép (az azonosító első nyolc jegye), melyik másolat, mekkora; a fejléc megmondja, mi a napló", async () => {
    api.downloadLog.mockResolvedValue(
      page([
        entry(),
        entry({
          id: "d2",
          variant: "ORIGINAL",
          bytes: 900_000,
          actorName: null,
        }),
      ]),
    );
    render(<MediaDownloadLog />);
    const list = await screen.findByRole("list", {
      name: "A letöltések naplója",
    });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("Teszt Admin");
    expect(rows[0]!.textContent).toContain("kép 0b6f3b8e");
    expect(rows[0]!.textContent).toContain("Tisztított másolat");
    expect(rows[0]!.textContent).toContain("2,5 MB");
    expect(rows[0]!.textContent).toContain("2026");
    expect(rows[1]!.textContent).toContain("Eredeti, metaadattal");
    expect(rows[1]!.textContent).toContain("(törölt felhasználó)");
    expect(rows[1]!.textContent).toContain("879 KB");
    expect(screen.getByText("2 bejegyzés")).toBeTruthy();
    expect(api.downloadLog).toHaveBeenCalledTimes(1);
    const query = api.downloadLog.mock.calls[0]![1] as URLSearchParams;
    expect([query.get("page"), query.get("size")]).toEqual(["1", "50"]);
  });

  it("üres napló: a mondat azt mondja, hogy még nem volt letöltés", async () => {
    render(<MediaDownloadLog />);
    await screen.findByText("Még nem töltött le senki képet a Mediatárból.");
  });

  it("hiba: a 403 a jogot nevezi meg, más hiba az újrapróbálást; a kérés hibája nem dobja el az oldalt", async () => {
    api.downloadLog.mockRejectedValue(
      new ApiError("Nincs jogosultságod ehhez a művelethez.", 403),
    );
    const first = render(<MediaDownloadLog />);
    await screen.findByText("A letöltések naplójához nincs jogod.");
    first.unmount();
    api.downloadLog.mockRejectedValue(new Error("down"));
    render(<MediaDownloadLog />);
    await screen.findByText("A napló most nem olvasható be. Próbáld újra.");
  });
});

describe("MediaDownloadLog: a lapozás", () => {
  it("több oldalnál lapoz: a következő oldal a 2-es lapot kéri, egy oldalnál nincs lapozó", async () => {
    api.downloadLog.mockResolvedValue(page([entry()], { total: 120 }));
    render(<MediaDownloadLog />);
    await screen.findByText("120 bejegyzés");
    fireEvent.click(await screen.findByRole("button", { name: "Következő" }));
    await waitFor(() => expect(api.downloadLog).toHaveBeenCalledTimes(2));
    expect(
      (api.downloadLog.mock.calls[1]![1] as URLSearchParams).get("page"),
    ).toBe("2");
    cleanup();
    api.downloadLog.mockClear();
    api.downloadLog.mockResolvedValue(page([entry()], { total: 1 }));
    render(<MediaDownloadLog />);
    await screen.findByText("1 bejegyzés");
    expect(
      screen.queryByRole("navigation", { name: "Lapozás, alul" }),
    ).toBeNull();
  });
});

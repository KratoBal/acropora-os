import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  MediaShareLogEntry,
  MediaShareLogPage,
  UserRole,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaShareLog } from "./media-share-log";
import {
  budapestDayEndIso,
  budapestDayStartIso,
  shareLogSubject,
} from "./media-share-log-format";

/** A megosztások naplója (mediatar-megosztas-naplo). */
vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));

const api = vi.hoisted(() => ({
  shareLog: vi.fn(),
  shareLogActors: vi.fn(),
}));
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

const entry = (over: Partial<MediaShareLogEntry> = {}): MediaShareLogEntry => ({
  id: "e1",
  kind: "CREATED",
  at: "2026-12-07T10:00:00.000Z",
  actorId: "u1",
  actorName: "Teszt Admin",
  linkId: "l1",
  linkKind: "ASSETS",
  assetIds: ["a1", "a2", "a3"],
  albumId: null,
  albumName: null,
  collectionId: null,
  collectionName: null,
  liveAlbumAcknowledged: false,
  expiresAt: "2026-12-14T10:00:00.000Z",
  link: {
    state: "ACTIVE",
    revokedAt: null,
    revokedByName: null,
    allowDownload: false,
    hasPassword: true,
    description: null,
  },
  ...over,
});
const pageOf = (
  items: MediaShareLogEntry[],
  total = items.length,
): MediaShareLogPage => ({ items, total, page: 1, size: 50 });

beforeEach(() => {
  auth.role = "ADMIN";
  api.shareLog.mockReset();
  api.shareLogActors
    .mockReset()
    .mockResolvedValue([{ id: "u1", name: "Teszt Admin" }]);
});
afterEach(cleanup);

describe("MediaShareLog", () => {
  it("lists who shared what and when, the link's state now, and never an address", async () => {
    api.shareLog.mockResolvedValue(
      pageOf([
        entry(),
        entry({
          id: "e2",
          kind: "REVOKED",
          actorName: "Masik Admin",
          linkKind: "ALBUM",
          assetIds: [],
          albumId: "al1",
          albumName: "Bemutato: korallok",
          link: {
            state: "REVOKED",
            revokedAt: "2026-12-07T11:00:00.000Z",
            revokedByName: "Masik Admin",
            allowDownload: false,
            hasPassword: false,
            description: null,
          },
        }),
      ]),
    );
    render(<MediaShareLog />);
    const list = await screen.findByRole("list", {
      name: "A megosztások naplója",
    });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Megosztás");
    expect(rows[0]).toHaveTextContent("Teszt Admin");
    expect(rows[0]).toHaveTextContent("3 kép · jelszóval");
    expect(rows[0]).toHaveTextContent("most: Aktív");
    expect(rows[1]).toHaveTextContent("Visszavonás");
    expect(rows[1]).toHaveTextContent("Album: Bemutato: korallok");
    expect(rows[1]).toHaveTextContent("most: Visszavonva (Masik Admin)");
    expect(screen.getByText("2 bejegyzés")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\/share\/|https?:\/\//);
    expect(api.shareLog.mock.calls[0]![1].toString()).toBe("page=1&size=50");
  });

  it("the filters go to the server, the page goes back to the first, and the day is Budapest's", async () => {
    api.shareLog.mockResolvedValue(pageOf([entry()]));
    render(<MediaShareLog />);
    await screen.findByRole("list", { name: "A megosztások naplója" });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: "Teszt Admin" }),
      ).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Esemény"), {
      target: { value: "REVOKED" },
    });
    fireEvent.change(screen.getByLabelText("Ki"), { target: { value: "u1" } });
    await waitFor(() => {
      const last = api.shareLog.mock.calls.at(-1)![1] as URLSearchParams;
      expect(last.get("kind")).toBe("REVOKED");
      expect(last.get("actorId")).toBe("u1");
      expect(last.get("page")).toBe("1");
    });
  });

  it("an empty log, an empty filter result and an error each say so", async () => {
    api.shareLog.mockResolvedValue(pageOf([]));
    render(<MediaShareLog />);
    expect(
      await screen.findByText("Még nem készült megosztás a Mediatárból."),
    ).toBeInTheDocument();
    cleanup();
    api.shareLog.mockRejectedValue(new ApiError("bad", 400, "invalid_query"));
    render(<MediaShareLog />);
    expect(
      await screen.findByText(/a kezdő nap legyen a záró nap előtt/),
    ).toBeInTheDocument();
  });

  it("without mediatar.share (the MANAGER) the log is not asked for", async () => {
    auth.role = "MANAGER";
    render(<MediaShareLog />);
    expect(
      await screen.findByText("A megosztások naplójához nincs jogod"),
    ).toBeInTheDocument();
    expect(api.shareLog).not.toHaveBeenCalled();
  });
});

describe("the log's format", () => {
  it("a Budapest day: winter midnight is 23:00 UTC the day before, summer 22:00; the end is the next day's start", () => {
    expect(budapestDayStartIso("2026-12-07")).toBe("2026-12-06T23:00:00.000Z");
    expect(budapestDayStartIso("2026-07-01")).toBe("2026-06-30T22:00:00.000Z");
    expect(budapestDayEndIso("2026-12-07")).toBe("2026-12-07T23:00:00.000Z");
    expect(budapestDayEndIso("2026-12-31")).toBe("2026-12-31T23:00:00.000Z");
  });

  it("the two switch days (barracuda on #3285): the day is 23 hours in spring and 25 in autumn, its start and end each on its own side", () => {
    // spring forward, 2026-03-29 01:00 UTC: the day starts in winter time and ends in summer time
    expect(budapestDayStartIso("2026-03-29")).toBe("2026-03-28T23:00:00.000Z");
    expect(budapestDayEndIso("2026-03-29")).toBe("2026-03-29T22:00:00.000Z");
    // fall back, 2026-10-25 01:00 UTC: the day starts in summer time and ends in winter time
    expect(budapestDayStartIso("2026-10-25")).toBe("2026-10-24T22:00:00.000Z");
    expect(budapestDayEndIso("2026-10-25")).toBe("2026-10-25T23:00:00.000Z");
  });

  it("the subject: one picture, several, an album", () => {
    expect(shareLogSubject(entry({ assetIds: ["a"] }))).toBe("1 kép");
    expect(shareLogSubject(entry())).toBe("3 kép");
    // egy gyűjteményből készült link: a gyűjtemény neve, ahogy akkor hívták, és a kiment képek száma
    expect(
      shareLogSubject(
        entry({ collectionId: "c1", collectionName: "Doktorhalak" }),
      ),
    ).toBe("Gyűjtemény: Doktorhalak, 3 kép");
    // a gyűjtemény törölve: az azonosító elment, a név marad a naplóban
    expect(
      shareLogSubject(entry({ collectionId: null, collectionName: "Régi" })),
    ).toBe("Gyűjtemény: Régi, 3 kép");
    expect(shareLogSubject(entry({ linkKind: "ALBUM", albumName: "X" }))).toBe(
      "Album: X",
    );
  });
});

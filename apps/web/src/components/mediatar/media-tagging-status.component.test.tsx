import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  MediaTaggingBatchSummary,
  MediaTaggingProgress,
  MediaTaggingUsageToday,
} from "@acropora/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  MediaTaggingStatus,
  remainingText,
  scheduledText,
} from "./media-tagging-status";

vi.mock("next/font/local", () => ({
  default: () => ({ className: "pilot-inter-stub" }),
}));
const api = vi.hoisted(() => ({
  taggingUsage: vi.fn(),
  taggingBatches: vi.fn(),
  taggingProgress: vi.fn(),
  taggingAlbums: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));
// the album switches inside the panel (os-mediatar-cimkezes-albumok) read the session; their own test is media-tagging-albums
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
        role: "MANAGER",
        customerId: null,
        supplierId: null,
      },
    },
  }),
}));

const USAGE: MediaTaggingUsageToday = {
  day: "2026-12-07",
  calls: 37,
  limit: 200,
  inputTokens: 30044,
  outputTokens: 3515,
  scheduledDaily: 100,
};
const batch = (
  over: Partial<MediaTaggingBatchSummary>,
): MediaTaggingBatchSummary => ({
  day: "2026-12-07",
  startedAt: "2026-12-07T18:00:00.000Z",
  finishedAt: "2026-12-07T18:02:10.000Z",
  considered: 100,
  alreadyDone: 60,
  sent: 15,
  done: 13,
  refused: 1,
  failed: 1,
  skipped: 0,
  inputTokens: 12180,
  outputTokens: 1425,
  stopReason: "BUDGET",
  ...over,
});
const PROGRESS: MediaTaggingProgress = {
  albumSet: true,
  albumName: "Címkézésre",
  albumAssetCount: 480,
  processed: 68,
  remaining: 412,
  libraryError: null,
  albums: [
    {
      albumId: "00000000-0000-4000-9000-0000000000a1",
      name: "Címkézésre",
      assetCount: 480,
    },
  ],
};

beforeEach(() => {
  api.taggingAlbums
    .mockReset()
    .mockResolvedValue({ albums: [], libraryError: null });
  api.taggingUsage.mockReset().mockResolvedValue(USAGE);
  api.taggingBatches.mockReset().mockResolvedValue([
    batch({}),
    batch({
      startedAt: "2026-12-07T12:00:00.000Z",
      sent: 0,
      done: 0,
      refused: 0,
      failed: 0,
      stopReason: "IMMICH_UNAVAILABLE",
    }),
  ]);
  api.taggingProgress.mockReset().mockResolvedValue(PROGRESS);
});

/*
  WHAT TURNS THIS RED: today's calls without the ceiling; a round's stop reason shown as a code, not a sentence; the remainder shown
  without saying it is an estimate, or as a number when the library could not answer; a price appearing (the OS has no agreed one);
  an error that leaves the panel blank.
*/
describe("Címkézés panel", () => {
  it("says today's calls from the ceiling and what is left in its closed line", async () => {
    render(<MediaTaggingStatus token="t" />);
    expect(
      await screen.findByText("ma 37 / 200 hívás, hátra: kb. 412 kép"),
    ).toBeTruthy();
  });

  it("shows the tokens, the rounds with their stop reasons in Hungarian, and the remainder as an estimate", async () => {
    const { container } = render(<MediaTaggingStatus token="t" />);
    await screen.findByText("Ütemezett körök");
    expect(
      screen.getByText("Elérte a kör vagy a nap képkeretét."),
    ).toBeTruthy();
    expect(
      screen.getByText("A fotótár nem válaszolt (unavailable)."),
    ).toBeTruthy();
    expect(screen.getByText("480 képből 68 kész (becslés)")).toBeTruthy();
    // hu-HU groups the thousands with a no-break space
    expect(container.textContent).toContain("30 044");
    expect(container.textContent).not.toMatch(/Ft|forint/i);
  });

  it("a library that could not answer: no number for the remainder, its code; no album: says so", () => {
    expect(
      remainingText({
        albumSet: true,
        albumName: null,
        albumAssetCount: null,
        processed: 3,
        remaining: null,
        libraryError: "unavailable",
        albums: [],
      }),
    ).toBe("A fotótár nem válaszolt");
    expect(remainingText({ albumSet: false, processed: 0 })).toBe(
      "Nincs bekapcsolt album",
    );
  });

  it("no round yet says so; an error is a sentence, and Frissítés asks again", async () => {
    api.taggingBatches.mockResolvedValue([]);
    api.taggingProgress.mockRejectedValueOnce(
      new ApiError("A fotótár nem érhető el.", 503),
    );
    render(<MediaTaggingStatus token="t" />);
    expect(await screen.findByText("A fotótár nem érhető el.")).toBeTruthy();
    fireEvent.click(screen.getByText("Frissítés"));
    expect(await screen.findByText("Még nem volt ütemezett kör.")).toBeTruthy();
    await waitFor(() => expect(api.taggingUsage).toHaveBeenCalledTimes(2));
  });
});

describe("the two daily caps in one sentence (os-mediatar-cimkezes-albumok)", () => {
  it("says the scheduled share as a part of the paid ceiling, or that the schedule is off", () => {
    expect(scheduledText(100)).toBe(
      "a napi fizetős keretből; ebből az ütemezett körök legfeljebb 100 képet küldenek naponta",
    );
    expect(scheduledText(null)).toBe(
      "a napi fizetős keretből; az ütemezett címkézés ki van kapcsolva",
    );
  });
});

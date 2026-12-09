import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  MediaVideoUploadStatus,
  MediaVideoUploadView,
} from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaVideoUploadPanel } from "./media-video-upload-panel";

/**
 * THE VIDEO PANEL (task os-mediatar-video-feltoltes, PR 3). WHAT TURNS THIS RED: the panel showing itself where the server says the video upload is off;
 * a wrong type or a too-big file reaching the server; the chunks not all going up before `complete`; a second look at the page not offering the resume (and
 * resuming with a file of another size); a failure shown without its reason or without the restart where the chunks are kept; the abort not reaching the server;
 * leaving the page not stopping what goes up.
 */
const api = vi.hoisted(() => ({
  videoStatus: vi.fn(),
  videoInit: vi.fn(),
  videoGet: vi.fn(),
  videoPutChunk: vi.fn(),
  videoComplete: vi.fn(),
  videoAbort: vi.fn(),
}));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

const ID = "6b0d6b0e-0000-4000-8000-000000000001";
const view = (
  over: Partial<MediaVideoUploadView> = {},
): MediaVideoUploadView => ({
  id: ID,
  state: "UPLOADING",
  sizeBytes: 20,
  chunkBytes: 8,
  chunkCount: 3,
  receivedChunks: [],
  assetId: null,
  failureCode: null,
  extension: "mp4",
  lastModified: 1_700_000_000_000,
  ...over,
});
const status = (
  over: Partial<MediaVideoUploadStatus> = {},
): MediaVideoUploadStatus => ({
  enabled: true,
  kinds: ["mp4", "mov"],
  maxBytes: 4 * 1024 ** 3,
  chunkBytes: 8,
  dailyBytes: 20 * 1024 ** 3,
  current: null,
  failed: null,
  ...over,
});
const clip = (name = "klip.mp4", size = 20, type = "video/mp4") =>
  new File([new Uint8Array(size)], name, {
    type,
    lastModified: 1_700_000_000_000,
  });
const choose = (file: File) =>
  fireEvent.change(screen.getByLabelText("Videó kiválasztása"), {
    target: { files: [file] },
  });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.videoStatus.mockResolvedValue(status());
  api.videoInit.mockResolvedValue(view());
  api.videoPutChunk.mockResolvedValue(undefined);
  api.videoComplete.mockResolvedValue(view({ state: "PROCESSING" }));
  api.videoGet.mockResolvedValue(view({ state: "DONE", assetId: "a1" }));
  api.videoAbort.mockResolvedValue(view({ state: "ABORTED" }));
});
afterEach(() => cleanup());

describe("MediaVideoUploadPanel", () => {
  it("shows nothing where the server says the video upload is off, or cannot be asked", async () => {
    api.videoStatus.mockResolvedValue(status({ enabled: false }));
    const off = render(<MediaVideoUploadPanel token="t" />);
    await waitFor(() => expect(api.videoStatus).toHaveBeenCalled());
    expect(off.container.textContent).toBe("");
    off.unmount();
    api.videoStatus.mockRejectedValue(new ApiError("x", 500));
    const broken = render(<MediaVideoUploadPanel token="t" />);
    await waitFor(() => expect(api.videoStatus).toHaveBeenCalledTimes(2));
    expect(broken.container.textContent).toBe("");
  });

  it("says the cleaned version goes to the NAS, one video at a time, and the file picker takes mp4 and mov", async () => {
    render(<MediaVideoUploadPanel token="t" />);
    const panel = await screen.findByRole("region", {
      name: "Videók feltöltése",
    });
    expect(panel.textContent).toContain(
      "a NAS-ra ez a tisztított változat kerül",
    );
    expect(panel.textContent).toContain("Egyszerre egy videót");
    expect(
      screen.getByLabelText("Videó kiválasztása").getAttribute("accept"),
    ).toBe("video/mp4,video/quicktime,.mp4,.mov");
  });

  it("sends every chunk, then completes, then shows DONE", async () => {
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    await screen.findByText(/Kész: a videó a NAS-on van/);
    expect(api.videoInit).toHaveBeenCalledWith(
      "t",
      expect.objectContaining({ sizeBytes: 20, extension: "mp4" }),
      expect.anything(),
    );
    expect(api.videoPutChunk.mock.calls.map((c) => c[2])).toEqual([0, 1, 2]);
    const putOrder = api.videoPutChunk.mock.invocationCallOrder.at(-1)!;
    expect(api.videoComplete.mock.invocationCallOrder[0]).toBeGreaterThan(
      putOrder,
    );
  });

  it("tells the page ONCE when an upload is DONE (so it refreshes its list), on every path that sees the end, and never for a failure", async () => {
    const finished = vi.fn();
    render(<MediaVideoUploadPanel token="t" onFinished={finished} />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    await screen.findByText(/Kész: a videó a NAS-on van/);
    expect(finished).toHaveBeenCalledTimes(1);
    cleanup();
    // a page opened while the server is still processing: the end is seen by the poll, and reported once
    finished.mockClear();
    api.videoStatus.mockResolvedValue(
      status({ current: view({ state: "PROCESSING" }) }),
    );
    render(<MediaVideoUploadPanel token="t" onFinished={finished} />);
    await screen.findByText(/Kész: a videó a NAS-on van/);
    expect(finished).toHaveBeenCalledTimes(1);
    cleanup();
    // a failure is not an end the page needs to show
    finished.mockClear();
    api.videoStatus.mockResolvedValue(status());
    api.videoGet.mockResolvedValue(
      view({ state: "FAILED", failureCode: "cleaner_failed" }),
    );
    render(<MediaVideoUploadPanel token="t" onFinished={finished} />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    await screen.findByText(/nem sikerült kivenni a helyadatot/);
    expect(finished).not.toHaveBeenCalled();
  });

  it("two looks at the same finishing upload (the page's own after a reopening, and one a chosen file started while it was processing) report its end ONCE", async () => {
    const finished = vi.fn();
    const processing = view({ state: "PROCESSING" });
    const done = view({ state: "DONE", assetId: "a1" });
    api.videoStatus.mockResolvedValue(status({ current: processing }));
    const looks: Array<(v: MediaVideoUploadView) => void> = [];
    api.videoGet.mockImplementation(
      () => new Promise<MediaVideoUploadView>((resolve) => looks.push(resolve)),
    );
    render(<MediaVideoUploadPanel token="t" onFinished={finished} />);
    await waitFor(() => expect(looks.length).toBe(1));
    choose(clip());
    await screen.findByText(/Egy videód még feldolgozás alatt van/);
    await waitFor(() => expect(looks.length).toBe(2));
    looks[0]!(done);
    looks[1]!(done);
    await screen.findByText(/Kész: a videó a NAS-on van/);
    await waitFor(() => expect(api.videoGet).toHaveBeenCalledTimes(2));
    expect(finished).toHaveBeenCalledTimes(1);
  });

  it("a wrong type and a too-big file never reach the server", async () => {
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip("kep.jpg", 20, "image/jpeg"));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Csak mp4 vagy mov videó tölthető fel.",
    );
    const huge = clip("nagy.mp4");
    Object.defineProperty(huge, "size", { value: 5 * 1024 ** 3 });
    choose(huge);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(
        /Nagyobb, mint 4 GB/,
      ),
    );
    expect(api.videoInit).not.toHaveBeenCalled();
  });

  it("a second look at the page offers the RESUME of an upload that is running, and continues it with the same file: only the missing chunks go", async () => {
    api.videoStatus.mockResolvedValue(
      status({ current: view({ receivedChunks: [0, 1] }) }),
    );
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByText(/Válaszd ki újra ugyanazt a videót/);
    expect(screen.getByRole("status").textContent).toMatch(
      /Félbemaradt: 16 KB|Félbemaradt: 1 KB/,
    );
    api.videoGet.mockResolvedValue(view({ state: "DONE", assetId: "a1" }));
    api.videoGet.mockResolvedValueOnce(view({ receivedChunks: [0, 1] }));
    choose(clip());
    await screen.findByText(/Kész: a videó a NAS-on van/);
    expect(api.videoInit).not.toHaveBeenCalled();
    expect(api.videoPutChunk.mock.calls.map((c) => c[2])).toEqual([2]);
  });

  it("a different file than the running upload's is not sent into it: the person is told, and can abort", async () => {
    api.videoStatus.mockResolvedValue(
      status({ current: view({ receivedChunks: [0] }) }),
    );
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByText(/Válaszd ki újra ugyanazt a videót/);
    choose(clip("masik.mp4", 30));
    await screen.findByText(
      /Ez nem ugyanaz a fájl, mint a félbemaradt feltöltésé/,
    );
    expect(api.videoPutChunk).not.toHaveBeenCalled();
    expect(api.videoInit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Megszakítás" }));
    // the abort asks first, and says what is lost; "no" sends nothing
    await screen.findByText("Megszakítod a videó feltöltését?");
    fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
    expect(api.videoAbort).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Megszakítás" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Feltöltés megszakítása" }),
    );
    await waitFor(() =>
      expect(api.videoAbort).toHaveBeenCalledWith("t", ID, undefined),
    );
  });

  it("a file of the SAME size but another modification time is not sent into the running upload (the joined video would be half of each)", async () => {
    api.videoStatus.mockResolvedValue(
      status({ current: view({ receivedChunks: [0] }) }),
    );
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByText(/Válaszd ki újra ugyanazt a videót/);
    choose(
      new File([new Uint8Array(20)], "masik.mp4", {
        type: "video/mp4",
        lastModified: 1_700_000_999_999,
      }),
    );
    await screen.findByText(/Ez nem ugyanaz a fájl/);
    expect(api.videoPutChunk).not.toHaveBeenCalled();
    expect(api.videoGet).not.toHaveBeenCalled();
  });

  it("a failure shows its reason; where the chunks are kept it offers the restart, and the restart goes on from the server", async () => {
    api.videoGet.mockResolvedValueOnce(
      view({ state: "FAILED", failureCode: "library_unreachable" }),
    );
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    await screen.findByText(/A NAS most nem érhető el/);
    expect(screen.getByText(/az újraindítás onnan folytatja/)).toBeTruthy();
    api.videoComplete.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Újraindítás" }));
    await screen.findByText(/Kész: a videó a NAS-on van/);
    expect(api.videoComplete).toHaveBeenCalledTimes(1);
  });

  it("a failure that cannot be restarted (the cleaner) offers no restart", async () => {
    api.videoGet.mockResolvedValueOnce(
      view({ state: "FAILED", failureCode: "cleaner_failed" }),
    );
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    await screen.findByText(/nem sikerült kivenni a helyadatot/);
    expect(screen.queryByRole("button", { name: "Újraindítás" })).toBeNull();
  });

  describe("a failed upload the server still keeps, seen after a reload", () => {
    const kept = (code: string) =>
      view({
        state: "FAILED",
        failureCode: code,
        receivedChunks: [0, 1, 2],
      });

    it("shows why it failed and offers the restart where the failure allows it, and the discard; the restart goes on from the kept chunks", async () => {
      api.videoStatus.mockResolvedValue(
        status({ failed: kept("library_unreachable") }),
      );
      render(<MediaVideoUploadPanel token="t" />);
      await screen.findByText(/A NAS most nem érhető el/);
      expect(
        screen.getByText(/Egy korábbi, sikertelen feltöltésed/),
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Elvetés" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Újraindítás" }));
      await screen.findByText(/Kész: a videó a NAS-on van/);
      expect(api.videoComplete).toHaveBeenCalledTimes(1);
      expect(api.videoInit).not.toHaveBeenCalled();
      expect(api.videoPutChunk).not.toHaveBeenCalled();
    });

    it("the SAME file chosen again restarts from the kept chunks (no new upload of gigabytes); another file replaces it and the old one is discarded first", async () => {
      api.videoStatus.mockResolvedValue(
        status({ failed: kept("library_unreachable") }),
      );
      render(<MediaVideoUploadPanel token="t" />);
      await screen.findByText(/A NAS most nem érhető el/);
      choose(clip());
      await screen.findByText(/Kész: a videó a NAS-on van/);
      expect(api.videoComplete).toHaveBeenCalledTimes(1);
      expect(api.videoInit).not.toHaveBeenCalled();
      expect(api.videoAbort).not.toHaveBeenCalled();
      cleanup();
      for (const fn of Object.values(api)) fn.mockClear();
      api.videoStatus.mockResolvedValue(
        status({ failed: kept("library_unreachable") }),
      );
      render(<MediaVideoUploadPanel token="t" />);
      await screen.findByText(/A NAS most nem érhető el/);
      choose(clip("masik.mp4", 30));
      await screen.findByText(/Kész: a videó a NAS-on van/);
      expect(api.videoAbort).toHaveBeenCalledWith("t", ID, expect.anything());
      expect(api.videoAbort.mock.invocationCallOrder[0]).toBeLessThan(
        api.videoInit.mock.invocationCallOrder[0]!,
      );
      expect(api.videoInit).toHaveBeenCalledTimes(1);
    });

    it("a failure that cannot be restarted (the cleaner) offers only the discard, and even the same file starts a NEW upload after discarding the old one", async () => {
      api.videoStatus.mockResolvedValue(
        status({ failed: kept("cleaner_failed") }),
      );
      render(<MediaVideoUploadPanel token="t" />);
      await screen.findByText(/nem sikerült kivenni a helyadatot/);
      expect(screen.queryByRole("button", { name: "Újraindítás" })).toBeNull();
      expect(screen.getByRole("button", { name: "Elvetés" })).toBeTruthy();
      choose(clip());
      await screen.findByText(/Kész: a videó a NAS-on van/);
      expect(api.videoAbort).toHaveBeenCalledTimes(1);
      expect(api.videoInit).toHaveBeenCalledTimes(1);
    });

    it("discarding a failed upload asks its OWN question (Elveted a sikertelen feltöltést?), and a running upload's abort still asks the abort question", async () => {
      api.videoStatus.mockResolvedValue(
        status({ failed: kept("cleaner_failed") }),
      );
      render(<MediaVideoUploadPanel token="t" />);
      await screen.findByText(/nem sikerült kivenni a helyadatot/);
      fireEvent.click(screen.getByRole("button", { name: "Elvetés" }));
      await screen.findByText("Elveted a sikertelen feltöltést?");
      expect(screen.queryByText("Megszakítod a videó feltöltését?")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Mégsem" }));
      expect(api.videoAbort).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Elvetés" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Feltöltés elvetése" }),
      );
      await waitFor(() =>
        expect(api.videoAbort).toHaveBeenCalledWith("t", ID, undefined),
      );
    });

    it("nothing kept: the panel is as before (no failure line)", async () => {
      render(<MediaVideoUploadPanel token="t" />);
      await screen.findByLabelText("Videó kiválasztása");
      expect(
        screen.queryByText(/Egy korábbi, sikertelen feltöltésed/),
      ).toBeNull();
    });
  });

  it("the server's own refusal (a second upload, the daily quota) is shown in its words, and nothing goes up", async () => {
    api.videoInit.mockRejectedValue(
      new ApiError(
        "Elérted a napi videó-keretedet (a megszakított feltöltések is számítanak).",
        429,
        "daily_quota",
      ),
    );
    render(<MediaVideoUploadPanel token="t" />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /napi videó-keretedet/,
    );
    expect(api.videoPutChunk).not.toHaveBeenCalled();
  });

  it("leaving the page stops what is still going up", async () => {
    let signal: AbortSignal | undefined;
    api.videoPutChunk.mockImplementation(
      (_t: string, _id: string, _n: number, _c: Blob, s?: AbortSignal) => {
        signal = s;
        return new Promise(() => undefined);
      },
    );
    const { unmount } = render(<MediaVideoUploadPanel token="t" />);
    await screen.findByLabelText("Videó kiválasztása");
    choose(clip());
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});

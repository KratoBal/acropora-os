import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { MediaUploadResult } from "@acropora/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { MediaUploadPanel } from "./media-upload-panel";

/**
 * A FELTÖLTŐ PANEL (kártya 56d7a410): több fájl, kettesével a háttérben, soronként a saját állapotával; a dupla „már fent van”, a
 * szerver elutasítása a szerver szavával, a túl nagy fájl el sem indul, és a panel kimondja, hogy a NAS-ra a tisztított változat kerül.
 */
const api = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/lib/api/mediatar", () => ({ mediatarApi: api }));

/** One pending upload per call, resolved or rejected by the test. */
function pendingUploads() {
  const calls: {
    file: File;
    resolve: (r: MediaUploadResult) => void;
    reject: (e: unknown) => void;
    signal?: AbortSignal;
  }[] = [];
  api.upload.mockImplementation(
    (_token: string, file: File, signal?: AbortSignal) =>
      new Promise<MediaUploadResult>((resolve, reject) =>
        calls.push({ file, resolve, reject, signal }),
      ),
  );
  return calls;
}

const result = (status: "created" | "duplicate"): MediaUploadResult => ({
  assetId: "be76a17b-2fad-4f4f-be7e-838b04b7f560",
  status,
  album: status === "duplicate" ? "already" : "added",
  kind: "jpeg",
  fileName: "acropora-20261208-101530-3f9a1c.jpg",
  removed: ["GPS"],
});

const picture = (name: string, size = 1000) =>
  new File([new Uint8Array(size)], name, { type: "image/jpeg" });

function choose(files: File[]) {
  fireEvent.change(screen.getByLabelText("Képek kiválasztása"), {
    target: { files },
  });
}

const row = (name: string) =>
  screen.getByText(name).closest("li") as HTMLElement;

beforeEach(() => {
  api.upload.mockReset();
});
afterEach(() => cleanup());

describe("MediaUploadPanel", () => {
  it("says that the cleaned version goes to the NAS, not the original, and promises no original", () => {
    render(<MediaUploadPanel token="t" />);
    const panel = screen.getByRole("region", { name: "Képek feltöltése" });
    expect(panel.textContent).toContain(
      "a NAS-ra ez a tisztított változat kerül, nem az eredeti fájl",
    );
    expect(panel.textContent).toContain("helyadatot");
    expect(
      screen.getByLabelText("Képek kiválasztása").getAttribute("accept"),
    ).toContain("image/heic");
  });

  it("each picture up names the name it got in the library, and onFinished gets the pictures up once per batch (Balázs 2026-12-09)", async () => {
    const calls = pendingUploads();
    const onFinished = vi.fn();
    render(<MediaUploadPanel token="t" onFinished={onFinished} />);
    choose([picture("a.jpg"), picture("b.jpg")]);
    await waitFor(() => expect(calls.length).toBe(2));
    calls[0]!.resolve(result("created"));
    await within(row("a.jpg")).findByText(
      "A fotótárban: acropora-20261208-101530-3f9a1c.jpg",
    );
    // one still going: the batch is not over
    expect(onFinished).not.toHaveBeenCalled();
    calls[1]!.reject(new TypeError("network"));
    await screen.findByText(/Kész\./);
    // the panel reports in an effect after the text is drawn: on a busy machine the text can be seen first
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(onFinished).toHaveBeenCalledWith([result("created")]);
    // a second batch reports only its own picture
    choose([picture("c.jpg")]);
    await waitFor(() => expect(calls.length).toBe(3));
    calls[2]!.resolve(result("duplicate"));
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(2));
    expect(onFinished).toHaveBeenLastCalledWith([result("duplicate")]);
  });

  it("sends two at a time; the third waits for a free turn", async () => {
    const calls = pendingUploads();
    render(<MediaUploadPanel token="t" />);
    choose([picture("a.jpg"), picture("b.jpg"), picture("c.jpg")]);
    await waitFor(() => expect(calls.length).toBe(2));
    expect(calls.map((c) => c.file.name)).toEqual(["a.jpg", "b.jpg"]);
    expect(within(row("c.jpg")).getByText("Vár")).toBeTruthy();
    calls[0]!.resolve(result("created"));
    await waitFor(() => expect(calls.length).toBe(3));
    expect(calls[2]!.file.name).toBe("c.jpg");
    expect(within(row("a.jpg")).getByText("Feltöltve")).toBeTruthy();
  });

  it("a duplicate is 'already up there', not an error; a refusal shows the server's own reason", async () => {
    const calls = pendingUploads();
    render(<MediaUploadPanel token="t" />);
    choose([picture("same.jpg"), picture("doc.jpg")]);
    await waitFor(() => expect(calls.length).toBe(2));
    calls[0]!.resolve(result("duplicate"));
    calls[1]!.reject(
      new ApiError(
        "Ez nem engedett képtípus. Feltölthető: JPEG, PNG, HEIC vagy WebP.",
        400,
        "unsupported_type",
      ),
    );
    await waitFor(() =>
      expect(
        within(row("doc.jpg")).getByText(/Hiba: Ez nem engedett képtípus/),
      ).toBeTruthy(),
    );
    expect(within(row("same.jpg")).getByText("Már fent van")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      "Kész. Feltöltve: 0, már fent volt: 1, hiba: 1.",
    );
  });

  it("each row says the file's size in KB under a megabyte, in MB above (not '0 MB' for a small one)", async () => {
    pendingUploads();
    render(<MediaUploadPanel token="t" />);
    choose([
      picture("small.jpg", 40 * 1024),
      picture("big.jpg", 3 * 1024 * 1024),
    ]);
    expect(row("small.jpg").textContent).toContain("(40 KB)");
    expect(row("big.jpg").textContent).toContain("(3 MB)");
  });

  it("a file over 50 MB is not sent at all", async () => {
    const calls = pendingUploads();
    render(<MediaUploadPanel token="t" />);
    choose([picture("huge.jpg", 50 * 1024 * 1024 + 1), picture("ok.jpg")]);
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]!.file.name).toBe("ok.jpg");
    expect(
      within(row("huge.jpg")).getByText(/Hiba: Nagyobb, mint 50 MB/),
    ).toBeTruthy();
  });

  it("files dropped on the area are taken like chosen ones", async () => {
    const calls = pendingUploads();
    render(<MediaUploadPanel token="t" />);
    const area = screen.getByText(
      "Húzd ide a képeket, vagy kattints a tallózáshoz",
    );
    fireEvent.drop(area, { dataTransfer: { files: [picture("dropped.jpg")] } });
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]!.file.name).toBe("dropped.jpg");
  });

  it("leaving the page stops what is still going up", async () => {
    const calls = pendingUploads();
    const { unmount } = render(<MediaUploadPanel token="t" />);
    choose([picture("a.jpg")]);
    await waitFor(() => expect(calls.length).toBe(1));
    unmount();
    expect(calls[0]!.signal?.aborted).toBe(true);
  });
});

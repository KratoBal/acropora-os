import type {
  MediaVideoUploadStatus,
  MediaVideoUploadView,
} from "@acropora/types";
import { describe, expect, it } from "vitest";

import { ApiError } from "@/lib/api/client";
import {
  VideoUploadBlocked,
  chunkCountOf,
  chunkLengthOf,
  isRetryable,
  pollUntilFinished,
  sendMissingChunks,
  startOrResume,
  uploadVideo,
  videoFailure,
  videoKindOf,
  type VideoCalls,
} from "./media-video-upload-flow";

/**
 * THE VIDEO UPLOAD'S STEPS (task os-mediatar-video-feltoltes, PR 3), against a FAKE SERVER that keeps what it is given. WHAT TURNS THIS RED: a chunk sent twice
 * or skipped, a resume that starts from zero or sends what the server holds, the last short chunk sized wrong, a retry on an answer that will not change (or no
 * retry on a network gap), a retry that never ends, an abort that goes on, a poll that stops early or never, a `.mov` the browser typed oddly turned away, an upload
 * of a different size resumed into the running one.
 */
const CHUNK = 8; // a small chunk size, so a few bytes make many chunks

function view(
  over: Partial<MediaVideoUploadView> & { sizeBytes: number },
): MediaVideoUploadView {
  return {
    id: "6b0d6b0e-0000-4000-8000-000000000001",
    state: "UPLOADING",
    chunkBytes: CHUNK,
    chunkCount: chunkCountOf(over.sizeBytes, CHUNK),
    receivedChunks: [],
    assetId: null,
    failureCode: null,
    extension: "mp4",
    lastModified: 1_700_000_000_000,
    ...over,
  };
}

class FakeServer {
  held = new Map<number, number>();
  sent: number[] = [];
  state: MediaVideoUploadView["state"] = "UPLOADING";
  failChunk = new Map<number, ApiError[]>();
  processingLooks = 2;
  finalState: "DONE" | "FAILED" = "DONE";
  failureCode: string | null = null;
  calls: string[] = [];
  constructor(
    readonly size: number,
    initial: number[] = [],
  ) {
    for (const n of initial) this.held.set(n, chunkLengthOf(n, size, CHUNK));
  }
  current(): MediaVideoUploadView {
    return view({
      sizeBytes: this.size,
      state: this.state,
      receivedChunks: [...this.held.keys()].sort((a, b) => a - b),
      failureCode: this.failureCode,
    });
  }
  calls_(): VideoCalls {
    return {
      status: async () => ({
        enabled: true,
        kinds: ["mp4", "mov"],
        maxBytes: 4 * 1024 ** 3,
        chunkBytes: CHUNK,
        dailyBytes: 20 * 1024 ** 3,
        current: null,
        failed: null,
      }),
      init: async (input) => {
        this.calls.push(`init ${input.sizeBytes} ${input.extension}`);
        return this.current();
      },
      get: async () => {
        this.calls.push("get");
        if (this.state === "PROCESSING" && this.processingLooks-- <= 0)
          this.state = this.finalState;
        return this.current();
      },
      putChunk: async (_id, n, chunk, signal) => {
        if (signal?.aborted) throw new DOMException("aborted", "AbortError");
        const queued = this.failChunk.get(n);
        if (queued?.length) throw queued.shift();
        this.sent.push(n);
        this.held.set(n, chunk.size);
      },
      complete: async () => {
        this.calls.push("complete");
        this.state = "PROCESSING";
        return this.current();
      },
      abort: async () => this.current(),
    };
  }
}

const file = (size: number) =>
  new File([new Uint8Array(size)], "klip.mp4", {
    type: "video/mp4",
    lastModified: 1_700_000_000_000,
  });
const noWait = async () => undefined;

describe("chunk arithmetic", () => {
  it("counts and sizes the chunks, the last one short", () => {
    expect(chunkCountOf(20, 8)).toBe(3);
    expect(chunkCountOf(16, 8)).toBe(2);
    expect([0, 1, 2].map((n) => chunkLengthOf(n, 20, 8))).toEqual([8, 8, 4]);
    expect(chunkLengthOf(3, 20, 8)).toBe(0);
  });
});

describe("videoKindOf", () => {
  it("goes by the extension first, and by the type only when there is no extension", () => {
    expect(videoKindOf({ name: "a.MP4", type: "" })).toBe("mp4");
    expect(videoKindOf({ name: "IMG_1.MOV", type: "" })).toBe("mov");
    // a `.mov` the browser typed as mp4 is still a mov: the extension decides
    expect(videoKindOf({ name: "a.mov", type: "video/mp4" })).toBe("mov");
    expect(videoKindOf({ name: "clip", type: "video/quicktime" })).toBe("mov");
    expect(videoKindOf({ name: "a.mkv", type: "video/x-matroska" })).toBeNull();
    // an extension that is not ours is not saved by a matching type
    expect(videoKindOf({ name: "a.avi", type: "video/mp4" })).toBeNull();
    expect(videoKindOf({ name: "a.jpg", type: "image/jpeg" })).toBeNull();
  });
});

describe("sendMissingChunks", () => {
  it("sends every chunk once, in order, and reports the bytes the server holds", async () => {
    const server = new FakeServer(20);
    const seen: number[] = [];
    await sendMissingChunks({
      calls: server.calls_(),
      file: file(20),
      view: server.current(),
      onProgress: (bytes) => seen.push(bytes),
      wait: noWait,
    });
    expect(server.sent).toEqual([0, 1, 2]);
    expect(seen).toEqual([0, 8, 16, 20]);
  });

  it("RESUMES: only the chunks the server does not hold are sent, and progress starts from what it holds", async () => {
    const server = new FakeServer(20, [0, 2]);
    const seen: number[] = [];
    await sendMissingChunks({
      calls: server.calls_(),
      file: file(20),
      view: server.current(),
      onProgress: (bytes) => seen.push(bytes),
      wait: noWait,
    });
    expect(server.sent).toEqual([1]);
    expect(seen).toEqual([12, 20]);
  });

  it("a network gap, a rate limit and a 5xx are tried again after a wait; a chunk goes once it passes", async () => {
    const server = new FakeServer(16);
    server.failChunk.set(0, [
      new ApiError("net", 0),
      new ApiError("limit", 429, "rate_limited"),
      new ApiError("busy", 503),
    ]);
    const waits: number[] = [];
    await sendMissingChunks({
      calls: server.calls_(),
      file: file(16),
      view: server.current(),
      wait: async (ms) => void waits.push(ms),
      delaysMs: [10, 20, 30],
    });
    expect(server.sent).toEqual([0, 1]);
    expect(waits).toEqual([10, 20, 30]);
  });

  it("gives up after the last delay, with the last error (the upload stays resumable)", async () => {
    const server = new FakeServer(16);
    server.failChunk.set(0, [
      new ApiError("a", 0),
      new ApiError("b", 0),
      new ApiError("c", 0),
    ]);
    await expect(
      sendMissingChunks({
        calls: server.calls_(),
        file: file(16),
        view: server.current(),
        wait: noWait,
        delaysMs: [1, 1],
      }),
    ).rejects.toMatchObject({ message: "c" });
    expect(server.sent).toEqual([]);
  });

  it("an answer that waiting will not change (not_uploading, 400, 409) is NOT retried", async () => {
    for (const status of [400, 404, 409, 413]) {
      const server = new FakeServer(16);
      server.failChunk.set(0, [new ApiError("no", status, "not_uploading")]);
      let waited = 0;
      await expect(
        sendMissingChunks({
          calls: server.calls_(),
          file: file(16),
          view: server.current(),
          wait: async () => void (waited += 1),
        }),
      ).rejects.toBeInstanceOf(ApiError);
      expect(waited).toBe(0);
    }
  });

  it("an abort stops it at once: nothing more is sent, and it is not retried", async () => {
    const server = new FakeServer(24);
    const controller = new AbortController();
    const calls = server.calls_();
    const put = calls.putChunk;
    calls.putChunk = async (id, n, chunk, signal) => {
      await put(id, n, chunk, signal);
      if (n === 0) controller.abort();
    };
    await expect(
      sendMissingChunks({
        calls,
        file: file(24),
        view: server.current(),
        signal: controller.signal,
        wait: noWait,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(server.sent).toEqual([0]);
  });

  it("the bytes of a chunk are the file's own bytes at its place", async () => {
    const bytes = Uint8Array.from({ length: 20 }, (_, i) => i);
    const big = new File([bytes], "k.mp4", { type: "video/mp4" });
    const got: Uint8Array[] = [];
    const server = new FakeServer(20);
    const calls = server.calls_();
    calls.putChunk = async (_id, _n, chunk) => {
      got.push(new Uint8Array(await chunk.arrayBuffer()));
    };
    await sendMissingChunks({
      calls,
      file: big,
      view: server.current(),
      wait: noWait,
    });
    expect(got.map((c) => [...c])).toEqual([
      [0, 1, 2, 3, 4, 5, 6, 7],
      [8, 9, 10, 11, 12, 13, 14, 15],
      [16, 17, 18, 19],
    ]);
  });
});

describe("isRetryable", () => {
  it("only the network and the server's busy answers", () => {
    for (const s of [0, 429, 500, 502, 503, 504])
      expect(isRetryable(new ApiError("x", s))).toBe(true);
    for (const s of [400, 401, 403, 404, 409, 413])
      expect(isRetryable(new ApiError("x", s))).toBe(false);
    expect(isRetryable(new Error("x"))).toBe(false);
  });
});

describe("startOrResume", () => {
  const statusOf = (
    current: MediaVideoUploadView | null,
  ): MediaVideoUploadStatus => ({
    enabled: true,
    kinds: ["mp4", "mov"],
    maxBytes: 1,
    chunkBytes: CHUNK,
    dailyBytes: 1,
    current,
    failed: null,
  });

  it("starts a new upload when there is none", async () => {
    const server = new FakeServer(20);
    await startOrResume(server.calls_(), file(20), "mp4", statusOf(null));
    expect(server.calls).toEqual(["init 20 mp4"]);
  });

  it("continues the running upload of the SAME size, with a fresh look at its chunks", async () => {
    const server = new FakeServer(20, [0]);
    const got = await startOrResume(
      server.calls_(),
      file(20),
      "mp4",
      statusOf(server.current()),
    );
    expect(server.calls).toEqual(["get"]);
    expect(got.receivedChunks).toEqual([0]);
  });

  it("the SAME size but another modification time or another kind is ANOTHER file: not resumed into (two files of one size would be joined into one video)", async () => {
    for (const other of [
      { lastModified: 1_700_000_000_001 },
      { lastModified: null },
      { extension: "mov" as const },
    ]) {
      const server = new FakeServer(20, [0]);
      const running = { ...server.current(), ...other };
      await expect(
        startOrResume(server.calls_(), file(20), "mp4", statusOf(running)),
      ).rejects.toMatchObject({ reason: "other_running" });
      expect(server.calls).toEqual([]);
    }
  });

  it("a running upload of ANOTHER size blocks the start (it is not resumed into, and no second one is reserved)", async () => {
    const server = new FakeServer(20, [0]);
    await expect(
      startOrResume(
        server.calls_(),
        file(30),
        "mp4",
        statusOf(server.current()),
      ),
    ).rejects.toMatchObject({ reason: "other_running" });
    expect(server.calls).toEqual([]);
  });

  it("an upload that is being processed blocks the start", async () => {
    const server = new FakeServer(20);
    server.state = "PROCESSING";
    const error = await startOrResume(
      server.calls_(),
      file(20),
      "mp4",
      statusOf(server.current()),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VideoUploadBlocked);
    expect((error as VideoUploadBlocked).reason).toBe("processing");
  });
});

describe("pollUntilFinished", () => {
  it("looks until the upload is DONE, FAILED or ABORTED, and hands over each view", async () => {
    const server = new FakeServer(20);
    server.state = "PROCESSING";
    const states: string[] = [];
    const last = await pollUntilFinished({
      calls: server.calls_(),
      id: "x",
      onView: (v) => states.push(v.state),
      wait: noWait,
    });
    expect(last.state).toBe("DONE");
    expect(states).toEqual(["PROCESSING", "PROCESSING", "DONE"]);
  });

  it("a few failed looks in a row are borne; a long run of them stops it", async () => {
    const server = new FakeServer(20);
    server.state = "PROCESSING";
    const calls = server.calls_();
    const get = calls.get;
    let bad = 3;
    calls.get = async (id, signal) => {
      if (bad-- > 0) throw new ApiError("net", 0);
      return get(id, signal);
    };
    expect(
      (await pollUntilFinished({ calls, id: "x", wait: noWait })).state,
    ).toBe("DONE");
    const dead: VideoCalls = {
      ...calls,
      get: async () => {
        throw new ApiError("net", 0);
      },
    };
    await expect(
      pollUntilFinished({ calls: dead, id: "x", wait: noWait }),
    ).rejects.toBeInstanceOf(ApiError);
  });

  it("a look that will not change (404) stops it at once", async () => {
    const calls = new FakeServer(20).calls_();
    calls.get = async () => {
      throw new ApiError("gone", 404);
    };
    await expect(
      pollUntilFinished({ calls, id: "x", wait: noWait }),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("uploadVideo, the whole way", () => {
  it("reserves, sends all chunks, completes and waits for DONE", async () => {
    const server = new FakeServer(20);
    const last = await uploadVideo({
      calls: server.calls_(),
      file: file(20),
      kind: "mp4",
      status: await server.calls_().status(),
      wait: noWait,
    });
    expect(last.state).toBe("DONE");
    expect(server.sent).toEqual([0, 1, 2]);
    expect(server.calls.slice(0, 2)).toEqual(["init 20 mp4", "complete"]);
  });

  it("a failed processing comes back as FAILED with the server's code", async () => {
    const server = new FakeServer(20);
    server.finalState = "FAILED";
    server.failureCode = "cleaner_failed";
    const last = await uploadVideo({
      calls: server.calls_(),
      file: file(20),
      kind: "mp4",
      status: await server.calls_().status(),
      wait: noWait,
    });
    expect(last).toMatchObject({
      state: "FAILED",
      failureCode: "cleaner_failed",
    });
  });

  it("a file over the limit is refused before anything is asked of the server", async () => {
    const server = new FakeServer(20);
    const huge = { size: 5 * 1024 ** 3, lastModified: 1 } as File;
    await expect(
      uploadVideo({
        calls: server.calls_(),
        file: huge,
        kind: "mp4",
        status: await server.calls_().status(),
        wait: noWait,
      }),
    ).rejects.toMatchObject({ code: "size_not_allowed" });
    expect(server.calls).toEqual([]);
  });
});

describe("videoFailure", () => {
  it("names every code the server sets, and says which can go on from the kept chunks", () => {
    for (const code of [
      "restart",
      "library_timeout",
      "library_unreachable",
      "album_failed",
    ])
      expect(videoFailure(code).restartable).toBe(true);
    for (const code of [
      "cleaner_failed",
      "not_a_video",
      "size_mismatch",
      null,
      "something_new",
    ])
      expect(videoFailure(code).restartable).toBe(false);
    expect(videoFailure("cleaner_failed").text).toMatch(/helyadat/);
    expect(videoFailure("something_new").text).toBe(
      "A feltöltés nem sikerült.",
    );
  });
});

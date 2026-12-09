import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import {
  CLEAN_TAG_ALLOWLIST,
  CLEAN_TIMEOUT_CAP_MS,
  defaultCleanTimeoutMs,
  FfmpegVideoPreparer,
  judgeProbe,
  leftovers,
  type ProbeResult,
} from "./ffmpeg-video-preparer.js";
import { VideoPrepareError } from "./media-video-upload.preparer.js";

/*
  THE VIDEO CLEANER AND PROBE (plan v2/6, v2/7, v2/8). It needs the real ffmpeg and ffprobe: where they are not installed the file skips, and the API
  image's own build step (the Dockerfile) proves they run there. WHAT TURNS THIS RED: a clean file that still has the location, the make, the model, the
  software or a title, in its tags or in its bytes; a cover picture or a data or text stream coming through; a file that is not a video (random bytes, text,
  audio only, a truncated mp4) getting through the probe; a playlist in the upload making the program open an address; a probe or a copy that is not stopped
  by its time or memory limit; a path with quotes, spaces or `$(...)` reaching a shell; the post-check not noticing a cleaner that copies the metadata.
  The samples are made here with ffmpeg: a SYNTHETIC mp4 whose tags are the ones an iPhone writes. A REAL iPhone clip is the acceptance of the whole change
  (the iPhone's timed-metadata track, mebx, cannot be made here): it is run by hand, see the PR.
*/
const available = FfmpegVideoPreparer.available();
const required = process.env.REQUIRE_FFMPEG === "true";
const skip =
  available || required ? false : "ffmpeg or ffprobe is not installed here";

// Where the programs are REQUIRED (CI installs them), their absence is a RED test, never a skip: a green that did not run is not a measurement.
if (required && !available)
  describe("FfmpegVideoPreparer (required here)", () => {
    it("ffmpeg and ffprobe are installed", () => {
      assert.fail(
        "REQUIRE_FFMPEG is true, but ffmpeg or ffprobe does not start",
      );
    });
  });

function ffmpeg(args: string[]): void {
  const result = spawnSync(
    "ffmpeg",
    ["-v", "error", "-y", "-nostdin", ...args],
    { stdio: "pipe" },
  );
  if (result.status !== 0)
    throw new Error(`ffmpeg failed: ${result.stderr.toString()}`);
}

describe(
  "FfmpegVideoPreparer",
  { skip: skip || (required && !available) },
  () => {
    let dir: string;
    let hits = 0;
    let server: http.Server;
    let port = 0;
    const f = (name: string) => join(dir, name);
    const work = (name: string) => join(dir, `work-${name}`);
    const preparer = new FfmpegVideoPreparer();
    // "Lavc" is not in the list on purpose: the synthetic clip's own encoder writes it INSIDE the coded video (an encoder note in the stream), which a stream copy does not touch and a phone's clip does not have.
    // "Lavc" is not in the list on purpose: the synthetic clip's own encoder writes it INSIDE the coded video (an encoder note in the stream), which a stream
    // copy does not touch and a phone's clip does not have.
    const SENSITIVE = [
      "47.4979",
      "019.0402",
      "iPhone",
      "Apple",
      "ISO6709",
      "Lavf",
    ];
    const tags = [
      "-movflags",
      "use_metadata_tags",
      "-metadata",
      "location=+47.4979+019.0402/",
      "-metadata",
      "location-eng=+47.4979+019.0402/",
      "-metadata",
      "make=Apple",
      "-metadata",
      "model=iPhone 15 Pro",
      "-metadata",
      "software=17.1",
      "-metadata",
      "com.apple.quicktime.location.ISO6709=+47.4979+019.0402+120.0/",
      "-metadata",
      "com.apple.quicktime.make=Apple",
      "-metadata:s:v:0",
      "location=+47.4979+019.0402/",
    ];
    const probeJson = (path: string): ProbeResult => {
      const out = spawnSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          path,
        ],
        { stdio: "pipe" },
      );
      return JSON.parse(out.stdout.toString()) as ProbeResult;
    };
    const bytesHave = async (path: string, needle: string) =>
      (await readFile(path)).includes(Buffer.from(needle, "latin1"));

    before(async () => {
      dir = await mkdtemp(join(tmpdir(), "ffmpeg-preparer-spec-"));
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "testsrc=duration=2:size=320x240:rate=25",
        "-f",
        "lavfi",
        "-i",
        "sine=duration=2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-shortest",
        ...tags,
        f("dirty.mp4"),
      ]);
      ffmpeg([
        "-i",
        f("dirty.mp4"),
        "-c",
        "copy",
        "-f",
        "mov",
        ...tags,
        f("dirty.mov"),
      ]);
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=c=red:s=64x64:d=1",
        "-frames:v",
        "1",
        f("cover.jpg"),
      ]);
      ffmpeg([
        "-i",
        f("dirty.mp4"),
        "-i",
        f("cover.jpg"),
        "-map",
        "0",
        "-map",
        "1",
        "-c",
        "copy",
        "-disposition:v:1",
        "attached_pic",
        "-metadata:s:v:1",
        "location=+47.4979+019.0402/",
        f("withcover.mp4"),
      ]);
      await writeFile(
        f("loc.srt"),
        "1\n00:00:00,000 --> 00:00:01,000\n+47.4979+019.0402\n",
      );
      ffmpeg([
        "-i",
        f("dirty.mp4"),
        "-i",
        f("loc.srt"),
        "-map",
        "0",
        "-map",
        "1",
        "-c",
        "copy",
        "-c:s",
        "mov_text",
        f("withdata.mp4"),
      ]);
      ffmpeg(["-i", f("dirty.mp4"), "-vn", "-c", "copy", f("audio-only.mp4")]);
      const clip = await readFile(f("dirty.mp4"));
      await writeFile(f("truncated.mp4"), clip.subarray(0, 2000));
      await writeFile(
        f("random.bin"),
        Buffer.from(
          Array.from({ length: 5000 }, (_, i) => (i * 131 + 7) % 256),
        ),
      );
      await writeFile(
        f("text.mp4"),
        "this is a text file, not a video\n".repeat(50),
      );
      server = http.createServer((_req, res) => {
        hits += 1;
        res.writeHead(200);
        res.end("x");
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      port = (server.address() as AddressInfo).port;
      await writeFile(
        f("playlist.m3u8"),
        `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:${port}/segment.ts\n#EXT-X-ENDLIST\n`,
      );
    });
    after(async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    });

    const prepare = (
      name: string,
      extension: "mp4" | "mov" = "mp4",
      p = preparer,
    ) =>
      p.prepare({
        inputPath: f(name),
        workDir: work(name),
        extension,
        sizeBytes: 1000,
      });
    const code = (error: unknown) =>
      error instanceof VideoPrepareError ? error.code : String(error);

    it("the samples carry what an iPhone writes (positive control: the cleaner has something to take out)", async () => {
      for (const needle of SENSITIVE.slice(0, 5))
        assert.ok(await bytesHave(f("dirty.mp4"), needle), needle);
      assert.ok(leftovers(probeJson(f("dirty.mp4"))).length >= 5);
    });

    it("an mp4: the clean copy has no location, make, model, software or encoder tag, none of them in its bytes either, and the same video and audio", async () => {
      const out = await prepare("dirty.mp4");
      assert.equal(out.extension, "mp4");
      assert.equal(out.sizeBytes, (await stat(out.path)).size);
      const probe = probeJson(out.path);
      assert.deepEqual(leftovers(probe), []);
      assert.deepEqual(
        probe.streams?.map((s) => s.codec_type),
        ["video", "audio"],
      );
      for (const needle of SENSITIVE)
        assert.equal(await bytesHave(out.path, needle), false, needle);
      // every tag it still has is a structural one
      const keys = new Set([
        ...Object.keys(probe.format?.tags ?? {}),
        ...(probe.streams ?? []).flatMap((s) => Object.keys(s.tags ?? {})),
      ]);
      for (const key of keys) assert.ok(CLEAN_TAG_ALLOWLIST.has(key), key);
    });

    it("a QuickTime mov goes out as a mov, cleaned the same way", async () => {
      const out = await prepare("dirty.mov", "mov");
      assert.match(out.path, /clean\.mov$/);
      assert.deepEqual(leftovers(probeJson(out.path)), []);
      assert.equal(probeJson(out.path).format?.tags?.major_brand, "qt  ");
      for (const needle of SENSITIVE)
        assert.equal(await bytesHave(out.path, needle), false, needle);
    });

    it("a cover picture (with its own location) and a text or data track do not come along: only the video and the audio stream", async () => {
      const cover = await prepare("withcover.mp4");
      assert.deepEqual(
        probeJson(cover.path).streams?.map((s) => s.codec_type),
        ["video", "audio"],
      );
      const data = await prepare("withdata.mp4");
      assert.deepEqual(
        probeJson(data.path).streams?.map((s) => s.codec_type),
        ["video", "audio"],
      );
      assert.equal(await bytesHave(data.path, "47.4979"), false);
    });

    it("what is not a video is `not_a_video`: random bytes, a text file, an audio-only mp4, a truncated mp4", async () => {
      for (const name of [
        "random.bin",
        "text.mp4",
        "audio-only.mp4",
        "truncated.mp4",
      ])
        await assert.rejects(
          prepare(name),
          (e: unknown) => code(e) === "not_a_video",
          name,
        );
    });

    // HONEST LIMIT (calibrated 2026-12-09): with the `-protocol_whitelist file` option cut out, this test STILL passes on this ffmpeg, because its HLS reader
    // already refuses an address from a local playlist by default. So this test measures the RESULT (nothing connects, not a video), not the option; the option
    // stays as a second lock for readers and versions that do not refuse by default.
    it("a playlist in the upload does not make the program open an address: nothing connects, and it is not a video", async () => {
      hits = 0;
      await assert.rejects(prepare("playlist.m3u8"), (e: unknown) =>
        ["not_a_video", "cleaner_failed"].includes(code(e)),
      );
      assert.equal(hits, 0);
    });

    it("a cleaner that copies the metadata is CAUGHT by the check of its result (the upload fails, no clean file is left)", async () => {
      const script = f("leaky-ffmpeg.sh");
      await writeFile(
        script,
        '#!/bin/sh\nin=""; prev=""; for a in "$@"; do [ "$prev" = "-i" ] && in=$a; prev=$a; out=$a; done\nexec ffmpeg -v error -y -nostdin -i "$in" -map 0 -map_metadata 0 -c copy -f mp4 "$out"\n',
      );
      await chmod(script, 0o755);
      const leaky = new FfmpegVideoPreparer({ ffmpeg: script });
      await assert.rejects(
        prepare("dirty.mp4", "mp4", leaky),
        (e: unknown) =>
          code(e) === "cleaner_failed" &&
          /location|make|model|software/.test((e as Error).message),
      );
      assert.ok(!(await readdir(work("dirty.mp4"))).includes("clean.mp4"));
    });

    it("a probe or a copy that runs past its time is stopped (cleaner_failed), fast", async () => {
      const script = f("slow.sh");
      await writeFile(script, "#!/bin/sh\nexec sleep 30\n");
      await chmod(script, 0o755);
      const t0 = Date.now();
      await assert.rejects(
        prepare(
          "dirty.mp4",
          "mp4",
          new FfmpegVideoPreparer({ ffprobe: script, probeTimeoutMs: 300 }),
        ),
        (e: unknown) => code(e) === "cleaner_failed",
      );
      await assert.rejects(
        prepare(
          "dirty.mp4",
          "mp4",
          new FfmpegVideoPreparer({
            ffmpeg: script,
            cleanTimeoutMs: () => 300,
          }),
        ),
        (e: unknown) => code(e) === "cleaner_failed",
      );
      assert.ok(Date.now() - t0 < 10_000);
    });

    it("a process that does not fit its memory limit stops (cleaner_failed, not a verdict that the file is not a video)", async () => {
      await assert.rejects(
        prepare(
          "dirty.mp4",
          "mp4",
          new FfmpegVideoPreparer({ memoryLimitKb: 30_000 }),
        ),
        (e: unknown) => code(e) === "cleaner_failed",
      );
      // and the default limit is roomy enough for the real thing
      await prepare("dirty.mp4");
    });

    it("a path with quotes, spaces and a command substitution reaches the programs as ONE argument: it works and nothing is run", async () => {
      const marker = join(process.cwd(), "PWNED");
      const odd = f("a b';touch PWNED;'$(touch PWNED).mp4");
      await writeFile(odd, await readFile(f("dirty.mp4")));
      const out = await preparer.prepare({
        inputPath: odd,
        workDir: work("odd"),
        extension: "mp4",
        sizeBytes: 1000,
      });
      assert.deepEqual(leftovers(probeJson(out.path)), []);
      await assert.rejects(stat(marker));
    });

    it("is `available` only when both programs run", () => {
      assert.equal(FfmpegVideoPreparer.available(), true);
      assert.equal(
        FfmpegVideoPreparer.available({ ffmpeg: "/no/such/ffmpeg" }),
        false,
      );
      assert.equal(
        FfmpegVideoPreparer.available({ ffprobe: "/no/such/ffprobe" }),
        false,
      );
    });
  },
);

describe("judgeProbe and leftovers (the decisions, without the programs)", () => {
  const video = { codec_type: "video", width: 1920, height: 1080 };
  const ok: ProbeResult = {
    format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "12.5" },
    streams: [video, { codec_type: "audio" }],
  };
  it("a video is a mov or mp4 container with a real video stream (not a cover), a size in range and a duration", () => {
    assert.deepEqual(judgeProbe(ok), { ok: true });
    for (const bad of [
      { ...ok, format: { ...ok.format, format_name: "matroska,webm" } },
      { ...ok, format: { ...ok.format, duration: "0" } },
      { ...ok, format: { ...ok.format, duration: "N/A" } },
      { ...ok, streams: [{ codec_type: "audio" }] },
      { ...ok, streams: [{ ...video, disposition: { attached_pic: 1 } }] },
      { ...ok, streams: [{ ...video, width: 0 }] },
      { ...ok, streams: [{ ...video, width: 20000 }] },
      { ...ok, streams: [] },
      { ...ok, streams: Array.from({ length: 33 }, () => video) },
      {},
    ])
      assert.deepEqual(
        judgeProbe(bad as ProbeResult),
        { ok: false, code: "not_a_video" },
        JSON.stringify(bad).slice(0, 80),
      );
  });
  it("a clean file has only video and audio streams and structural tags; anything else is named", () => {
    assert.deepEqual(
      leftovers({
        format: { tags: { major_brand: "isom", compatible_brands: "isom" } },
        streams: [
          {
            codec_type: "video",
            tags: { handler_name: "VideoHandler", language: "und" },
          },
          { codec_type: "audio" },
        ],
      }),
      [],
    );
    const left = leftovers({
      format: {
        tags: {
          location: "+47+19",
          Make: "Apple",
          creation_time: "2026-12-09",
        },
      },
      streams: [
        { codec_type: "data" },
        {
          codec_type: "video",
          disposition: { attached_pic: 1 },
          tags: { "com.apple.quicktime.location.ISO6709": "x" },
        },
      ],
    });
    for (const needle of [
      "format tag location",
      "format tag Make",
      "format tag creation_time",
      "stream 0 is data",
      "stream 1 is an attached picture",
      "ISO6709",
    ])
      assert.ok(
        left.some((l) => l.includes(needle)),
        needle,
      );
  });
});

describe("defaultCleanTimeoutMs (the copy's time limit)", () => {
  // THE LIVE MEASUREMENT (2026-12-09): 2202 MiB went through the whole pipeline in 127.4 s = 17.3 MiB/s; the copy is only a part of it. The limit must be at least twice that time.
  const WHOLE_PIPELINE_BYTES_PER_S = 17.3 * 1024 * 1024;
  it("is at least twice the time the whole live pipeline took, at every size the upload takes (a 100 MB clip up to 4 GiB)", () => {
    for (const size of [
      100e6,
      500e6,
      2202 * 1024 * 1024,
      3 * 1024 ** 3,
      4 * 1024 ** 3,
    ]) {
      const wholeMs = (size / WHOLE_PIPELINE_BYTES_PER_S) * 1000;
      assert.ok(
        defaultCleanTimeoutMs(size) >= 2 * wholeMs,
        `${size}: ${defaultCleanTimeoutMs(size)} < ${2 * wholeMs}`,
      );
    }
  });
  it("grows with the size, never exceeds the cap, and has a base for a small file", () => {
    assert.ok(defaultCleanTimeoutMs(1) >= 120_000);
    assert.ok(
      defaultCleanTimeoutMs(2 * 1024 ** 3) > defaultCleanTimeoutMs(1024 ** 3),
    );
    assert.equal(defaultCleanTimeoutMs(4000 * 1024 ** 3), CLEAN_TIMEOUT_CAP_MS);
    assert.ok(defaultCleanTimeoutMs(4 * 1024 ** 3) < CLEAN_TIMEOUT_CAP_MS);
  });
});

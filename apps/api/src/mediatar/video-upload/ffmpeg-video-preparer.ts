import { spawn, spawnSync } from "node:child_process";
import { mkdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";

import type { MediaUploadVideoKind } from "@acropora/types";

import {
  VideoPrepareError,
  VideoPreparer,
  type PreparedVideo,
} from "./media-video-upload.preparer.js";

/**
 * THE VIDEO CLEANER AND PROBE (plan v2/6, v2/7, v2/8; barracuda 69417): the system's `ffprobe` decides whether the file is a video at all, and `ffmpeg`
 * copies the streams into a new file WITHOUT the metadata. Both read UNTRUSTED bytes, so they run as narrow as they can:
 *   - only file input (`-protocol_whitelist file`: a playlist or a concat file in the upload cannot make ffmpeg open an address), stdin closed (`-nostdin`
 *     for ffmpeg, no stdin pipe at all for both), a time limit that kills the process, a small output limit, an environment with nothing but PATH;
 *   - the clean copy keeps ONLY the video and audio streams (`-map 0:V -map 0:a?`: `V` is a video that is not an attached picture, so cover art with its own
 *     EXIF is gone too) and takes the metadata out at the file, stream and chapter level (`-map_metadata -1`, `:s:v`, `:s:a`, `-map_chapters -1`). The
 *     `-map_metadata 0` that copies it is the one NOT to use (measured: it keeps the location). The iPhone's timed-metadata track (mebx) and any data, text or
 *     timecode track are not video or audio, so they do not come along. `-c copy`: no re-encoding, so it is fast and lossless; `bitexact` keeps ffmpeg's
 *     own version tag out of the file;
 *   - and the result is CHECKED, not trusted: the clean file is probed again, and it must hold only video and audio streams and no tag outside the closed
 *     list of structural ones (the brands, the handler names, the language, the vendor id). A tag that is not on the list (a location, a make, a model, a
 *     software, a title, a comment, a creation time) fails the upload instead of going to the NAS.
 * Both programs also DECODE (the stream-info search takes frames out of the first bytes), so the H.264, HEVC and AAC decoders get untrusted bytes too, not
 * only the container reader (barracuda 69467): `-probesize` and `-analyzeduration` are small, and each process runs under a CPU-time and a memory limit
 * (`ulimit` in a one-line launcher that takes the program and its arguments as ARGUMENTS and `exec`s it: no string of the person's or of the file's ever
 * reaches a shell). A non-zero exit, a signal (the CPU limit's, the wall-clock kill) or an out-of-memory stop is a failed upload; the original does not go on.
 * The person's file name is not anywhere in this: both programs get paths made by the server.
 */
export interface FfmpegPreparerOptions {
  ffmpeg?: string;
  ffprobe?: string;
  /** The probe's time limit. */
  probeTimeoutMs?: number;
  /** The copy's time limit from the size (a stream copy is limited by the disk, so it is generous and capped). */
  cleanTimeoutMs?: (sizeBytes: number) => number;
  /** The virtual memory one process may take, in KiB. */
  memoryLimitKb?: number;
}

const PROBE_TIMEOUT_MS = 120_000;
/**
 * THE COPY'S TIME LIMIT: 8 MiB/s over the size, plus two minutes, capped at half an hour. Measured on the live server (2026-12-09): a 2202 MiB video went through the WHOLE
 * pipeline (put together, cleaned, sent to the library) in 127.4 s, 17.3 MiB/s, and the clean copy is only a part of that. The first limit (20 MiB/s) had a reserve of 1.4x
 * over that whole-pipeline rate at 4 GiB; at 8 MiB/s the limit is at least 2x the time the whole pipeline took (4 GiB: about 10.5 minutes). The CPU-time limit follows it (the
 * launcher adds a margin), so a runaway decoder is stopped later than before, still within minutes.
 */
export const CLEAN_RATE_BYTES_PER_S = 8 * 1024 * 1024;
export const CLEAN_TIMEOUT_BASE_MS = 120_000;
export const CLEAN_TIMEOUT_CAP_MS = 30 * 60_000;

/** The copy's time limit for a video of this size. */
export function defaultCleanTimeoutMs(sizeBytes: number): number {
  return Math.min(
    CLEAN_TIMEOUT_CAP_MS,
    CLEAN_TIMEOUT_BASE_MS +
      Math.ceil(sizeBytes / CLEAN_RATE_BYTES_PER_S) * 1000,
  );
}
const PROBE_OUTPUT_LIMIT_BYTES = 2 * 1024 * 1024;
/** More streams than a phone or a camera makes is not a phone's or a camera's file. */
const STREAM_LIMIT = 32;
/** What the stream-info search may read and decode (bytes, microseconds): small, so a decoder gets little untrusted data to chew on. */
const PROBE_SIZE_BYTES = 10_000_000;
const ANALYZE_DURATION_US = 10_000_000;
/** One process may take this much virtual memory (3 GiB, in KiB); a stream copy and a probe need a small part of it. */
const MEMORY_LIMIT_KB = 3 * 1024 * 1024;
/** The CPU time limit is the wall-clock limit and a margin: the wall-clock kill comes first for a stuck process, the CPU limit for a busy one. */
const CPU_MARGIN_S = 15;
/** The tags a clean file may carry: the file's brands and the streams' structural names; everything else is metadata about the person or the device. */
export const CLEAN_TAG_ALLOWLIST = new Set([
  "major_brand",
  "minor_version",
  "compatible_brands",
  "handler_name",
  "vendor_id",
  "language",
]);

interface ProbeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
  tags?: Record<string, string>;
}
export interface ProbeResult {
  format?: {
    format_name?: string;
    duration?: string;
    tags?: Record<string, string>;
  };
  streams?: ProbeStream[];
}

/** The decision: is this a video the library may have. Pure, so it is tested without ffprobe. */
export function judgeProbe(
  probe: ProbeResult,
): { ok: true } | { ok: false; code: "not_a_video" } {
  const names = (probe.format?.format_name ?? "").split(",");
  const streams = probe.streams ?? [];
  if (!names.includes("mov") && !names.includes("mp4"))
    return { ok: false, code: "not_a_video" };
  if (streams.length === 0 || streams.length > STREAM_LIMIT)
    return { ok: false, code: "not_a_video" };
  const videos = streams.filter(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  if (videos.length === 0) return { ok: false, code: "not_a_video" };
  if (
    !videos.some(
      (s) =>
        Number.isFinite(s.width) &&
        Number.isFinite(s.height) &&
        (s.width ?? 0) > 0 &&
        (s.height ?? 0) > 0 &&
        (s.width ?? 0) <= 16384 &&
        (s.height ?? 0) <= 16384,
    )
  )
    return { ok: false, code: "not_a_video" };
  const duration = Number(probe.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0)
    return { ok: false, code: "not_a_video" };
  return { ok: true };
}

/** What a CLEAN file must not have: a stream that is not video or audio, an attached picture, and any tag outside the allowlist. Returns the offenders. */
export function leftovers(probe: ProbeResult): string[] {
  const out: string[] = [];
  const tags = (where: string, t?: Record<string, string>) => {
    for (const key of Object.keys(t ?? {}))
      if (!CLEAN_TAG_ALLOWLIST.has(key.toLowerCase()))
        out.push(`${where} tag ${key}`);
  };
  tags("format", probe.format?.tags);
  (probe.streams ?? []).forEach((s, index) => {
    if (s.codec_type !== "video" && s.codec_type !== "audio")
      out.push(`stream ${index} is ${s.codec_type ?? "unknown"}`);
    if (s.disposition?.attached_pic)
      out.push(`stream ${index} is an attached picture`);
    tags(`stream ${index}`, s.tags);
  });
  return out;
}

interface RunResult {
  code: number | null;
  stdout: Buffer;
  timedOut: boolean;
  overflow: boolean;
}

/** The launcher: `ulimit` the CPU seconds and the virtual memory, then `exec` the program with the REST of the arguments, as they are. */
const LAUNCHER = 'ulimit -t "$1"; ulimit -v "$2"; shift 2; exec "$@"';

function run(
  command: string,
  args: string[],
  timeoutMs: number,
  stdoutLimit: number,
  memoryLimitKb: number,
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const cpuSeconds = Math.ceil(timeoutMs / 1000) + CPU_MARGIN_S;
    const child = spawn(
      "/bin/sh",
      [
        "-c",
        LAUNCHER,
        "sh",
        String(cpuSeconds),
        String(memoryLimitKb),
        command,
        ...args,
      ],
      {
        // nothing from the API's environment reaches the program: no keys, no URLs
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LANG: "C" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const out: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let overflow = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (part: Buffer) => {
      size += part.length;
      if (size > stdoutLimit) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      out.push(part);
    });
    // the program's own words are not kept: they may carry the file's text
    child.stderr.on("data", () => undefined);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: Buffer.concat(out), timedOut, overflow });
    });
  });
}

export class FfmpegVideoPreparer extends VideoPreparer {
  private readonly ffmpeg: string;
  private readonly ffprobe: string;
  private readonly probeTimeoutMs: number;
  private readonly cleanTimeoutMs: (sizeBytes: number) => number;
  private readonly memoryLimitKb: number;

  constructor(options: FfmpegPreparerOptions = {}) {
    super();
    this.ffmpeg = options.ffmpeg ?? "ffmpeg";
    this.ffprobe = options.ffprobe ?? "ffprobe";
    this.probeTimeoutMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
    this.memoryLimitKb = options.memoryLimitKb ?? MEMORY_LIMIT_KB;
    this.cleanTimeoutMs = options.cleanTimeoutMs ?? defaultCleanTimeoutMs;
  }

  /** Both programs are there and run (the start asks this: no programs, no video upload). */
  static available(options: FfmpegPreparerOptions = {}): boolean {
    for (const command of [
      options.ffmpeg ?? "ffmpeg",
      options.ffprobe ?? "ffprobe",
    ]) {
      const result = spawnSync(command, ["-version"], {
        stdio: "ignore",
        timeout: 10_000,
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      });
      if (result.status !== 0) return false;
    }
    return true;
  }

  private async probe(path: string): Promise<ProbeResult> {
    let result: RunResult;
    try {
      result = await run(
        this.ffprobe,
        [
          "-v",
          "error",
          "-protocol_whitelist",
          "file",
          "-probesize",
          String(PROBE_SIZE_BYTES),
          "-analyzeduration",
          String(ANALYZE_DURATION_US),
          "-print_format",
          "json",
          "-show_format",
          "-show_streams",
          path,
        ],
        this.probeTimeoutMs,
        PROBE_OUTPUT_LIMIT_BYTES,
        this.memoryLimitKb,
      );
    } catch {
      throw new VideoPrepareError("cleaner_failed", "ffprobe did not start");
    }
    if (result.timedOut || result.overflow)
      throw new VideoPrepareError(
        "cleaner_failed",
        "ffprobe ran too long or said too much",
      );
    // exit 1 is ffprobe's own "I cannot read this"; any other stop (a signal, the CPU or memory limit, a program that did not load) is a failed cleaner, not a verdict on the file
    if (result.code === 1)
      throw new VideoPrepareError("not_a_video", "ffprobe could not read it");
    if (result.code !== 0)
      throw new VideoPrepareError("cleaner_failed", "ffprobe stopped");
    try {
      return JSON.parse(result.stdout.toString("utf8")) as ProbeResult;
    } catch {
      throw new VideoPrepareError(
        "cleaner_failed",
        "ffprobe's answer is not JSON",
      );
    }
  }

  async prepare(input: {
    inputPath: string;
    workDir: string;
    extension: MediaUploadVideoKind;
    sizeBytes: number;
  }): Promise<PreparedVideo> {
    const verdict = judgeProbe(await this.probe(input.inputPath));
    if (!verdict.ok)
      throw new VideoPrepareError(
        verdict.code,
        "the probe says it is not a video",
      );
    await mkdir(input.workDir, { recursive: true });
    const output = join(input.workDir, `clean.${input.extension}`);
    await unlink(output).catch(() => undefined);
    let copy: RunResult;
    try {
      copy = await run(
        this.ffmpeg,
        [
          "-nostdin",
          "-hide_banner",
          "-loglevel",
          "error",
          "-protocol_whitelist",
          "file",
          "-probesize",
          String(PROBE_SIZE_BYTES),
          "-analyzeduration",
          String(ANALYZE_DURATION_US),
          "-i",
          input.inputPath,
          "-map",
          "0:V",
          "-map",
          "0:a?",
          "-map_metadata",
          "-1",
          "-map_metadata:s:v",
          "-1",
          "-map_metadata:s:a",
          "-1",
          "-map_chapters",
          "-1",
          "-c",
          "copy",
          "-fflags",
          "+bitexact",
          "-flags:v",
          "+bitexact",
          "-flags:a",
          "+bitexact",
          "-movflags",
          "+faststart",
          "-f",
          input.extension,
          "-y",
          output,
        ],
        this.cleanTimeoutMs(input.sizeBytes),
        1024,
        this.memoryLimitKb,
      );
    } catch {
      throw new VideoPrepareError("cleaner_failed", "ffmpeg did not start");
    }
    if (copy.timedOut || copy.overflow || copy.code !== 0) {
      await unlink(output).catch(() => undefined);
      throw new VideoPrepareError(
        "cleaner_failed",
        "ffmpeg did not finish the copy",
      );
    }
    // the result is checked, not trusted
    let left: string[];
    try {
      const again = await this.probe(output);
      left = judgeProbe(again).ok
        ? leftovers(again)
        : ["the clean file is not a video"];
    } catch {
      left = ["the clean file could not be probed"];
    }
    if (left.length > 0) {
      await unlink(output).catch(() => undefined);
      throw new VideoPrepareError(
        "cleaner_failed",
        `the clean file still has: ${left.join("; ")}`,
      );
    }
    return {
      path: output,
      extension: input.extension,
      sizeBytes: (await stat(output)).size,
    };
  }
}

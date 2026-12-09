import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";

import { ImmichApiError } from "../immich-api.error.js";
import type { MediaUploadSettings } from "../upload/media-upload.config.js";
import {
  VIDEO_IMMICH_IDLE_MS,
  videoImmichTimeoutMs,
} from "./media-video-upload.config.js";

export interface ImmichVideoFile {
  path: string;
  /** The byte length of the file on disk (the request's Content-Length is made from it). */
  size: number;
  /** The generated name the library gets (`acropora-<time>-<hex>.mp4`); checked against a closed pattern, never a client's text. */
  fileName: string;
  contentType: "video/mp4" | "video/quicktime";
  takenAt: Date;
}

export interface ImmichVideoAnswer {
  id: string;
  duplicate: boolean;
}

/** What the library answers to an upload, before it is checked. */
type LibraryAnswer = { id?: unknown; status?: unknown };

/** The library's answer is read up to this many bytes; a longer one is not a library answer. */
const ANSWER_LIMIT_BYTES = 64 * 1024;
/** The generated name: lower-case letters, digits, dash and dot, nothing a header or a multipart line could be broken with. */
const SAFE_NAME = /^[a-z0-9][a-z0-9.-]{0,120}$/;

/**
 * A VIDEO TO THE LIBRARY, AS ONE STREAMED REQUEST (plan v2/10). Measured 2026-12-09 (Node 22.23.5, a local receiver): `fetch` with a `FormData` of
 * `openAsBlob`, and `fetch` with a hand-made stream body too, GATHER the request body in memory (512 MiB: an RSS peak of 576-591 MB; 1 GiB: 1112 MB), so a
 * 4 GiB video would cost 4 GiB; `node:http` with `pipe` stays flat (512 MiB: 93 MB). So this is `node:http(s)`, the multipart head and tail written by
 * hand, the file piped, `Content-Length` counted. The picture route's `fetch` stays as it is (it never carries more than 50 MiB).
 *
 * The rules of a hand-made multipart body: the boundary is random; every header value is generated or strictly shaped (the name against `SAFE_NAME`,
 * the dates from `Date`), so no CR or LF can get in; the library's answer is read up to a size limit; on a timeout the request is destroyed and the file
 * stream closed; an https address keeps the default certificate check.
 */
export class ImmichVideoUploader {
  constructor(
    private readonly settings: MediaUploadSettings,
    /** The timings; a test shortens them. */
    private readonly timing: {
      idleMs: number;
      totalMs: (sizeBytes: number) => number;
    } = { idleMs: VIDEO_IMMICH_IDLE_MS, totalMs: videoImmichTimeoutMs },
  ) {}

  async upload(file: ImmichVideoFile): Promise<ImmichVideoAnswer> {
    if (!SAFE_NAME.test(file.fileName))
      throw new ImmichApiError(
        "bad_response",
        "the generated name is not safe",
      );
    const url = new URL(`${this.settings.apiUrl}/assets`);
    const boundary = `----acropora${randomBytes(16).toString("hex")}`;
    const when = file.takenAt.toISOString();
    const field = (name: string, value: string) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    const head = Buffer.from(
      field("fileCreatedAt", when) +
        field("fileModifiedAt", when) +
        field("filename", file.fileName) +
        `--${boundary}\r\nContent-Disposition: form-data; name="assetData"; filename="${file.fileName}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const transport = url.protocol === "https:" ? https : http;
    const timeoutMs = this.timing.totalMs(file.size);

    return new Promise<ImmichVideoAnswer>((resolve, reject) => {
      let settled = false;
      const source = createReadStream(file.path, { highWaterMark: 1 << 20 });
      const fail = (error: ImmichApiError) => {
        if (settled) return;
        settled = true;
        clearTimeout(total);
        source.destroy();
        request.destroy();
        reject(error);
      };
      const request = transport.request(
        url,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "x-api-key": this.settings.apiKey,
            "content-type": `multipart/form-data; boundary=${boundary}`,
            "content-length": String(head.length + file.size + tail.length),
          },
        },
        (response) => {
          const parts: Buffer[] = [];
          let seen = 0;
          response.on("data", (part: Buffer) => {
            seen += part.length;
            if (seen > ANSWER_LIMIT_BYTES) {
              fail(
                new ImmichApiError(
                  "bad_response",
                  "POST /assets: the answer is too long",
                ),
              );
              return;
            }
            parts.push(part);
          });
          response.on("end", () => {
            if (settled) return;
            const status = response.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              const code =
                status === 401
                  ? "unauthorized"
                  : status === 403 || status === 400
                    ? "forbidden"
                    : "upstream_error";
              fail(
                new ImmichApiError(
                  code,
                  `POST /assets answered ${status}`,
                  status,
                ),
              );
              return;
            }
            let body: LibraryAnswer | null = null;
            try {
              body = JSON.parse(
                Buffer.concat(parts).toString("utf8"),
              ) as LibraryAnswer | null;
            } catch {
              body = null;
            }
            const id = typeof body?.id === "string" ? body.id : null;
            if (
              !id ||
              (body?.status !== "created" && body?.status !== "duplicate")
            ) {
              fail(
                new ImmichApiError(
                  "bad_response",
                  "POST /assets: no id or status",
                ),
              );
              return;
            }
            settled = true;
            clearTimeout(total);
            resolve({ id, duplicate: body.status === "duplicate" });
          });
          response.on("error", () =>
            fail(
              new ImmichApiError(
                "unreachable",
                "POST /assets: the answer broke off",
              ),
            ),
          );
        },
      );
      const total = setTimeout(
        () => fail(new ImmichApiError("timeout", "POST /assets: too long")),
        timeoutMs,
      );
      total.unref();
      request.setTimeout(this.timing.idleMs, () =>
        fail(
          new ImmichApiError(
            "timeout",
            "POST /assets: the connection went silent",
          ),
        ),
      );
      request.on("error", () =>
        fail(new ImmichApiError("unreachable", "POST /assets")),
      );
      source.on("error", () =>
        fail(new ImmichApiError("unreachable", "the file could not be read")),
      );
      request.write(head);
      source.on("end", () => request.end(tail));
      source.pipe(request, { end: false });
    });
  }
}

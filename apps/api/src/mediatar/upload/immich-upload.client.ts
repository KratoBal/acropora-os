import { openAsBlob } from "node:fs";

import { Logger } from "@nestjs/common";
import type { MediaLibraryErrorCode } from "@acropora/types";

import { ImmichApiError } from "../immich-api.error.js";
import type { MediaUploadSettings } from "./media-upload.config.js";

/**
 * THE UPLOAD USER'S TWO CALLS, over HTTP (card 56d7a410). The request and the answers were measured on the stage Immich 3.4.2
 * (2026-12-08, agents/nautilus/immich-stage/feltoltes-meres-2026-12-08.json):
 *
 *   POST /assets              multipart: assetData, fileCreatedAt, fileModifiedAt, filename. 201 {id, status:"created"}; the same
 *                             bytes again by the same user: 200 {id of the first, status:"duplicate"}.
 *   PUT /albums/{id}/assets   {ids}: ALWAYS 200 when the call itself is allowed, with one {id, success, error} per picture. A picture
 *                             that is not the user's own comes back success:false, error:"no_permission", under a 200: so the result is
 *                             read item by item, never from the status. An album the user may not edit is 400.
 *
 * The file is read from the disk as it is sent (`openAsBlob`), not held in memory a second time. The key is never logged.
 */
export interface ImmichUploadAnswer {
  id: string;
  duplicate: boolean;
}

export type ImmichAlbumAddAnswer = "added" | "already";

export interface ImmichUploadFile {
  path: string;
  fileName: string;
  contentType: string;
  /** When the picture was taken or last changed, as the browser knew it; the library prefers the EXIF date when there is one. */
  takenAt: Date;
}

export abstract class ImmichUploader {
  abstract upload(file: ImmichUploadFile): Promise<ImmichUploadAnswer>;
  /** Puts ONE picture into the target album. Throws `ImmichApiError` when the library refuses it. */
  abstract addToAlbum(assetId: string): Promise<ImmichAlbumAddAnswer>;
  abstract readonly albumId: string;
}

type FetchImpl = typeof fetch;

export class ImmichHttpUploader extends ImmichUploader {
  private readonly logger = new Logger("ImmichHttpUploader");

  constructor(
    private readonly settings: MediaUploadSettings,
    private readonly fetchImpl: FetchImpl = fetch,
  ) {
    super();
  }

  get albumId(): string {
    return this.settings.albumId;
  }

  async upload(file: ImmichUploadFile): Promise<ImmichUploadAnswer> {
    const form = new FormData();
    const when = file.takenAt.toISOString();
    form.set(
      "assetData",
      await openAsBlob(file.path, { type: file.contentType }),
      file.fileName,
    );
    form.set("fileCreatedAt", when);
    form.set("fileModifiedAt", when);
    form.set("filename", file.fileName);
    const response = await this.send("POST", "/assets", form);
    const body = await this.json(response, "POST /assets");
    const id = typeof body?.id === "string" ? body.id : null;
    if (!id || (body?.status !== "created" && body?.status !== "duplicate"))
      throw new ImmichApiError("bad_response", "POST /assets: no id or status");
    return { id, duplicate: body.status === "duplicate" };
  }

  async addToAlbum(assetId: string): Promise<ImmichAlbumAddAnswer> {
    const path = `/albums/${this.settings.albumId}/assets`;
    const response = await this.send(
      "PUT",
      path,
      JSON.stringify({ ids: [assetId] }),
    );
    const body = (await this.json(response, `PUT ${path}`)) as unknown;
    const item = Array.isArray(body)
      ? (body as Array<Record<string, unknown>>).find(
          (row) => row?.id === assetId,
        )
      : undefined;
    if (!item)
      throw new ImmichApiError(
        "bad_response",
        `PUT ${path}: the picture is not in the answer`,
      );
    if (item.success === true) return "added";
    if (item.error === "duplicate") return "already";
    // no_permission, not_found, unknown: the picture is NOT in the album, whatever the status said
    this.logger.warn(
      `Immich PUT ${path}: the picture was refused (${String(item.error)})`,
    );
    throw new ImmichApiError("forbidden", `PUT ${path}: ${String(item.error)}`);
  }

  private async send(
    method: "POST" | "PUT",
    path: string,
    body: FormData | string,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "x-api-key": this.settings.apiKey,
    };
    if (typeof body === "string") headers["content-type"] = "application/json";
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.settings.apiUrl}${path}`, {
        method,
        headers,
        body,
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
    } catch (error) {
      const timedOut =
        error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError");
      this.logger.warn(
        `Immich ${method} ${path}: ${timedOut ? "timeout" : "network failure"}`,
      );
      throw new ImmichApiError(
        timedOut ? "timeout" : "unreachable",
        `${method} ${path}`,
      );
    }
    if (response.ok) return response;
    const code: MediaLibraryErrorCode =
      response.status === 401
        ? "unauthorized"
        : response.status === 403 || response.status === 400
          ? "forbidden"
          : "upstream_error";
    this.logger.warn(`Immich ${method} ${path}: HTTP ${response.status}`);
    throw new ImmichApiError(
      code,
      `${method} ${path} answered ${response.status}`,
      response.status,
    );
  }

  private async json(
    response: Response,
    what: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      return (await response.json()) as Record<string, unknown> | null;
    } catch {
      throw new ImmichApiError("bad_response", `${what}: the body is not JSON`);
    }
  }
}

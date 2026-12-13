import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";

import { inspectImageBytes } from "../common/image-inspect.js";
import {
  guardedFetch,
  readCapped,
  type PdfFetch,
} from "../knowledge-base/extraction/pdf-full-text.js";
import { ArticleImageRepository } from "./article-image.repository.js";
import { ARTICLE_IMAGE_LIMITS } from "./article-image.service.js";
import { imageHostAllowed } from "./content-mirror-image.js";

/** One image download's time limit. */
export const MIRROR_IMAGE_TIMEOUT_MS = 15_000;

/**
 * THE COPY OF A MIRRORED POST'S IMAGE into the OS's own store (os-friss-a-boltbol). Only Facebook's image servers are asked
 * (`imageHostAllowed`), through the knowledge base's guarded fetch (the connection goes to the public address that was checked, no redirect
 * is followed), under the article upload's size cap; the bytes go through the same inspection and re-encode as an editor's upload (no
 * metadata survives on a public address). The same bytes again give the existing row. Any failure THROWS: the caller keeps the stored key, so
 * the next apply tries again.
 */
@Injectable()
export class MirrorImageCopier {
  constructor(private readonly images: ArticleImageRepository) {}

  /*
    A FIELD, NOT A CONSTRUCTOR PARAMETER: Nest resolves every constructor parameter as a provider, a default value does not stop it (the
    article image service's note, #1897). A test replaces it.
  */
  fetch: PdfFetch = guardedFetch();

  async copy(url: string, contentId: string): Promise<string> {
    if (!imageHostAllowed(url))
      throw new Error("the image host is not Facebook's image server");
    const response = await this.fetch(url, {
      method: "GET",
      headers: { accept: "image/*" },
      redirect: "manual",
      signal: AbortSignal.timeout(MIRROR_IMAGE_TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`the image answered HTTP ${response.status}`);
    }
    const bytes = await readCapped(response, ARTICLE_IMAGE_LIMITS.maxBytes);
    if (!bytes || bytes.byteLength === 0)
      throw new Error("the image is empty or larger than the cap");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const existing = await this.images.findBySha256(sha256);
    if (existing) return existing.id;
    const image = await inspectImageBytes(bytes, ARTICLE_IMAGE_LIMITS);
    const row = await this.images.create({
      contentId,
      contentType: image.contentType,
      width: image.width,
      height: image.height,
      sha256,
      bytes: image.bytes,
      uploadedById: null,
    });
    return row.id;
  }
}

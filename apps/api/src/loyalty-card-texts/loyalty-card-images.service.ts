import { LoyaltyCardChanges } from "./loyalty-card-changes.js";
import { createHash } from "node:crypto";

import { Injectable, Logger } from "@nestjs/common";
import {
  isLoyaltyCardImageSlot,
  LOYALTY_CARD_IMAGE_SLOTS,
  type LoyaltyCardImageInfo,
  type LoyaltyCardImageSlot,
} from "@acropora/types";

import { inspectImageBytes } from "../common/image-inspect.js";
import { LoyaltyCardImagesRepository } from "./loyalty-card-images.repository.js";

/** What the service needs from the store: the module's repository, or a double in a test. */
export type LoyaltyCardImageStore = Pick<
  LoyaltyCardImagesRepository,
  "all" | "get" | "put" | "remove"
>;

/** The largest upload and edge: a small file can still unpack to a huge canvas (the shared inspector enforces both). */
export const LOYALTY_CARD_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const LOYALTY_CARD_IMAGE_MAX_EDGE = 6000;

export interface PreparedLoyaltyCardImage {
  contentType: "image/png";
  width: number;
  height: number;
  sha256: string;
  content: Uint8Array;
}

/**
 * THE UPLOAD, CHECKED AND CUT TO THE PLACE (card 55864e4c). The kind comes from the bytes (not the name or the browser's claim), SVG
 * is not offered, and every format is re-encoded so no metadata (GPS in a phone photo) survives in a picture that goes to every
 * customer. Then it is scaled to COVER the place's size, centred, and stored as PNG: the Apple strip (1125 x 369, three times the 375 x
 * 123 points) and the Google hero (1032 x 812). A pure function without the network and the database.
 */
export async function prepareLoyaltyCardImage(
  slot: LoyaltyCardImageSlot,
  bytes: Uint8Array,
): Promise<PreparedLoyaltyCardImage> {
  const place = LOYALTY_CARD_IMAGE_SLOTS.find((entry) => entry.slot === slot)!;
  const inspected = await inspectImageBytes(bytes, {
    maxBytes: LOYALTY_CARD_IMAGE_MAX_BYTES,
    maxEdge: LOYALTY_CARD_IMAGE_MAX_EDGE,
    formats: ["png", "jpeg", "webp"],
    reencodeAll: true,
  });
  const { default: sharp } = await import("sharp");
  const png = await sharp(Buffer.from(inspected.bytes))
    .resize(place.width, place.height, { fit: "cover", position: "centre" })
    .png()
    .toBuffer();
  return {
    contentType: "image/png",
    width: place.width,
    height: place.height,
    sha256: createHash("sha256").update(png).digest("hex"),
    content: new Uint8Array(png),
  };
}

/** The Apple strip in the three densities the pass needs (1x, 2x, 3x); the stored picture is the 3x one. */
export async function appleStripSizes(
  stored: Uint8Array,
): Promise<{ x1: Buffer; x2: Buffer; x3: Buffer }> {
  const { default: sharp } = await import("sharp");
  const at = (width: number, height: number) =>
    sharp(Buffer.from(stored))
      .resize(width, height, { fit: "cover" })
      .png()
      .toBuffer();
  return {
    x1: await at(375, 123),
    x2: await at(750, 246),
    x3: await at(1125, 369),
  };
}

/**
 * THE CARD'S WALLET IMAGES (card 55864e4c; acrobot 65186). NO ROW = NO IMAGE: the card goes out as it looks today. A read failure
 * does not stop the card either: it goes without the picture, and the failure is logged.
 */
@Injectable()
export class LoyaltyCardImagesService {
  private readonly logger = new Logger(LoyaltyCardImagesService.name);
  /**
   * THE LAST READ PICTURE OF EACH PLACE, KEYED BY ITS DIGEST (barracuda's outer-surface review, 2026-12-03, point 3): the public hero
   * address and the Apple pass read a picture of up to 4 MB, and before this every request read the whole row. Now a request reads the
   * places' digests (no bytes), and the bytes only when the digest differs from the one kept here. A replaced picture has a new digest,
   * so it is read once; a removed one has none, so nothing is served. Per process, at most one picture per place.
   */
  private readonly kept = new Map<
    string,
    { sha256: string; bytes: Uint8Array; contentType: string }
  >();

  constructor(
    private readonly store: LoyaltyCardImageStore,
    /** Whoever must know a card image changed (the Wallet refresh); none, nobody is told. */
    private readonly changes?: LoyaltyCardChanges,
  ) {}

  /** Every place, present or not, in the catalog's order. */
  async list(): Promise<LoyaltyCardImageInfo[]> {
    const stored = new Map((await this.store.all()).map((r) => [r.slot, r]));
    return LOYALTY_CARD_IMAGE_SLOTS.map((entry) => {
      const row = stored.get(entry.slot);
      return {
        slot: entry.slot,
        present: Boolean(row),
        sha256: row?.sha256 ?? null,
        updatedAt: row?.updatedAt.toISOString() ?? null,
      };
    });
  }

  async upload(
    slot: LoyaltyCardImageSlot,
    bytes: Uint8Array,
    userId: string | null,
  ): Promise<LoyaltyCardImageInfo> {
    const prepared = await prepareLoyaltyCardImage(slot, bytes);
    await this.store.put({ slot, ...prepared }, userId);
    this.changes?.emit("images");
    return (await this.list()).find((info) => info.slot === slot)!;
  }

  async remove(
    slot: LoyaltyCardImageSlot,
    userId: string | null,
  ): Promise<LoyaltyCardImageInfo> {
    await this.store.remove(slot, userId);
    this.changes?.emit("images");
    return (await this.list()).find((info) => info.slot === slot)!;
  }

  /**
   * The stored picture's digest only, or null: what a version (the Apple pass tag, the Google hero address) needs, without the bytes.
   * A failed read is logged and means no picture, as in `content`.
   */
  async digest(slot: string): Promise<string | null> {
    if (!isLoyaltyCardImageSlot(slot)) return null;
    try {
      return (
        (await this.store.all()).find((row) => row.slot === slot)?.sha256 ??
        null
      );
    } catch (error) {
      this.warnUnread(slot, error);
      return null;
    }
  }

  /** The stored picture, or null. A failed read is logged and means no picture (the card is not stopped). */
  async content(slot: string): Promise<{
    bytes: Uint8Array;
    contentType: string;
    sha256: string;
  } | null> {
    if (!isLoyaltyCardImageSlot(slot)) return null;
    try {
      const sha256 = (await this.store.all()).find(
        (row) => row.slot === slot,
      )?.sha256;
      if (!sha256) {
        this.kept.delete(slot);
        return null;
      }
      const kept = this.kept.get(slot);
      if (kept?.sha256 === sha256) return { ...kept };
      const row = await this.store.get(slot);
      if (!row) {
        this.kept.delete(slot);
        return null;
      }
      const read = {
        bytes: row.content,
        contentType: row.contentType,
        sha256: row.sha256,
      };
      this.kept.set(slot, read);
      return { ...read };
    } catch (error) {
      this.warnUnread(slot, error);
      return null;
    }
  }

  private warnUnread(slot: string, error: unknown): void {
    this.logger.warn(
      `Loyalty card image ${slot} could not be read, the card goes without it: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  /** The Apple pass's strip in three densities, or null. */
  async appleStrip() {
    const stored = await this.content("apple-strip");
    return stored ? appleStripSizes(stored.bytes) : null;
  }
}

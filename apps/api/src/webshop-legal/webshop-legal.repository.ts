import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type { WebshopLegalTexts } from "@acropora/types";

/** One saved text: a legal version's one document. */
export interface StoredLegalText {
  readonly version: string;
  readonly blockId: string;
  readonly text: string;
  readonly updatedAt: Date;
}

/**
 * THE ORDER CONFIRMATION'S LEGAL TEXTS, as the settings page saves them (acrobot 77757, 2026-12-22). A stateless Prisma wrapper: the
 * settings page and the mail render endpoint both read the same rows, so a saved text is in the very next confirmation.
 */
@Injectable()
export class WebshopLegalRepository {
  async rows(): Promise<StoredLegalText[]> {
    return prisma.webshopLegalText.findMany({
      select: { version: true, blockId: true, text: true, updatedAt: true },
    });
  }

  /** The rows in the shape the shared package reads (`WebshopLegalTexts`). */
  async texts(): Promise<WebshopLegalTexts> {
    const out: Record<string, Record<string, string>> = {};
    for (const row of await this.rows())
      (out[row.version] ??= {})[row.blockId] = row.text;
    return out as WebshopLegalTexts;
  }

  async save(input: {
    version: string;
    blockId: string;
    text: string;
    updatedByUserId: string | null;
  }): Promise<void> {
    const { version, blockId, text, updatedByUserId } = input;
    await prisma.webshopLegalText.upsert({
      where: { version_blockId: { version, blockId } },
      create: { version, blockId, text, updatedByUserId },
      update: { text, updatedByUserId },
    });
  }

  /** An empty text is no text: the row goes, and the block is the marked placeholder again. */
  async remove(version: string, blockId: string): Promise<void> {
    await prisma.webshopLegalText.deleteMany({ where: { version, blockId } });
  }
}

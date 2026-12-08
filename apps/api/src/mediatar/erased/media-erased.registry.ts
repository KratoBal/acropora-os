import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";

/** How long the erased ids are kept in memory before they are read again (a request taken in this process forgets them at once). */
export const ERASED_IDS_TTL_MS = 30_000;

/**
 * THE PICTURES ERASED ON A PERSON'S REQUEST (`MediaAssetErased`, task os-mediatar-eltunt-kepek PR 3a), as a set the library calls ask.
 * Every call of the OS to the library would ask the database otherwise (a search page asks up to fifty pictures), so the whole set is
 * kept for ERASED_IDS_TTL_MS; it is small (a request names a few pictures, and requests are rare). Two readings at once share one.
 */
@Injectable()
export class MediaErasedRegistry {
  private cached: { at: number; ids: ReadonlySet<string> } | null = null;
  private reading: Promise<ReadonlySet<string>> | null = null;

  async ids(): Promise<ReadonlySet<string>> {
    if (this.cached && Date.now() - this.cached.at < ERASED_IDS_TTL_MS)
      return this.cached.ids;
    if (this.reading) return this.reading;
    this.reading = this.read()
      .then((ids) => {
        this.cached = { at: Date.now(), ids };
        return ids;
      })
      .finally(() => {
        this.reading = null;
      });
    return this.reading;
  }

  async has(assetId: string): Promise<boolean> {
    return (await this.ids()).has(assetId);
  }

  /** A request was just taken in this process: the next question reads the set again. */
  forget(): void {
    this.cached = null;
  }

  protected async read(): Promise<ReadonlySet<string>> {
    const rows = await prisma.mediaAssetErased.findMany({
      select: { assetId: true },
    });
    return new Set(rows.map((row) => row.assetId));
  }
}

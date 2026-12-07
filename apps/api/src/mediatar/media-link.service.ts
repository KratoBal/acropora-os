import { Injectable, NotFoundException } from "@nestjs/common";
import type {
  MediaLibraryAsset,
  MediaLinkCreateInput,
  MediaLinkSubjectType,
  MediaLinkView,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient } from "./immich.client.js";
import {
  MediaLinkRepository,
  type MediaLinkRow,
} from "./media-link.repository.js";
import { httpFor } from "./mediatar.service.js";

/**
 * WHAT A PICTURE IS ATTACHED TO (Mediatar slice 3). The OS stores the library's asset id and the record's id; what the library says
 * about the picture is asked per list, never copied. Two promises: a link is only made to a picture the library has RIGHT NOW and a
 * record the OS has (so a typo or a deleted thing never becomes a link), and a link whose picture later disappears from the library
 * stays visible as `missing` (so nothing vanishes without a trace).
 */
@Injectable()
export class MediaLinkService {
  constructor(
    private readonly links: MediaLinkRepository,
    private readonly client: ImmichClient,
  ) {}

  async forSubject(
    subjectType: MediaLinkSubjectType,
    subjectId: string,
  ): Promise<MediaLinkView[]> {
    return this.views(await this.links.listBySubject(subjectType, subjectId));
  }

  async forAsset(assetId: string): Promise<MediaLinkView[]> {
    return this.views(await this.links.listByAsset(assetId));
  }

  /** `created` is false when the same picture was already on the same record: nothing changes, the existing link is returned. */
  async create(
    input: MediaLinkCreateInput,
    userId: string,
  ): Promise<{ view: MediaLinkView; created: boolean }> {
    const label = await this.subjectLabel(input.subjectType, input.subjectId);
    if (label === null)
      throw new NotFoundException({
        message: "the record is not in the OS",
        code: "subject_not_found",
      });
    // the library is asked BEFORE the row is written: a picture it does not have (or cannot confirm) is not linked
    let asset: MediaLibraryAsset;
    try {
      asset = await this.client.asset(input.assetId);
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
    const { row, created } = await this.links.create({
      assetId: input.assetId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      note: input.note?.trim() ? input.note.trim() : null,
      createdById: userId,
    });
    return {
      view: toView(row, label, asset, "ok"),
      created,
    };
  }

  async remove(id: string): Promise<void> {
    if (!(await this.links.remove(id)))
      throw new NotFoundException({
        message: "there is no such link",
        code: "not_found",
      });
  }

  private async subjectLabel(
    subjectType: MediaLinkSubjectType,
    subjectId: string,
  ): Promise<string | null> {
    // One kind today; a new kind is a new case here, and the compiler points at it. A new kind also needs its OWN right on the write
    // routes (`removeLink` checks `products.manage` only, correct while the product is the only kind): a user who may manage products
    // must not be able to detach a service photo.
    switch (subjectType) {
      case "PRODUCT":
        return this.links.productName(subjectId);
    }
  }

  private async views(rows: MediaLinkRow[]): Promise<MediaLinkView[]> {
    const names = await this.links.productNames(
      rows.filter((r) => r.subjectType === "PRODUCT").map((r) => r.subjectId),
    );
    return mapLimited(rows, LIBRARY_CONCURRENCY, async (row) => {
      const label =
        row.subjectType === "PRODUCT"
          ? (names.get(row.subjectId) ?? null)
          : null;
      try {
        const asset = await this.client.asset(row.assetId);
        return toView(row, label, asset, "ok");
      } catch (error) {
        // gone from the library is one answer, any other failure of the library (down, refused key, not set up) is another: a link is
        // never hidden for either. An error that is not the library's (a bug) is not turned into a state: it surfaces.
        if (!(error instanceof ImmichApiError)) throw error;
        const gone = error.code === "not_found";
        return toView(row, label, null, gone ? "missing" : "unavailable");
      }
    });
  }
}

/** At most this many asks of the library at once: a list of a hundred links must not become a hundred parallel requests to the NAS. */
const LIBRARY_CONCURRENCY = 5;

/** `map` with at most `limit` calls running at once; the results keep the order of the items, and the first failure rejects the whole. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runner = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, runner),
  );
  return results;
}

function toView(
  row: MediaLinkRow,
  subjectLabel: string | null,
  asset: MediaLibraryAsset | null,
  assetState: MediaLinkView["assetState"],
): MediaLinkView {
  return {
    id: row.id,
    assetId: row.assetId,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    subjectLabel,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByName,
    asset,
    assetState,
  };
}

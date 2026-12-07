import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  hasPermission,
  PERMISSIONS,
  type AuthenticatedUser,
  type MediaLibraryAsset,
  type MediaLibraryThumbnailSize,
  type MediaLinkCreateInput,
  type MediaLinkSubjectType,
  type MediaLinkView,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient, type MediaLibraryImage } from "./immich.client.js";
import { mayUseLinks } from "./media-link-access.js";
import {
  MediaLinkRepository,
  type MediaLinkRow,
} from "./media-link.repository.js";
import { mapLimited } from "./map-limited.js";
import { httpFor } from "./mediatar.service.js";

/**
 * WHAT A PICTURE IS ATTACHED TO (Mediatar slice 3, and the service records: task os-mediatar-szerviz-foto). The OS stores the library's
 * asset id and the record's id; what the library says about the picture is asked per list, never copied. Two promises: a link is only
 * made to a picture the library has RIGHT NOW and a record the OS has (so a typo or a deleted thing never becomes a link), and a link whose
 * picture later disappears from the library stays visible as `missing` (so nothing vanishes without a trace).
 *
 * WHO MAY DO WHAT DEPENDS ON THE KIND of the record the link names (`media-link-access.ts`, one place): the product by the product's rights,
 * the service ticket and the worksheet by the service rights AND only for the company's own staff. A person who may see the links of a
 * ticket but has no `mediatar.view` sees the pictures through the link (`thumbnail`), never the library.
 */
@Injectable()
export class MediaLinkService {
  constructor(
    private readonly links: MediaLinkRepository,
    private readonly client: ImmichClient,
  ) {}

  async forSubject(
    user: AuthenticatedUser,
    subjectType: MediaLinkSubjectType,
    subjectId: string,
  ): Promise<MediaLinkView[]> {
    this.require(user, subjectType, "read");
    return this.views(
      user,
      await this.links.listBySubject(subjectType, subjectId),
    );
  }

  /** The links of one picture, only of the kinds the caller may read (a library viewer does not learn which tickets a picture is on). */
  async forAsset(
    user: AuthenticatedUser,
    assetId: string,
  ): Promise<MediaLinkView[]> {
    const rows = await this.links.listByAsset(assetId);
    return this.views(
      user,
      rows.filter((row) => mayUseLinks(user, row.subjectType, "read")),
    );
  }

  /** `created` is false when the same picture was already on the same record: nothing changes, the existing link is returned. */
  async create(
    user: AuthenticatedUser,
    input: MediaLinkCreateInput,
  ): Promise<{ view: MediaLinkView; created: boolean }> {
    this.require(user, input.subjectType, "create");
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
      createdById: user.id,
    });
    return {
      view: toView(row, label, asset, "ok"),
      created,
    };
  }

  /** The right is the one of the link's KIND. A link that is not there and a link the caller may not detach answer the SAME 404. */
  async remove(user: AuthenticatedUser, id: string): Promise<void> {
    const row = await this.links.findById(id);
    if (!row || !mayUseLinks(user, row.subjectType, "remove"))
      throw noSuchLink();
    await this.links.remove(id);
  }

  /**
   * THE PICTURE THROUGH A LINK: the thumbnail of a linked picture, for whoever may READ links of that kind, with or without `mediatar.view`.
   * A link that is not there, and one the caller may not read (a partner with `service.view`, a person without `mediatar.view` on a
   * product link), answer the SAME 404: the answer does not say whether the link exists. The large preview is the library's: it needs
   * `mediatar.view`.
   */
  async thumbnail(
    user: AuthenticatedUser,
    id: string,
    size: MediaLibraryThumbnailSize,
  ): Promise<MediaLibraryImage> {
    const row = await this.links.findById(id);
    if (!row || !mayUseLinks(user, row.subjectType, "read")) throw noSuchLink();
    if (size !== "thumbnail" && !hasPermission(user, PERMISSIONS.MEDIATAR_VIEW))
      throw new ForbiddenException({
        message: "only the small picture is shown through a link",
        code: "forbidden",
      });
    try {
      return await this.client.thumbnail(row.assetId, size);
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }

  private require(
    user: AuthenticatedUser,
    kind: MediaLinkSubjectType,
    right: "read" | "create" | "remove",
  ): void {
    if (!mayUseLinks(user, kind, right))
      throw new ForbiddenException({
        message: "no right to the links of this kind of record",
        code: "forbidden",
      });
  }

  private async subjectLabel(
    subjectType: MediaLinkSubjectType,
    subjectId: string,
  ): Promise<string | null> {
    // A new kind is a new case here, and the compiler points at it (and at `media-link-access.ts`: its own right).
    switch (subjectType) {
      case "PRODUCT":
        return this.links.productName(subjectId);
      case "SERVICE_JOB":
        return this.links.serviceJobNumber(subjectId);
      case "WORKSHEET":
        return this.links.worksheetLabel(subjectId);
    }
  }

  private async views(
    user: AuthenticatedUser,
    rows: MediaLinkRow[],
  ): Promise<MediaLinkView[]> {
    const library = hasPermission(user, PERMISSIONS.MEDIATAR_VIEW);
    const idsOf = (kind: MediaLinkSubjectType) =>
      rows.filter((r) => r.subjectType === kind).map((r) => r.subjectId);
    const [products, jobs, sheets] = await Promise.all([
      this.links.productNames(idsOf("PRODUCT")),
      this.links.serviceJobNumbers(idsOf("SERVICE_JOB")),
      this.links.worksheetLabels(idsOf("WORKSHEET")),
    ]);
    const labelOf = (row: MediaLinkRow): string | null =>
      (row.subjectType === "PRODUCT"
        ? products
        : row.subjectType === "SERVICE_JOB"
          ? jobs
          : sheets
      ).get(row.subjectId) ?? null;
    return mapLimited(rows, LIBRARY_CONCURRENCY, async (row) => {
      const label = labelOf(row);
      try {
        const asset = await this.client.asset(row.assetId);
        return toView(row, label, library ? asset : throughALink(asset), "ok");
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

/**
 * WHAT A PERSON WITHOUT `mediatar.view` GETS OF A PICTURE (barracuda on #3283): the principle is "only the small picture", so the library's
 * own data stay in the library: the file name, the kind and the time (what a card needs) are kept; the place (city, country), the
 * description, the size and the dimensions are not sent. A library viewer gets everything, as before.
 */
function throughALink(asset: MediaLibraryAsset): MediaLibraryAsset {
  return {
    id: asset.id,
    type: asset.type,
    fileName: asset.fileName,
    mimeType: asset.mimeType,
    takenAt: asset.takenAt,
    width: null,
    height: null,
    durationMs: null,
    fileSizeBytes: null,
    city: null,
    country: null,
    description: null,
    isFavorite: false,
    isOffline: false,
  };
}

/** The one answer for a link that is not there and for one the caller may not touch. */
const noSuchLink = () =>
  new NotFoundException({
    message: "there is no such link",
    code: "not_found",
  });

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

/** At most this many asks of the library at once: a list of a hundred links must not become a hundred parallel requests to the NAS. */
const LIBRARY_CONCURRENCY = 5;

// the spec of the helper lives with the link list that first needed it; the helper itself is shared (the tag search asks the library the same way)
export { mapLimited };

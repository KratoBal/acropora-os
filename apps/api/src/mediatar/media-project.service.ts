import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import {
  MEDIA_PROJECT_FOLDERS,
  MEDIA_PROJECT_LIBRARY_FOLDERS,
  MEDIA_PROJECT_STATUSES,
  isMediaProjectMonth,
  mediaProjectCode,
  mediaProjectOfPath,
  mediaProjectRelativePath,
  mediaProjectTitle,
  mediaProjectTitleProblem,
  youtubeVideoId,
  type MediaAssetProjectView,
  type MediaProjectAssetPage,
  type MediaProjectCreateInput,
  type MediaProjectLibraryFolder,
  type MediaProjectCreateResult,
  type MediaProjectList,
  type MediaProjectStatus,
  type MediaProjectUpdateInput,
  type MediaProjectView,
} from "@acropora/types";

import { ImmichApiError } from "./immich-api.error.js";
import { ImmichClient, type MediaLibraryAssetSource } from "./immich.client.js";
import {
  MEDIA_PROJECTS_ROOT,
  type MediaProjectsRoot,
} from "./media-project.config.js";
import {
  MediaProjectRepository,
  type MediaProjectRow,
} from "./media-project.repository.js";
import { httpFor } from "./mediatar.service.js";

/**
 * THE VIDEO PROJECTS (task mediatar-projektek-s1): the register of one folder per video. The OS gives the code from the title and the
 * month, keeps the state, the hand-set "Luca's cut is done" and the YouTube id, and answers the folder's path on the NAS with the eleven
 * subfolder names. It writes NOTHING to the NAS: the folder is made by hand from what this answers (a later slice, on its own decision).
 *
 * The second save with the same code makes nothing: it answers the project that is there (`created: false`).
 *
 * SLICE 3: the project's renders and pictures come from the library (Immich's external library over the NAS folders, read only), told
 * by the file's path and nothing else: a file belongs to a project when it lies in `YYYY/code/<folder>/` exactly
 * (`mediaProjectOfPath`) AND the library read it from an external library (an upload is never a NAS project file). The library is asked
 * by the path to narrow the fetch; its match is loose, so every path is checked here again.
 */
@Injectable()
export class MediaProjectService {
  constructor(
    private readonly projects: MediaProjectRepository,
    @Inject(MEDIA_PROJECTS_ROOT)
    private readonly root: MediaProjectsRoot | null,
    private readonly library: ImmichClient,
  ) {}

  /** The active projects; `archived` asks for the archived ones only (an archived project is kept, not deleted, so its code stays taken). */
  async list(archived = false): Promise<MediaProjectList> {
    const rows = await this.projects.list(archived);
    return {
      rootConfigured: this.root !== null,
      projects: rows.map((row) => this.view(row)),
    };
  }

  async get(id: string): Promise<MediaProjectView> {
    const row = await this.projects.find(id);
    if (!row) throw notFound();
    return this.view(row);
  }

  async create(
    input: MediaProjectCreateInput,
    userId: string,
  ): Promise<MediaProjectCreateResult> {
    const title = checkedTitle(input.title);
    if (!isMediaProjectMonth(input.month))
      throw new BadRequestException({
        message: "the month is YYYY-MM",
        code: "invalid_month",
      });
    const code = mediaProjectCode(title, input.month);
    // the title and the month are checked above: a code is always made here
    if (!code)
      throw new InternalServerErrorException({
        message: "no code from a checked title and month",
        code: "project_code",
      });
    const there = await this.projects.findByCode(code);
    if (there) return { created: false, project: this.view(there) };
    const made = await this.projects.create({
      code,
      title,
      createdById: userId,
    });
    if (made) return { created: true, project: this.view(made) };
    // made by someone else between the check and the write: theirs is the answer
    const theirs = await this.projects.findByCode(code);
    if (!theirs)
      throw new InternalServerErrorException({
        message: "the project's code was taken, and no project has it",
        code: "project_conflict",
      });
    return { created: false, project: this.view(theirs) };
  }

  /** One page of a project folder's files in the library, newest first; only the files that lie exactly in this folder. */
  async assets(
    id: string,
    folder: MediaProjectLibraryFolder,
    page = 1,
    size = 50,
  ): Promise<MediaProjectAssetPage> {
    if (!(MEDIA_PROJECT_LIBRARY_FOLDERS as readonly string[]).includes(folder))
      throw new BadRequestException({
        message: `the library sees ${MEDIA_PROJECT_LIBRARY_FOLDERS.join(", ")}`,
        code: "invalid_folder",
      });
    const row = await this.projects.find(id);
    if (!row) throw notFound();
    const result = await this.ask(() =>
      this.library.searchByPath(
        `/${mediaProjectRelativePath(row.code)}/${folder}/`,
        page,
        size,
      ),
    );
    const items = result.items
      .filter((item) => lies(item, row.code, folder))
      .map((item) => item.asset);
    return {
      folder,
      items,
      skipped: result.items.length - items.length,
      total: result.total,
      totalIsExact: result.totalIsExact,
      page: result.page,
      nextPage: result.nextPage,
    };
  }

  /** Which project a library file belongs to, by its folder; null when it lies in no project folder (or was uploaded, not read from the NAS). */
  async projectOfAsset(assetId: string): Promise<MediaAssetProjectView | null> {
    const source = await this.ask(() => this.library.assetSource(assetId));
    if (source.libraryId === null) return null;
    const place = mediaProjectOfPath(source.originalPath);
    if (!place) return null;
    const row = await this.projects.findByCode(place.code);
    return {
      code: place.code,
      folder: place.folder,
      project: row
        ? { id: row.id, code: row.code, title: row.title, status: row.status }
        : null,
    };
  }

  async update(
    id: string,
    input: MediaProjectUpdateInput,
    userId: string,
  ): Promise<MediaProjectView> {
    if (
      input.title === undefined &&
      input.status === undefined &&
      input.cutDone === undefined &&
      input.youtube === undefined &&
      input.publishedRender === undefined &&
      input.archived === undefined
    )
      throw new BadRequestException({
        message:
          "nothing to change: a title, a state, the cut's mark, the YouTube video, the published render or the archiving",
        code: "invalid_project",
      });
    const changes = {
      ...(input.title === undefined
        ? {}
        : { title: checkedTitle(input.title) }),
      ...(input.status === undefined
        ? {}
        : { status: checkedStatus(input.status) }),
      ...(input.cutDone === undefined ? {} : { cutDone: input.cutDone }),
      ...(input.archived === undefined ? {} : { archived: input.archived }),
      ...(input.youtube === undefined
        ? {}
        : { youtubeVideoId: checkedYoutube(input.youtube) }),
      ...(input.publishedRender === undefined
        ? {}
        : {
            publishedRenderAssetId: await this.checkedRender(
              id,
              input.publishedRender,
            ),
          }),
    };
    const row = await this.projects.update(id, changes, userId);
    if (!row) throw notFound();
    return this.view(row);
  }

  /** Null clears the mark; an asset must lie in THIS project's `08_render` in the library (an erased one is not there: 404). */
  private async checkedRender(
    id: string,
    assetId: string | null,
  ): Promise<string | null> {
    if (assetId === null) return null;
    const row = await this.projects.find(id);
    if (!row) throw notFound();
    const source = await this.ask(() => this.library.assetSource(assetId));
    if (!lies(source, row.code, "08_render"))
      throw new BadRequestException({
        message:
          "the picture or video is not in this project's 08_render folder",
        code: "not_a_render_of_project",
      });
    return assetId;
  }

  /** A library call; the library's own errors answered as the Mediatár's routes answer them. */
  private async ask<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ImmichApiError) throw httpFor(error);
      throw error;
    }
  }

  private view(row: MediaProjectRow): MediaProjectView {
    const relativePath = mediaProjectRelativePath(row.code);
    return {
      id: row.id,
      code: row.code,
      title: row.title,
      status: row.status,
      month: row.code.slice(0, 7),
      relativePath,
      nasUrl: this.root ? `${this.root.url}/${relativePath}` : null,
      finderPath: this.root ? `${this.root.finderBase}/${relativePath}` : null,
      folders: MEDIA_PROJECT_FOLDERS,
      cutDone: row.cutDoneAt
        ? { at: row.cutDoneAt.toISOString(), byName: row.cutDoneByName }
        : null,
      youtubeVideoId: row.youtubeVideoId,
      youtubeUrl: row.youtubeVideoId
        ? `https://www.youtube.com/watch?v=${row.youtubeVideoId}`
        : null,
      publishedRenderAssetId: row.publishedRenderAssetId,
      archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}

/** The file lies in exactly this project folder, and the library read it from the NAS (an external library), not from an upload. */
function lies(
  source: MediaLibraryAssetSource,
  code: string,
  folder: string,
): boolean {
  if (source.libraryId === null) return false;
  const place = mediaProjectOfPath(source.originalPath);
  return place !== null && place.code === code && place.folder === folder;
}

/** The types' own check (the screen's dialog runs the same one), then the cleaned title. */
function checkedTitle(value: unknown): string {
  const problem = mediaProjectTitleProblem(value);
  if (problem)
    throw new BadRequestException({ message: problem, code: "invalid_title" });
  return mediaProjectTitle(value as string);
}

function checkedStatus(value: unknown): MediaProjectStatus {
  if (!(MEDIA_PROJECT_STATUSES as readonly unknown[]).includes(value))
    throw new BadRequestException({
      message: `the state is one of ${MEDIA_PROJECT_STATUSES.join(", ")}`,
      code: "invalid_project",
    });
  return value as MediaProjectStatus;
}

/** A link or an id, made an id; null clears it. */
function checkedYoutube(value: unknown): string | null {
  if (value === null) return null;
  const id = typeof value === "string" ? youtubeVideoId(value) : null;
  if (!id)
    throw new BadRequestException({
      message: "not a YouTube video: its link or its 11-character id",
      code: "invalid_youtube",
    });
  return id;
}

const notFound = () =>
  new NotFoundException({
    message: "there is no such project",
    code: "not_found",
  });

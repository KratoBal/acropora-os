import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from "@nestjs/common";
import {
  MEDIA_PROJECT_FOLDERS,
  MEDIA_PROJECT_STATUSES,
  isMediaProjectMonth,
  mediaProjectCode,
  mediaProjectRelativePath,
  mediaProjectTitle,
  mediaProjectTitleProblem,
  youtubeVideoId,
  type MediaProjectCreateInput,
  type MediaProjectCreateResult,
  type MediaProjectList,
  type MediaProjectStatus,
  type MediaProjectUpdateInput,
  type MediaProjectView,
} from "@acropora/types";

import {
  MEDIA_PROJECTS_ROOT,
  type MediaProjectsRoot,
} from "./media-project.config.js";
import {
  MediaProjectRepository,
  type MediaProjectRow,
} from "./media-project.repository.js";

/**
 * THE VIDEO PROJECTS (task mediatar-projektek-s1): the register of one folder per video. The OS gives the code from the title and the
 * month, keeps the state, the hand-set "Luca's cut is done" and the YouTube id, and answers the folder's path on the NAS with the eleven
 * subfolder names. It writes NOTHING to the NAS: the folder is made by hand from what this answers (a later slice, on its own decision).
 *
 * The second save with the same code makes nothing: it answers the project that is there (`created: false`).
 */
@Injectable()
export class MediaProjectService {
  constructor(
    private readonly projects: MediaProjectRepository,
    @Inject(MEDIA_PROJECTS_ROOT)
    private readonly root: MediaProjectsRoot | null,
  ) {}

  async list(): Promise<MediaProjectList> {
    const rows = await this.projects.list();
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

  async update(
    id: string,
    input: MediaProjectUpdateInput,
    userId: string,
  ): Promise<MediaProjectView> {
    if (
      input.title === undefined &&
      input.status === undefined &&
      input.cutDone === undefined &&
      input.youtube === undefined
    )
      throw new BadRequestException({
        message:
          "nothing to change: a title, a state, the cut's mark or the YouTube video",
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
      ...(input.youtube === undefined
        ? {}
        : { youtubeVideoId: checkedYoutube(input.youtube) }),
    };
    const row = await this.projects.update(id, changes, userId);
    if (!row) throw notFound();
    return this.view(row);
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
      createdByName: row.createdByName,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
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

import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { MediaVideoUploadState } from "@acropora/types";

/** One row of a video upload, in plain numbers (a BigInt column never leaves the store). */
export interface VideoUploadRow {
  id: string;
  userId: string;
  sizeBytes: number;
  chunkBytes: number;
  chunkCount: number;
  extension: string;
  lastModified: Date | null;
  state: MediaVideoUploadState;
  reservedBytes: number;
  reservedOn: string;
  assetId: string | null;
  failureCode: string | null;
  createdAt: Date;
  lastActivityAt: Date;
  processingStartedAt: Date | null;
  heartbeatAt: Date | null;
  finishedAt: Date | null;
}

/** Why a reservation was refused. */
export type VideoReserveRefusal =
  "ALREADY_RUNNING" | "BUSY" | "DAILY_QUOTA" | "NO_SPACE";

export class VideoReserveRefused extends Error {
  constructor(readonly refusal: VideoReserveRefusal) {
    super(refusal);
    this.name = "VideoReserveRefused";
  }
}

export interface VideoReserveInput {
  userId: string;
  sizeBytes: number;
  chunkBytes: number;
  chunkCount: number;
  extension: string;
  lastModified: Date | null;
  reservedBytes: number;
  reservedOn: string;
  now: Date;
  limits: { perUser: number; total: number; dailyBytes: number };
  /** The free bytes of the volume right now; the active reservations are taken off it inside the transaction. */
  freeBytes: number;
}

/**
 * THE DATABASE SIDE OF A VIDEO UPLOAD, behind an interface so the rules can be tested without a database (the SQL has its own integration spec,
 * which runs in the CI). Every method that takes a person reads the row by (id, userId): a row of another person is not found. Every state change
 * is a conditional UPDATE: the caller learns from the result whether it won.
 */
export abstract class MediaVideoUploadStore {
  /** Checks the limits and writes the row in ONE transaction under an advisory lock (the "two in all" and the daily bytes cannot race). */
  abstract reserve(input: VideoReserveInput): Promise<VideoUploadRow>;
  abstract findOwned(
    userId: string,
    id: string,
  ): Promise<VideoUploadRow | null>;
  abstract findActiveOf(userId: string): Promise<VideoUploadRow | null>;
  /** The person's newest FAILED upload whose reservation is not released yet (its chunks are still kept), or null. */
  abstract findKeptFailedOf(userId: string): Promise<VideoUploadRow | null>;
  /** ALL the person's FAILED uploads whose reservation is not released yet, the newest first. */
  abstract listKeptFailedOf(userId: string): Promise<VideoUploadRow[]>;
  abstract touch(id: string, now: Date): Promise<void>;
  /**
   * UPLOADING (or a FAILED with a restartable code) -> PROCESSING. True when this call won. A FAILED upload that starts again BECOMES active, so it goes
   * through the same locked check as a new one (`perUser`, `total`) and throws `VideoReserveRefused` when the person already has another active
   * upload or the places are taken: the partial unique index is only the backstop, and its error is a refusal, never a 500.
   */
  abstract startProcessing(
    userId: string,
    id: string,
    now: Date,
    limits: { perUser: number; total: number },
  ): Promise<boolean>;
  /** The folders of these finished uploads are gone: their disk reservation is released (a FAILED upload holds its chunks until then). */
  abstract release(ids: string[]): Promise<void>;
  abstract heartbeat(id: string, now: Date): Promise<void>;
  /** PROCESSING -> DONE or FAILED. True when the row was PROCESSING. */
  abstract finish(
    id: string,
    to: "DONE" | "FAILED",
    now: Date,
    detail: { assetId?: string; failureCode?: string },
  ): Promise<boolean>;
  /** UPLOADING or FAILED -> ABORTED. True when this call won. */
  abstract abort(userId: string, id: string, now: Date): Promise<boolean>;
  /** The sweeper's three rules; each returns the ids it changed. */
  abstract abandonUploading(before: Date, now: Date): Promise<string[]>;
  abstract failStaleProcessing(before: Date, now: Date): Promise<string[]>;
  abstract finishedBefore(before: Date): Promise<string[]>;
  /** The state of each id the database knows (an orphan folder has none). */
  abstract statesOf(ids: string[]): Promise<Map<string, MediaVideoUploadState>>;
}

function asRow(row: {
  id: string;
  userId: string;
  sizeBytes: bigint;
  chunkBytes: number;
  chunkCount: number;
  extension: string;
  lastModified: Date | null;
  state: MediaVideoUploadState;
  reservedBytes: bigint;
  reservedOn: string;
  assetId: string | null;
  failureCode: string | null;
  createdAt: Date;
  lastActivityAt: Date;
  processingStartedAt: Date | null;
  heartbeatAt: Date | null;
  finishedAt: Date | null;
}): VideoUploadRow {
  return {
    ...row,
    sizeBytes: Number(row.sizeBytes),
    reservedBytes: Number(row.reservedBytes),
  };
}

/**
 * The failures a person may restart with another `complete` while the chunks are still kept: the process that held the upload stopped, the library did not
 * answer in time or at all, or the video got in but not into the album (the same bytes sent again come back as `duplicate` and heal it). Every other failure
 * (`not_a_video`, `cleaner_failed`, `size_mismatch`, a refusal by the library) is final: the same file would fail the same way.
 */
export const VIDEO_RESTARTABLE_CODES = [
  "restart",
  "library_timeout",
  "library_unreachable",
  "album_failed",
];

/** The advisory lock key of the reservation step (one number for the whole feature). */
const RESERVE_LOCK_KEY = 7_414_201;
const ACTIVE: MediaVideoUploadState[] = ["UPLOADING", "PROCESSING"];

@Injectable()
export class PrismaMediaVideoUploadStore extends MediaVideoUploadStore {
  async reserve(input: VideoReserveInput): Promise<VideoUploadRow> {
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RESERVE_LOCK_KEY})`;
          // the rows whose folder may still be on the disk: the active ones, and a FAILED one until its chunks are cleaned up
          const holding = await tx.mediaVideoUpload.findMany({
            where: { state: { in: [...ACTIVE, "FAILED"] } },
            select: { userId: true, state: true, reservedBytes: true },
          });
          const active = holding.filter((row) => row.state !== "FAILED");
          if (
            active.filter((a) => a.userId === input.userId).length >=
            input.limits.perUser
          )
            throw new VideoReserveRefused("ALREADY_RUNNING");
          if (active.length >= input.limits.total)
            throw new VideoReserveRefused("BUSY");
          const today = await tx.mediaVideoUpload.aggregate({
            where: { userId: input.userId, reservedOn: input.reservedOn },
            _sum: { sizeBytes: true },
          });
          const used = Number(today._sum.sizeBytes ?? 0n);
          if (used + input.sizeBytes > input.limits.dailyBytes)
            throw new VideoReserveRefused("DAILY_QUOTA");
          const held = holding.reduce(
            (sum, a) => sum + Number(a.reservedBytes),
            0,
          );
          if (held + input.reservedBytes > input.freeBytes)
            throw new VideoReserveRefused("NO_SPACE");
          const created = await tx.mediaVideoUpload.create({
            data: {
              userId: input.userId,
              sizeBytes: BigInt(input.sizeBytes),
              chunkBytes: input.chunkBytes,
              chunkCount: input.chunkCount,
              extension: input.extension,
              lastModified: input.lastModified,
              reservedBytes: BigInt(input.reservedBytes),
              reservedOn: input.reservedOn,
              createdAt: input.now,
              lastActivityAt: input.now,
            },
          });
          return asRow(created);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
    } catch (error) {
      // the partial unique index is the backstop of the per-person rule
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new VideoReserveRefused("ALREADY_RUNNING");
      throw error;
    }
  }

  async findOwned(userId: string, id: string): Promise<VideoUploadRow | null> {
    const row = await prisma.mediaVideoUpload.findFirst({
      where: { id, userId },
    });
    return row ? asRow(row) : null;
  }

  async findActiveOf(userId: string): Promise<VideoUploadRow | null> {
    const row = await prisma.mediaVideoUpload.findFirst({
      where: { userId, state: { in: ACTIVE } },
    });
    return row ? asRow(row) : null;
  }

  async findKeptFailedOf(userId: string): Promise<VideoUploadRow | null> {
    const row = await prisma.mediaVideoUpload.findFirst({
      where: { userId, state: "FAILED", reservedBytes: { gt: 0n } },
      orderBy: { finishedAt: "desc" },
    });
    return row ? asRow(row) : null;
  }

  async listKeptFailedOf(userId: string): Promise<VideoUploadRow[]> {
    const rows = await prisma.mediaVideoUpload.findMany({
      where: { userId, state: "FAILED", reservedBytes: { gt: 0n } },
      orderBy: { finishedAt: "desc" },
    });
    return rows.map(asRow);
  }

  async touch(id: string, now: Date): Promise<void> {
    await prisma.mediaVideoUpload.updateMany({
      where: { id, state: "UPLOADING" },
      data: { lastActivityAt: now },
    });
  }

  async startProcessing(
    userId: string,
    id: string,
    now: Date,
    limits: { perUser: number; total: number },
  ): Promise<boolean> {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${RESERVE_LOCK_KEY})`;
        const row = await tx.mediaVideoUpload.findFirst({
          where: { id, userId },
        });
        if (!row) return false;
        if (row.state === "FAILED") {
          if (!VIDEO_RESTARTABLE_CODES.includes(row.failureCode ?? ""))
            return false;
          // a restart makes the row active: the same checks as a new upload
          const active = await tx.mediaVideoUpload.findMany({
            where: { state: { in: ACTIVE } },
            select: { userId: true },
          });
          if (
            active.filter((a) => a.userId === userId).length >= limits.perUser
          )
            throw new VideoReserveRefused("ALREADY_RUNNING");
          if (active.length >= limits.total)
            throw new VideoReserveRefused("BUSY");
        } else if (row.state !== "UPLOADING") return false;
        const result = await tx.mediaVideoUpload.updateMany({
          where: { id, userId, state: row.state },
          data: {
            state: "PROCESSING",
            processingStartedAt: now,
            heartbeatAt: now,
            lastActivityAt: now,
            failureCode: null,
            finishedAt: null,
          },
        });
        return result.count === 1;
      });
    } catch (error) {
      // the partial unique index is the backstop of the per-person rule: its error is a refusal, never a 500
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        throw new VideoReserveRefused("ALREADY_RUNNING");
      throw error;
    }
  }

  async release(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await prisma.mediaVideoUpload.updateMany({
      where: { id: { in: ids }, state: { in: ["DONE", "FAILED", "ABORTED"] } },
      data: { reservedBytes: 0n },
    });
  }

  async heartbeat(id: string, now: Date): Promise<void> {
    await prisma.mediaVideoUpload.updateMany({
      where: { id, state: "PROCESSING" },
      data: { heartbeatAt: now },
    });
  }

  async finish(
    id: string,
    to: "DONE" | "FAILED",
    now: Date,
    detail: { assetId?: string; failureCode?: string },
  ): Promise<boolean> {
    const result = await prisma.mediaVideoUpload.updateMany({
      where: { id, state: "PROCESSING" },
      data: {
        state: to,
        finishedAt: now,
        assetId: detail.assetId ?? null,
        failureCode: detail.failureCode ?? null,
      },
    });
    return result.count === 1;
  }

  async abort(userId: string, id: string, now: Date): Promise<boolean> {
    const result = await prisma.mediaVideoUpload.updateMany({
      where: { id, userId, state: { in: ["UPLOADING", "FAILED"] } },
      data: { state: "ABORTED", finishedAt: now, failureCode: "aborted" },
    });
    return result.count === 1;
  }

  async abandonUploading(before: Date, now: Date): Promise<string[]> {
    const stale = await prisma.mediaVideoUpload.findMany({
      where: { state: "UPLOADING", lastActivityAt: { lt: before } },
      select: { id: true },
    });
    const changed: string[] = [];
    for (const { id } of stale) {
      const result = await prisma.mediaVideoUpload.updateMany({
        where: { id, state: "UPLOADING", lastActivityAt: { lt: before } },
        data: { state: "ABORTED", finishedAt: now, failureCode: "abandoned" },
      });
      if (result.count === 1) changed.push(id);
    }
    return changed;
  }

  async failStaleProcessing(before: Date, now: Date): Promise<string[]> {
    const stale = await prisma.mediaVideoUpload.findMany({
      where: {
        state: "PROCESSING",
        OR: [
          { heartbeatAt: { lt: before } },
          { heartbeatAt: null, processingStartedAt: { lt: before } },
        ],
      },
      select: { id: true },
    });
    const changed: string[] = [];
    for (const { id } of stale) {
      const result = await prisma.mediaVideoUpload.updateMany({
        where: {
          id,
          state: "PROCESSING",
          OR: [
            { heartbeatAt: { lt: before } },
            { heartbeatAt: null, processingStartedAt: { lt: before } },
          ],
        },
        data: { state: "FAILED", finishedAt: now, failureCode: "restart" },
      });
      if (result.count === 1) changed.push(id);
    }
    return changed;
  }

  async finishedBefore(before: Date): Promise<string[]> {
    const rows = await prisma.mediaVideoUpload.findMany({
      where: {
        state: { in: ["DONE", "FAILED", "ABORTED"] },
        finishedAt: { lt: before },
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async statesOf(ids: string[]): Promise<Map<string, MediaVideoUploadState>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.mediaVideoUpload.findMany({
      where: { id: { in: ids } },
      select: { id: true, state: true },
    });
    return new Map(rows.map((row) => [row.id, row.state]));
  }
}

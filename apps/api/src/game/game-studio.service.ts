import { createHash, randomBytes } from "node:crypto";

import { HttpStatus, Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import {
  hasAllPermissions,
  permissionsWithOverrides,
  PERMISSIONS,
} from "@acropora/types";

import { GameAdminService } from "./game-admin.service.js";
import { GAME_GRAND_PRIZE_PICTURE_PATH } from "./game-grand-prize-picture.js";
import { gameError } from "./game.service.js";

export type StudioDrawTarget = {
  kind: "WEEKLY" | "CHRISTMAS";
  questionId?: string | null;
};

/** Who a valid studio key stands for: the key's id and the person who issued it (the draw runs in their name). */
export type StudioKeyHolder = { keyId: string; userId: string };

type LiveDraw = Awaited<ReturnType<GameAdminService["liveDraw"]>>;

const NO_CANDIDATES = "Nincs sorsolható nevező.";

const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/**
 * THE LIVE STUDIO'S DRAW (Balázs 2026-12-22): choose, read, start, over the existing `liveDraw` / `runLiveDraw`. The draw
 * logic is not repeated here. The answer is a CLOSED list of fields: no seed, no entrant, no full address, and no winner
 * before there is a draw. The one address form that goes out is the winner's MASKED one (`maskPublicEmail`, the form the
 * public winners' list and the draw page already show): Balázs 2026-12-23, it stands under the name in the studio.
 */
@Injectable()
export class GameStudioService {
  constructor(private readonly admin: GameAdminService) {}

  /** the test replaces them */
  database: Pick<
    typeof prisma,
    "gameQuestion" | "gameStudioKey" | "user" | "auditLog"
  > = prisma;
  now: () => Date = () => new Date();

  async draws() {
    const questions = await this.database.gameQuestion.findMany({
      orderBy: { opensAt: "asc" },
      select: { id: true },
    });
    const targets: StudioDrawTarget[] = [
      ...questions.map((q) => ({ kind: "WEEKLY" as const, questionId: q.id })),
      { kind: "CHRISTMAS" },
    ];
    const draws = [];
    for (const target of targets) draws.push(await this.draw(target));
    return { draws };
  }

  async draw(target: StudioDrawTarget) {
    return this.view(await this.admin.liveDraw(target));
  }

  /**
   * THE BUTTON: a repeat gives back the recorded result (`runLiveDraw`). Every press is logged BEFORE the draw, so a refused
   * one is on record too. A week without a single candidate is not drawn: the draw would be final and empty.
   */
  async start(
    target: StudioDrawTarget,
    holder: StudioKeyHolder,
    ipAddress: string,
  ) {
    await this.database.auditLog.create({
      data: {
        userId: holder.userId,
        action: "game.studio.draw",
        entityType: "GameStudioKey",
        entityId: holder.keyId,
        ipAddress,
        metadata: {
          kind: target.kind,
          questionId: target.questionId ?? null,
        },
      },
    });
    const before = await this.admin.liveDraw(target);
    if (!before.drawn && !before.blocked && before.candidates === 0)
      throw gameError(HttpStatus.CONFLICT, "NO_CANDIDATES", NO_CANDIDATES);
    return this.view(await this.admin.runLiveDraw(target, holder.userId));
  }

  private async view(live: LiveDraw) {
    const { drawn } = live;
    const blocked = drawn
      ? null
      : (live.blocked ?? (live.candidates === 0 ? NO_CANDIDATES : null));
    return {
      kind: live.kind,
      questionId: live.questionId,
      week: live.week,
      state: drawn
        ? ("drawn" as const)
        : blocked
          ? ("notYet" as const)
          : ("ready" as const),
      prizeName: live.prizeName,
      prizeImagePath: await this.prizeImagePath(live),
      candidates: live.candidates,
      tickets: live.tickets,
      blocked,
      drawId: drawn?.drawId ?? null,
      drawnAt: drawn?.drawnAt ?? null,
      ticket: drawn?.ticket ?? null,
      winnerName: drawn?.winnerName ?? null,
      winnerEmailMasked: drawn?.winnerEmailMasked ?? null,
    };
  }

  /**
   * The public picture route, only where it answers: the grand prize's own for the Christmas draw; for a week, a question
   * that has opened or the one that opens next.
   */
  private async prizeImagePath(live: LiveDraw): Promise<string | null> {
    if (live.kind === "CHRISTMAS") return GAME_GRAND_PRIZE_PICTURE_PATH;
    const { questionId, prizeImageId } = live;
    if (!questionId || !prizeImageId) return null;
    const question = await this.database.gameQuestion.findUnique({
      where: { id: questionId },
      select: { opensAt: true },
    });
    if (!question) return null;
    if (question.opensAt > this.now()) {
      const next = await this.database.gameQuestion.findFirst({
        where: { opensAt: { gt: this.now() } },
        orderBy: { opensAt: "asc" },
        select: { id: true },
      });
      if (next?.id !== questionId) return null;
    }
    return `/jatek/nyeremeny-kep/${encodeURIComponent(questionId)}`;
  }

  /**
   * The holder of a raw key, or null: unknown, revoked, expired, or issued by someone who is no longer active or may no
   * longer draw (the key never outlives its issuer's right).
   */
  async authenticate(rawKey: string): Promise<StudioKeyHolder | null> {
    const key = await this.database.gameStudioKey.findUnique({
      where: { tokenHash: hashKey(rawKey) },
    });
    const now = this.now();
    if (!key || key.revokedAt || key.expiresAt <= now) return null;
    const user = await this.database.user.findUnique({
      where: { id: key.createdById },
      select: {
        role: true,
        isActive: true,
        permissionOverrides: { select: { permission: true, effect: true } },
      },
    });
    if (!user?.isActive) return null;
    const permissions = permissionsWithOverrides(
      user.role,
      user.permissionOverrides,
    );
    if (
      !hasAllPermissions({ role: user.role, permissions }, [
        PERMISSIONS.GAME_MANAGE,
      ])
    )
      return null;
    await this.database.gameStudioKey.update({
      where: { id: key.id },
      data: { lastUsedAt: now },
    });
    return { keyId: key.id, userId: key.createdById };
  }

  /** The raw key leaves here once; only its hash is kept. */
  async createKey(input: { name: string; days: number }, userId: string) {
    const rawKey = `stk_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(
      this.now().getTime() + input.days * 24 * 60 * 60 * 1000,
    );
    const key = await this.database.gameStudioKey.create({
      data: {
        name: input.name,
        tokenHash: hashKey(rawKey),
        createdById: userId,
        expiresAt,
      },
    });
    await this.auditKey("game.studio.key.create", key.id, userId);
    return { id: key.id, name: key.name, expiresAt, key: rawKey };
  }

  async listKeys() {
    return this.database.gameStudioKey.findMany({
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        name: true,
        createdById: true,
        createdAt: true,
        expiresAt: true,
        lastUsedAt: true,
        revokedAt: true,
      },
    });
  }

  async revokeKey(id: string, userId: string) {
    const { count } = await this.database.gameStudioKey.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: this.now() },
    });
    if (count) await this.auditKey("game.studio.key.revoke", id, userId);
    return { revoked: count === 1 };
  }

  private async auditKey(action: string, keyId: string, userId: string) {
    await this.database.auditLog.create({
      data: {
        userId,
        action,
        entityType: "GameStudioKey",
        entityId: keyId,
      },
    });
  }
}

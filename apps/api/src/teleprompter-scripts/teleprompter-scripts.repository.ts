import { Injectable } from "@nestjs/common";
import { prisma } from "@acropora/database";
import type {
  TeleprompterScriptDetail,
  TeleprompterScriptInput,
  TeleprompterScriptSummary,
} from "@acropora/types";

/**
 * THE PROMPTER'S TEXTS (task os-sugo-hangkovetes). EVERY QUERY CARRIES THE OWNER: a row of another user is not found, it is not refused,
 * so a guessed id tells nothing about whether it exists.
 */
@Injectable()
export class TeleprompterScriptsRepository {
  async list(userId: string): Promise<TeleprompterScriptSummary[]> {
    const rows = await prisma.teleprompterScript.findMany({
      where: { userId },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      select: { id: true, title: true, updatedAt: true },
    });
    return rows.map((row) => ({
      ...row,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async count(userId: string): Promise<number> {
    return prisma.teleprompterScript.count({ where: { userId } });
  }

  async find(
    userId: string,
    id: string,
  ): Promise<TeleprompterScriptDetail | null> {
    const row = await prisma.teleprompterScript.findFirst({
      where: { id, userId },
      select: {
        id: true,
        title: true,
        body: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return row ? detail(row) : null;
  }

  async create(
    userId: string,
    input: TeleprompterScriptInput,
  ): Promise<TeleprompterScriptDetail> {
    const row = await prisma.teleprompterScript.create({
      data: { userId, title: input.title, body: input.body },
      select: {
        id: true,
        title: true,
        body: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return detail(row);
  }

  /** `updateMany` with the owner in the filter: another user's row is untouched, and the answer says nothing was found. */
  async update(
    userId: string,
    id: string,
    input: TeleprompterScriptInput,
  ): Promise<TeleprompterScriptDetail | null> {
    const { count } = await prisma.teleprompterScript.updateMany({
      where: { id, userId },
      data: { title: input.title, body: input.body },
    });
    return count === 0 ? null : this.find(userId, id);
  }

  async remove(userId: string, id: string): Promise<boolean> {
    const { count } = await prisma.teleprompterScript.deleteMany({
      where: { id, userId },
    });
    return count > 0;
  }
}

function detail(row: {
  id: string;
  title: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}): TeleprompterScriptDetail {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

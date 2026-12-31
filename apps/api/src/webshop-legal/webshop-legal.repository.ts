import { Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import type { WebshopLegalTexts, WebshopLegalVersions } from "@acropora/types";

/** One saved text: a legal version's one document. */
export interface StoredLegalText {
  readonly version: string;
  readonly blockId: string;
  readonly text: string;
  readonly updatedAt: Date;
}

/** One legal version the OS stores (the code's three are seeded by the migration). */
export interface StoredLegalVersion {
  readonly id: string;
  readonly label: string;
  readonly active: boolean;
  readonly firstUsedAt: Date | null;
  readonly createdAt: Date;
}

/** What a text save, a creation or an activation came to: the controller maps it to an answer. */
export type LegalWriteResult =
  "ok" | "unknown-version" | "locked" | "exists" | "incomplete";

/**
 * THE ORDER CONFIRMATION'S LEGAL TEXTS AND VERSIONS, as the settings page saves them (acrobot 77757, 77794, 77796, 2026-12-22). A stateless Prisma
 * wrapper: the settings page, the mail render endpoint and the active-version endpoint all read the same rows.
 *
 * THE LOCK IS TAKEN ON THE VERSION'S ROW (`SELECT ... FOR UPDATE`) by BOTH sides: a text save checks `firstUsedAt` and writes under the lock, and the
 * render endpoint stamps `firstUsedAt` under the same lock, so a save cannot slip in between "this version is still free" and "a confirmation went out with it".
 */
@Injectable()
export class WebshopLegalRepository {
  async rows(): Promise<StoredLegalText[]> {
    return prisma.webshopLegalText.findMany({
      select: { version: true, blockId: true, text: true, updatedAt: true },
    });
  }

  async versionRows(): Promise<StoredLegalVersion[]> {
    return prisma.webshopLegalVersion.findMany({
      select: {
        id: true,
        label: true,
        active: true,
        firstUsedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "asc" },
    });
  }

  /** The rows in the shape the shared package reads (`WebshopLegalTexts`). */
  async texts(): Promise<WebshopLegalTexts> {
    // no prototype: a version named like an object property must not write into `Object` itself
    const out: Record<string, Record<string, string>> = Object.create(null);
    for (const row of await this.rows())
      (out[row.version] ??= Object.create(null) as Record<string, string>)[
        row.blockId
      ] = row.text;
    return out as WebshopLegalTexts;
  }

  /** The versions the OS stores, as the shared package reads them (`WebshopLegalVersions`). */
  async versionLabels(): Promise<WebshopLegalVersions> {
    const out: Record<string, { label: string }> = Object.create(null);
    for (const row of await this.versionRows())
      out[row.id] = { label: row.label };
    return out;
  }

  /** The version the live checkout records now, or null. */
  async active(): Promise<StoredLegalVersion | null> {
    return (await this.versionRows()).find((v) => v.active) ?? null;
  }

  /**
   * A TEXT SAVE ON A FREE VERSION: under the version's row lock; a locked version (a confirmation has gone out with it) or an unknown one writes nothing.
   * `text === null` deletes the row.
   */
  async saveText(input: {
    version: string;
    blockId: string;
    text: string | null;
    updatedByUserId: string | null;
  }): Promise<LegalWriteResult> {
    const { version, blockId, text, updatedByUserId } = input;
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        { id: string; firstUsedAt: Date | null }[]
      >`SELECT "id", "firstUsedAt" FROM "WebshopLegalVersion" WHERE "id" = ${version} FOR UPDATE`;
      if (locked.length === 0) return "unknown-version";
      if (locked[0]!.firstUsedAt) return "locked";
      if (text === null)
        await tx.webshopLegalText.deleteMany({ where: { version, blockId } });
      else
        await tx.webshopLegalText.upsert({
          where: { version_blockId: { version, blockId } },
          create: { version, blockId, text, updatedByUserId },
          update: { text, updatedByUserId },
        });
      return "ok";
    });
  }

  /** A NEW VERSION, optionally with a copy of another version's texts; free (not used) and inactive. */
  async createVersion(input: {
    id: string;
    label: string;
    copyFrom: string | null;
    createdByUserId: string | null;
  }): Promise<LegalWriteResult> {
    return this.guardUniqueId(() => this.createVersionOnce(input));
  }

  /** The id is the primary key: a parallel creation of the same id loses on it (P2002), and that is "exists", not a 500. */
  private async guardUniqueId(
    run: () => Promise<LegalWriteResult>,
  ): Promise<LegalWriteResult> {
    try {
      return await run();
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        return "exists";
      throw error;
    }
  }

  private async createVersionOnce(input: {
    id: string;
    label: string;
    copyFrom: string | null;
    createdByUserId: string | null;
  }): Promise<LegalWriteResult> {
    const { id, label, copyFrom, createdByUserId } = input;
    return prisma.$transaction(async (tx) => {
      if (await tx.webshopLegalVersion.findUnique({ where: { id } }))
        return "exists";
      if (
        copyFrom &&
        !(await tx.webshopLegalVersion.findUnique({ where: { id: copyFrom } }))
      )
        return "unknown-version";
      await tx.webshopLegalVersion.create({
        data: { id, label, active: false, createdByUserId },
      });
      if (copyFrom) {
        const source = await tx.webshopLegalText.findMany({
          where: { version: copyFrom },
        });
        for (const row of source)
          await tx.webshopLegalText.create({
            data: {
              version: id,
              blockId: row.blockId,
              text: row.text,
              updatedByUserId: createdByUserId,
            },
          });
      }
      return "ok";
    });
  }

  /**
   * ACTIVATE A VERSION (the live checkout will record it): one active at a time, set in one transaction. The caller checks that the version is
   * complete and not the test shop's; here only the row's existence and the exclusivity.
   */
  async activate(id: string): Promise<LegalWriteResult> {
    /*
      The partial unique index (`WebshopLegalVersion_one_active_key`) is the invariant; the transaction below keeps the common case clean. Two parallel activations
      can still each clear a row the other has not committed: the second to commit loses on the index (P2002), and is retried once against the first's committed state.
    */
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.activateOnce(id);
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          continue;
        throw error;
      }
    }
  }

  private async activateOnce(id: string): Promise<LegalWriteResult> {
    return prisma.$transaction(async (tx) => {
      if (!(await tx.webshopLegalVersion.findUnique({ where: { id } })))
        return "unknown-version";
      await tx.webshopLegalVersion.updateMany({
        where: { active: true },
        data: { active: false },
      });
      await tx.webshopLegalVersion.update({
        where: { id },
        data: { active: true },
      });
      return "ok";
    });
  }

  /**
   * THE FIRST USE OF A VERSION, AND ITS TEXTS, UNDER ONE LOCK (barracuda, #3634). A live confirmation is rendered with the version's texts and the version is
   * locked because of it; if the texts were read before the lock and the stamp written after it, a save landing in between would leave the mail carrying the OLD text
   * while the version locks with the NEW one: exactly what the lock exists to prevent. So the row is locked FIRST, the version's texts are read inside the same
   * transaction, `ready` judges THEM (a version whose texts are not complete is not stamped: its confirmation is held, and holding must not lock it), and only then
   * is `firstUsedAt` set (idempotent). The caller renders with the returned texts. A version the table lacks (a code-known one without its seeded row) is created,
   * stamped, with the given label; two parallel creations meet on the primary key (P2002) and the loser retries against the winner's row.
   */
  async stampAndRead(
    id: string,
    label: string,
    ready: (texts: WebshopLegalTexts) => boolean,
  ): Promise<{ texts: WebshopLegalTexts; stamped: boolean }> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.stampAndReadOnce(id, label, ready);
      } catch (error) {
        if (
          attempt === 0 &&
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2002"
        )
          continue;
        throw error;
      }
    }
  }

  private async stampAndReadOnce(
    id: string,
    label: string,
    ready: (texts: WebshopLegalTexts) => boolean,
  ): Promise<{ texts: WebshopLegalTexts; stamped: boolean }> {
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; firstUsedAt: Date | null }[]
      >`SELECT "id", "firstUsedAt" FROM "WebshopLegalVersion" WHERE "id" = ${id} FOR UPDATE`;
      const saved = await tx.webshopLegalText.findMany({
        where: { version: id },
        select: { blockId: true, text: true },
      });
      const block: Record<string, string> = Object.create(null);
      for (const row of saved) block[row.blockId] = row.text;
      const texts: Record<string, Record<string, string>> = Object.create(null);
      texts[id] = block;
      const read = texts as WebshopLegalTexts;
      if (!ready(read)) return { texts: read, stamped: false };
      if (rows.length === 0)
        await tx.webshopLegalVersion.create({
          data: { id, label, active: false, firstUsedAt: new Date() },
        });
      else if (!rows[0]!.firstUsedAt)
        await tx.webshopLegalVersion.update({
          where: { id },
          data: { firstUsedAt: new Date() },
        });
      return { texts: read, stamped: true };
    });
  }
}

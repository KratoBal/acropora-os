import { Injectable, Logger } from "@nestjs/common";
import { type Prisma, Repository } from "@acropora/database";

/** Where the password was given: the three logins, or the person's own settings page. */
export type SignInClient = "web" | "mobile" | "ondemand" | "settings";

/** Address locks written in an hour, at most: made-up addresses must not fill the table. */
export const ADDRESS_LOCK_ROWS_PER_HOUR = 60;

/**
 * SIGN-INS IN THE AUDIT LOG: who signed in, when and from which client, and when the brake (`login-throttle.ts`) locked an account or an
 * address. One row per LOCK, never per attempt: the attempts come from outside, and must not be able to fill the table. The `Session` row
 * cannot answer the question later: it goes at logout, at a password change and after it has expired.
 *
 * NO ADDRESS: a colleague's address is personal data, and keeping it is a decision of its own. An account that does not exist gets no row (the
 * typed text could be anything, a password too).
 *
 * NEVER IN THE WAY: nothing here throws, and the caller does not wait. A sign-in goes through though its row could not be written; the log says it.
 */
@Injectable()
export class SignInAuditRepository extends Repository {
  private readonly logger = new Logger(SignInAuditRepository.name);
  private addressLocks = { since: 0, rows: 0 };
  now: () => number = Date.now;

  constructor() {
    super();
  }

  signedIn(userId: string, client: SignInClient): Promise<void> {
    return this.write({
      userId,
      action: "auth.signed-in",
      entityType: "User",
      entityId: userId,
      metadata: { client },
    });
  }

  /** `email`: as typed; looked up here, and written nowhere. */
  async accountLocked(email: string, client: SignInClient): Promise<void> {
    await this.quietly(async () => {
      const user = await this.database.user.findUnique({
        where: { email: email.trim().toLowerCase() },
        select: { id: true },
      });
      if (user)
        await this.create({
          action: "auth.account-locked",
          entityType: "User",
          entityId: user.id,
          metadata: { client },
        });
    });
  }

  async addressLocked(client: SignInClient): Promise<void> {
    const now = this.now();
    if (now - this.addressLocks.since >= 60 * 60_000)
      this.addressLocks = { since: now, rows: 0 };
    this.addressLocks.rows += 1;
    if (this.addressLocks.rows > ADDRESS_LOCK_ROWS_PER_HOUR) return;
    await this.write({
      action: "auth.address-locked",
      entityType: "SignIn",
      metadata: { client },
    });
  }

  private write(data: Prisma.AuditLogUncheckedCreateInput): Promise<void> {
    return this.quietly(() => this.create(data));
  }

  private async create(
    data: Prisma.AuditLogUncheckedCreateInput,
  ): Promise<void> {
    await this.database.auditLog.create({ data });
  }

  private async quietly(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      // the kind only: a database error can quote a value
      this.logger.error(
        `Sign-in audit row not written: ${error instanceof Error ? error.name : "UNKNOWN"}`,
      );
    }
  }
}

import type { Prisma } from "@acropora/database";

/**
 * EVERY LIVE SESSION OF ONE ACCOUNT, ENDED (B31: a changed password must not
 * leave the old one's sessions alive).
 *
 * Measured 2026-12-06: `POST /users/:id/password` replaced the hash and
 * wrote the audit row, but did not touch the `Session` table, so a password
 * changed BECAUSE it had leaked left the thief's session working for the
 * rest of its 8 hours (web) or 30 days, sliding (mobile).
 *
 * Both clients live in the one `Session` table (the mobile token only has a
 * `mobile_` prefix, no column of its own), so one delete covers the web
 * cookie session, the mobile bearer session and OnDemand's. The read-only assistant
 * sessions are the exception in HOW they end: their rows are kept
 * identifiable for audit (`SessionRepository.findActive` never deletes them),
 * so they are ended by setting their expiry to now, not by deleting.
 *
 * `keepTokenHash` spares ONE user session: the one a self-service password
 * change was sent from (the hash of its token, as `Session.tokenHash`). The
 * assistant sessions are never spared.
 *
 * It runs in the caller's transaction, so the new hash and the end of the old
 * sessions commit together or not at all.
 *
 * WHAT IT DOES NOT COVER: a login that already passed the OLD password check
 * and is only now issuing its session (scrypt is awaited before the session
 * is written) can still land one session after this has run. That window is
 * the length of one password check.
 */
export interface RevokedSessions {
  readonly user: number;
  readonly assistant: number;
}

export async function revokeUserSessions(
  tx: Pick<Prisma.TransactionClient, "session">,
  userId: string,
  now: Date = new Date(),
  keepTokenHash?: string,
): Promise<RevokedSessions> {
  const user = await tx.session.deleteMany({
    where: {
      userId,
      // every kind but the assistant's: a new one ends here by itself
      kind: { not: "ASSISTANT_READONLY" },
      // the session that asked for the change stays (a self-service change)
      ...(keepTokenHash && { NOT: { tokenHash: keepTokenHash } }),
    },
  });
  const assistant = await tx.session.updateMany({
    where: { userId, kind: "ASSISTANT_READONLY", expiresAt: { gt: now } },
    data: { expiresAt: now },
  });
  return { user: user.count, assistant: assistant.count };
}

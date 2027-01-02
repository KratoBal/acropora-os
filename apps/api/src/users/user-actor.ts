import type { Prisma } from "@acropora/database";
import type { UserRole } from "@acropora/types";

/**
 * THE RULES ARE ASKED INSIDE THE WRITING TRANSACTION, from the rows as they
 * stand then: both the person's role and the account's may have changed since
 * the page was opened. An unknown person has the least right there is.
 */
export async function actorRoleOf(
  tx: Prisma.TransactionClient,
  actorId: string,
): Promise<UserRole> {
  const actor = await tx.user.findUnique({
    where: { id: actorId },
    select: { role: true },
  });
  return actor?.role ?? "VIEWER";
}

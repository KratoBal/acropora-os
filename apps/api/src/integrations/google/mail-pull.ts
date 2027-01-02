import { prisma } from "@acropora/database";

/**
 * One mail's unexpected error must not keep the mails behind it out: the pull
 * goes on with the next one, and the caller ends the run with this error, so
 * the run is seen as failed. But when the database itself does not answer, no
 * mail can be stored: then the error is thrown here, and the run stops.
 */
export async function goOnAfter(error: unknown): Promise<void> {
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    throw error;
  }
}

/** What the log may say of an unexpected error: its kind, not its text. */
export function errorKind(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  const { code } = error as { code?: unknown };
  return typeof code === "string" ? `${error.name} ${code}` : error.name;
}

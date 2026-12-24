import { ApiError } from "@/lib/api/client";
import { refusedByServer } from "@/lib/api/lost-answer";

/**
 * THE IDEMPOTENCY KEY OF "a maintenance job from the contract" (karbantartási
 * felmérés S4/S7). The same key returns the job the server already made, so a
 * double click or a lost answer does not open a second job.
 */
export function newContractJobOperationId(): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `web-${random}`;
}

/**
 * KEEP THE KEY OR START A NEW ONE AFTER A FAILED ATTEMPT (`refusedByServer`).
 *
 *     lost answer   keep: the job may exist and the retry must find it, or
 *                   the server stopped half-way and the same key continues
 *     refused       new key: over the occasion limit, cancelled job, wrong
 *                   items; the old key would only repeat the refusal --
 *                   "Ez a karbantartási lap le van mondva" for good
 */
export function keepsContractJobOperationId(cause: unknown): boolean {
  return !refusedByServer(cause);
}

/**
 * THE SERVER SAID WHAT IT HAS MADE AND WHAT IT HAS NOT (card 7a4abe3a). The key is kept, as after a lost answer, but the outcome is not
 * unknown, and refreshing the page may be the way out the server's own sentence names: the "do not refresh" warning must not stand there.
 */
export function contractJobPartlyDone(cause: unknown): boolean {
  return cause instanceof ApiError && cause.code === "CONTRACT_JOB_PARTLY_DONE";
}

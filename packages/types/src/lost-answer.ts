/**
 * THE STATUSES THAT SAY THE SERVER REFUSED WHAT WAS ASKED, so nothing was recorded. Every other failure is a LOST ANSWER: the request may
 * have been recorded, and only the same one may be sent again, with its idempotency key. The reasons per status: the web's
 * `lib/api/lost-answer.ts`; the rule stands here because the partner portal needs it too.
 */
export function isRefusalStatus(status: number): boolean {
  return status === 400 || status === 409 || status === 422;
}

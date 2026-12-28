import { prisma } from "@acropora/database";

import { invoiceNumberKey } from "./external-billing-one-row.js";

/**
 * Which of these outgoing invoice numbers are CANCELLED by the row Számlázz.hu, eBIZ or NAV brought (`ExternalBillingDocument`).
 * An invoice mirrored from UNAS has no storno beside it in the OS, and UNAS does not say it either (33d62d78): only that row does.
 * The numbers come back as they were given; one cancelled row is enough where several sources have the number.
 */
export async function cancelledOutside(
  numbers: readonly string[],
): Promise<Set<string>> {
  if (numbers.length === 0) return new Set();
  const rows = await prisma.$queryRaw<{ key: string }[]>`
    SELECT DISTINCT upper(regexp_replace("documentNumber", '[[:space:]]', '', 'g')) AS "key"
    FROM "ExternalBillingDocument"
    WHERE "cancelled"
      AND upper(regexp_replace("documentNumber", '[[:space:]]', '', 'g'))
        = ANY(${[...new Set(numbers.map(invoiceNumberKey))]})`;
  const keys = new Set(rows.map((row) => row.key));
  return new Set(
    numbers.filter((number) => keys.has(invoiceNumberKey(number))),
  );
}

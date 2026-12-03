import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { prisma } from "@acropora/database";

import {
  compareLine,
  compareObserveWithManual,
  readObserveLog,
  summaryLine,
  type ManualReceipt,
} from "./webshop-transfer-pairing-compare.js";

/**
 * READ-ONLY: THE S5 OBSERVE LOG AGAINST THE MANUAL RECEIPTS (card d31a66a3; acrobot 64122). It reads the API's log (the `WEBSHOP-PAROSITAS`
 * lines of `WEBSHOP_TRANSFER_PAIRING_MODE=observe`) and the receipts people recorded by hand in the window, and prints one line per target and
 * a summary (`webshop-transfer-pairing-compare.ts` says what each category means). It writes nothing: no receipt, no mark, no mail, no shop call.
 *
 *   <api log> | node dist/orders/webshop-orders/webshop-transfer-pairing-compare.cli.js --since 2026-12-01 [--until 2026-12-08]
 *   node dist/orders/webshop-orders/webshop-transfer-pairing-compare.cli.js --since 2026-12-01 --log api.log
 *
 * `--since` is the day observe was switched on (the manual rows before it have no observation to meet); `--until` defaults to today. The log
 * should cover the same window: a manual row whose bank line came after the log ends shows as CSAK_KEZI. Nothing personal is printed: order
 * ids, proforma numbers, amounts, days, and the pairing's own review sentence.
 */
export function parseArguments(args: readonly string[]): {
  since: string;
  until: string;
  log: string;
} {
  const day = /^\d{4}-\d{2}-\d{2}$/;
  let since: string | null = null;
  let until = new Date().toISOString().slice(0, 10);
  let log = "-";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    const value = args[index + 1];
    if (arg === "--since" || arg === "--until") {
      if (!value || !day.test(value))
        throw new Error(`${arg} needs a day as YYYY-MM-DD`);
      if (arg === "--since") since = value;
      else until = value;
      index++;
    } else if (arg === "--log") {
      if (!value) throw new Error("--log needs a file path, or - for stdin");
      log = value;
      index++;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (!since)
    throw new Error("--since is required: the day observe was switched on");
  if (since > until) throw new Error("--since is after --until");
  return { since, until, log };
}

/** The receipts people recorded by hand whose money day is in the window: the whole-or-advance ones and the balances. */
async function manualReceipts(
  since: string,
  until: string,
): Promise<ManualReceipt[]> {
  const window = {
    source: "MANUAL" as const,
    receivedOn: {
      gte: new Date(`${since}T00:00:00.000Z`),
      lte: new Date(`${until}T00:00:00.000Z`),
    },
  };
  const select = {
    orderId: true,
    receivedOn: true,
    amount: true,
    currency: true,
  } as const;
  const [receipts, balances] = await Promise.all([
    prisma.webshopTransferReceipt.findMany({ where: window, select }),
    prisma.webshopBalanceReceipt.findMany({ where: window, select }),
  ]);
  const row =
    (target: ManualReceipt["target"]) =>
    (r: (typeof receipts)[number]): ManualReceipt => ({
      target,
      orderId: r.orderId,
      receivedOn: r.receivedOn.toISOString().slice(0, 10),
      amount: r.amount.toString(),
      currency: r.currency,
    });
  return [...receipts.map(row("proforma")), ...balances.map(row("balance"))];
}

async function main(): Promise<void> {
  const { since, until, log } = parseArguments(process.argv.slice(2));
  const text = readFileSync(log === "-" ? 0 : log, "utf8");
  const { outcomes, unreadLines } = readObserveLog(text);
  const manual = await manualReceipts(since, until);
  const { rows, counts } = compareObserveWithManual(outcomes, manual);
  for (const row of rows) console.log(compareLine(row));
  console.log(
    summaryLine({ rows, counts, unreadLines, outcomeLines: outcomes.length }),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main()
    .catch((error: unknown) => {
      console.error(
        `PAROSITAS-OSSZEVETES HIBA: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    })
    .finally(() => void prisma.$disconnect());

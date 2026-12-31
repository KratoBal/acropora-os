import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import * as copy from "./rules";

/**
 * THE PHONE'S COPY OF THE SOURCING RULES ANSWERS AS THE SHARED SOURCE DOES (task beszerzes-s3).
 *
 * The phone cannot import `packages/types` (outside the pnpm workspace, and `rootDir` is `src`), but Node runs a type-only
 * TypeScript file itself (type stripping), and `packages/types/src/sourcing-requests.ts` has no imports. So this spec runs
 * the SHARED source in a child process and compares its answers with the copy's: every table, and every function for
 * every status (the transition problem for every pair of statuses and four item shapes). A label, a step or a rule that
 * drifts on either side turns this red, not only a name.
 */
const SHARED = resolve("../../packages/types/src/sourcing-requests.ts");

const ITEM_SHAPES = [
  { quotedPrice: null, lostReason: null },
  { quotedPrice: 24000, lostReason: null },
  { quotedPrice: null, lostReason: "OTHER" },
  { quotedPrice: 24000, lostReason: "UNAVAILABLE" },
] as const;

type Rules = typeof copy;
type Shape = (typeof ITEM_SHAPES)[number];

/**
 * The same questions to both sides: this function runs here on the copy, and its compiled text runs in the child on the
 * shared module. It may use only its parameters (the child has nothing else).
 */
const ask = (rules: Rules, shapes: readonly Shape[]) => {
  const statuses = rules.SOURCING_ITEM_STATUSES;
  const per = (f: (status: (typeof statuses)[number]) => unknown) =>
    Object.fromEntries(statuses.map((status) => [status, f(status)]));
  const turns: Record<string, string> = {};
  for (const status of statuses)
    for (const overdue of [false, true])
      for (const stale of [false, true])
        turns[`${status}/${overdue}/${stale}`] = rules.sourcingItemTurn({
          status,
          overdue,
          stale,
        });
  const problems: Record<string, string | null> = {};
  for (const from of statuses)
    for (const to of statuses)
      shapes.forEach((shape, index) => {
        problems[`${from}>${to}#${index}`] = rules.sourcingTransitionProblem(
          from,
          to,
          shape,
        );
      });
  return {
    channels: rules.SOURCING_REQUEST_CHANNELS,
    channelLabels: rules.SOURCING_REQUEST_CHANNEL_LABELS,
    statuses,
    statusLabels: rules.SOURCING_ITEM_STATUS_LABELS,
    closed: rules.SOURCING_ITEM_CLOSED_STATUSES,
    lostReasons: rules.SOURCING_LOST_REASONS,
    lostReasonLabels: rules.SOURCING_LOST_REASON_LABELS,
    lostReasonChoices: rules.SOURCING_LOST_REASON_CHOICES,
    logKinds: rules.SOURCING_REQUEST_LOG_KINDS,
    turnsList: rules.SOURCING_TURNS,
    turnLabels: rules.SOURCING_TURN_LABELS,
    statusTurns: rules.SOURCING_STATUS_TURNS,
    stepActionLabels: rules.SOURCING_STEP_ACTION_LABELS,
    nextStepHints: rules.SOURCING_NEXT_STEP_HINTS,
    nextStatuses: per((status) => rules.sourcingItemNextStatuses(status)),
    nextStep: per((status) => rules.sourcingItemNextStep(status)),
    needsQuotedPrice: per((status) =>
      rules.sourcingStatusNeedsQuotedPrice(status),
    ),
    isClosed: per((status) => rules.isSourcingItemClosed(status)),
    turns,
    problems,
  };
};

function sharedAnswers(): unknown {
  const script = `
    const rules = await import(${JSON.stringify(`file://${SHARED}`)});
    const ask = ${ask.toString()};
    process.stdout.write(JSON.stringify(ask(rules, ${JSON.stringify(ITEM_SHAPES)})));
  `;
  const out = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--no-warnings",
      "--input-type=module",
      "-e",
      script,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

function copyAnswers(): unknown {
  // through JSON as the child's answer: `undefined` keys and array identity compare the same way
  return JSON.parse(JSON.stringify(ask(copy, ITEM_SHAPES)));
}

describe("a beszerzési szabályok telefonos másolata", () => {
  const shared = sharedAnswers() as Record<string, Record<string, unknown>>;

  it("POZITÍV KONTROLL: a közös forrás lefutott, és nem üres táblákat adott", () => {
    assert.equal(Object.keys(shared.statusLabels!).length, 9);
    // 9 x 9 pairs, four item shapes each
    const problems = Object.values(shared.problems!);
    assert.equal(problems.length, 9 * 9 * 4);
    assert.ok(problems.some((problem) => problem === null));
    assert.ok(
      problems.some(
        (problem) =>
          typeof problem === "string" && problem.includes("vevőnek mondott"),
      ),
    );
    assert.deepEqual(shared.nextStep!.LOST, "NEW");
  });

  it("minden táblára és minden állapotra ugyanazt feleli, mint a közös forrás", () => {
    const mine = copyAnswers() as Record<string, unknown>;
    for (const key of Object.keys(shared))
      assert.deepEqual(mine[key], shared[key], key);
    assert.deepEqual(Object.keys(mine).sort(), Object.keys(shared).sort());
  });
});

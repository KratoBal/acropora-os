/**
 * THE GIVEAWAY'S WEEKLY NOTICE: which weeks need a person now (card 31445d0f, task t-20261205-jatek-heti-jelzes, acrobot 66573).
 *
 * Pure decisions, no database and no network. Two cases, and nothing else:
 *   PRIZE_MISSING  the question opens within a day (or is open already) and has no prize. The rules (7.1) say the week's prize appears
 *                  together with the question, so a question that opens without one is a promise broken in public.
 *   DRAW_DUE       the question closed, it has at least one confirmed, right entry, and no weekly draw was run for it.
 *   REVIEW_DUE     the question closed, no entry is right yet, and doubtful free-text answers wait for a person (the review IS the task; a
 *                  week with only such answers must not stay silent). When the review makes a candidate, DRAW_DUE follows as its own notice.
 *
 * THE DRAW ITSELF STAYS WITH A PERSON, and this file is why nothing here draws: the rules (7.1, line 318 of `jogi-szovegek.ts`) say the
 * Organiser checks a doubtful free-text answer by hand before the draw, and the first draw of a week is final.
 */

export type GameWeekNoticeKind = "PRIZE_MISSING" | "DRAW_DUE" | "REVIEW_DUE";

/** A question opening within this many ms (or open already) with no prize is reported. */
export const GAME_PRIZE_LEAD_MS = 24 * 60 * 60_000;
/** A closed, undrawn week older than this is history (a week from before the giveaway's own run), not a task. */
export const GAME_DRAW_WINDOW_MS = 14 * 24 * 60 * 60_000;

export interface GameWeekNoticeQuestion {
  id: string;
  /** `2026-W49` */
  week: string;
  opensAt: Date;
  closesAt: Date;
  prizeName: string | null;
  /** a draw of kind WEEKLY exists for this question */
  hasWeeklyDraw: boolean;
  /** confirmed, right entries (what a draw would pick from); only read for a closed question */
  candidateCount: number;
  /**
   * DOUBTFUL ANSWERS WAITING FOR A PERSON: confirmed entries of a TEXT question that the automatic check did not accept and nobody decided on.
   * Only read for a closed, undrawn TEXT question; 0 otherwise (a wrong choice on a CHOICE question is not doubtful).
   */
  undecidedCount: number;
}

export interface GameWeekNotice {
  kind: GameWeekNoticeKind;
  questionId: string;
  week: string;
  title: string;
  body: string;
}

/** `2026-W49` -> `49. hét`; a key of another shape stays as it is. */
export function weekLabel(week: string): string {
  const match = /^\d{4}-W(\d{2})$/.exec(week);
  return match ? `${Number(match[1])}. hét` : week;
}

const WHERE = "Tartalom / Nyereményjáték";

export function gameWeekNotices(
  questions: readonly GameWeekNoticeQuestion[],
  now: Date,
): GameWeekNotice[] {
  const notices: GameWeekNotice[] = [];
  for (const question of questions) {
    const label = weekLabel(question.week);
    const open = question.closesAt.getTime() > now.getTime();
    if (open) {
      const opensIn = question.opensAt.getTime() - now.getTime();
      if (opensIn <= GAME_PRIZE_LEAD_MS && !question.prizeName?.trim())
        notices.push({
          kind: "PRIZE_MISSING",
          questionId: question.id,
          week: question.week,
          title: "Nyereményjáték: hiányzik a nyeremény",
          body: `${label}: nincs nyeremény megadva, és a kérdéssel egy időben meg kell jelennie. Beállítás: ${WHERE}.`,
        });
      continue;
    }
    const closedFor = now.getTime() - question.closesAt.getTime();
    if (closedFor > GAME_DRAW_WINDOW_MS || question.hasWeeklyDraw) continue;
    if (question.candidateCount > 0) {
      // with doubtful answers the review comes first, and the count says how much; without, the usual reminder that doubtful ones are read by hand
      const body =
        question.undecidedCount > 0
          ? `${label}: lezárt, még nincs sorsolva. ${question.undecidedCount} kétes válasz átnézésre vár, aztán sorsolás: ${WHERE}.`
          : `${label}: lezárt, még nincs sorsolva. Előbb a kétes válaszok átnézése, aztán sorsolás: ${WHERE}.`;
      notices.push({
        kind: "DRAW_DUE",
        questionId: question.id,
        week: question.week,
        title: "Nyereményjáték: sorsolás esedékes",
        body,
      });
    } else if (question.undecidedCount > 0) {
      // nobody is a candidate yet, and the person's review is exactly the task: say so instead of staying silent
      notices.push({
        kind: "REVIEW_DUE",
        questionId: question.id,
        week: question.week,
        title: "Nyereményjáték: kétes válaszok",
        body: `${label}: lezárt, ${question.undecidedCount} kétes válasz átnézésre vár. Átnézés, aztán sorsolás: ${WHERE}.`,
      });
    }
  }
  return notices;
}

/** A notice that is NOT due yet, with the time it becomes due (for the status read; nothing is sent from this). */
export interface GameWeekUpcoming {
  week: string;
  /**
   * PRIZE_MISSING: due `GAME_PRIZE_LEAD_MS` before the question opens, if it still has no prize then.
   * DRAW_OR_REVIEW_DUE: due at the close, IF a right entry (DRAW_DUE) or a doubtful answer (REVIEW_DUE) exists then.
   */
  kind: "PRIZE_MISSING" | "DRAW_OR_REVIEW_DUE";
  dueAt: Date;
}

/** What the scheduler will look at next, oldest first. The cases already due are `gameWeekNotices`'s, not these. */
export function upcomingWeekNotices(
  questions: readonly GameWeekNoticeQuestion[],
  now: Date,
): GameWeekUpcoming[] {
  const upcoming: GameWeekUpcoming[] = [];
  for (const question of questions) {
    if (question.closesAt.getTime() <= now.getTime()) continue;
    const leadAt = new Date(question.opensAt.getTime() - GAME_PRIZE_LEAD_MS);
    if (!question.prizeName?.trim() && leadAt.getTime() > now.getTime())
      upcoming.push({
        week: question.week,
        kind: "PRIZE_MISSING",
        dueAt: leadAt,
      });
    upcoming.push({
      week: question.week,
      kind: "DRAW_OR_REVIEW_DUE",
      dueAt: question.closesAt,
    });
  }
  return upcoming.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());
}

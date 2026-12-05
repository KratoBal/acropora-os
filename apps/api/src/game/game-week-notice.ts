/**
 * THE GIVEAWAY'S WEEKLY NOTICE: which weeks need a person now (card 31445d0f, task t-20261205-jatek-heti-jelzes, acrobot 66573).
 *
 * Pure decisions, no database and no network. Two cases, and nothing else:
 *   PRIZE_MISSING  the question opens within a day (or is open already) and has no prize. The rules (7.1) say the week's prize appears
 *                  together with the question, so a question that opens without one is a promise broken in public.
 *   DRAW_DUE       the question closed, it has at least one confirmed, right entry, and no weekly draw was run for it.
 *
 * THE DRAW ITSELF STAYS WITH A PERSON, and this file is why nothing here draws: the rules (7.1, line 318 of `jogi-szovegek.ts`) say the
 * Organiser checks a doubtful free-text answer by hand before the draw, and the first draw of a week is final.
 */

export type GameWeekNoticeKind = "PRIZE_MISSING" | "DRAW_DUE";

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
    if (
      closedFor <= GAME_DRAW_WINDOW_MS &&
      !question.hasWeeklyDraw &&
      question.candidateCount > 0
    )
      notices.push({
        kind: "DRAW_DUE",
        questionId: question.id,
        week: question.week,
        title: "Nyereményjáték: sorsolás esedékes",
        body: `${label}: lezárt, még nincs sorsolva. Előbb a kétes válaszok átnézése, aztán sorsolás: ${WHERE}.`,
      });
  }
  return notices;
}

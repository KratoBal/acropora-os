/**
 * THE CHRISTMAS GIVEAWAY'S RULES, AS PURE FUNCTIONS (card 31445d0f; Balázs, 2026-11-05; brief
 * exchange/jatek/brief-2026-11-05.md). The api decides correctness with these, the OS admin draws with these, and a draw
 * run again with the same seed and the same candidates picks the same winner, so it can be shown live on screen. No
 * Node or browser API: the package runs in both.
 */

export const GAME_QUESTION_TYPES = ["TEXT", "CHOICE"] as const;
export type GameQuestionType = (typeof GAME_QUESTION_TYPES)[number];

export interface GameOption {
  id: string;
  label: string;
}

/**
 * A free-text answer as it is compared (Balázs: case, accents and spaces do not matter): lower case, the Hungarian
 * and other Latin accents taken off (`ő` → `o`), every whitespace and punctuation mark removed.
 */
export function normalizeGameAnswer(answer: string): string {
  return answer
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * Whether an answer is one of the accepted ones. TEXT: compared normalized, against every accepted answer. CHOICE: the
 * chosen option's id, exactly. An empty accepted list accepts nothing (a question not set up yet draws no one).
 */
export function isGameAnswerCorrect(
  type: GameQuestionType,
  answer: string,
  accepted: readonly string[],
): boolean {
  if (type === "CHOICE") return accepted.includes(answer);
  const given = normalizeGameAnswer(answer);
  return (
    given.length > 0 &&
    accepted.some((one) => normalizeGameAnswer(one) === given)
  );
}

/** A plain e-mail check for the form; the address is stored trimmed and in lower case. */
export function normalizeGameEmail(email: string): string | null {
  const value = email.trim().toLowerCase();
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)
    ? value
    : null;
}

export interface GameDrawCandidate {
  email: string;
  /** weekly: 1; Christmas: the weeks with a confirmed, correct entry */
  weight: number;
}

/** A 32-bit hash of a string (xmur3): the seed of the generator. */
function seedOf(text: string): number {
  let h = 1779033703 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

/** One number in [0, 1) from a seed (mulberry32): the same seed gives the same number everywhere. */
function unitOf(seed: string): number {
  let t = (seedOf(seed) + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/**
 * THE DRAW: one winner from the candidates, each as many times in the hat as its weight. The candidates are put in
 * order by e-mail first, so the order they came from the database in does not matter; then the seed picks a point on
 * the line of their weights. Same seed, same candidates: same winner. Null when there is no one with a weight.
 */
export function drawGameWinner(
  candidates: readonly GameDrawCandidate[],
  seed: string,
): { winner: GameDrawCandidate; ticket: number; tickets: number } | null {
  return drawGameWinnerInOrder(
    candidates
      .slice()
      .sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0)),
    seed,
  );
}

/**
 * THE DRAW ON A KEPT LIST, IN ITS KEPT ORDER: what `drawGameWinner` does after its sort. A kept draw's candidates are
 * stored sorted already, so for them both give the same winner; once the players' data is erased (card bc0ca668) the
 * addresses are placeholders that no longer sort as the addresses did, and only the kept order can repeat the draw.
 */
export function drawGameWinnerInOrder(
  candidates: readonly GameDrawCandidate[],
  seed: string,
): { winner: GameDrawCandidate; ticket: number; tickets: number } | null {
  const weighted = candidates.filter(
    (c) => Number.isInteger(c.weight) && c.weight > 0,
  );
  const tickets = weighted.reduce((sum, c) => sum + c.weight, 0);
  if (tickets === 0) return null;
  const ticket = Math.floor(unitOf(seed) * tickets);
  let reached = 0;
  for (const candidate of weighted) {
    reached += candidate.weight;
    if (ticket < reached) return { winner: candidate, ticket, tickets };
  }
  return null;
}

/**
 * The Christmas draw's candidates: every e-mail with a confirmed, correct entry, weighted by the number of weeks it has
 * one in (Balázs: who plays more weeks is in the Christmas draw more times).
 */
export function christmasCandidates(
  entries: readonly { email: string; questionId: string }[],
): GameDrawCandidate[] {
  const weeks = new Map<string, Set<string>>();
  for (const entry of entries)
    weeks.set(
      entry.email,
      (weeks.get(entry.email) ?? new Set()).add(entry.questionId),
    );
  return [...weeks].map(([email, set]) => ({ email, weight: set.size }));
}

/**
 * THE WEEKLY TIME WINDOW OF THE RULES (task t-20261205-jatek-idoablak-jelzes; the rules: `apps/jatek/src/lib/jogi-szovegek.ts`,
 * section 2 "A játék időtartama"). Every round closes on SATURDAY AT 21:00, Hungarian local time, and the next one opens ONE HOUR
 * later (22:00): in that hour nobody can enter. The rules' table is text, approved word for word, so it is not generated from
 * this; `game-schedule.test.ts` reads the table and checks every row against these numbers, so the two cannot drift apart silently.
 */
/**
 * THE GRAND PRIZE, as the rules name it (jatek.acropora.hu, Játékszabályzat 7.2: "1 db Aquaforest AF Nano Tank akvárium."; task
 * os-jatek-fodij-nev, acrobot 70502). The Christmas draw has no question, so no prize field: the live draw page shows this under its title,
 * as a weekly draw shows its week's prize. A change of the prize is a change of the rules, and of this line.
 */
export const GAME_GRAND_PRIZE_NAME = "Aquaforest AF Nano Tank akvárium";

export const GAME_WEEK_SCHEDULE = {
  timeZone: "Europe/Budapest",
  /** 0 Sunday ... 6 Saturday */
  closeWeekday: 6,
  closeHour: 21,
  closeMinute: 0,
  /** the closed hour between a round's close and the next one's open */
  gapMinutes: 60,
} as const;

export type GameWindowProblemCode =
  | "CLOSES_BEFORE_OPENS"
  | "CLOSE_NOT_SATURDAY_21"
  | "OPEN_NOT_AFTER_GAP"
  | "OVERLAP";

export interface GameWindowProblem {
  code: GameWindowProblemCode;
  /** One sentence in Hungarian, with the local times, for the admin list. */
  text: string;
}

export interface GameWindowQuestion {
  id: string;
  week: string;
  opensAt: string | Date;
  closesAt: string | Date;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The local weekday, hour and minute of an instant, in the rules' time zone. */
function localClock(at: Date): {
  weekday: number;
  hour: number;
  minute: number;
} {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: GAME_WEEK_SCHEDULE.timeZone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "";
  return {
    weekday: WEEKDAYS.indexOf(part("weekday")),
    hour: Number(part("hour")),
    minute: Number(part("minute")),
  };
}

/** An instant as the admin reads it: Hungarian local date and time. */
export function gameLocalTime(at: string | Date): string {
  return new Intl.DateTimeFormat("hu-HU", {
    timeZone: GAME_WEEK_SCHEDULE.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

/**
 * WHERE A WEEK'S WINDOW DIFFERS FROM THE RULES, per question id (an id with no problem is not in the map). It only SAYS so: a save
 * is never refused on it (the organiser may have a reason, and a refused save would leave a week with no question at all).
 *
 *   CLOSES_BEFORE_OPENS    the window is empty or backwards
 *   CLOSE_NOT_SATURDAY_21  the close is not Saturday 21:00 local time
 *   OVERLAP                it opens before the previous week (by opening time) closes
 *   OPEN_NOT_AFTER_GAP     it does not open exactly one hour after the previous week's close (the first week: not on a Saturday
 *                          at 22:00 local time)
 *
 * Pure: the weeks are ordered by their opening time here, whatever order they come in.
 */
export function gameWindowProblems(
  questions: readonly GameWindowQuestion[],
): Map<string, GameWindowProblem[]> {
  const ordered = [...questions].sort(
    (a, b) => new Date(a.opensAt).getTime() - new Date(b.opensAt).getTime(),
  );
  const gapMs = GAME_WEEK_SCHEDULE.gapMinutes * 60 * 1000;
  const problems = new Map<string, GameWindowProblem[]>();
  const add = (id: string, problem: GameWindowProblem) =>
    problems.set(id, [...(problems.get(id) ?? []), problem]);

  ordered.forEach((question, index) => {
    const opens = new Date(question.opensAt);
    const closes = new Date(question.closesAt);
    if (closes.getTime() <= opens.getTime())
      add(question.id, {
        code: "CLOSES_BEFORE_OPENS",
        text: `A zárás (${gameLocalTime(closes)}) nem a nyitás (${gameLocalTime(opens)}) után van.`,
      });
    const close = localClock(closes);
    if (
      close.weekday !== GAME_WEEK_SCHEDULE.closeWeekday ||
      close.hour !== GAME_WEEK_SCHEDULE.closeHour ||
      close.minute !== GAME_WEEK_SCHEDULE.closeMinute ||
      closes.getUTCSeconds() !== 0 ||
      closes.getUTCMilliseconds() !== 0
    )
      add(question.id, {
        code: "CLOSE_NOT_SATURDAY_21",
        text: `A zárás ${gameLocalTime(closes)} (helyi idő); a szabályzat szerint szombat 21:00.`,
      });
    const previous = ordered[index - 1];
    if (previous) {
      const previousCloses = new Date(previous.closesAt);
      const expected = new Date(previousCloses.getTime() + gapMs);
      if (opens.getTime() < previousCloses.getTime())
        add(question.id, {
          code: "OVERLAP",
          text: `Átfedés: a nyitás (${gameLocalTime(opens)}) az előző hét (${previous.week}) zárása (${gameLocalTime(previousCloses)}) előtt van.`,
        });
      else if (opens.getTime() !== expected.getTime())
        add(question.id, {
          code: "OPEN_NOT_AFTER_GAP",
          text: `A nyitás ${gameLocalTime(opens)}; a szabályzat szerint az előző hét (${previous.week}) zárása után egy órával: ${gameLocalTime(expected)}.`,
        });
    } else {
      const open = localClock(opens);
      const openHour =
        GAME_WEEK_SCHEDULE.closeHour + GAME_WEEK_SCHEDULE.gapMinutes / 60;
      if (
        open.weekday !== GAME_WEEK_SCHEDULE.closeWeekday ||
        open.hour !== openHour ||
        open.minute !== GAME_WEEK_SCHEDULE.closeMinute
      )
        add(question.id, {
          code: "OPEN_NOT_AFTER_GAP",
          text: `A nyitás ${gameLocalTime(opens)}; a szabályzat szerint egy forduló szombaton ${openHour}:00-kor nyílik.`,
        });
    }
  });
  return problems;
}

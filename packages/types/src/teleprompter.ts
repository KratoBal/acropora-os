/**
 * THE TELEPROMPTER'S TEXT AND ITS VOICE FOLLOWING (task os-sugo-hangkovetes; Balázs, YouTube thread, 2026-12-07 19:24 UTC: "nekem a
 * hangos tetszene es iphonera es ipadre is"). Pure functions, no browser, no authentication: the web page uses them, and a later public or
 * ReefClub prompter can too (the "everything may become a public base" rule).
 *
 * THE TEXT FORMAT is the episodes' teleprompter.txt: "=== FEJEZET ===" headings, "[SZÜNET]" pauses, other bracketed lines are notes for the
 * speaker (not read out, not followed), one thought per line. Anything before the first heading is a preamble (a title, instructions): a
 * note too. A "# ..." line is a title.
 *
 * THE FOLLOWING: the speech recogniser gives back what it heard, often imperfectly (a suffix differs, an accent is lost, a number comes
 * as digits, a short word is dropped). `followSpeech` looks for the last words heard in a window around the current position, tolerant of
 * accents and suffixes, and moves the position only on a confident match; otherwise it stays (a wrong jump is worse than a late one).
 */

export type PrompterLineKind = "title" | "heading" | "text" | "pause" | "note";

export interface PrompterLine {
  kind: PrompterLineKind;
  text: string;
  /** For a text line: the index of its first word in `words`, and how many words it has; 0 words for every other kind. */
  firstWord: number;
  wordCount: number;
}

export interface PrompterWord {
  /** The normalised form (`normalizePrompterWord`), the one compared with the recogniser's words. */
  norm: string;
  line: number;
}

export interface PrompterScript {
  lines: PrompterLine[];
  words: PrompterWord[];
}

const PAUSE = /^\[\s*sz[üu]net\s*\]$/i;
/** The text of a "== Cím ==" line. Read by hand: the pattern for it took seconds on a long line of "=" and froze the page. */
function headingText(line: string): string | null {
  let start = 0,
    end = line.length;
  while (line[start] === "=") start++;
  if (start === line.length) return start >= 5 ? "=" : null;
  while (line[end - 1] === "=") end--;
  return start >= 2 && line.length - end >= 2
    ? line.slice(start, end).trim()
    : null;
}

/** Lower case, accents off (ő -> o, ű -> u), only letters and digits. "Kalcium-karbonát," -> "kalciumkarbonat". */
export function normalizePrompterWord(word: string): string {
  return word
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** The words of a spoken or written text, normalised; empty pieces (a lone dash, punctuation) are dropped. */
export function prompterWords(text: string): string[] {
  return text
    .split(/[\s–—-]+/)
    .map(normalizePrompterWord)
    .filter((word) => word.length > 0);
}

export function parsePrompterScript(source: string): PrompterScript {
  const lines: PrompterLine[] = [];
  const words: PrompterWord[] = [];
  let seenHeading = false;
  for (const raw of source.replace(/\r\n?/g, "\n").split("\n")) {
    const text = raw.trim();
    if (!text) continue;
    const heading = headingText(text);
    if (heading !== null) {
      seenHeading = true;
      lines.push({
        kind: "heading",
        text: heading,
        firstWord: words.length,
        wordCount: 0,
      });
      continue;
    }
    if (text.startsWith("#")) {
      lines.push({
        kind: "title",
        text: text.replace(/^#+\s*/, ""),
        firstWord: words.length,
        wordCount: 0,
      });
      continue;
    }
    if (PAUSE.test(text)) {
      lines.push({
        kind: "pause",
        text: "Szünet",
        firstWord: words.length,
        wordCount: 0,
      });
      continue;
    }
    if (!seenHeading || (text.startsWith("[") && text.endsWith("]"))) {
      lines.push({ kind: "note", text, firstWord: words.length, wordCount: 0 });
      continue;
    }
    const lineWords = prompterWords(text);
    const index = lines.length;
    lines.push({
      kind: "text",
      text,
      firstWord: words.length,
      wordCount: lineWords.length,
    });
    for (const norm of lineWords) words.push({ norm, line: index });
  }
  return { lines, words };
}

/**
 * Two words are the same spoken word when they are equal, when one is the other with a suffix (a shared stem of at least 4 letters
 * that covers most of the shorter one: "korallok" ~ "korall", "kalciumot" ~ "kalcium"), or, from 5 letters, when one letter differs
 * (a misheard vowel). Short words must be equal: "a", "az", "és" would match anything otherwise.
 */
export function prompterWordsMatch(heard: string, written: string): boolean {
  if (heard === written) return true;
  const shorter = Math.min(heard.length, written.length);
  if (shorter < 4) return false;
  let common = 0;
  while (common < shorter && heard[common] === written[common]) common++;
  if (common >= 4 && common >= Math.ceil(shorter * 0.75)) return true;
  return (
    shorter >= 5 &&
    Math.abs(heard.length - written.length) <= 1 &&
    editDistanceAtMostOne(heard, written)
  );
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a.length > b.length) return editDistanceAtMostOne(b, a);
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length === b.length) i++;
    j++;
  }
  return edits + (b.length - j) + (a.length - i) <= 1;
}

export interface FollowOptions {
  /** How many of the last heard words are compared (default 6). */
  tail?: number;
  /** How far back from the position a match may be (default 8 words): a repeated sentence. */
  back?: number;
  /** How far ahead (default 40 words): a skipped line or two. */
  ahead?: number;
  /**
   * How many words must match in order (default 2). A single heard word of 9+ letters is enough on its own, but only where it is the
   * only match in the window: a shorter one ("kalcium") is usually the episode's own subject and recurs everywhere, and a long subject
   * word ("magnéziumot") recurs too.
   */
  minMatches?: number;
}

export interface FollowResult {
  /** The index of the next word to read; equal to the input when nothing matched with confidence. */
  position: number;
  /** How many heard words matched at the chosen place (0: no move). */
  matched: number;
}

/**
 * Where the speaker is now: the heard words are aligned (in order, with gaps) against the script's words ending at each place of the
 * window, and the place with the most matches wins (the nearer one to the current position on a tie). The last heard word that is not a
 * short function word must itself match there: it is the anchor, so the position follows the speaker's latest word, not an earlier one.
 */
export function followSpeech(
  script: PrompterScript,
  position: number,
  heardText: string,
  options: FollowOptions = {},
): FollowResult {
  const tail = options.tail ?? 6;
  const back = options.back ?? 8;
  const ahead = options.ahead ?? 40;
  const minMatches = options.minMatches ?? 2;
  const words = script.words;
  const none = { position, matched: 0 };
  const heardAll = prompterWords(heardText);
  // the anchor: the last heard word of 3+ letters; what came after it (short words) is left out
  let anchorAt = heardAll.length - 1;
  while (anchorAt >= 0 && (heardAll[anchorAt]?.length ?? 0) < 3) anchorAt--;
  if (anchorAt < 0 || words.length === 0) return none;
  const heard = heardAll.slice(Math.max(0, anchorAt + 1 - tail), anchorAt + 1);
  const anchor = heard[heard.length - 1] as string;

  let best: { end: number; score: number } | null = null;
  let anchorHits = 0;
  const from = Math.max(0, position - back);
  const to = Math.min(words.length - 1, position + ahead);
  for (let end = from; end <= to; end++) {
    if (!prompterWordsMatch(anchor, (words[end] as PrompterWord).norm))
      continue;
    anchorHits++;
    const score = alignedMatches(heard, words, end);
    const better =
      !best ||
      score > best.score ||
      (score === best.score &&
        Math.abs(end - position) < Math.abs(best.end - position));
    if (better) best = { end, score };
  }
  if (!best) return none;
  // a lone long word moves only where it is the window's ONLY match (barracuda 68597): the episodes' own subjects ("magnéziumot",
  // "kalciumszint") are long and recur within a few lines, and a tie would go to the nearest, backwards too
  const enough =
    best.score >= minMatches ||
    (heard.length === 1 && anchor.length >= 9 && anchorHits === 1);
  return enough ? { position: best.end + 1, matched: best.score } : none;
}

/** The longest in-order match between the heard words and the script's words ending at `end` (the anchor matched there). */
function alignedMatches(
  heard: string[],
  words: PrompterWord[],
  end: number,
): number {
  const span = heard.length + 3;
  const start = Math.max(0, end - span + 1);
  const written = words.slice(start, end + 1).map((w) => w.norm);
  // LCS by dynamic programming: the sizes are a handful of words
  const rows = heard.length + 1;
  const cols = written.length + 1;
  const table: number[] = new Array(rows * cols).fill(0);
  for (let i = 1; i < rows; i++)
    for (let j = 1; j < cols; j++)
      table[i * cols + j] = prompterWordsMatch(
        heard[i - 1] as string,
        written[j - 1] as string,
      )
        ? (table[(i - 1) * cols + (j - 1)] as number) + 1
        : Math.max(
            table[(i - 1) * cols + j] as number,
            table[i * cols + (j - 1)] as number,
          );
  return table[rows * cols - 1] as number;
}

/** The line a word position falls on (the last line once the script is read through), or -1 for a script without words. */
export function prompterLineOf(
  script: PrompterScript,
  position: number,
): number {
  if (script.words.length === 0) return -1;
  const index = Math.min(Math.max(position, 0), script.words.length - 1);
  return (script.words[index] as PrompterWord).line;
}

/** The first word of the next text line after `line` (for "next line" on a pedal), or the end. */
export function prompterNextLineStart(
  script: PrompterScript,
  line: number,
): number {
  const next = script.lines.findIndex((l, i) => i > line && l.kind === "text");
  return next < 0
    ? script.words.length
    : (script.lines[next] as PrompterLine).firstWord;
}

/**
 * The first word of the text line before `line`, or 0. A line of punctuation alone ("…") has no word of its own, its `firstWord` is the
 * next line's: going back there would stand still.
 */
export function prompterPreviousLineStart(
  script: PrompterScript,
  line: number,
): number {
  for (let i = line - 1; i >= 0; i--) {
    const before = script.lines[i] as PrompterLine;
    if (before.kind === "text" && before.wordCount > 0) return before.firstWord;
  }
  return 0;
}

/**
 * THE VOICE GATE: THE FALLBACK FOLLOWING THAT DOES NOT NEED SPEECH RECOGNITION (acrobot 68660: on Balázs's iPhone Safari refused the
 * recogniser). It knows only THAT someone speaks, from the microphone's level, not what: the text moves at a set speed while the gate is
 * open and stops when it closes. Pure: the page feeds it a level (dBFS) and the time, and keeps the state.
 *
 * It must not flicker in the gaps between words, nor open on a cough: it opens when the level stays at or above the threshold for
 * `attackMs`, and closes only when it stays below the threshold minus `hysteresisDb` for `releaseMs`. Between the two thresholds it
 * keeps what it was.
 */
export interface VoiceGateOptions {
  /** dBFS: speech at a phone's microphone is roughly -35 to -20, a quiet room -60 to -50. */
  thresholdDb: number;
  /** How long the silence must last before the text stops (ms). */
  releaseMs: number;
  /** How long the level must stay up before the text starts (ms); default 150. */
  attackMs?: number;
  /** The closing threshold is this much lower than the opening one (dB); default 6. */
  hysteresisDb?: number;
}

export interface VoiceGateState {
  speaking: boolean;
  /** Since when the level has been at or above the threshold while closed; null when it is not. */
  aboveSince: number | null;
  /** Since when the level has been below the closing threshold while open; null when it is not. */
  belowSince: number | null;
}

export const VOICE_GATE_CLOSED: VoiceGateState = {
  speaking: false,
  aboveSince: null,
  belowSince: null,
};

export function voiceGateStep(
  state: VoiceGateState,
  levelDb: number,
  now: number,
  options: VoiceGateOptions,
): VoiceGateState {
  const attack = options.attackMs ?? 150;
  const closing = options.thresholdDb - (options.hysteresisDb ?? 6);
  if (!state.speaking) {
    if (levelDb < options.thresholdDb) return VOICE_GATE_CLOSED;
    const aboveSince = state.aboveSince ?? now;
    return now - aboveSince >= attack
      ? { speaking: true, aboveSince: null, belowSince: null }
      : { speaking: false, aboveSince, belowSince: null };
  }
  if (levelDb >= closing)
    return { speaking: true, aboveSince: null, belowSince: null };
  const belowSince = state.belowSince ?? now;
  return now - belowSince >= options.releaseMs
    ? VOICE_GATE_CLOSED
    : { speaking: true, aboveSince: null, belowSince };
}

/** The level of one block of samples (-1..1) in dBFS, the RMS; silence is -100, not -Infinity. */
export function samplesToDb(samples: ArrayLike<number>): number {
  if (samples.length === 0) return -100;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += (samples[i] as number) ** 2;
  const rms = Math.sqrt(sum / samples.length);
  return rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100;
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  followSpeech,
  normalizePrompterWord,
  parsePrompterScript,
  prompterLineOf,
  prompterNextLineStart,
  prompterPreviousLineStart,
  prompterWordsMatch,
} from "./teleprompter.js";

/**
 * What must fail: a heading, a pause or a note read as text (the voice would follow it); a suffix or a lost accent breaking the match;
 * a short function word ("a", "az") pulling the position anywhere; a jump on one weak word; a match far outside the window (a word that
 * recurs later in the script); a lost position when the recogniser drops a word or adds one.
 */
const SCRIPT = `KALCIUM - TELEPROMPTER (Balázs, otthon)
Egy sor egy gondolat. A [SZÜNET] jelnél állj meg, ott vágunk.

=== 1. MIÉRT FOGY A KALCIUM? ===

A kőkorallok folyamatosan építik a mészvázukat.
Ennek fő alkotóeleme a kalcium-karbonát.
De nem csak a kőkorallok használnak kalciumot.

[SZÜNET]

[CSAK HA LESZ ÖSSZESÍTETT ADAT:]
A mészvörösalgák és a kagylók is felhasználják.

=== 2. MENNYI A JÓ? ===

A természetes tengervízben nagyjából négyszázhúsz milligramm kalcium található.
A cél tehát nem a minél magasabb kalciumszint.`;

const script = parsePrompterScript(SCRIPT);
const wordAt = (text: string) =>
  script.words.findIndex((w) => w.norm === normalizePrompterWord(text));

describe("parsePrompterScript", () => {
  it("tells the preamble, the headings, the pauses and the notes from the text", () => {
    assert.deepEqual(
      script.lines.map((l) => l.kind),
      [
        "note",
        "note",
        "heading",
        "text",
        "text",
        "text",
        "pause",
        "note",
        "text",
        "heading",
        "text",
        "text",
      ],
    );
    assert.equal(script.lines[2]?.text, "1. MIÉRT FOGY A KALCIUM?");
    // only text lines have words: the preamble's "[SZÜNET]" mention and the bracketed note are not followed
    assert.equal(
      script.words.length,
      script.lines.reduce((n, l) => n + l.wordCount, 0),
    );
    assert.equal(
      script.lines
        .filter((l) => l.wordCount > 0)
        .every((l) => l.kind === "text"),
      true,
    );
  });

  it("normalises accents, case, punctuation and the hyphen of a compound", () => {
    assert.equal(normalizePrompterWord("Mészvázukat."), "meszvazukat");
    assert.equal(normalizePrompterWord("őrült-Űr"), "orultur");
    const line = script.lines[4];
    assert.deepEqual(
      script.words
        .slice(line!.firstWord, line!.firstWord + line!.wordCount)
        .map((w) => w.norm),
      ["ennek", "fo", "alkotoeleme", "a", "kalcium", "karbonat"],
    );
  });
});

describe("prompterWordsMatch", () => {
  it("takes a suffix, a lost accent and one misheard letter", () => {
    assert.equal(prompterWordsMatch("korallok", "korall"), true);
    assert.equal(prompterWordsMatch("kalciumot", "kalcium"), true);
    assert.equal(
      prompterWordsMatch(
        normalizePrompterWord("mészvázukat"),
        normalizePrompterWord("meszvazukat"),
      ),
      true,
    );
    assert.equal(prompterWordsMatch("folyamatosan", "folyamatossan"), true);
  });

  it("keeps short words strict and different stems apart", () => {
    assert.equal(prompterWordsMatch("a", "az"), false);
    assert.equal(prompterWordsMatch("es", "is"), false);
    assert.equal(prompterWordsMatch("kalcium", "kagylok"), false);
    assert.equal(prompterWordsMatch("magas", "magnezium"), false);
  });
});

describe("followSpeech", () => {
  it("moves to the word after the last heard one, through suffixes and lost accents", () => {
    const result = followSpeech(script, 0, "a kőkorallok folyamatosan építik");
    assert.equal(result.position, wordAt("epitik") + 1);
    assert.equal(result.matched >= 2, true);
  });

  it("survives a dropped word and an added one", () => {
    const at = wordAt("ennek");
    const result = followSpeech(
      script,
      at,
      "ennek a fő eleme kalcium karbonát",
    );
    assert.equal(result.position, wordAt("karbonat") + 1);
  });

  it("ignores trailing short words: the anchor is the last real word", () => {
    const result = followSpeech(script, 0, "folyamatosan építik a");
    assert.equal(result.position, wordAt("epitik") + 1);
  });

  it("does not move on a single weak word, nor on nothing it recognises", () => {
    assert.deepEqual(followSpeech(script, 3, "kalcium"), {
      position: 3,
      matched: 0,
    });
    assert.deepEqual(followSpeech(script, 3, "ma esik az eső"), {
      position: 3,
      matched: 0,
    });
    assert.deepEqual(followSpeech(script, 3, ""), { position: 3, matched: 0 });
  });

  it("one long, distinctive word is enough on its own", () => {
    const result = followSpeech(script, 0, "mészvázukat");
    assert.equal(result.position, wordAt("meszvazukat") + 1);
  });

  it("a lone long word that recurs in the window does not move (barracuda 68597)", () => {
    const recurring = parsePrompterScript(`=== 1 ===
A magnéziumot nem építi be.
Mégis a magnéziumot figyeljük.`);
    const hits = recurring.words.flatMap((w, i) =>
      w.norm === "magneziumot" ? [i] : [],
    );
    assert.deepEqual(hits, [1, 7]);
    // the speaker between the two (position 4): both are 3 words away, the old rule took the first, a jump back
    assert.deepEqual(followSpeech(recurring, 4, "magnéziumot"), {
      position: 4,
      matched: 0,
    });
    // with a word before it, the place is clear, as before
    assert.equal(followSpeech(recurring, 4, "mégis a magnéziumot").position, 8);
    // a long word that occurs once in the window still moves on its own
    assert.equal(followSpeech(recurring, 0, "figyeljük").position, 9);
  });

  it("stays inside the window: a sentence far ahead is not jumped to", () => {
    const result = followSpeech(script, 0, "magasabb kalciumszint", {
      ahead: 10,
    });
    assert.deepEqual(result, { position: 0, matched: 0 });
    const wide = followSpeech(script, 0, "magasabb kalciumszint", {
      ahead: 60,
    });
    assert.equal(wide.position, script.words.length);
  });

  it("prefers the nearer place when a phrase recurs", () => {
    // "a kőkorallok" occurs twice (lines 1 and 3): from the start the first one wins, from line 3 the second
    const first = followSpeech(script, 0, "a kőkorallok");
    const lineThree = script.lines[5]!.firstWord;
    const second = followSpeech(script, lineThree, "a kőkorallok");
    assert.equal(prompterLineOf(script, first.position - 1), 3);
    assert.equal(prompterLineOf(script, second.position - 1), 5);
  });
});

describe("line steps (the pedal)", () => {
  it("steps to the next and the previous text line, over pauses and notes", () => {
    const pausedAfter = 5; // the third text line; a pause and a note follow
    const next = prompterNextLineStart(script, pausedAfter);
    assert.equal(script.words[next]?.norm, "a");
    assert.equal(prompterLineOf(script, next), 8);
    assert.equal(
      prompterPreviousLineStart(script, 8),
      script.lines[5]!.firstWord,
    );
    assert.equal(prompterPreviousLineStart(script, 3), 0);
    assert.equal(prompterNextLineStart(script, 11), script.words.length);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { OCEAMO_ORGANIC_LINES } from "../../testing/oceamo-organic-icp-lines.fixture.js";
import { readOceamoLetter } from "./adapters/oceamo-letter.js";
import { readIcpLines } from "./icp-reading.js";
import { maskLetter } from "./lab-letter-mask.js";

/**
 * The letter's words and every name are invented; the SHAPE is the sample's (greeting, headings, bullets as table cells, a page
 * footer inside a paragraph, closing and signature).
 */
const LETTER = [
  "No action required | n.n | Not found",
  "Urgent need for action",
  "Hi Teszt,",
  "Thanks for the sample of Teszt's Próba tank!",
  "Targeted analysis",
  "Nothing was found above the limits. Mrs Tulajdonos asked about",
  "plasticisers, which are unremarkable.",
  "Non-targeted screening (NTS)",
  "Some compounds were identified:",
  "• | Invented substance: a compound whose origin",
  "is unclear.",
  "• | Other thing: from food.",
  "Traces of one more were seen too.",
  "Overall assessment and recommendations",
  "I recommend activated carbon and replacing it",
  "Advanced Reef Chemistry | – | Made in Austria | 7",
  "=== oldal vege ===",
  "regularly. Write to lab@example.test or call +43 650 1234567.",
  "Best regards,",
  "Aláíró",
  "Advanced Reef Chemistry | – | Made in Austria | 8",
];
const lines = [...OCEAMO_ORGANIC_LINES, ...LETTER];

describe("the laboratory's letter of an organic report", () => {
  it("keeps the body only, names and addresses masked, headings and bullets on their own lines", () => {
    assert.equal(
      readOceamoLetter(lines),
      [
        "Thanks for the sample of [név]'s [név] tank!",
        "Targeted analysis",
        "Nothing was found above the limits. Mrs [név] asked about plasticisers, which are unremarkable.",
        "Non-targeted screening (NTS)",
        "Some compounds were identified:",
        "• Invented substance: a compound whose origin is unclear.",
        "• Other thing: from food.",
        "Traces of one more were seen too.",
        "Overall assessment and recommendations",
        "I recommend activated carbon and replacing it regularly. Write to [e-mail] or call [telefonszám].",
      ].join("\n"),
    );
  });

  it("comes out of the reading with the report", () => {
    const outcome = readIcpLines(lines, { today: "2026-12-11" });
    assert.ok(outcome.ok);
    assert.match(outcome.report.organic!.letter!, /^Thanks for/);
    assert.doesNotMatch(outcome.report.organic!.letter!, /Teszt|Aláíró/);
  });

  it("is not taken without a greeting, a closing or the customer's field: the report is still read", () => {
    for (const without of [
      lines.filter((l) => l !== "Hi Teszt,"),
      lines.filter((l) => l !== "Best regards,"),
      lines.map((l) => l.replace("Customer:", "Client:")),
      OCEAMO_ORGANIC_LINES,
    ]) {
      assert.equal(readOceamoLetter(without), null);
      const outcome = readIcpLines(without, { today: "2026-12-11" });
      assert.ok(outcome.ok);
      assert.equal(outcome.report.organic!.letter, null);
    }
  });
});

describe("maskLetter", () => {
  const mask = (text: string, people: string[], places: string[] = []) =>
    maskLetter(text, { people, places });

  it("masks every word of a person, short ones too, and the whole name as one", () => {
    assert.equal(
      mask("Dear Jo Od: Jo Od, OD and Odd.", ["Jo Od"]),
      "Dear [név]: [név], [név] and Odd.",
    );
    assert.equal(
      mask("a sample of A. Kovács", ["A. Kovács"]),
      "a sample of [név]",
    );
    // an accented name beside a letter is not a part of another word
    assert.equal(mask("Éva és Évabella", ["Éva"]), "[név] és Évabella");
  });

  it("leaves a tank's ordinary words, masks its own ones and the whole name", () => {
    assert.equal(
      mask(
        "Your reef tank: Reef Tank Aurora, or just aurora.",
        [],
        ["Reef Tank Aurora"],
      ),
      "Your reef tank: [név], or just [név].",
    );
    assert.equal(mask("a reef tank", [], ["Reef Tank"]), "a reef tank");
  });

  it("keeps measured values and dates: only a number written as a phone's is one", () => {
    const text = "Below 0.05 µg/L on 2026-12-14, signal 1626164.4 counts.";
    assert.equal(mask(text, []), text);
    assert.equal(mask("06 30 123 4567", []), "[telefonszám]");
  });

  it("compares without accents, in both directions, and across composed and split letters", () => {
    const said = "Mr Kitalalt and Evo wrote.";
    assert.equal(mask(said, ["Kitalált Évő"]), "Mr [név] and [név] wrote.");
    assert.equal(
      mask("Mr Kitalált and Évő wrote.", ["Kitalalt Evo"]),
      "Mr [név] and [név] wrote.",
    );
    // the head's name split into letter and mark, the letter's composed, and the other way round
    assert.equal(
      mask("Dear Évő, hi.", ["Évő".normalize("NFD")]),
      "Dear [név], hi.",
    );
    assert.equal(
      mask("Dear Évő, hi.".normalize("NFD"), ["Évő"]),
      "Dear [név], hi.",
    );
    // the text around a mark stays as it was written
    assert.equal(
      mask("Árnyék, Évő és Evőkanál", ["Évő"]),
      "Árnyék, [név] és Evőkanál",
    );
    assert.equal(
      mask("Mueller, Muller and Müller; Søren as Soren.", ["Müller", "Søren"]),
      "[név], [név] and [név]; [név] as [név].",
    );
  });

  it("masks a phone written with points, and leaves a date and a small value written that way", () => {
    for (const phone of [
      "+43.650.123.45.67",
      "00 43 650 1234567",
      "06.30.123.4567",
      "06/30 123-4567",
    ])
      assert.equal(mask(`Call ${phone}.`, []), "Call [telefonszám].", phone);
    const text = "On 06.12.2026 it was 0.001234567 mg, +0.000123456 more.";
    assert.equal(mask(text, []), text);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cleanNameText } from "./name-text.js";

/**
 * A NÉV SZÖVEGE ÖSSZEVETÉS ELŐTT (kártya 2c24953c). MI PIROSÍT: ha a négy mért névben a nulla szélességű szóköz bent maradna; ha egy másik láthatatlan
 * formátum-karakter (összekötő, nem-összekötő, szó-összekötő, BOM, lágy kötőjel, irányjelölő) bent maradna; ha a nem törő szóköz vagy a dupla szóköz nem
 * egyetlen sima szóközzé válna; ha a betű, az ékezet vagy a kis-nagybetű változna (az összevetők maguk hajtogatnak); ha a szélső szóköz maradna.
 * A négy név a stage katalógus-másolatából való (a kártya "4" és "1" darabja: négy ZWSP, egy nem törő szóköz).
 */
const ZWSP = "​";

describe("cleanNameText: the four measured names", () => {
  it("a zero-width space after a hyphen is dropped, the rest of the name is as it was", () => {
    assert.equal(
      cleanNameText(`PlanktonPlus Phyto-${ZWSP}Mix 1000 ml`),
      "PlanktonPlus Phyto-Mix 1000 ml",
    );
    assert.equal(
      cleanNameText(
        `PlanktonPlus Phyto-${ZWSP}Red - Cyanobakteria ellen 1000 ml`,
      ),
      "PlanktonPlus Phyto-Red - Cyanobakteria ellen 1000 ml",
    );
    assert.equal(
      cleanNameText(`PlanktonPlus Phyto-${ZWSP}Spezialdünger 165 ml`),
      "PlanktonPlus Phyto-Spezialdünger 165 ml",
    );
    assert.equal(
      cleanNameText(`Tropic Marin Elimi-${ZWSP}Aiptas 50 ml`),
      "Tropic Marin Elimi-Aiptas 50 ml",
    );
  });

  it("the no-break space of the fifth measured name is a plain space", () => {
    assert.equal(
      cleanNameText("Protula bispiralis (Piros csőféreg)"),
      "Protula bispiralis (Piros csőféreg)",
    );
  });
});

describe("cleanNameText: what it drops and what it keeps", () => {
  it("every invisible format character goes, wherever it stands", () => {
    for (const [label, ch] of [
      ["zero-width space", "​"],
      ["zero-width non-joiner", "‌"],
      ["zero-width joiner", "‍"],
      ["word joiner", "⁠"],
      ["byte order mark", "﻿"],
      ["soft hyphen", "­"],
      ["left-to-right mark", "‎"],
      ["right-to-left mark", "‏"],
    ] as const) {
      assert.equal(
        cleanNameText(`Aqua${ch}forest 500${ch}ml`),
        "Aquaforest 500ml",
        label,
      );
      assert.equal(
        cleanNameText(`${ch}Aqua forest${ch}`),
        "Aqua forest",
        `${label} at the ends`,
      );
    }
  });

  it("a zero-width space between two words with no space beside it glues them (it carries no word break of its own)", () => {
    assert.equal(cleanNameText(`Reef${ZWSP}Salt`), "ReefSalt");
    // with a space beside it the two words stay two
    assert.equal(cleanNameText(`Reef${ZWSP} Salt`), "Reef Salt");
    assert.equal(cleanNameText(`Reef ${ZWSP}Salt`), "Reef Salt");
  });

  it("whitespace runs are one plain space and the ends are trimmed: a double space, a tab, a no-break space, a line break", () => {
    assert.equal(
      cleanNameText("Maxspect Gyre  XF-130"),
      "Maxspect Gyre XF-130",
    );
    assert.equal(cleanNameText("a\t  b\nc"), "a b c");
    assert.equal(
      cleanNameText("  Seachem Garlic Guard 500ml  "),
      "Seachem Garlic Guard 500ml",
    );
  });

  it("letters, accents, case and the Unicode form are left alone; a clean name, an empty text and a blank one come back as they are", () => {
    const clean = "Dr. Tim's Aquatics One & Only 100ml, Ötvözet-ÁRVÍZTŰRŐ";
    assert.equal(cleanNameText(clean), clean);
    // the decomposed form stays decomposed: each pairer folds the form its own way
    assert.equal(cleanNameText("é"), "é");
    assert.equal(cleanNameText(""), "");
    assert.equal(cleanNameText(` ${ZWSP} `), "");
  });
});

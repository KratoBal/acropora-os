import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { FeedPullDto } from "./feed-pull.dto.js";

/*
  A BEHÚZHATÓ SZÁMLASZÁM (acrobot 75381, 2026-12-16): az OS saját kötőjeles számalakja (E-CRPR-2026-40) eddig 400-at kapott, tehát a
  "Lekérés a Számlázz.hu-ból" épp a saját számláinkat nem húzta be. MI PIROSÍT: ha a régi (`ACRW-2026/00469`, `2026/00083`) vagy az OS
  alakja (`E-CRPR-2026-40`, `D-CRPR-9`, `CR-2026-7`) elutasul; ha szabad szöveg, kisbetű, szóköz, szám nélküli vagy túl hosszú érték átmegy.
*/
const errorsOf = async (numbers: unknown) =>
  (await validate(plainToInstance(FeedPullDto, { numbers, apply: false })))
    .length;

describe("FeedPullDto", () => {
  it("takes the Számlázz.hu series shape and the OS's own number shape", async () => {
    for (const good of [
      "ACRW-2026/00469",
      "2026/00083",
      "E-CRPR-2026-40",
      "D-CRPR-9",
      "CR-2026-7",
    ])
      assert.equal(await errorsOf([good]), 0, good);
  });

  it("refuses what is not a number", async () => {
    for (const bad of [
      "",
      "acrw-2026/1",
      "E CRPR 2026 40",
      "ABC-DEF",
      "--1",
      "2026; DROP TABLE x",
      `E-${"1".repeat(40)}`,
    ])
      assert.ok((await errorsOf([bad])) > 0, bad);
  });
});

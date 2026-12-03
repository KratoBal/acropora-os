import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * A KIADOTT MUNKALAP FELIRATA A PARTNER PORTÁLON (Balázs 2026-11-30 19:42 UTC: a munkalap-VAR-2026-019.pdf kétszer állt a „Munkalap
 * fényképei és fájljai" blokkban; acrobot döntése). A kettő kizárását a SZERVER végzi (egy verzióhoz csak az aláírt lap listázódik, ha van),
 * és annak tesztje az API-ban áll; ami ITT mérhető, a bekötés: a portál a közös felirat-függvényből kapja a feliratot, és a panel ki is
 * rajzolja. A portál oldalaira nincs komponens-teszt; egy hiányzó bekötés NÉMA (a lap „Aláírt" felirat nélkül áll, és semmi nem piroslik).
 *
 * MI PIROSIT: ha a munkalap-adatlap nem a közös `worksheetIssuedSheetLabel`-t hívja a dokumentumokra; ha a panel nem ír ki feliratot.
 */
const detail = readFileSync("src/components/worksheet-detail.tsx", "utf8");
const panel = readFileSync("src/components/document-panel.tsx", "utf8");

describe("a kiadott lap felirata a partner portálon", () => {
  it("az adatlap a közös felirat-függvényből adja, a panel kirajzolja", () => {
    assert.match(detail, /label: worksheetIssuedSheetLabel\(document\.type\)/);
    assert.match(panel, /label\?: string \| null/);
    assert.match(panel, /data-testid="dokumentum-felirat"/);
    assert.match(panel, /\{item\.label\}/);
  });
});

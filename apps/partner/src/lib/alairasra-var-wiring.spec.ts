import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * AZ ÖN ALÁÍRÁSÁRA VÁRÓ MUNKALAP A PARTNER PORTÁLON (kártya 6e2d07b0; Balázs 2026-11-30 19:39 UTC, a képén az Aláírás doboz alul, semleges
 * kártyaként állt). A portál oldalaira nincs komponens-teszt ebben az appban; a feltétel maga (`worksheetAwaitsMySignature`) a közös
 * csomagban áll, és ott mért. Ami ITT mérhető, az a bekötés: az a néma hiba, hogy a feltétel megvan, de az oldal nem hívja, és semmi nem
 * piroslik.
 *
 * MI PIROSIT: ha az adatlap nem a közös feltételt hívja a bejelentkezett felhasználó azonosítójával (saját, eltérő feltétel); ha a sáv nem
 * az oldal TETEJÉN áll (az adatlap fejléce előtt); ha a sáv gombja nem az aláírás dobozra ugrik, vagy a doboznak nincs azonosítója; ha a
 * doboz kerete nem a feltételtől függ; ha a lista sora nem kap címkét; ha a kapu (`alairhato`) a címzettre szűkülne (a partner többi
 * munkatársa nem tudna aláírni); ha a kezdőlap Teendőim listájából eltűnne az „Aláírásra váró munkalap" csoport.
 */
const detail = readFileSync("src/components/worksheet-detail.tsx", "utf8");
const list = readFileSync("src/components/worksheet-list.tsx", "utf8");
const overview = readFileSync(
  "../../packages/types/src/partner-overview.ts",
  "utf8",
);

describe("az Ön aláírására váró munkalap: bekötés", () => {
  it("az adatlap és a lista a közös feltételt hívja, a bejelentkezett felhasználó azonosítójával", () => {
    assert.match(detail, /worksheetAwaitsMySignature\(current, user\?\.id\)/);
    assert.match(list, /worksheetAwaitsMySignature\(worksheet, user\?\.id\)/);
  });

  it("a sáv az oldal tetején áll, a fejléc előtt, és az aláírás dobozra ugrik", () => {
    const band = detail.indexOf('data-testid="alairasra-var-sav"');
    assert.ok(band > 0);
    // a sáv az oldal gyökerének ELSŐ gyereke: a gyökér nyitása és a sáv között nincs más tartalom (a fejléc a sáv UTÁN jön)
    const rootStart = detail.lastIndexOf("<PilotThemeRoot", band);
    assert.ok(rootStart > 0);
    assert.ok(!detail.slice(rootStart, band).includes("VisszaLink"));
    assert.ok(detail.indexOf("<VisszaLink />", band) > band);
    assert.match(detail, /Ez a munkalap az Ön aláírására vár\./);
    assert.match(detail, /getElementById\("alairas"\)/);
    assert.match(detail, /id="alairas"/);
    assert.match(detail, /scrollIntoView/);
  });

  it("a doboz kerete a feltételtől függ, és a kapu nem szűkül a címzettre", () => {
    assert.match(detail, /enyem\s*\?\s*"[^"]*ring-2[^"]*"/);
    // a kapu továbbra is csak az állapotra és a kiküldés tényére néz
    assert.match(
      detail,
      /const alairhato =\s*current\.status === "AWAITING_SIGNATURE" &&\s*current\.sentForSignatureAt !== null;/,
    );
  });

  it("a lista sora címkét kap, és a Teendőim csoport megvan", () => {
    assert.match(list, /Aláírásra vár/);
    assert.match(overview, /WORKSHEET_SIGNATURE: "Aláírásra váró munkalap"/);
  });

  // Balázs 2026-11-30 (acrobot 63806): az EGÉSZ aláírás blokk kapjon halvány teal hátteret, a mezők maradjanak fehér hátteren, hogy olvashatók legyenek
  it("az aláírás doboz háttere is halvány teal, a feltételtől függően, és a mezők fehérek maradnak", () => {
    assert.match(
      detail,
      /<PilotCard className=\{enyem \? "!bg-pilot-aqua-50" : ""\}>/,
    );
    const kit = readFileSync("../../packages/ui/src/pilot-ui.tsx", "utf8");
    // a mezők saját, kifejezett fehér háttere: a kártya tónusa nem festi át őket
    assert.match(
      kit,
      /rounded-md bg-white px-3 py-1\.5 text-sm text-pilot-grey-900 ring-1 ring-pilot-grey-200/,
    );
    assert.match(
      kit,
      /readOnly \? "bg-pilot-grey-50 text-pilot-grey-400" : "bg-white"/,
    );
  });
});

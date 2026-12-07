import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * A MIGRÁCIÓK ELŐTAGJA EGYEDI (barracuda a #3279-en, 2026-12-07). A Prisma a migrációkat a KÖNYVTÁR NEVE szerint sorrendezi: két migráció egy
 * előtaggal a név többi része szerint áll sorba, tehát egy új migráció egy MÁR ALKALMAZOTT elé kerülhet, és a sorrend hamis lesz anélkül,
 * hogy bármi hibát jelezne (a Prisma így is lefuttatja). A #3279 és a #3276 egyszerre kapta a 20261207120000 előtagot, és ezt csak a review
 * fogta meg: erre addig nem volt őr.
 *
 * A KÉT DOLOG, AMIT EZ A TESZT MÉR: minden migráció neve 14 számjegyű előtaggal kezdődik, és az előtag egyedi. A három MÁR LÉTEZŐ ütközést
 * (alább) rögzíti, mert azok alkalmazva vannak, átnevezni nem lehet; EGY ÚJ ütközés piros. A rögzített lista csak szűkülhet.
 *
 * A HATÁRA (barracuda, ugyanaz a review): az egyediség NEM a sorrendet méri. Egy később beolvadó PR, amely EGYEDI, de a main utolsó migrációjánál
 * KORÁBBI előtagot választ, ugyanúgy egy már alkalmazott elé sorolódik, és ezt ez a teszt nem fogja meg: egy ága a mainnél régebbi
 * előtaggal, a mainnel még nem találkozva zöld. Ezt csak a beolvasztás előtti pillanat méri: az ág a mainre rebase-elve, az új migráció
 * előtagja a main utolsójánál NAGYOBB (a review kérdése: `ls prisma/migrations | tail`). A CI az `pnpm test` lépésben, a turbo `test` feladatán
 * keresztül futtatja ezt a csomagot (a `tsconfig.test.json` az src alatti `*.test.ts` fájlokat fordítja).
 */
const MIGRATIONS = readdirSync(
  new URL("../prisma/migrations/", import.meta.url),
  {
    withFileTypes: true,
  },
)
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

/** Az előtagok, amelyeken már a bevezetés előtt is két migráció osztozott: alkalmazva vannak, a névsorrendjük rögzített. */
const KNOWN_SHARED_PREFIXES: Readonly<Record<string, readonly string[]>> = {
  "20260904140000": [
    "20260904140000_drop_document_content_type_defaults",
    "20260904140000_worksheet_signer_source",
  ],
  "20261001000800": [
    "20261001000800_incoming_supplier_document_payee_mark",
    "20261001000800_nav_invoice_operation",
  ],
  "20261113130000": [
    "20261113130000_attendance_signed_sheet",
    "20261113130000_operations_log_entry_document",
  ],
};

/** Az előtag szerinti csoportok, ahol egynél több migráció van. */
export function sharedPrefixes(
  names: readonly string[],
): Record<string, string[]> {
  const byPrefix = new Map<string, string[]>();
  for (const name of names) {
    const prefix = name.slice(0, 14);
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), name]);
  }
  return Object.fromEntries(
    [...byPrefix].filter(([, list]) => list.length > 1),
  );
}

describe("a migrációk előtagja", () => {
  it("minden migráció neve 14 számjegyű előtaggal és aláhúzással kezdődik, és a könyvtár nem üres", () => {
    assert.ok(
      MIGRATIONS.length > 100,
      `csak ${MIGRATIONS.length} migrációt találtam`,
    );
    const bad = MIGRATIONS.filter((name) => !/^\d{14}_[a-z0-9_]+$/.test(name));
    assert.deepEqual(bad, []);
  });

  it("az előtag egyedi: csak a három régi, alkalmazott ütközés áll, új nem", () => {
    assert.deepEqual(sharedPrefixes(MIGRATIONS), KNOWN_SHARED_PREFIXES);
  });

  it("a kontroll: a függvény megtalál egy ütközést, és az egyedi listán üres a válasza", () => {
    assert.deepEqual(
      sharedPrefixes([
        "20261207120000_a",
        "20261207120000_b",
        "20261207130000_c",
      ]),
      { "20261207120000": ["20261207120000_a", "20261207120000_b"] },
    );
    assert.deepEqual(
      sharedPrefixes(["20261207120000_a", "20261207130000_c"]),
      {},
    );
  });
});

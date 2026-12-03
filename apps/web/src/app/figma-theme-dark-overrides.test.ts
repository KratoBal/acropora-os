import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * SÖTÉT MÓDBAN A BEÁGYAZOTT `@acropora/ui` KOMPONENSEK NE MARADJANAK
 * SÖTÉT SZÖVEG SÖTÉT ALAPON.
 *
 * === A MÉRT TÖRÉS (2026-09-24, ennek a körnek a saját mérésekor) ===
 *
 * A pilot oldalak (`pilot-aquarium-editor-page.tsx`,
 * `pilot-aquarium-water-values.tsx`, a `CustomerPicker`-en és a
 * `Pagination`-ön keresztül) a MEGLÉVŐ, KÖZÖS `@acropora/ui`
 * `ConfirmDialog`/`Button`/`FormField`/`Pagination` komponenseket ágyazzák
 * be, nem sajátot. Azok `bg-white`-ot viselnek, amit a
 * `[data-theme="dark"] .bg-white` szabály sötét felületre vált -- de a
 * SAJÁT `text-dusk-*` szövegszínüket ez a szabály NEM éri el, mert az egy
 * MÁSIK osztály. Enélkül sötét módban a doboz sötét, a szövege is sötét
 * marad: gyakorlatilag olvashatatlan.
 *
 * EZ A TESZT NEM SZÍNHELYESSÉGET MÉR (ahhoz valódi böngésző-motor kellene,
 * amit a happy-dom nem ad) -- azt méri, hogy a `figma-theme.css` TÉNYLEG
 * felülírja mindazt a `text-dusk-*` osztályt, amit a ténylegesen beágyazott
 * megosztott komponensek használnak. Ha valaha egy új `@acropora/ui`
 * komponens kerül be egy pilot oldalra egy MÁSIK `dusk-*` szövegszínnel,
 * ez az őrző NEM veszi észre -- az listát kézzel kell bővíteni, ugyanúgy,
 * ahogy ez a kör is kézzel derítette ki (lásd a fájl fejlécét).
 */
describe("figma-theme.css -- beágyazott közös komponensek sötét szövegszíne", () => {
  const css = readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "..",
      "..",
      "packages",
      "ui",
      "src",
      "figma-theme.css",
    ),
    "utf8",
  );

  // since the three text shades (500 / 700 / 900, card 8d07432d) the embedded components carry only these three
  const usedByEmbeddedComponents = [
    // ConfirmDialog: title/consequence/recovery; FormField label
    "dusk-900",
    // ConfirmDialog; Button "secondary" variant; Pagination page number
    "dusk-700",
    "dusk-500",
  ];

  it.each([...new Set(usedByEmbeddedComponents)])(
    'van [data-theme="dark"] felülírás a .text-%s osztályra',
    (shade) => {
      const pattern = new RegExp(
        `\\[data-theme="dark"\\]\\s*\\.text-${shade}\\s*\\{`,
      );
      expect(css).toMatch(pattern);
    },
  );

  it("a .bg-white felülírás is jelen van (ez viszi sötétbe a dobozokat)", () => {
    expect(css).toMatch(/\[data-theme="dark"\]\s*\.bg-white\s*\{/);
  });
});

/**
 * A `data-theme` ÉS A `.bg-white` LEHET UGYANAZON AZ ELEMEN, NEM CSAK
 * ŐS-LESZÁRMAZOTT VISZONYBAN.
 *
 * === A MÉRT TÖRÉS ===
 *
 * `app-shell.tsx` `<aside>`-je és `<header>`-je MINDKETTŐ saját magán
 * viseli a `data-theme={effectiveTheme}` attribútumot ÉS a `bg-white`
 * (illetve `bg-white/95`) osztályt. A leszármazott-szelektor
 * (`[data-theme="dark"] .bg-white`, szóközzel) ilyenkor NEM illeszkedik:
 * a CSS leszármazott-kombinátor két KÜLÖNBÖZŐ elemet követel, egy elem,
 * ami mindkettőt viseli, nem elégíti ki. Élesben ezért az oldalsáv és a
 * fejléc FEHÉR maradt sötét preferencia mellett, miközben a bennük álló
 * `<input>` (nyers cimke-szelektor, MÁR MŰKÖDÖTT) és a beágyazott
 * `UserMenu` lenyílója (VALÓDI leszármazott, MÁR MŰKÖDÖTT) helyesen
 * sötétedett -- Balázs 2026-09-25-i képernyőfotója pontosan ezt a
 * részleges képet mutatta.
 *
 * EZ A TESZT NEM SZÍNHELYESSÉGET MÉR (lásd a fájl fejlécét, ugyanaz a
 * happy-dom-határ) -- azt méri, hogy az ÖSSZETETT (szóköz NÉLKÜLI)
 * szelektor-alak IS jelen van a fájlban, a leszármazott-alak MELLETT, nem
 * helyette.
 */
describe("figma-theme.css -- a data-theme és a bg-white ugyanazon az elemen is", () => {
  const css = readFileSync(
    join(
      __dirname,
      "..",
      "..",
      "..",
      "..",
      "packages",
      "ui",
      "src",
      "figma-theme.css",
    ),
    "utf8",
  );

  it("van ÖSSZETETT (szóköz nélküli) felülírás a .bg-white osztályra", () => {
    expect(css).toMatch(/\[data-theme="dark"\]\.bg-white\s*\{/);
  });

  it("van ÖSSZETETT (szóköz nélküli) felülírás a bg-white/NN osztályokra", () => {
    expect(css).toMatch(/\[data-theme="dark"\]\[class\*="bg-white\\\/"\]\s*\{/);
  });

  /*
    KONTROLL: A LESZÁRMAZOTT-ALAK IS MEGMARAD -- enélkül ez a két állítás
    zölden maradna akkor is, ha valaki a leszármazott-szabályt tévedésből
    kicserélné az összetettre, ahelyett hogy MELLÉ tenné. A leszármazott
    forma a `pilot-ui.tsx`/pilot oldalak (data-theme egy KÜLÖN gyökér
    div-en, bg-white a TARTALOM elemein) esetére kell, ezt nem szabad
    elveszíteni.
  */
  it("KONTROLL: a leszármazott (szóközös) alak is megmarad mindkettőn", () => {
    expect(css).toMatch(/\[data-theme="dark"\]\s+\.bg-white\s*\{/);
    expect(css).toMatch(
      /\[data-theme="dark"\]\s+\[class\*="bg-white\\\/"\]\s*\{/,
    );
  });
});

/**
 * A METAADAT OSSZEFESULESE: MI A MIENK, ES MI NEM.
 *
 * === MIERT MOST, ES MIERT NEM KESOBB ===
 *
 * A vetites eddig a TELJES metaadat-objektumot kikuldte, kizarolag a sajat
 * kulcsaival, es a cel oldalon a mezot CSERE-szemantikajunak hittuk (lasd
 * lent: ez hamis volt, a cel oldal osszefesul). Vagyis minden
 * kulcs, amit valaki a Medusa feluleten kezzel hozzaadott, egy futassal
 * csendben eltunt. A vedelem, ami eddig allt, KIZAROLAG az "egyaltalan nincs
 * mondanivalonk" esetre szolt: ha egyetlen kulcsunknak volt erteke, az egesz
 * objektum kiment.
 *
 * Ez eddig elviselheto volt (a bolt oldalan alig van adat). A `unique_piece`
 * jelzo bekotese viszont MEGSZUNTETI ezt a mentseget: attol kezdve a WYSIWYG
 * termekeknel MINDIG lesz mondanivalonk, tehat a vedelem soha nem sul el, es a
 * feluliras allandova valik. Ezert kerul ez a modul ugyanabba a korbe.
 *
 * === AZ OSSZEFESULES NEM ELMARADT VOLT, HANEM SZERKEZETILEG LEHETETLEN ===
 *
 * Merve 2026-09-04: a vetites SOHA nem olvasta vissza a cel oldali metaadatot
 * (harom `.metadata` olvasas van a mappaban, mind a harom a sajat
 * `ExternalReference` sorunkon). Nem egy elfelejtett spread hianyzott, hanem
 * egy LEKERDEZES. Aki csak a tunetet latja, spreadet irna, es semmi nem
 * valtozna -- nincs mibol osszefesulni.
 *
 * === A SZABALY, ES AZ ARA, KIMONDVA ===
 *
 * A MI kulcsaink (a lenti elotag-lista) tekinteteben a vetites a GAZDA:
 * ami a mostani futasban nem szerepel, az a cel oldalrol is ELTUNIK. Minden
 * mas kulcs erintetlen marad.
 *
 * Ennek KET kovetkezmenye van, es a masodik nem melleklet:
 *
 *   1. Egy termek, ami KIKERUL a WYSIWYG kategoriabol, elveszti a jelzot --
 *      enelkul a lapjan orokre "Eladva" allna. Ez a szabaly ERTELME.
 *   2. Ha valaki a Medusa feluleten atir egy MI kulcsunkat (peldaul a
 *      `seo_title` erteket), azt a kovetkezo futas visszaallitja. Ez nem
 *      mellekhatas, hanem ugyanannak a dontesnek a masik oldala: ezeknek a
 *      kulcsoknak a gazdaja az OS.
 *
 * Amit ez NEM tesz: nem talalgat. Egy ismeretlen kulcsrol nem dontjuk el, hogy
 * "valoszinuleg a mienk volt" -- ha nem illik az elotagra, marad.
 *
 * === A CEL OLDAL OSSZEFESUL, NEM CSEREL (merve 2026-10-08) ===
 *
 * A fenti "CSERE-szemantika" feltevese HAMIS volt. A Medusa 2.20.1 termek-
 * repository-ja (`@medusajs/product` `repositories/product.js`, `deepUpdate`)
 * a kuldott metaadatot `mergeMetadata`-val fesuli ossze a meglevovel: a
 * HIANYZO kulcs MEGMARAD, es egy kulcsot csak az URES SZOVEG (`""`) torol.
 *
 * Ezert egy levett sajat kulcs eddig soha nem tunt el (PR 9 stage-meres: a
 * `acropora_images` a #1619 utani vetites utan is ott allt). Mostantol a
 * levett kulcs `""` ertekkel megy ki.
 *
 * ES AZ IDEGEN KULCSOK NEM MENNEK VISSZA (acrobot 28211). Az osszefesules miatt
 * nem is kell: a cel oldal megtartja oket. Ha visszakuldenenk, ket hibat
 * okozna: a lekerdezes es az iras kozott masok altal irt uj ertek elveszne (a
 * regit irnank vissza), es egy idegen kulcs, aminek az erteke epp `""`, a cel
 * oldalon TORLODNE.
 */

/**
 * A MI KULCSAINK ELOTAGJAI.
 *
 * Elotag-lista es nem teljes kulcs-lista, mert a `seo_` es a `unas_` csoport
 * NOVEKSZIK: minden uj UNAS-mezo ugyanezt az alakot veszi fel. Egy kezzel
 * karbantartott teljes lista eppen az uj kulcsoknal maradna le, es azok
 * IDEGENKENT tulelnenek egy torlest -- vagyis a hiba csendes lenne.
 */
export const OWNED_METADATA_PREFIXES = ["seo_", "unas_"] as const;

/**
 * A MI KULCSAINK, AMIK NEM ILLENEK AZ ELOTAGRA.
 *
 * A `unique_piece` szandekosan elotag nelkuli: nem UNAS-mezo es nem SEO-mezo,
 * hanem a MI dontesunk a kategoria-fabol. Egy `unas_` elotag azt allitana,
 * hogy a forrasbol jon, es a kovetkezo olvaso ott keresne.
 */
/**
 * A JELZO KULCSA, EGY HELYEN.
 *
 * === MIERT KONSTANS, HOLOTT EGY SZO ===
 *
 * Ugyanez a szoveg all a BOLT oldalan is (a kirakat `uniquePieceOf` fuggvenye
 * olvassa). A ket repo kulon el, tehat kozos konstanst NEM tudunk megosztani --
 * a szerzodes ket helyen all, es ezt nem lehet eltuntetni, csak KIMONDANI.
 *
 * Amit viszont meg lehet tenni: ezen az oldalon EGY hely mondja ki. Enelkul a
 * projekcio egy sztring-literalt ir, a tulajdonos-lista egy masikat, es egy
 * atnevezes az egyiket ottfelejtene. A hiba NEMA lenne: a jelzo kimegy, a bolt
 * nem talalja, es a lapon a halkabb teves allitas jelenik meg ("elfogyott" az
 * "eladva" helyett) -- pontosan az, amire senki nem keres ra.
 *
 * (nautilus lelete, 2026-09-07: a stage-en MINDEN mas metaadat-kulcs `unas_`
 * elotagot visel. Ez a kulcs SZANDEKOSAN nem: nem a forrasbol jon, hanem a MI
 * kategoria-fankbol. A megnevezes tehat helyes, de EGYEDI -- es epp ezert kell
 * egy helyen allnia.)
 */
export const UNIQUE_PIECE_KEY = "unique_piece";

/**
 * A KÉPEK ALT SZÖVEGE (SEO P0 PR 9). A kirakat ugyanezt a kulcsot olvassa,
 * tehát ez is két repóban álló szerződés, ugyanúgy, mint a `unique_piece`.
 * Előtag nélküli, mert nem a forrás mezője, hanem a MI vetítésünk alakja.
 */
export const ACROPORA_IMAGES_KEY = "acropora_images";

/**
 * THE PRIMARY CATEGORY (SEO P0 PR 10b): the Medusa id of the product's primary
 * in the Acropora tree. The storefront's breadcrumb follows it. Owned, so a
 * product that goes back to the UNAS tree loses it in the merge.
 */
export const PRIMARY_CATEGORY_KEY = "primary_category_id";

/**
 * A KIFUTOTT TERMEK JELOLOJE (V4.2, kartya 9d0523fa). `"true"`, ha a termek nem
 * ertekesitheto, mert inaktiv vagy nincs webshopos ertekesitesre jelolve, ES volt
 * publikus UNAS-lapja (`unas_product_url`). A kirakat "nem kaphato" lapja csak
 * ilyen termekre valaszol: egy keszulo, meg soha nem publikus OS-termek neve a
 * handle-jebol ne legyen kiolvashato. A hianya a "nem kifutott"; az
 * osszefesules veszi le, ha a termek visszater.
 *
 * PAR: acropora-commerce apps/backend/src/api/store/nem-kaphato/jeloltek.ts
 *      `KIFUTOTT_KULCS`. Ket repo, kozos csomag nelkul: ha a ket sztring elter,
 *      a lap csendben 404 marad.
 */
export const DISCONTINUED_KEY = "discontinued";

/**
 * THE NEXT LIVE ANIMAL ARRIVAL OF A PRODUCT (V2.6 S3a, card f4e4832b): a JSON text, `{"v":1,"expected_on":"2026-11-13",
 * "status":"ordered"|"in_transit"}`, only while the product has an arrival that a customer may register for and that has
 * not arrived. The shop's product page reads it ("Érkezik: várhatóan ...", and the notify sign-up). Owned like
 * `unique_piece`: an arrival that lands, is cancelled or is taken off the product removes the key in the merge. The text
 * is built in `medusa-livestock-arrival.ts`; the storefront's reader is the pair of that contract.
 *
 * PAIR: acropora-commerce, the storefront's reader (S3b). Two repos, no shared package: if the strings differ, the page
 * silently shows nothing.
 */
export const LIVESTOCK_ARRIVAL_KEY = "livestock_arrival";

/**
 * THE HUSBANDRY BLOCK OF A LIVE ANIMAL (V2.2 S3, card d2fc06e7): a JSON text, `{"v":1,"kind":"fish","verified_on":"2026-11-10",
 * "difficulty":"HALADO",...}`, only while the product is a live animal whose husbandry block is VERIFIED, and only the facts
 * that are filled in. Built in `medusa-husbandry.ts`. Owned like `unique_piece`: a block that is withdrawn (an edit) or never
 * verified removes the key in the merge.
 *
 * PAIR: acropora-commerce, the storefront's reader (S4). Two repos, no shared package: if the strings differ, the page
 * silently shows "being checked".
 */
export const HUSBANDRY_KEY = "husbandry";

/**
 * WHEN A LIVE ANIMAL LAST ARRIVED (card e4352fe7): a JSON text, `{"v":1,"arrived_on":"2026-12-10"}`, the day of the product's
 * latest real receipt, only on a live animal. Built in `medusa-livestock-arrived.ts`. Owned like `unique_piece`: a product with no
 * receipt (or no longer a live animal) loses the key in the merge.
 *
 * PAIR: acropora-commerce, the storefront's "Most érkezett" row (murena, A v2). Two repos, no shared package.
 */
export const LIVESTOCK_ARRIVED_KEY = "livestock_arrived";

export const OWNED_METADATA_KEYS = [
  UNIQUE_PIECE_KEY,
  ACROPORA_IMAGES_KEY,
  PRIMARY_CATEGORY_KEY,
  DISCONTINUED_KEY,
  LIVESTOCK_ARRIVAL_KEY,
  HUSBANDRY_KEY,
  LIVESTOCK_ARRIVED_KEY,
] as const;

/**
 * EGY PONTOSITAS A SZABALY ALAKJAHOZ (acrobot, 2026-09-07 este).
 *
 * A dontes ugy hangzott el, hogy "harom ELOTAG a mienk". Ketto elotag (`seo_`,
 * `unas_`), a `unique_piece` viszont TELJES KULCS, nem elotag -- es a kulonbseg
 * nem szormenszalhasogatas: elotagkent olvasva egy `unique_piece_valami` nevu
 * uj kulcs a mienknek LATSZANA, holott az `isOwnedMetadataKey` idegennek venne.
 *
 * A ket lista ezert kulon all, es az orzo (a szolgaltatas specjeben) a
 * FUGGVENYT hivja, nem a nevek listajat olvassa -- igy a szabaly egy helyen lakik.
 */

/** A MIENK-E EZ A KULCS. Minden mas erintetlen marad. */
export function isOwnedMetadataKey(key: string): boolean {
  return (
    OWNED_METADATA_KEYS.includes(key as (typeof OWNED_METADATA_KEYS)[number]) ||
    OWNED_METADATA_PREFIXES.some((prefix) => key.startsWith(prefix))
  );
}

/**
 * A CEL OLDALI METAADAT, AHOGY A MEDUSA VISSZAADJA.
 *
 * `unknown` ertek, mert a Medusa metaadat-mezoje nem csak szoveget tarthat, es
 * amit nem mi tettunk oda, azt nem is ertelmezzuk -- csak visszairjuk.
 */
export type ExistingMetadata = Record<string, unknown> | null | undefined;

export interface MetadataMergeResult {
  /**
   * A kikuldendo objektum, vagy `null`, ha a mezot EL KELL HAGYNI a torzsbol.
   *
   * A ketto NEM ugyanaz: egy ures objektum kikuldese TOROLNE a cel oldali
   * metaadatot, a mezo elhagyasa viszont valtozatlanul hagyja.
   */
  metadata: Record<string, unknown> | null;
  /**
   * Azok a MI kulcsaink, amiket ez a futas eltavolit a cel oldalrol. A
   * `metadata`-ban `""` ertekkel allnak: a cel oldal csak igy torli oket.
   */
  removedKeys: string[];
}

/**
 * OSSZEFESULES: a kikuldott objektum CSAK a mi kulcsainkat viszi (a mostani
 * ertekuket, es a levetteket `""`-vel); az idegen kulcsokat a cel oldal tartja.
 *
 * A MEZO ELHAGYASA (`metadata: null`) akkor helyes, ha NINCS mondanivalonk ES
 * a cel oldalon nincs olyan kulcs, amit el kellene vennunk. Ilyenkor barmilyen
 * kikuldott ertek csak kockazat volna, haszon nelkul.
 */
export function mergeProductMetadata(
  existing: ExistingMetadata,
  ours: Record<string, string>,
): MetadataMergeResult {
  const eltavolitando: string[] = [];

  for (const kulcs of Object.keys(existing ?? {})) {
    if (!isOwnedMetadataKey(kulcs)) continue;
    if (!(kulcs in ours)) eltavolitando.push(kulcs);
  }

  const vanMondanivalonk = Object.keys(ours).length > 0;
  if (!vanMondanivalonk && eltavolitando.length === 0)
    return { metadata: null, removedKeys: [] };

  return {
    metadata: {
      ...ours,
      ...Object.fromEntries(eltavolitando.map((kulcs) => [kulcs, ""])),
    },
    removedKeys: eltavolitando,
  };
}

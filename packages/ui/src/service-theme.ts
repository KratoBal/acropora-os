/**
 * A SZERVIZ MODUL OSZTALY-KESZLETE, EGY HELYEN.
 *
 * Balazs uj szerviz-designjabol (exchange/service-redesign-2026-09, 2026-09-15).
 * Ez a fajl a szerviz lapjainak az ELRENDEZESET tartja: meretek, tavolsagok,
 * keretek, tipografia -- azt, amit a prototipus a sajat osztalyaival ir le.
 *
 * A SZINEKET VISZONT MAR NEM: azok a kozos tokenekbol jonnek (`ink`, `muted`,
 * `line`, `brand-*`, `paper`), amiket az arculat beolvasztasa hozott letre
 * (#660). Egy ide masolt hexa MASODIK IGAZSAG-FORRAS lenne ugyanarra a szinre:
 * ha a tokenben modosul a lila, ez a fajl nem kovetne, es senki nem szolna rola.
 *
 * NEHANY ERTEK MEGIS NYERSEN ALL a szerviz fajljaiban, es ez szandekos. A
 * prototipus hasznal nehany KOZBENSO arnyalatot, amikhez ma nincs token: a
 * tablazat sorvalasztoja es fejlec-hattere, a sor fole huzott halvany lila, a
 * pirula-szovegek, es a csempe kiemelo kerete. Ezeket NEM kerekitettem a
 * legkozelebbi tokenre: egy "majdnem ugyanaz" megfeleltetes megvaltoztatna a
 * szint, es a diffbol nem latszana, hogy az dontes volt. Ha valamelyik masodszor
 * is kell valahol, akkor lesz belole token -- akkor, es nem elore.
 *
 * ES AMIT A "MASODSZOR" MER, mert a szabaly maga jo volt, a merese viszont
 * alulhatarozott: HASZNALATOT szamol, nem ELOFORDULAST. Egy ertek, ami
 * masodszor csak egy magyarazo megjegyzesben all, egyszer hasznalt. Ha a
 * komment-emlites tokent szulne, a sajat dokumentacionk hatarozna meg a kod
 * alakjat -- es a kereses, ami ezt szamolja, epp azt nem tudja megkulonboztetni.
 *
 * ES AZONOS ERTEK MEG NEM AZONOS DONTES. Ha ket hely ugyanazt a szamot irja le,
 * de KULONBOZO kerdesre valaszol vele (mas hatter, mas szerep), akkor ket dontes
 * all ott, ami MA egybeesik. Egy nev ala huzva a kovetkezo hangolas mind a kettot
 * elvinne, holott csak az egyiket akartak -- vagyis a token pont azt tenne
 * lehetetlenne, amiert letezik: hogy EGY helyen at lehessen allitani. Elo pelda
 * lentebb a `tag`, aminek a szovegszine beture egyezik egy tokennel, es megsem az.
 *
 * ATKOLTOZOTT IDE `apps/web/src/components/service/` alol, 2026-09-24
 * (partner hibajegy-lapok arculati parositasa). Az eredeti fajl azt indokolta,
 * miert NEM itt lakik: "ha az arculat alkalmazas-szinten landol, ezek felmennek
 * a kozos csomagba". Az `apps/partner` `visual-base.spec.ts` orzoje csak
 * `@acropora/ui`-bol engedi az importot, tehat a felteteler most teljesul: a
 * hibajegy-lista es -adatlap a partner-portalon UGYANEZT a keretet hasznalja.
 * Az `apps/web` sajat fajlja innentol UJRAEXPORTAL -- a kod es a kimenet
 * valtozatlan, csak a hely mas.
 */

export const sv = {
  // A lapcim, a felulcim es a leiras 2026-11-03 ota a kozos `page-header.tsx`-ben el.
  /** `.panel` -- a feher, keretes doboz, ami a listat tartja. */
  panel: "overflow-hidden rounded-2xl border border-line bg-white",
  /** `.toolbar` -- a kereso es a szurok sora a panel tetejen. */
  toolbar:
    "flex flex-wrap items-center justify-between gap-3.5 border-b border-line px-5 py-[18px]",
  /** `.tabs` -- allapot-fulek a lista folott. */
  tabs: "flex items-center gap-5 overflow-x-auto border-b border-line px-[22px]",
  tab: "whitespace-nowrap border-b-2 border-transparent py-[15px] text-xs text-muted transition-colors hover:text-ink",
  tabActive: "border-brand-700 font-bold text-brand-700",
  /** A Hiányzó számlák fülei (Figma): kitöltött, zöld aktív fül. */
  pillTabs: "flex items-center gap-1 overflow-x-auto border-b border-line pb-3",
  // A pill KÖZÖS FORMÁJA; a színe mellé vagy a nem aktív (pillTabIdle), vagy az aktív (pillTabActive) sor kerül, SOHA
  // mindkettő: két ütköző hover-háttér egy elemen a lefordított CSS sorrendjén múlna, nem az osztályok sorrendjén, és
  // tailwind-merge nincs a repóban (barracuda a #2005-ön: a fehér felirat szürke háttéren eltűnhetett volna).
  // narrower on the phone (the service lists' 390 px header: five tabs on as few lines as they fit)
  pillTab:
    "whitespace-nowrap rounded-lg px-2.5 py-2 text-[13px] transition-colors sm:px-3.5",
  pillTabIdle:
    "font-medium text-pilot-grey-600 hover:bg-pilot-grey-100 hover:text-pilot-grey-900",
  // Balázs 2026-11-02 20:51 UTC (msg 1566917720782667828): a halványzöld aktív fül alig látszott; teli zöld, fehér félkövér
  // felirattal, a repó többi erős zöld vezérlője szerint (bg-pilot-aqua-600 text-white). A pill egyetlen hívója a Hiányzó számlák.
  pillTabActive:
    "bg-pilot-aqua-600 font-bold text-white hover:bg-pilot-aqua-600 hover:text-white",
  // THE ONE TAB SHAPE OF THE LISTS (Picasso's screen inventory 2026-11-25, R9; acrobot 62497): every list's tabs are this pill,
  // because Balázs said twice that the other two did not show the active tab (2026-10-01: the underline; 2026-11-02: the pale
  // green). A tab's number stands after its label, in the label's colour: white on the active tab, grey on the others.
  // the idle number in the label's own grey (Picasso on #3497, 2026-12-15): grey-400 was 2.4:1 on the page, grey-500 4.39:1;
  // grey-600 is 6.6:1 light and 7.9:1 dark, above the 4.5:1 of small text
  pillTabCount: "ml-1.5 tabular-nums text-xs",
  pillTabCountIdle: "font-normal text-pilot-grey-600",
  pillTabCountActive: "font-semibold text-white",

  /** `.search` -- a kereso mezo kerete. */
  search:
    "flex min-w-[170px] flex-1 items-center gap-2 rounded-[9px] border border-line bg-paper px-[11px] sm:max-w-[330px]",
  searchInput:
    "h-[38px] w-full min-w-0 border-0 bg-transparent text-xs text-ink outline-none placeholder:text-dusk-500",
  /** A toolbar jobb oldalan allo valasztok. */
  select:
    "h-[38px] rounded-[9px] border border-line bg-white px-2.5 text-xs text-ink",

  /** `table` / `th` / `td` a prototipusbol. */
  tableHead:
    "bg-[#fcfbfd] px-5 py-[13px] text-[10px] font-semibold uppercase tracking-[0.07em] text-muted whitespace-nowrap",
  tableCell: "border-t border-[#efedf3] px-5 py-[18px] text-xs align-top",
  tableRow: "transition-colors hover:bg-[#fbf9ff]",
  /** `.row-title` -- a sor kattinthato cime. */
  rowTitle:
    "block text-[13px] font-semibold leading-[1.45] text-ink hover:text-brand-700",
  /** `.row-meta` -- a cim alatti halvany masodsor. */
  rowMeta: "text-[11px] leading-[1.5] text-muted",
  /**
   * `.tag` -- kis lila pirula egy azonositonak.
   *
   * A SZOVEG SZINE NYERSEN ALL, PEDIG BETURE AZONOS A `brand-muted`-tel -- es ez
   * NEM elmaradt sopres. Az a token a KIEMELT PANEL leiro szovege, `brand-100`
   * hatteren; ez egy PIRULA szovege, `brand-50`-en. Ket kulonbozo dontes,
   * ugyanazzal a mai ertekkel.
   *
   * Egy tokenbe huzva azt allitanank, hogy egyek, es a kovetkezo, aki a panel
   * szoveget hangolja, ezt is elvinne -- egy MASIK hatteren, ahol a kontraszt
   * mas. Ha ennek is kell egyszer nev, sajat nevet kap.
   */
  tag: "inline-flex items-center gap-1.5 rounded-md bg-brand-50 px-2 py-[5px] text-[11px] text-[#635578]",
  /** `.table-footer` -- a talalatszam a lista alatt. */
  tableFooter:
    "flex items-center justify-between gap-3 border-t border-line px-5 py-3.5 text-[11px] text-muted",

  /** `.tree-item` -- az eszkoz-lista helyszinfaja. */
  treeItem:
    "flex w-full items-center gap-[7px] rounded-lg px-[11px] py-[11px] text-left text-xs text-ink",
  treeItemActive: "bg-brand-100 font-semibold text-brand-700",
} as const;

/**
 * A PROTOTIPUS ALLAPOT-SZINEI.
 *
 * A magyar CIMKEK mar megvoltak (`worksheet-labels.ts`, `asset-labels.ts`), es
 * beture egyeznek a prototipuseval -- egyetlen szo kivetelevel (`SIGNED`: nalunk
 * "Alairva", ott "Alairt"). A mienket tartjuk meg: a cimke a felulet bevett
 * szovege, es a tesztek ra hivatkoznak. AMI UJ, az a SZIN, es itt all.
 */
export type ServiceTone =
  "neutral" | "purple" | "green" | "amber" | "red" | "blue";

export const serviceToneClass: Record<ServiceTone, string> = {
  neutral: "bg-dusk-100 text-[#635e72]",
  purple: "bg-brand-100 text-brand-ink",
  green: "bg-emerald-50 text-emerald-700",
  amber: "bg-amber-50 text-amber-700",
  red: "bg-rose-50 text-rose-700",
  blue: "bg-sky-50 text-sky-700",
};

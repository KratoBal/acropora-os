/**
 * A LEVEL-SABLON BEHELYETTESITESE -- KULSO SZOVEG, TEHAT OVATOSAN.
 *
 * Balazs kerese, 2026-09-21 11:39:56 UTC (Discord, fo csatorna, message_id
 * 1551558600474886145), szo szerint: "igy jo es ha lehet akkor legyenek
 * valtozok amiket be tudok illeszteni a level torzsebe".
 *
 * === A VALTOZOK LISTAJA EXPORTALT ADAT, NEM A DOKUMENTACIOBAN ALL ===
 *
 * acrobot elso kikotese, es szerinte a negy kozul a legfontosabb: a szotar
 * latszodjon a szerkeszto mellett. Egy behelyettesito nyelv, aminek a szotara
 * nincs kiirva, hasznalhatatlan -- senki nem fogja kitalalni, hogy
 * `{{jegyszam}}` vagy `{{jegy_szama}}` a helyes alak.
 *
 * EZERT A LISTA KOD, NEM KOMMENT: a felulet ugyanezt a tombot kapja meg a
 * vegponton at, tehat a szotar es a motor NEM TUD ELCSUSZNI egymastol. Ha
 * kezzel irt lista allna a feluleten, az elso uj valtozonal ketté valna.
 *
 * === MIERT A KOZOS CSOMAGBAN ALL, ES NEM AZ API-BAN (2026-09-21 delutan) ===
 *
 * 2026-09-21 delelottig az `apps/api/src/notifications/mail/` alatt lakott, es
 * az HELYES volt, amig egyetlen fogyasztoja a kuldes volt.
 *
 * A szerkeszto felulet ELONEZETET mutat: a szerkesztett szoveget behelyettesiti
 * minta-ertekekkel, hogy a szerkeszto lassa, mit kap a vevo. Egy MASODIK
 * behelyettesito azt jelentene, hogy az elonezet HAZUDHAT -- es epp az elonezet
 * az egyetlen dolog, amiben bizni fognak, mielott level megy egy vevonek.
 *
 * EZERT NEM MASOLAT KESZULT, HANEM KOLTOZES. A modul TISZTA: nincs benne Node,
 * nincs halozat, nincs adatbazis -- ugyanaz a fajta logika, mint a
 * `partnerStatusLabel`, ami ma delelott ugyanebbol az okbol kerult ide (a
 * partnerportal nem erte el a szerveren).
 *
 * ES AMI EZZEL NEM KERUL SEHOVA: a sablon SZOVEGE es a titkok. Ez a fajl a
 * behelyettesites SZABALYAT hordozza es a valtozok NEVET -- a tarolt sablon az
 * adatbazisban all, a kuldes pedig tovabbra is kizarolag a szerveren tortenik.
 */

export interface MailTemplateVariable {
  /** A sablonban igy kell leirni, `{{` es `}}` kozott. */
  readonly name: string;
  /** Mit tesz a helyere, emberi szoval -- ez megy ki a szerkeszto melle. */
  readonly description: string;
  /**
   * `"link"`: az ertek egy webcim, tehat a formazott szerkesztoben link
   * CELJAKENT is beilleszheto (`<a href="{{jegy_linkje}}">`). Hianyzo ertek:
   * sima szoveg. A mezo a listan all, nem a feluleten, hogy a tisztito es a
   * szerkeszto ugyanabbol tudja, melyik nev lehet `href`.
   *
   * `"block"`: a system-built piece of the mail (an item list, a pickup point),
   * inserted after sanitizing and only as the sole content of a paragraph. Its
   * inside is not editable, only its position (`mail-blocks.ts`).
   */
  readonly kind?: "link" | "block";
}

/**
 * AMI A KULDES PILLANATABAN RENDELKEZESRE ALL -- ES NEM TOBB.
 *
 * acrobot kikotese: "merd le, mi all rendelkezesre a kuldes pillanataban, es
 * NE igerj tobbet". Az elso het mezo a hibajegy sorabol es a nyito User
 * sorabol jon, mind a ketto a kezunkben van a kuldeskor.
 *
 * === "A MUNKALAP ADATAI" MEGIS BEKERULT, ES EZ NEM ELLENTMOND A FENTINEK ===
 *
 * Az eredeti indok az volt, hogy "a jegy alatt tobb lap is allhat, tehat egy
 * `{{munkalap}}` valtozo nem lenne egyertelmu" -- ez a KIKULDES-esemenyre nem
 * all: a `WORKSHEET_SEND_FOR_SIGNATURE` level EGY KONKRET munkalaprol szol,
 * ami a kuldes pillanataban egyertelmuen adott (a felhasznalo AZT a lapot
 * kuldi ki, amelyiken all). Az egyertelmuseg tehat nem a mezotol fugg, hanem
 * az esemenytol -- es ez pont az az erv, amiert a valtozo-lista
 * esemenyenkent szur (`MailTemplateEvent.variables`, 2026-09-29).
 */
export const MAIL_TEMPLATE_VARIABLES: readonly MailTemplateVariable[] = [
  /**
   * A LEIRASA 2026-09-22-IG „A hibajegy nyitójának neve" VOLT, ES AZ MOSTANTOL
   * FELREVEZET.
   *
   * A mezo mindig a CIMZETT nevet tette a helyere (`cimzett: decision.name`).
   * Amig EGYETLEN esemeny letezett -- a munkalap alairasa --, a cimzett ES a
   * bejelento UGYANAZ a szemely volt, tehat a ket leiras egybeesett.
   *
   * A masodik esemenynel szetvalnak: ott a cimzett a FELELOS, a bejelento az
   * ugyfel. A regi mondat ott hamisat allitana, es ez a mondat a sablon-
   * szerkeszto mellett jelenik meg -- vagyis pont azt vezetne felre, aki a
   * sablont irja.
   */
  { name: "cimzett", description: "A levél címzettjének neve." },
  { name: "jegyszam", description: "A hibajegy száma, például HJ-2026-001." },
  { name: "jegy_targya", description: "A hibajegy címe." },
  {
    name: "jegy_leirasa",
    description: "A bejelentés szövege. Üres, ha nincs kitöltve.",
  },
  /**
   * Balazs kerese, 2026-09-22: „szeretnem ha meg belekerulne egy olyan
   * valtozo, ami a bejelento nevet tartalmazza".
   *
   * KULON MEZO, ES NEM A `cimzett` UJRAHASZNALASA: a ketto csak az EGYIK
   * esemenyen esik egybe (lasd fent).
   */
  { name: "bejelento", description: "A hibajegyet nyitó személy neve." },
  /**
   * KULON VALTOZO A `bejelento` MELLETT, es nem ugyanaz maskeppen: az egyik
   * SZEMELY, a masik CEG. acrobot kikotese, 2026-09-22: ha a push megnevezi az
   * ugyfelet, a level is logikusan teszi -- de a ketto MAS adat, es a nevuk
   * mondja meg a kulonbseget.
   *
   * URES MARAD, ha az ugyfelnek nincs rovidítése, vagy a jegynek nincs
   * ugyfele. Ez NEM hiba: a sablonban a korulotte allo mondat dontse el, mit
   * kezd vele.
   */
  {
    name: "ugyfelkod",
    description:
      "Az ügyfél rövidítése, például FANK. Üres, ha az ügyfélnek nincs.",
  },
  /**
   * Balazs kerese, 2026-09-22 19:49:22 UTC: "Lehet a valtozok koze berakni
   * egy olyat amit ha belerakok a levelbe akkor link latszik a levelben ami
   * a hibajegyre visz?"
   *
   * A BELSO FELULETRE MUTAT -- ez a valtozo a hibajegy-felelosoknek szolo ket
   * ertesitesben (`WORKSHEET_SIGNED`, `SERVICE_JOB_OPENED_BY_CUSTOMER`) all
   * rendelkezesre, mert mindketto BELSO cimzettnek megy. Egy PARTNERNEK szolo
   * levelben (az atadasi level) ez a link nem ertelmes: a partner-portal nem
   * ugyanaz az utvonal, es ott ma nincs sablon-behelyettesites sem.
   *
   * URES MARAD, ha a `WEB_URL` kornyezeti valtozo nincs beallitva -- lasd
   * `ticket-link.ts`. Ez NEM tartja fel a kuldest.
   */
  {
    name: "jegy_linkje",
    kind: "link",
    description:
      "A hibajegy belső oldalának linkje. Üres, ha a rendszer nem ismeri a saját webcímét.",
  },
  /**
   * A KOVETKEZO NEGY VALTOZO A `WORKSHEET_SEND_FOR_SIGNATURE` ESEMENYHEZ
   * TARTOZIK.
   *
   * ITT 2026-09-29-IG AZ ALLT, HOGY A TOBBI ESEMENY SZERKESZTOJEBEN "MINDIG
   * URESEN RENDERELODNEK". EZ HAMIS VOLT: a `renderMailTemplate` ismeretlen
   * nevnel NEM renderel, a level kimarad. Elesen igy maradt ki harom alairasi
   * felkero level 2026-09-29-en: a sablonba `{{kuldo_neve}}` kerult, a
   * mentes elfogadta (a nev letezett, csak MAS esemenynel), a kuldesi ut nem
   * adta. Azota minden esemeny maga mondja meg, milyen valtozot ad
   * (`MailTemplateEvent.variables`), es a mentes ahhoz mer.
   *
   * A `munkalap_szama` LEIRASA REBASE UTAN BOVULT: az anyagigeny esemenyek
   * (lent) ugyanezt a nevet hasznaljak, es a ket felhasznalas egymast fedi --
   * mindketto "melyik munkalaprol van szo" kerdesre valaszol, csak az egyik
   * (aláírásra kikuldes) a kapcsolt hibajegy szamat is figyelembe veszi
   * elsobbsegkent, a masik (anyagigeny) nem. A leiras mindket viselkedest
   * lefedi, egy nev alatt -- ket kulon nev ugyanazt a fogalmat duplazna.
   */
  {
    name: "munkalap_szama",
    description:
      "A munkalap sorszáma, például BIO-2026-001, vagy a hozzá tartozó hibajegy száma, ha az aláírásra kiküldés esetén van kapcsolt hibajegy. Üres, ha egyik sincs (piszkozat állapotú lap).",
  },
  {
    name: "partner_neve",
    description: "A munkalap partnerének (ügyfelének) teljes neve.",
  },
  {
    name: "alairo_neve",
    description: "A kiküldés címzettjeként választott aláíró neve.",
  },
  {
    name: "munkalap_linkje",
    kind: "link",
    description:
      "A munkalap linkje a PARTNER-PORTÁLON (nem a belső felületen). Üres, ha a rendszer nem ismeri a partner-portál webcímét.",
  },
  /**
   * A KOVETKEZO HAROM VALTOZO AZ ANYAGIGENY ESEMENYEKHEZ TARTOZIK. Balazs
   * kerese, 2026-09-22 12:15:46 UTC.
   *
   * KULON MEZO A `bejelento` MELLETT, es nem ugyanaz maskeppen: az egyik a
   * hibajegyet nyito ugyfel, a masik a munkalapon dolgozo, anyagot kero
   * kollega. A ketto MAS ESEMENYEN all, es soha nem egyszerre.
   */
  { name: "kero", description: "Az anyagigényt küldő kolléga neve." },
  {
    name: "tetelek",
    description:
      "Az anyagigény tételei, soronként: név, mennyiség, egység. Több sor.",
  },
  /**
   * `munkalap_belso_linkje`, NEM `munkalap_linkje` -- REBASE UTANI DONTES.
   * A `munkalap_linkje` (fent) MAR a PARTNER-PORTALRA mutat, az anyagigeny
   * cimzettjei (belsos szervizesek, beszerzok) viszont a BELSO feluletre
   * kell jussanak: oda nincs is belepesuk. Lasd a `ticket-mail.service.ts`
   * fejlecet a `MATERIAL_REQUEST_CREATED` esemeny mellett.
   */
  {
    name: "munkalap_belso_linkje",
    kind: "link",
    description:
      "A munkalap belső oldalának linkje. Üres, ha a rendszer nem ismeri a saját webcímét.",
  },
  /**
   * AZ `AQUARIUM_MEASUREMENT_RESULT` ESEMENYHEZ TARTOZIK. Balazs kerese,
   * 2026-09-24 17:03 UTC (Akvariumok szal, message_id 1552727165714563153).
   *
   * A `cimzett` UJRAHASZNALT: ez a level is a vevonek megy, es a cimzett neve
   * ugyanaz a fogalom, mint a tobbi esemenynel (lasd a mezo leirasat fent).
   */
  {
    name: "akvarium_neve",
    description: "Az akvárium vagy tó neve, amelyre a mérés vonatkozik.",
  },
  /**
   * Balazs kerese, 2026-09-25 10:31 UTC (Akvariumok szal): a level tartalmazza
   * annak a kollegának a nevet is, aki kikuldte. `AuthenticatedUser.displayName`
   * a forras -- KOTELEZO mezo a tipuson es a semaban is (`User.displayName`,
   * `NOT NULL`), tehat nincs "nincs teljes neve" eset, amire tartalek kellene.
   */
  {
    name: "kuldo_neve",
    description: "A levelet kiküldő kolléga neve.",
  },
  // A SZÁMLÁZÁSI BIZONYLAT LEVELÉNEK VÁLTOZÓI (2026-09-30). A nevük angol, mert
  // a brief és a kiküldő fiók így vezette be őket; a kiküldés a régi, egy
  // kapcsos zárójeles alakot is elfogadja.
  {
    name: "customer_name",
    description: "A vevő neve, ahogy a kiállított bizonylaton áll.",
  },
  {
    name: "document_number",
    description: "A bizonylat száma, amit a Számlázz.hu adott.",
  },
  {
    name: "invoice_number",
    description:
      "A számla száma. Csak számlánál és előlegszámlánál van értéke; díjbekérőnél a levél nem megy ki, ha a szöveg használja.",
  },
  {
    name: "gross_total",
    description:
      "A fizetendő bruttó végösszeg a pénznemmel, például 12 985 Ft.",
  },
  {
    name: "due_date",
    description: "A fizetési határidő, például 2026. 10. 08.",
  },
  {
    // nem `link` fajtájú: az a HTML-hivatkozásoké, a számla-levél sima szöveg
    name: "document_link",
    description:
      "A bizonylat a Számlázz.hu vevői fiókjában. Üres, ha a Számlázz.hu nem adott ilyet.",
  },
  {
    name: "order_number",
    description:
      "A vevő rendelésszáma: webshop-rendelésnél a rendelés száma, más bizonylatnál a hivatkozás mezője. Ha a szöveg használja és nincs kitöltve, a levél nem megy ki.",
  },
  /*
    THE WEBSHOP MAILS' VALUES AND BLOCKS (2026-10-05). The webshop posts the
    facts, the OS derives these from them (`webshop-mail.ts`); every name here
    is filled by that derivation for the events that list it.
  */
  {
    name: "rendeles_szam",
    description: "A rendelés száma, # nélkül, például 38.",
  },
  {
    name: "ugyfel_neve",
    description:
      "A vevő neve a számlázási címből, vezetéknévvel elöl. Üres, ha a webshop nem adta.",
  },
  {
    name: "rendeles_datum",
    description:
      "A rendelés napja, például 2026. október 5. Üres, ha a webshop nem adta.",
  },
  {
    name: "rendeles_szamok",
    description:
      "A rendelés száma #-tel; vegyes kosárnál a két rendelésé, például #38 és #39.",
  },
  {
    name: "vegyes_kosar_mondat",
    description:
      "Vegyes kosárnál a mondat arról, hogy az élő állat miatt két rendelés lett. Ide kerül az is, hogy a bolti átvételes rész még készül, illetve a később küldött levélben, hogy elkészült, ezért ne töröld ki a sablonból. Más rendelésnél üres.",
  },
  {
    name: "osszesen",
    description: "A fizetendő végösszeg, például 39 400 Ft.",
  },
  {
    name: "feldolgozas_mondat",
    description:
      "Az első bekezdés vége: „és hamarosan elkezdjük a termékek összekészítését”. Ajándékkártya-rendelésnél üres.",
  },
  {
    name: "varakozas_mondat",
    description:
      "A „nincs más dolgod, mint hátradőlni” mondat. Ajándékkártya-rendelésnél az „Addig pedig” nélkül.",
  },
  {
    name: "fizetes_utan_mondat",
    description:
      "A sikeres fizetés utáni mondatok: úton a csomag; ajándékkártyánál és bolti átvételnél az, hogy e-mailben értesítünk.",
  },
  {
    name: "visszaigazolas_mondat",
    description:
      "A visszaigazolás utáni mondat: „Most összekészítjük.”, ajándékkártya-rendelésnél az, hogy e-mailben küldjük.",
  },
  {
    name: "kovetkezo_lepes",
    description:
      "Mi történik most: összekészítjük, vagy a boltban veszed át. A rendelés szállításától függ.",
  },
  {
    name: "rendeles_megtekintes_mondat",
    description:
      "A mondat a vendég rendelés-lapjáról (rendelésszámmal és e-mail-címmel nézhető meg a rendelés), a lap címével. Üres, ha a bolt nem küldte a lap címét.",
  },
  {
    name: "jogi_linkek_mondat",
    description:
      "A mondat a bolt ÁSZF és adatkezelési tájékoztató oldalának címével. Üres, ha a bolt nem küldte a két címet (a Fogyasztóbarát-kapcsoló mögött küldi).",
  },
  {
    name: "ceg_mondat",
    description:
      "Céges vásárlásnál a számlázási adatok mondata: a cég neve és az adószáma. Üres magánszemélyes vásárlásnál.",
  },
  {
    name: "akklimatizacio",
    description:
      "Az élő állatnak szóló akklimatizációs útmutató, fajtánként (hal, gerinctelen, korall). Üres, ha a rendelésben nincs élő állat, vagy ha a fajtához még nincs jóváhagyott szöveg.",
  },
  { name: "szallitasi_mod", description: "A szállítási mód neve." },
  {
    name: "atvetel_helye_mondat",
    description: "A bolt címe és nyitvatartása, egy mondatban.",
  },
  {
    name: "szallito",
    description:
      "A szállító: Foxpost átvételi pont, GLS csomagpont vagy GLS házhozszállítás.",
  },
  { name: "tracking_szam", description: "A csomag követési száma." },
  {
    name: "tracking_link",
    description:
      "A csomag követése a szállító oldalán. Üres, ha nincs ilyen cím.",
    kind: "link",
  },
  {
    name: "zarolt_osszeg",
    description: "A kártyán zárolt és most feloldott összeg.",
  },
  {
    name: "bolti_rendeles_mondat",
    description:
      "Vegyes kosárnál a mondat a bolti átvételes rendelésről. Egyébként üres.",
  },
  {
    name: "ugy_azonosito",
    description:
      "A problémabejelentés azonosítója, amit a vevő a bejelentéskor kapott, például ordprb_01ABC.",
  },
  {
    name: "nyilatkozat_azonosito",
    description:
      "Az elállási nyilatkozat azonosítója, amit a vevő a leadáskor kapott, például ordwd_01ABC.",
  },
  {
    name: "nyilatkozat_neve",
    description:
      "A név, amellyel a vevő az elállási nyilatkozatot leadta (nem biztos, hogy egyezik a számlázási névvel).",
  },
  {
    name: "nyilatkozat_idopont",
    description: "A nap, amikor az elállási nyilatkozat beérkezett.",
  },
  {
    name: "nyilatkozat_tetelek",
    description:
      "Blokk: az elállási nyilatkozatban megnevezett tételek listája, ahogy a rendelés mutatja őket. A rendszer állítja össze, külön bekezdésben áll; ha a címek nem ismertek, nem jelenik meg.",
    kind: "block",
  },
  {
    name: "hirlevel_megerosito_link",
    description:
      "A hírlevél-feliratkozás megerősítő linkje. Egyszer használható, a lejáratig.",
    kind: "link",
  },
  {
    name: "hirlevel_leiratkozo_link",
    description: "A hírlevélről leiratkozó link. Nem jár le.",
    kind: "link",
  },
  {
    name: "jelszo_visszaallito_link",
    description:
      "A jelszó-visszaállító link: az új jelszót megadó oldalra visz. Egyszer használható, és csak rövid ideig él (lásd: jelszo_link_ervenyesseg).",
    kind: "link",
  },
  {
    name: "jelszo_link_ervenyesseg",
    description:
      "Meddig működik a jelszó-visszaállító link, a kérés pillanatától, például 15 perc.",
  },
  {
    name: "fizetett_osszeg",
    description:
      "A kifizetett összeg forintban, például 39 400 Ft: kártyánál a tényleges terhelés, átutalásnál a beérkezett összeg.",
  },
  {
    name: "fizetes_ujra_link",
    description:
      "A sikertelen fizetés újrapróbálásának linkje: a kosár oldalára visz, ahol a vevő újra fizethet. Nem jár le.",
    kind: "link",
  },
  {
    name: "fizetendo_osszeg",
    description:
      "A kosár végösszege forintban, például 39 400 Ft; üres, ha a webshop nem tudta kiolvasni.",
  },
  {
    name: "koszontes",
    description:
      "A köszönés a vevő nevével: „Kedves Kiss Márta!”, név nélkül „Kedves vásárlónk!” (angolul „Dear Márta,” / „Dear customer,”).",
  },
  {
    name: "tisztelt_koszontes",
    description:
      "A magázó megszólítás a vevő nevével: „Tisztelt Kiss Márta!”, név nélkül „Tisztelt Vásárlónk!” (angolul „Dear Márta,” / „Dear customer,”).",
  },
  {
    name: "ugyfel_adatok",
    description:
      "Blokk: a vevő adatai: a kapcsolattartó (név, e-mail, telefon), és ha van, a számlázási és a szállítási cím. A rendszer állítja össze, külön bekezdésbe tedd.",
    kind: "block",
  },
  {
    name: "regisztracios_pont_mondat",
    description:
      "A regisztrációért jóváírt hűségpont mondata. Üres (és nincs bekezdés), ha a bolt nem írt jóvá pontot: a levél nem ígér olyat, ami nincs a fiókon.",
  },
  {
    name: "google_megerosito_link",
    description:
      "A Google-belépés összekötésének megerősítő linkje: a webshop megerősítő oldalára visz, ahol a vevő egy gombbal köti össze a Google-fiókját a fiókjával. Csak rövid ideig él (lásd: google_link_ervenyesseg).",
    kind: "link",
  },
  {
    name: "google_link_ervenyesseg",
    description:
      "Meddig működik a Google-összekötés megerősítő linkje, a belépés pillanatától, például 30 perc.",
  },
  {
    name: "cim_megerosito_link",
    description:
      "A webshop-fiók e-mail-címének megerősítő linkje. Csak a fiókba belépve működik, és egy ideig él (lásd: cim_link_ervenyesseg).",
    kind: "link",
  },
  {
    name: "cim_link_ervenyesseg",
    description:
      "Meddig működik az e-mail-cím megerősítő linkje, a levél küldésétől, például 7 nap.",
  },
  {
    name: "google_jelszo_mondat",
    description:
      "A mondat arról, hogy a fiók korábbi, meg nem erősített jelszavát töröltük, és hol állítható be új. Üres, ha jelszó nem törlődött.",
  },
  {
    name: "ertesites_megerosito_link",
    description:
      "A „Szólj, ha jön hasonló” értesítés-kérés megerősítő linkje. Egyszer használható, a lejáratig.",
    kind: "link",
  },
  {
    name: "ertesites_leiratkozo_link",
    description: "Az értesítés-kérésről leiratkozó link. Nem jár le.",
    kind: "link",
  },
  {
    name: "ertesites_targya",
    description:
      "Amire a vevő értesítést kért: egy faj (például Acropora abrolhosensis) vagy egy termék neve.",
  },
  {
    name: "ertesites_termek_neve",
    description:
      "Az értesítés-kérés teljesülésekor: a most kapható darab neve, ahogy a webshop írja.",
  },
  {
    name: "ertesites_termek_link",
    description:
      "Az értesítés-kérés teljesülésekor: a most kapható darab termékoldala a webshopban.",
    kind: "link",
  },
  {
    name: "megerosites_lejarat",
    description:
      "Az utolsó nap, amikor a megerősítő link még működik, például 2026. november 16.",
  },
  {
    name: "masodik_resz_szam",
    description:
      "Szétbontott rendelésnél a később érkező rész száma #-tel, például #39.",
  },
  {
    name: "reszek_fizetese_mondat",
    description:
      "Szétbontott rendelésnél a mondat arról, hogyan fizeti a két részt: kártyával, utánvéttel vagy a boltban.",
  },
  {
    name: "fizetesi_link",
    description: "A fizetési oldal címe.",
    kind: "link",
  },
  {
    name: "elfelejtett_jelszo_link",
    description:
      "A webáruház „Elfelejtett jelszó” oldala: ott kér a vevő jelszó-beállító linket (a régi bolt megszűnése előtti levélben).",
    kind: "link",
  },
  {
    name: "uj_bolt_link",
    description:
      "Az új webáruház címe (a régi webáruház megszűnése előtti levélben).",
    kind: "link",
  },
  {
    name: "regi_bolt_megszunik",
    description:
      "A nap, amikor a régi (UNAS) webáruház megszűnik, például 2027. február 15.",
  },
  {
    name: "fizetendo",
    description:
      "A fizetési link összege; vegyes kosárnál a két rendelésé együtt.",
  },
  {
    name: "link_lejarat",
    description:
      "Az utolsó nap, amikor a link még fizet, például 2026. október 11.",
  },
  {
    name: "visszaterites_osszege",
    description: "Ennek a visszatérítésnek az összege.",
  },
  {
    name: "kartya_megnevezes",
    description:
      "A kártya: „a 4242 végű kártyádra”, vagy ha a szám nem ismert, „a kártyádra, amellyel fizettél”.",
  },
  {
    name: "eddigi_visszaterites_mondat",
    description:
      "Ha erről a rendelésről korábban is volt visszatérítés, a mondat az eddigi összegről. Egyébként üres.",
  },
  {
    name: "rendeles_tetelek",
    description:
      "Blokk: a rendelés tételei, a szállítás, a végösszeg és a fizetési mód. A rendszer állítja össze, külön bekezdésben áll.",
    kind: "block",
  },
  {
    name: "fizetendo_doboz",
    description:
      "Blokk: a kiemelt fizetendő összeg (utánvétnél, bolti fizetésnél, fizetési linknél). Ha nincs mit fizetni, nem jelenik meg.",
    kind: "block",
  },
  {
    name: "visszajaro_osszegek",
    description:
      "Blokk: mi jár vissza a vevőnek, fizetési módonként az összeggel, és hogy már visszament-e (ajándékkártya, bankkártya, zárolás, átutalás). A webshop méri, ugyanaz áll a rendelés lapján is. Ha a rendelésre nem érkezett pénz, nem jelenik meg, kivéve ha az el nem készült bolti átvételes rész is elmarad: azt pénz nélkül is kimondja.",
    kind: "block",
  },
  {
    name: "szallitas_doboz",
    description:
      "Blokk: a szállító, a cím vagy a pont, a követési szám és a követés gombja.",
    kind: "block",
  },
  {
    name: "csomag_tartalma",
    description: "Blokk: a csomagban lévő tételek, ár nélkül.",
    kind: "block",
  },
  {
    name: "hasznalati_utmutato",
    description:
      "Blokk: a csomag termékeinek használati útmutatója, termékenként a jóváhagyott útmutató „Mire való” része, a gyártói adagolás és a termékoldal linkje, legfeljebb 8 termék. Csak magyar rendelésnél, és csak ha az OS-ben be van kapcsolva (ACROPORA_WEBSHOP_MAIL_USAGE_GUIDES). Ha egyik terméknek sincs útmutatója vagy adagolása, nem jelenik meg.",
    kind: "block",
  },
  // #1582 P3: the quote mail's own variables
  {
    name: "ajanlat_szama",
    description: "Az árajánlat száma, például AJ-2026-0001.",
  },
  { name: "ajanlat_megnevezese", description: "Az árajánlat megnevezése." },
  {
    name: "ajanlat_verzioja",
    description: "A kiküldött verzió száma, például 2.",
  },
  {
    name: "ajanlat_ervenyes",
    description: "Az ajánlat érvényességének utolsó napja, például 2026.11.06.",
  },
  {
    name: "ajanlat_ugyfele",
    description:
      "Az ajánlat ügyfelének neve. Üres, ha az ajánlathoz nincs ügyfél rendelve.",
  },
] as const;

export const MAIL_TEMPLATE_GROUPS = ["SERVICE", "WEBSHOP"] as const;
export type MailTemplateGroup = (typeof MAIL_TEMPLATE_GROUPS)[number];

/** Egy levelezesi esemeny: a sablon kulcsa es az emberi neve. */
export interface MailTemplateEvent {
  /** A `TicketMailTemplate` sor azonositoja. */
  readonly id: string;
  /** Ez all a valasztoban es a lap tetejen. */
  readonly name: string;
  /** Mikor megy ki -- a szerkeszto melle. */
  readonly description: string;
  /**
   * The tab it is listed under. `SERVICE`: the OS's own mails (service,
   * worksheets, materials, measurements, invoices). `WEBSHOP`: the mails the
   * webshop sends, rendered by the OS.
   */
  readonly group: MailTemplateGroup;
  /**
   * A valtozok, amiket EZ AZ ESEMENY kuldesi utja kitolt -- es csak ezek.
   * A mentes ehhez mer, a szerkeszto ezeket ajanlja fel. Egy itt felsorolt, de
   * az uton ki nem toltott nev a level kimaradasat jelenti: ezt az esemenyenkenti
   * kuldesi teszt fogja meg (`ticket-mail.service.spec.ts`,
   * `aquarium-measurement-mail.service.spec.ts`).
   */
  readonly variables: readonly string[];
}

const BILLING_DOCUMENT_VARIABLES = [
  "customer_name",
  "document_number",
  "invoice_number",
  "gross_total",
  "due_date",
  "document_link",
  "order_number",
] as const;

/**
 * A LEVELEZESI ESEMENYEK, EGY HELYEN.
 *
 * Balazs kerese, 2026-09-22: „Sablon mar van valamire, de legyen tobb sablon.
 * Ennek pl az legyen a neve, hogy Ugyfel hibajegyet rogzit."
 *
 * === MIERT ITT, ES MIERT NEM AZ ADATBAZISBAN ===
 *
 * A `TicketMailTemplate` SOR a szerkesztheto SZOVEGET tarolja. Hogy MILYEN
 * esemenyek leteznek, az nem adat, hanem a kod tulajdonsaga: minden esemenyhez
 * tartozik egy kuldesi ut, amit valaki megirt. Egy adatbazisban felvett uj
 * nev nem kuldene semmit -- csak egy ures szerkesztot adna.
 *
 * ES AZERT A KOZOS CSOMAGBAN: a lista kell a szervernek (melyik azonositot
 * fogadja el a vegpont) ES a feluletnek (mit ajanljon fel a valaszto). Ket
 * masolat pontosan ott csuszna szet, ahol senki nem nezi.
 */
const HUNGARIAN_MAIL_TEMPLATE_EVENTS: readonly MailTemplateEvent[] = [
  {
    id: "WORKSHEET_SIGNED",
    group: "SERVICE",
    name: "Munkalapot aláírtak",
    description:
      "A hibajegyhez tartozó munkalap aláírása után megy ki a jegy nyitójának.",
    variables: [
      "cimzett",
      "jegyszam",
      "jegy_targya",
      "jegy_leirasa",
      "jegy_linkje",
    ],
  },
  {
    id: "SERVICE_JOB_OPENED_BY_CUSTOMER",
    group: "SERVICE",
    name: "Ügyfél hibajegyet rögzít",
    description:
      "Akkor megy ki, amikor egy ügyfél hibajegyet nyit a partnerportálon. Címzettje mindenki, akinél a hibajegy-felelős szerep be van jelölve.",
    variables: [
      "cimzett",
      "jegyszam",
      "jegy_targya",
      "jegy_leirasa",
      "bejelento",
      "ugyfelkod",
      "jegy_linkje",
    ],
  },
  {
    id: "WORKSHEET_SEND_FOR_SIGNATURE",
    group: "SERVICE",
    name: "Munkalap aláírásra kiküldve",
    description:
      "Akkor megy ki, amikor egy kolléga a munkalapot aláírásra kiküldi. Címzettje a kiválasztott aláíró, a partner munkatársa.",
    variables: [
      "alairo_neve",
      "kuldo_neve",
      "munkalap_szama",
      "partner_neve",
      "munkalap_linkje",
    ],
  },
  {
    id: "MATERIAL_REQUEST_CREATED",
    group: "SERVICE",
    name: "Anyagigény érkezett",
    description:
      'Akkor megy ki, amikor egy szervizes anyagigényt küld a munkalapról. Címzettje mindenki, akinél a "szerviz anyagbeszerzés: értesítést fogad" jelölő be van jelölve.',
    variables: [
      "cimzett",
      "munkalap_szama",
      "kero",
      "tetelek",
      "munkalap_belso_linkje",
    ],
  },
  {
    id: "MATERIAL_REQUEST_RECEIVED",
    group: "SERVICE",
    name: "Anyag beérkezett",
    description:
      "Akkor megy ki, amikor a beszerző megjelöli, hogy az anyag megérkezett. Címzettje az igényt kérő kolléga és a munkalap minden felelőse.",
    variables: [
      "cimzett",
      "kuldo_neve",
      "munkalap_szama",
      "tetelek",
      "munkalap_belso_linkje",
    ],
  },
  {
    id: "MATERIAL_REQUEST_CLAIMED",
    group: "SERVICE",
    name: "Anyagigény beszerzése átvéve",
    description:
      "Akkor megy ki, amikor egy kolléga átveszi az anyagigény beszerzését („Én intézem a beszerzést”). Címzettje az igényt kérő kolléga.",
    variables: [
      "cimzett",
      "kuldo_neve",
      "munkalap_szama",
      "tetelek",
      "munkalap_belso_linkje",
    ],
  },
  {
    id: "MATERIAL_REQUEST_ASSIGNED",
    group: "SERVICE",
    name: "Kijelöltek a beszerzés felelősének",
    description:
      "Akkor megy ki, amikor egy kolléga egy anyagigény beszerzésének felelősének kijelöl valakit (nyitott igénynél a „Kijelölés”, átvett igénynél az „Átadás”). Címzettje a kijelölt kolléga; ha magát jelöli ki, nem megy ki.",
    variables: [
      "cimzett",
      "kuldo_neve",
      "munkalap_szama",
      "tetelek",
      "munkalap_belso_linkje",
    ],
  },
  {
    id: "MATERIAL_REQUEST_ORDERED",
    group: "SERVICE",
    name: "Anyag megrendelve",
    description:
      "Akkor megy ki, amikor a beszerzés felelőse rögzíti, hogy megrendelte az anyagot. Címzettje az igényt kérő kolléga.",
    variables: [
      "cimzett",
      "kuldo_neve",
      "munkalap_szama",
      "tetelek",
      "munkalap_belso_linkje",
    ],
  },
  {
    id: "MATERIAL_REQUEST_CANCELLED",
    group: "SERVICE",
    name: "Anyagigény visszavonva",
    description:
      "Akkor megy ki, amikor egy már átvett anyagigényt visszavonnak. Címzettje a beszerzés felelőse. Ha még senki nem vette át, nem megy ki.",
    variables: [
      "cimzett",
      "kuldo_neve",
      "munkalap_szama",
      "tetelek",
      "munkalap_belso_linkje",
    ],
  },
  /**
   * Balazs kerese, 2026-09-24 17:03 UTC (Akvariumok szal, message_id
   * 1552727165714563153): a vizmeres-level "keszuljon hozza sablon, mint a
   * tobbi levelhez". Kuldo oldalon: `aquarium-measurement-mail.service.ts`.
   */
  {
    id: "AQUARIUM_MEASUREMENT_RESULT",
    group: "SERVICE",
    name: "Vízmérés eredménye",
    description:
      "Akkor megy ki, amikor egy kolléga elküldi egy akvárium vagy tó vízmérésének eredményét az ügyfélnek, gombnyomásra.",
    variables: ["cimzett", "akvarium_neve", "kuldo_neve"],
  },
  {
    id: "BILLING_DOCUMENT_MANUAL",
    group: "SERVICE",
    name: "Számla kiküldése (kézi számlázás)",
    description:
      "A kiállított számla, díjbekérő vagy előlegszámla kiküldésének alapszövege. A kiküldő fiók ezzel nyílik meg, és küldés előtt átírható. A PDF csatolmányként megy. Formázható: a levél HTML-ként és szöveges alternatívaként megy ki.",
    variables: BILLING_DOCUMENT_VARIABLES,
  },
  /**
   * #1582 P3: the quote's send drawer opens with this text; it can be edited
   * before sending. Sender: `quote-mail.service.ts`.
   */
  {
    id: "QUOTE_SEND",
    group: "SERVICE",
    name: "Árajánlat kiküldése",
    description:
      "A publikált árajánlat kiküldésének alapszövege. A kiküldő fiók ezzel nyílik meg, és küldés előtt átírható. A PDF csatolmányként megy, sima szöveges levélben.",
    variables: [
      "ajanlat_ugyfele",
      "ajanlat_szama",
      "ajanlat_megnevezese",
      "ajanlat_verzioja",
      "ajanlat_ervenyes",
      "kuldo_neve",
    ],
  },
  {
    id: "BILLING_DOCUMENT_WEBSHOP_ORDER",
    group: "SERVICE",
    name: "Számla kiküldése (webshopos rendelés)",
    description:
      "A webshop-rendelés számlájának levele, akár a rendelés lapjáról megy ki, akár a bizonylatéról. A díjbekérő a kézi számlázás szövegével megy, mert azt még ki kell fizetni. A PDF csatolmányként megy.",
    variables: BILLING_DOCUMENT_VARIABLES,
  },
  /*
    THE WEBSHOP'S CUSTOMER MAILS (Balazs, 2026-10-05 20:11 UTC: the OS
    renders, the webshop sends). The webshop decides WHEN; these hold only
    WHAT. Keys: `WEBSHOP_MAIL_KEYS` in `webshop-mail.ts`.
  */
  {
    id: "WEBSHOP_ORDER_PLACED",
    group: "WEBSHOP",
    name: "Rendelés leadva",
    description: "A rendelés leadása után.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "koszontes",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "jogi_linkek_mondat",
      "rendeles_szamok",
      "vegyes_kosar_mondat",
      "osszesen",
      "kovetkezo_lepes",
      "feldolgozas_mondat",
      "varakozas_mondat",
      "akklimatizacio",
      "rendeles_tetelek",
      "ceg_mondat",
    ],
  },
  {
    id: "WEBSHOP_ORDER_CONFIRMED",
    group: "WEBSHOP",
    name: "Rendelés visszaigazolva",
    description: "Amikor a rendelés Visszaigazolva státuszba kerül.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallitasi_mod",
      "osszesen",
      "fizetendo_doboz",
      "rendeles_tetelek",
      "visszaigazolas_mondat",
    ],
  },
  {
    id: "WEBSHOP_ORDER_OUT_FOR_DELIVERY",
    group: "WEBSHOP",
    name: "Kiszállítás alatt",
    description:
      "Amikor a rendelés kiszállítás alatt van. Nem megy ki, ha a „Feladtuk a csomagodat” levél már elment.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallitasi_mod",
      "osszesen",
      "fizetendo_doboz",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_ORDER_READY_FOR_PICKUP",
    group: "WEBSHOP",
    name: "Üzletben átvehető",
    description: "Amikor a rendelés az üzletben átvehető.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallitasi_mod",
      "atvetel_helye_mondat",
      "osszesen",
      "fizetendo_doboz",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_ORDER_SHIPPED",
    group: "WEBSHOP",
    name: "Csomag átadva a szállítónak",
    description: "Amikor a csomagot átadtuk a szállítónak, a követési számmal.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallito",
      "tracking_szam",
      "tracking_link",
      "szallitas_doboz",
      "fizetendo_doboz",
      "csomag_tartalma",
      "hasznalati_utmutato",
    ],
  },
  {
    id: "WEBSHOP_ORDER_SPLIT",
    group: "WEBSHOP",
    name: "Rendelés két részben",
    description:
      "Amikor a rendelést két részre bontjuk, mert egyes tételei később érkeznek.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "rendeles_szamok",
      "masodik_resz_szam",
      "reszek_fizetese_mondat",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_PROBLEM_REPORT_RECEIVED",
    group: "WEBSHOP",
    name: "Bejelentés megérkezett",
    description:
      "Amikor a vevő problémát jelent be egy szállítmányról, és a bejelentés beérkezett.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "ugy_azonosito",
    ],
  },
  {
    id: "WEBSHOP_WITHDRAWAL_RECEIVED",
    group: "WEBSHOP",
    name: "Elállási nyilatkozat megérkezett",
    description:
      "Amikor a vevő elállási nyilatkozatot ad le egy rendelésről: a beérkezés tartós adathordozón való visszaigazolása. A szöveg vázlat, Balázs döntésére vár.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "nyilatkozat_azonosito",
      "nyilatkozat_neve",
      "nyilatkozat_idopont",
      "nyilatkozat_tetelek",
    ],
  },
  {
    id: "WEBSHOP_NEWSLETTER_CONFIRM",
    group: "WEBSHOP",
    name: "Hírlevél megerősítése",
    description:
      "Amikor valaki feliratkozik a webshop hírlevelére: a megerősítő link (kettős megerősítés) és a leiratkozó link.",
    // rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "hirlevel_megerosito_link",
      "megerosites_lejarat",
      "hirlevel_leiratkozo_link",
    ],
  },
  {
    id: "WEBSHOP_PASSWORD_RESET",
    group: "WEBSHOP",
    name: "Jelszó-visszaállítás",
    description:
      "Amikor egy fiókos vevő az „Elfelejtett jelszó” oldalon új jelszót kér: a link, amelyen az újat beállíthatja. A link egyszer használható és rövid ideig él, ezt a levélnek ki kell mondania. Ha a címhez nincs fiók, levél nem megy.",
    // rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "jelszo_visszaallito_link",
      "jelszo_link_ervenyesseg",
    ],
  },
  {
    id: "WEBSHOP_PAYMENT_SUCCEEDED",
    group: "WEBSHOP",
    name: "Sikeres fizetés",
    description:
      "Amikor a pénz tényleg megérkezett: a kártya terhelésekor (a kártyát az összekészítés után terheljük, nem a rendeléskor) vagy az átutalás beérkezésekor. A rendeléskor a megrendelés-levél megy, nem ez.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "fizetett_osszeg",
      "fizetes_utan_mondat",
    ],
  },
  {
    id: "WEBSHOP_PAYMENT_FAILED",
    group: "WEBSHOP",
    name: "Sikertelen fizetés",
    description:
      "Amikor a kártyás fizetés a pénztárban elbukik: rendelés még nincs, a levél az újrapróbálás linkjét adja.",
    // rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no order yet)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "fizetes_ujra_link",
      "fizetendo_osszeg",
    ],
  },
  {
    id: "WEBSHOP_CUSTOMER_REGISTERED",
    group: "WEBSHOP",
    name: "Regisztráció",
    description:
      "Amikor egy vevő regisztrál: az üdvözlés, a fiók adatai, és a regisztrációért ténylegesen jóváírt hűségpont (ha nincs, a mondat elmarad).",
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "koszontes",
      "ugyfel_adatok",
      "regisztracios_pont_mondat",
    ],
  },
  {
    id: "WEBSHOP_CUSTOMER_UPDATED",
    group: "WEBSHOP",
    name: "Adatmódosítás",
    description:
      "Amikor egy vevő a fiókjában módosítja az adatait (a profilját vagy egy címét): az adatok, ahogy most állnak.",
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "koszontes",
      "ugyfel_adatok",
    ],
  },
  {
    id: "WEBSHOP_PASSWORD_CHANGED",
    group: "WEBSHOP",
    name: "Új jelszó beállítva",
    description:
      "Amikor a fiók jelszava megváltozott (új jelszó beállítása vagy cseréje): értesítő, és az „Elfelejtett jelszó” oldal annak, aki nem ő volt.",
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "elfelejtett_jelszo_link",
    ],
  },
  {
    id: "WEBSHOP_NEWSLETTER_UNSUBSCRIBED",
    group: "WEBSHOP",
    name: "Hírlevél leiratkozás",
    description:
      "Amikor egy címről leiratkoztak a hírlevélről: a leiratkozás visszaigazolása. Egy kattintás volt, nincs mit megerősíteni.",
    variables: ["ugyfel_neve", "rendeles_datum", "rendeles_megtekintes_mondat"],
  },
  {
    id: "WEBSHOP_CUSTOMER_DELETED",
    group: "WEBSHOP",
    name: "Fiók törlése",
    description:
      "Amikor a vevő a webshopban törli a fiókját: értesítő arra a címre, amely a fiókhoz tartozott. A rendelések és a számlák megmaradnak, a fiók nem állítható vissza.",
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "tisztelt_koszontes",
    ],
  },
  {
    id: "WEBSHOP_UNAS_CLOSING",
    group: "WEBSHOP",
    name: "Régi webáruház megszűnése",
    description:
      "A régi (UNAS) webáruház minden regisztrált vevőjének, az átállás előtt (Balázs 2026-12-15): a régi bolt megszűnik, a fiók és a címek átjönnek, az első belépéskor a régi jelszó működik (és elmentődik), különben az „Elfelejtett jelszó” oldalon kérhetnek újat. A Brevo küldi; a szöveget Balázs hagyja jóvá.",
    // rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "uj_bolt_link",
      "elfelejtett_jelszo_link",
      "regi_bolt_megszunik",
    ],
  },
  {
    id: "WEBSHOP_UNAS_PASSWORD_SETUP",
    group: "WEBSHOP",
    name: "Jelszó beállítása átvett vevőnek",
    description:
      "A régi (UNAS) webáruházból átvett vevőnek, aki az új boltba még nem lépett be, a régi jelszavak átvételének lezárása után: a régi jelszó már nem működik, az „Elfelejtett jelszó” oldalon lehet újat kérni. A Brevo küldi, kézzel indítva; a szöveget Balázs vagy Luca hagyja jóvá.",
    // rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "uj_bolt_link",
      "elfelejtett_jelszo_link",
    ],
  },
  {
    id: "WEBSHOP_GOOGLE_LINK_CONFIRM",
    group: "WEBSHOP",
    name: "Google-belépés megerősítése",
    description:
      "Amikor egy vevő Google-fiókkal lép be, és a Google-címe nem gmail-es, de a címhez már van fiók: a link, amellyel a Google-belépést összekötheti a fiókjával. A cím ezzel igazolja, hogy a postafiók az övé. A link rövid ideig él, ezt a levélnek ki kell mondania.",
    // rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "google_megerosito_link",
      "google_link_ervenyesseg",
    ],
  },
  {
    id: "WEBSHOP_ADDRESS_CONFIRM",
    group: "WEBSHOP",
    name: "E-mail-cím megerősítése",
    description:
      "Amikor valaki fiókot nyit a webshopban, vagy a fiókjából új levelet kér: a link, amellyel megerősíti, hogy az e-mail-cím az övé. A hűségpontokat a megerősítés után írjuk jóvá. A levél olyannak is érkezhet, aki nem kérte, ezért a vevő neve és más beírt adat SOHA nincs benne.",
    // ugyfel_neve, rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (see address-confirm)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "cim_megerosito_link",
      "cim_link_ervenyesseg",
    ],
  },
  {
    id: "WEBSHOP_GOOGLE_LINKED",
    group: "WEBSHOP",
    name: "Google-belépés összekötve",
    description:
      "Amikor egy vevő fiókjához Google-belépés kapcsolódott (gmail-es címnél azonnal, másnál a megerősítő link után). Ha a fiók korábbi, meg nem erősített jelszavát ezzel töröltük, a levél megmondja, hol állítható be új.",
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "google_jelszo_mondat",
    ],
  },
  {
    id: "WEBSHOP_STOCK_ALERT_CONFIRM",
    group: "WEBSHOP",
    name: "Értesítés-kérés megerősítése",
    description:
      "Amikor valaki egy eladott egyedi darab lapján értesítést kér, ha hasonló érkezik („Szólj, ha jön hasonló”): a megerősítő link (kettős megerősítés) és a leiratkozó link.",
    // ugyfel_neve, rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no name asked, no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "ertesites_targya",
      "ertesites_megerosito_link",
      "megerosites_lejarat",
      "ertesites_leiratkozo_link",
    ],
  },
  {
    id: "WEBSHOP_STOCK_ALERT_ARRIVAL",
    group: "WEBSHOP",
    name: "Értesítés: újra kapható",
    description:
      "Egyszer, amikor egy megerősített „Szólj, ha jön hasonló” értesítés-kérés tárgyából (faj vagy termék) új darab kapható a webshopban: a darab neve, a termékoldal és a leiratkozó link.",
    // ugyfel_neve, rendeles_datum and rendeles_megtekintes_mondat are every webshop mail's; here they are always empty (no name asked, no order)
    variables: [
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "ertesites_targya",
      "ertesites_termek_neve",
      "ertesites_termek_link",
      "ertesites_leiratkozo_link",
    ],
  },
  {
    id: "WEBSHOP_SHIPPING_DELAYED",
    group: "WEBSHOP",
    name: "Szállítási csúszás",
    description:
      "Amikor a kártyás zárolást feloldjuk, mert a rendelés nem teljesíthető időben.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "rendeles_szamok",
      "zarolt_osszeg",
      "bolti_rendeles_mondat",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_PAYMENT_LINK",
    group: "WEBSHOP",
    name: "Fizetési link",
    description: "Amikor a rendeléshez fizetési linket küldünk.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "rendeles_szamok",
      "fizetesi_link",
      "fizetendo",
      "link_lejarat",
      "bolti_rendeles_mondat",
      "fizetendo_doboz",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_PAYMENT_REMINDER",
    group: "WEBSHOP",
    name: "Fizetési emlékeztető",
    description:
      "A fizetési link kiküldése után a 3. napon, ha még nem érkezett fizetés.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "rendeles_szamok",
      "fizetesi_link",
      "fizetendo",
      "link_lejarat",
      "bolti_rendeles_mondat",
      "fizetendo_doboz",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_REFUND",
    group: "WEBSHOP",
    name: "Visszatérítés",
    description: "Amikor a kártyás fizetésből visszatérítés indult.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "visszaterites_osszege",
      "kartya_megnevezes",
      "eddigi_visszaterites_mondat",
    ],
  },
  {
    id: "WEBSHOP_ORDER_STOCKING",
    group: "WEBSHOP",
    name: "Rendelés készletezés alatt",
    description:
      "Amikor a rendelés Készletezés alatt státuszba kerül (az OS-ben a Vevő értesítése pipával).",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallitasi_mod",
      "osszesen",
      "fizetendo_doboz",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_ORDER_CLOSED_UNSUCCESSFULLY",
    group: "WEBSHOP",
    name: "Rendelés sikertelenül lezárva",
    description:
      "Amikor a rendelés Sikertelenül lezárt rendelés státuszba kerül (az OS-ben a Vevő értesítése pipával).",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallitasi_mod",
      "osszesen",
      "fizetendo_doboz",
      "visszajaro_osszegek",
      "rendeles_tetelek",
    ],
  },
  {
    id: "WEBSHOP_ORDER_CLOSED",
    group: "WEBSHOP",
    name: "Rendelés lezárva",
    description: "Amikor a rendelés Megrendelés lezárva státuszba kerül.",
    variables: [
      "rendeles_szam",
      "ugyfel_neve",
      "rendeles_datum",
      "rendeles_megtekintes_mondat",
      "szallitasi_mod",
      "osszesen",
      "fizetendo_doboz",
      "rendeles_tetelek",
    ],
  },
] as const;

/**
 * THE ENGLISH TWIN OF A WEBSHOP MAIL: the same event under the key plus this
 * suffix (`WEBSHOP_ORDER_PLACED_EN`). A twin is an ordinary event, so storing,
 * the editor, the variable check and the preview all work on it without a
 * second mechanism (card d5c6befd). The renderer picks the twin by the
 * order's language and falls back to the Hungarian mail when the twin has
 * neither a stored nor a default text (`webshopMailKey`, `webshop-mail.ts`).
 */
export const WEBSHOP_ENGLISH_KEY_SUFFIX = "_EN";

const ENGLISH_BILLING_MAILS: Readonly<Record<string, string | undefined>> = {
  BILLING_DOCUMENT_MANUAL:
    "Díjbekérő kiküldése (angol nyelvű webshopos rendelés)",
  BILLING_DOCUMENT_WEBSHOP_ORDER:
    "Számla kiküldése (angol nyelvű webshopos rendelés)",
};

export const MAIL_TEMPLATE_EVENTS: readonly MailTemplateEvent[] = [
  ...HUNGARIAN_MAIL_TEMPLATE_EVENTS,
  ...HUNGARIAN_MAIL_TEMPLATE_EVENTS.filter((e) => e.group === "WEBSHOP").map(
    (e) => ({
      ...e,
      id: `${e.id}${WEBSHOP_ENGLISH_KEY_SUFFIX}`,
      name: `${e.name} (angol)`,
      description: `Az angol nyelvű oldalon rendelőknek. ${e.description}`,
    }),
  ),
  /**
   * THE ENGLISH TWINS OF THE WEBSHOP'S BILLING MAILS (card d5c6befd, P4): the proforma goes out on the `BILLING_DOCUMENT_MANUAL`
   * text, the invoice on `BILLING_DOCUMENT_WEBSHOP_ORDER`; a customer who ordered on the English storefront gets these instead. The
   * attachment's own language is a separate matter and stays Hungarian (acrobot 41434-41439).
   */
  ...HUNGARIAN_MAIL_TEMPLATE_EVENTS.flatMap((e) => {
    const name = ENGLISH_BILLING_MAILS[e.id];
    return name
      ? [
          {
            ...e,
            id: `${e.id}${WEBSHOP_ENGLISH_KEY_SUFFIX}`,
            name,
            description:
              "Az angol nyelvű oldalon rendelőknek. A PDF csatolmány nyelve ettől független (ma magyar).",
          },
        ]
      : [];
  }),
];

/**
 * Az esemeny valtozoi, a leirasukkal, a kozos lista sorrendjeben. Ismeretlen
 * esemenyre ures: annak nincs kuldesi utja, tehat semmit nem ad.
 */
export function mailTemplateEventVariables(
  eventId: string,
): readonly MailTemplateVariable[] {
  const nevek = new Set(
    MAIL_TEMPLATE_EVENTS.find((esemeny) => esemeny.id === eventId)?.variables,
  );
  return MAIL_TEMPLATE_VARIABLES.filter((valtozo) => nevek.has(valtozo.name));
}

/** Ismert esemeny-e. A vegpont ES a felulet ezt kerdezi, nem sajat listat. */
export function isMailTemplateEvent(id: string): boolean {
  return MAIL_TEMPLATE_EVENTS.some((esemeny) => esemeny.id === id);
}

export type MailTemplateValues = Readonly<Record<string, string>>;

export type MailTemplateRender =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly unknown: readonly string[] };

const HELY = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/**
 * ISMERETLEN VALTOZONAL NEM RENDERELUNK -- SE URESET, SE NYERS `{{...}}`-T.
 *
 * acrobot masodik kikotese, es az indoka a sajat lapomon is all: egy elgepelt
 * mezonevtol a mondat ERTELMES MARAD, csak mast mond. Ez a behelyettesites
 * legalattomosabb alakja: nem csonkit, hanem MODOSIT, es a hossz sem arulja el.
 *
 *   ures stringgel      "Kedves !" -- a vevo latja, mi meg nem tudjuk meg soha
 *   nyers `{{izé}}`-vel a vevo latja a belso mezonevunket
 *   NEM RENDERELUNK     a kuldes megnevezett okkal kimarad, es a naplo megmondja
 *
 * A harmadik a helyes: a nem kikuldott level POTOLHATO, a kikuldott nem.
 * MINDEN ismeretlen nevet osszegyujtunk, nem csak az elsot -- kulonben a
 * szerkeszto egyesevel, ujrakuldesenkent tudna meg, hany elgepelese van.
 */
export function renderMailTemplate(
  template: string,
  values: MailTemplateValues,
): MailTemplateRender {
  return behelyettesit(template, values, (ertek) => ertek);
}

/**
 * A KOZOS MAG: EGY MINTA, EGY ISMERETLEN-NEV SZABALY. A ket nyilvanos fuggveny
 * csak abban ter el, mit tesz az ertekkel, mielott beirja -- ha ket kulon
 * `replace` allna itt, a szoveges es a HTML level mast tartana ismeretlennek.
 */
function behelyettesit(
  template: string,
  values: MailTemplateValues,
  alakit: (ertek: string, helyzet: { tagon: boolean }) => string,
): MailTemplateRender {
  const ismeretlen: string[] = [];
  const text = template.replace(
    HELY,
    (_egesz, nev: string, hely: number, egesz: string) => {
      if (!Object.prototype.hasOwnProperty.call(values, nev)) {
        ismeretlen.push(nev);
        return "";
      }
      return alakit(values[nev] ?? "", { tagon: tagonBelul(egesz, hely) });
    },
  );
  return ismeretlen.length
    ? { ok: false, unknown: [...new Set(ismeretlen)] }
    : { ok: true, text };
}

/**
 * A HELY EGY TAG BELSEJEBEN ALL-E (`<a href="{{...}}">`), VAGY SZOVEGBEN.
 *
 * Tisztitott HTML-en megbizhato: ott a szovegben allo `<` es `>` mar
 * `&lt;`/`&gt;`, tehat a legutolso nyers `<` es `>` sorrendje eldonti.
 */
function tagonBelul(html: string, hely: number): boolean {
  return html.lastIndexOf("<", hely) > html.lastIndexOf(">", hely);
}

function escapeHtml(ertek: string): string {
  return ertek
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * A FORMAZOTT (HTML) SABLON BEHELYETTESITESE.
 *
 * Balazs kerese, 2026-09-26 14:10: HTML szerkeszto a levelsablonokhoz.
 *
 * AZ ERTEK SZOVEG, NEM HTML. Egy hibajegy cime (`Szuro <b> & tsa`) vagy egy
 * `"` a bejelentesben kulonben HTML-kent futna, illetve egy `href` attributumot
 * torne el. Ezert minden ertek escape-elve kerul be.
 *
 * A TOBBSOROS ERTEK (`tetelek`, `jegy_leirasa`) SZOVEGBEN `<br>`-t kap, kulonben
 * a HTML egy sorba vonna. TAGON BELUL (a link cime) a sortores szokoz lesz: egy
 * `<br>` egy attributumban nem sortores, hanem sertett jeloles.
 *
 * A KIMENET NEM TISZTITOTT. A hivo (a kuldes) utana a `sanitizeRichHtml`-t
 * futtatja, ES AZ DOBJA KI a nem `http(s)`/`mailto` linket, ami egy ertekbol
 * jott. Ez a fuggveny tiszta, fuggoseg nelkuli csomagban all, a tisztito nem.
 */
export function renderMailTemplateHtml(
  template: string,
  values: MailTemplateValues,
): MailTemplateRender {
  return behelyettesit(template, values, (ertek, { tagon }) => {
    const biztos = escapeHtml(ertek);
    return tagon
      ? biztos.replace(/\r?\n/g, " ")
      : biztos.replace(/\r?\n/g, "<br>");
  });
}

/**
 * A FORMAZAS ALTAL KETTEVAGOTT VALTOZOK.
 *
 * Ha egy helyorzo belsejere formazas kerul (`{{jegy<strong>szam</strong>}}`),
 * a `HELY` minta a HTML-en NEM illeszkedik: a level a nevet NYERSEN kuldene ki,
 * es az `unknownTemplateVariables` sem szolna, mert nem lat valtozot. Ez a
 * behelyettesites legrosszabb alakja -- nema modositas --, csak uj uton.
 *
 * A szerkeszto a valtozot atomkent kezeli, tehat onnan ilyen nem jon. De a
 * vegpont kozvetlenul is hivhato, es a kliens nem kontroll: ezt a SZERVER
 * kerdezi menteskor.
 *
 * A MERES: a tagok nelkuli szovegben talalt helyorzok kozul melyik NINCS meg
 * ugyanannyiszor a HTML szoveg-reszeiben (tagon kivul). A tagon belulieket
 * (`href`) szandekosan nem szamoljuk: azok a szovegbol eltunnek, nem
 * keletkeznek.
 */
export function splitTemplateVariables(html: string): readonly string[] {
  const szamol = (nevek: string[]) => {
    const db = new Map<string, number>();
    for (const n of nevek) db.set(n, (db.get(n) ?? 0) + 1);
    return db;
  };
  const epek = szamol(
    [...html.matchAll(HELY)]
      .filter((m) => !tagonBelul(html, m.index))
      .map((m) => m[1] as string),
  );
  const szoveg = html.replace(/<[^>]*>/g, "");
  const latszo = szamol([...szoveg.matchAll(HELY)].map((m) => m[1] as string));
  return [...latszo]
    .filter(([nev, db]) => db > (epek.get(nev) ?? 0))
    .map(([nev]) => nev);
}

/**
 * A SABLON ALLITASA A SZERKESZTESKOR -- HOGY A HIBA OTT DERULJON KI.
 *
 * Ugyanaz a motor, de a kimenete a SZERKESZTONEK szol, nem a vevonek. Enelkul
 * egy elgepelt mezonev csak a kovetkezo valodi kuldeskor bukna ki, amikor mar
 * senki nem emlekszik ra, hogy a sablont atirtak.
 *
 * AZ `allowed` KOTELEZO, ES EZ A LENYEG: az ESEMENY valtozoi, nem a kozos
 * lista. 2026-09-29-ig a kozos listahoz mert, igy egy MASIK esemeny valtozoja
 * (`kuldo_neve` az alairasi levelben) atment a mentesen, es a level kimaradt.
 */
export function unknownTemplateVariables(
  template: string,
  allowed: readonly string[],
): readonly string[] {
  const ismertek = new Set(allowed);
  const talalt = [...template.matchAll(HELY)].map((m) => m[1] as string);
  return [...new Set(talalt.filter((n) => !ismertek.has(n)))];
}

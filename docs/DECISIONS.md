# Döntési napló

## ADR-001 – A készlet elsődleges gazdája

**Döntés:** az Acropora ERP a készlet elsődleges nyilvántartása. Az UNAS az eladható webshopkészlet tükrét kapja.

## ADR-002 – Készletmozgás alapú modell

**Döntés:** minden változást megváltoztathatatlan készletmozgásként rögzítünk. Hibás bizonylatot ellenmozgással javítunk.

## ADR-003 – Külső integrációk queue-n keresztül

**Döntés:** UNAS- és Számlázz.hu-hívások háttérfeladatként futnak, egyedi idempotencia-kulccsal.

## ADR-004 – Bevételezéskor relatív készletváltozás

**Döntés:** normál bevételezés és eladás során `in/out` jellegű relatív változást küldünk. Teljes készletérték felülírása csak leltáregyeztetéskor használható.

## ADR-005 – Számlázz.hu elsődleges számlaszinkron, NAV napi ellenőrzés

**Dátum:** 2026-07-24

**Döntés:** a bejövő és kimenő **számlanyilvántartás** (M8.4) elsődleges,
push-alapú szinkronforrása a Számlázz.hu pénzügyi adatkapcsolata (M8.3). A
NAV Online Számla ehhez a nyilvántartáshoz kizárólag napi, független
teljességi/eltérés-ellenőrzésként (M9) kapcsolódik – nem elsődleges
adatforrás. Ez lezárja a korábban nyitott üzleti döntést (lásd
`ACROPORA-OS-MASTER-MILESTONE-PLAN.md` 11. fejezet, #6 pont).

**Kiterjesztés a bevételezésre:** a tulajdonos megerősítette, hogy hosszabb
távon a Számlázz.hu bejövő számla push (M8.3) **ki fogja váltani** a
2026-07-24-én épített, NAV `queryInvoiceDigest`/`queryInvoiceData`
lekérdezésen alapuló belföldi bevételezési segédletet
(`/beszerzes/nav-szamlak`) is. Ez **nem azonnali** változás: a NAV-alapú
bevételezési folyamat a Számlázz.hu-integráció megépüléséig változatlanul
üzemel, és a leváltás csak azután történik, hogy az M8 számlanyilvántartás
és a bejövő push-fogadás bizonyítottan működik. A NAV-alapú bevételezési
kód eltávolítása/deprecate-elése ezért **külön, jövőbeli munkacsomag**, nem
része az M8 kezdeti implementációjának.

**Miért:** a Számlázz.hu-nál a beszállítói/vevői számla a tényleges,
strukturált forrás (tételek, ÁFA-bontás, PDF), amit ő maga állít elő vagy
fogad be; a NAV Online Számla ugyanerre az adatra csak utólagos,
jelentési célú, kevésbé kényelmes lekérdezési felületet ad. A NAV
ugyanakkor a bejelentett számlák **teljességének** független ellenőrzésére
alkalmasabb, mint elsődleges munkafolyamat-forrásnak.

**Hogyan alkalmazzuk:** minden új M8-implementációs munka a Számlázz.hu
adatmodellt és push-fogadást tekinti elsődlegesnek; a NAV-integráció (M9)
csak ez után, ehhez képest egyeztető szerepben épül tovább. A meglévő
NAV-alapú bevételezési UI/kód (`/beszerzes/nav-szamlak`,
`NavIncomingInvoice`, `nav-online-invoice.client.ts`) érintetlen marad,
amíg a tulajdonos külön jóvá nem hagyja a leváltását.

## ADR-006 – M8.2 kimenő automatikus számlázás visszabontása read-only UNAS-tükörré

**Dátum:** 2026-07-27

**Döntés:** a korábban megépített M8.2 "kimenő automatikus számlázás" (worker

- állapotgép + lease/retry + Számlázz.hu Agent API `createInvoice` hívás +
  UNAS-visszaírás) teljes egészében visszabontásra került. A webshop
  (UNAS) rendelésekhez tartozó kimenő számlát **soha nem** az Acropora OS
  állítja ki – azt a UNAS beépített Számlázz.hu-modulja végzi. Az Acropora
  OS ehelyett egyirányú, read-only tükröt vezet: a meglévő UNAS
  rendelésszinkron (`unas-order-sync`) a `getOrder` válasz
  `Invoice.Status`/`Number`/`Url` mezőit `SalesOrder.unasInvoiceStatus`-ba
  és egy általános `Invoice` sorba (`source=UNAS`) másolja, konfliktus
  esetén (két rendelés ugyanarra a számlaszámra) felülírás nélkül. Ez lezárja
  a korábban nyitott architektúra-kérdést (lásd
  `ACROPORA-OS-MASTER-MILESTONE-PLAN.md`, "M8 – Számlázz.hu Integration and
  Invoice Registry", "Végleges architektúra (2026-07-27)" alfejezet, A) pont).

**Miért:** a UNAS Számlázz.hu-modulja már ki van fizetve és üzemel a
webshopon – egy párhuzamos, Acropora OS-oldali `createInvoice`-hívás
dupla számlázás, számsorrend-ütközés és jogi/adózási kockázat nélkül nem
építhető biztonságosan a jelenlegi UNAS-adatstruktúra mellett (nincs
UNAS-oldali "foglalás"/zárolás a dupla kiállítás ellen). Az egyirányú,
read-only tükrözés ugyanazt az üzleti célt (a webshop-számla adatai
látszanak Acropora OS-ben) kockázat nélkül szolgálja ki.

**Hogyan alkalmazzuk:** az Acropora OS soha nem hív Számlázz.hu Agent API
`createInvoice`-t webshop-rendeléshez, soha nem ír vissza számlaadatot a
UNAS-ba, és nem futtat számlázási workert/ütemezőt/lease-állapotgépet.
Hiányzó UNAS-adatot (dátum, összeg) nem szabad kitalálni vagy
rendelés-összegből levezetni – ezek a mezők `null` maradnak, amíg a
Számlázz.hu pénzügyi adatkapcsolat (M8.3, még nem implementált) utólag,
`invoiceNumber` alapján párosítva fel nem tölti őket. A nem-webshopos
(munkalap/POS/kézi) kimenő számlázás – ahol Acropora OS ténylegesen
kezdeményezhet Számlázz.hu API-hívást – külön, jövőbeli mérföldkő, ez a
döntés nem vonatkozik rá (lásd a milestone-terv C) pontja).

## ADR-007 – Az Acropora OS és a Medusa közötti azonosság, és az első vetítés

**Dátum:** 2026-08-25

**Döntés:** melyik Acropora OS termék melyik Medusa termék, azt az
`ExternalReference` táblában tartjuk nyilván, `MEDUSA` rendszerrel. **Nem új
szerkezet:** a leképezés a UNAS-nál is ezen áll, és a tábla két irányban
egyedi kulcsot visel (`[system, entityType, externalId]` és
`[system, entityType, entityId]`), tehát rendszerenként egy termékhez egy
külső azonosító tartozhat, és egy külső azonosítóhoz egy termék. Csak a
felsorolás értéke hiányzott, és
az `OTHER` használata nem megoldás lett volna, hanem összemosás: attól
kezdve nem lehetne megmondani, mi a Medusa és mi minden más.

**A kör állítása nem az átvitel, hanem a MEGISMÉTELHETŐSÉG.** Az
újrafuttatás nem hoz létre második terméket: ha van leképezés, a meglévőt
módosítja; ha nincs, előbb megnézi a célt is, a törölt sorokkal együtt, és
ha ott áll a mi külső azonosítónk, a leképezést helyreállítja ahelyett,
hogy újat hozna létre.

**Ahol nem lehet biztosan dönteni, megállunk, és a megállás előtt csak
olvastunk.** Négy ok: nincs cikkszám; a keresés kimerítette az ötvenes
limitet (csonkolt halmazon nem döntünk, mert a lista nem rendez); két élő
találat viseli ugyanazt az azonosítót; és a csak törölt találat, vagyis a
megszakadt azonossági lánc. Az utolsónál a létrehozás két terméket adna
ugyanazzal az azonosítóval, a visszaállításra pedig az admin API-n nincs
művelet, ezért a megállás a visszafordítható válasz.

**Az ár szándékosan kimaradt, és ez állítás, nem mulasztás.** A változat
ár-tömbje üresen megy: a mező azért van ott, mert a Medusa termék-létrehozó
végpontja megköveteli (mérve: `Invalid request: Field 'variants, 0, prices'
is required`, HTTP 400), a tartalma azért üres, mert az Acropora OS-ben
nincs önálló eladási ár, csak a webshop árának tükre. Ütemező sincs: az
első betöltés ember által indított, egyszeri művelet.

**Amit a kör közben MÉRTÜNK a Medusa oldalán** (2.19.0, a telepített
csomagokból, nem dokumentációból). Ezek a kikötések nem feltevések:

- a titkos API kulcs **teljes jogú**: jogkör-választás nincs, a `type` mező
  kétértékű (`publishable` vagy `secret`), és az nem jogkör;
- **lejárat mint mező nincs**, de a késleltetett visszavonás (`revoke_in`)
  ugyanazt tudja, tehát rövid élet mint képesség van;
- a **visszavonás azonnal hat**: a hitelesítés minden kéréshez az
  adatbázisból listáz, és nincs gyorsítótár a hitelesítési úton;
- a **`last_used_at` soha nem íródik**, tehát a felületén látható üres
  érték nem bizonyíték arra, hogy a kulcsot nem használják;
- a jogosultsági rendszer (`rbac`) **kapcsolótól függ**, és a kulcs sosem
  kap szerepkört: ha valaha bekapcsolják, a gépi hívásaink `403`-at kapnak.
  A `401` és a `403` ezért nem keverhető össze: az első a kulcsról szól, a
  második a másik oldal beállításáról.

**Amit a leképezés egyedisége NEM véd:** a Medusa sorát. Két párhuzamos
futás, ami nem talál leképezést, mindkettő létrehozhat odaát; a kulcs csak
a második leképezés-írást utasítja el, addigra viszont két termék áll. Ezt
terméken belüli egyetlen író zárja le, nem ez a kulcs.

**Ami ebből a körből tanulság lett, és megváltoztatja, hogyan dolgozunk:**
a `create` bemenetének alakját sokáig semmi nem tartotta (a szolgáltatás
tesztje a hívás-sorrendet mérte, a kliensé a keresést), és a hiány élesben
derült ki, egy 400-as elutasításban. Azóta két védvonal tartja: a típusban
az üres tuple, és egy állítás a teljes payloadra.

## ADR-008 – A címkére kerülő eszközszám bélyege helyi idő szerint áll, jelöléssel

**Dátum:** 2026-08-27

**A hiba, amit javít:** a dokumentum-kódok bélyege a `toISOString()` értékéből
készül, ami UTC. Nyáron ez két órával a magyar fali óra mögött jár, és este
22:00 után **a dátum is elcsúszik**: egy helyi idő szerint augusztus 28-án
00:30-kor kiadott eszközszámban `20260827` áll. Mérve: a bélyeget **senki nem
fejti vissza dátummá** – a címke a szám utolsó két blokkját mutatja, a keresés
`contains` illesztés, a rendezés a létrehozás mezője szerint megy –, tehát az
átállás semmilyen számítást nem tör el. Egy **ember** viszont leolvassa a
szalagról, és neki rossz óra, néha rossz nap.

**Döntés:** az eszközszám bélyege Europe/Budapest szerint áll, és az időpont
blokkja egy záró kisbetűs `h`-t kap: `ESZK-20260827-035000h-3906`.

**Miért kell jelölés:** a már kiadott számok visszamenőleg nem változnak, tehát
a sorozatban van egy pont, ahol a bélyeg jelentése megváltozik. Jelölés nélkül
ugyanaz a mező két dolgot jelentene, kívülről megkülönböztethetetlenül – ami
**rosszabb, mint az egységesen rossz érték**, mert azt legalább át lehet
számolni.

**Miért az időpont blokk végén:** a címkére a szám utolsó két blokkja kerül, így
egy dátum-blokkba tett jelölő pontosan annak lenne láthatatlan, akinek szól. És
miért kisbetű: a szám vége csupa nagybetűs hexa, tehát a kisbetű az egyetlen
karakter a kódban, ami nem illik a mintába – magyarázat nélkül elüt.

**A hatókör egyetlen hely, és teszt tartja ott:** minden más család bélyege UTC
marad. A beszerzési bizonylatszám és a POS rendelésszám **külső rendszerbe is
kimegy** (NAV, UNAS, szamlazz.hu), és azok alakjának megváltoztatása nem ennek a
körnek a dolga. A hatókör egyetlen sorral tágítható úgy, hogy semmilyen más
teszt nem bukna el – ezért őrzi `stamp-scope.spec.ts`.

**Sorrend:** ez a változás a QR-geometria **mögött** áll, egyirányú függéssel. A
jelölt szám egy karakterrel hosszabb, és a régi címke feliratsávjába a spec 10
százalékos tartalékával nem fér bele (23,62 mm kellene, 22,50 van); a
19,05 mm-es QR mellett a sáv 24,19 mm, és kifér. Fordítva nem áll: a
QR-változtatásnak saját indoka van (a modul legyen egész számú nyomtatási pont
minden 60-nal osztható felbontáson).

## ADR-009 – A munkalapszám globális éves sorozat, partner tag nélkül

**Dátum:** 2026-08-27

**Döntés:** a munkalapszámból a partner tagja kimarad, mert a lap címe már
azonosítja a partnert (tulajdonosi döntés, 2026-08-25). Az alak
`BIO-2026-001`, és **az egyediséget a sorozat adja**: egy számláló évenként, az
egész cégre.

**Amit ez a döntés helyett kizár:** a partner tag elhagyása önmagában ütköző
számokat állítana elő. A számláló ma `(partnerCode, departmentCode, year)`
hármasonként fut, tehát két különböző partner azonos kódú egysége ugyanabban az
évben mindkettő `BIO-2026-001` számot kapná, és a `Worksheet.number` egyediségi
megkötése miatt a második lap **lezárása hasalna el, a felhasználó előtt**. Az
egység kódja ma csak partneren belül egyedi, és a `BIO` tipikus név.

**A két elvetett alak:** a teljes helyszín-út a számban (`BIO-FNM-2026-001`)
nem old meg semmit, mert két partner útja is lehet azonos – csak ritkábbá és
kiszámíthatatlanabbá teszi az ütközést. A globálisan egyedi egység-kód
visszavonná a helyszín-fa egyik tulajdonságát (két különböző ág alatt ugyanaz a
kód megengedett), anélkül hogy megcáfolná.

**A számláló ÚJ tábla, nem a régi átalakítása.** Kézenfekvő lenne a két
kódmezőt nullázhatóvá tenni és a globális sort azzal jelölni, hogy mindkettő
`NULL` – és ez ugyanaz a csapda, mint a helyszín-fánál: a Postgresben a NULL nem
egyenlő önmagával, tehát a `@@unique` a globális soron nem érne semmit, és két
párhuzamos lezárás két számláló-sort hozna létre ugyanarra az évre.

**A váltás pontja magától látszik**, ezért itt nem kell jelölés: a partner tag
eltűnése maga a jel. A régi és az új szám **nem tud ütközni** (más karakterlánc),
tehát az új sorozat 1-ről indulhat, és a régi lapok számát nem kell átírni.

**Az ára, amit vállalunk:** egy egység saját lapjai nem lesznek egymás utániak
(`001`, `007`, `013`). A könyvelési hiánytalanság sértetlen, mert az egy
sorozatra vonatkozik, és az hézagmentes – de ember szemmel ez ugrálásnak
látszik, és a szervizes látni fogja.

## ADR-010 – A szervizpartner helyszínei fát alkotnak, és a gyökér védelme külön indexen áll

**Dátum:** 2026-08-27

**Döntés (tulajdonosi, 2026-08-25):** a szervizpartner helyszínei **több
szinten** állhatnak – Fank, azon belül Biodóm, azon belül Nagy főkamedence –,
nem két rögzített szinten. A kód három karakter, a teljes alak `FANK-BIO-FNM`.

**AMI NEM MELLÉKTERMÉK, HANEM A FA LÉNYEGE:** két **különböző ág** alatt
ugyanaz a kód megengedett. A Fank alatti `BIO` és a Korallszirt alatti `BIO`
egyszerre létezhet; **egy szülőn belül** viszont két testvér nem viselheti
ugyanazt a kódot. Ez a szabály az, amiért a megkötés `(customerId, parentId,
code)`, és nem `(customerId, code)`.

**ÉS EZÉRT KELLETT EGY MÁSODIK, RÉSZLEGES INDEX.** A hármas megkötés a
**legfelső szinten nem ér semmit**: a PostgreSQL-ben a `NULL` nem egyenlő
önmagával, tehát két gyökér-sor azonos kóddal átmenne rajta – és a bevezetés
pillanatában **minden sor gyökér-szintű volt**. A korábbi garancia tehát
csendben elveszett volna. Ezt a `WorksheetDepartment_customer_root_code_key`
részleges egyedi index tartja meg (`WHERE "parentId" IS NULL`), amit a Prisma
séma nem tud kifejezni, ezért a migrációban áll nyers SQL-ként.

**A kettő EGYÜTT adja azt, amit korábban egy megkötés adott.** Aki a két indexet
eggyé akarja egyszerűsíteni, ezt a bekezdést keresse meg előbb: az
egyszerűsítés a gyökér-szintet védtelenül hagyja, és a hiány nem hibaüzenetben
jelentkezik, hanem két azonos nevű helyszínben.

**Mérve, nem levezetve** (2026-08-27, külön, üres adatbázison, minden
migrációval): két gyökér azonos kóddal elutasítva, két testvér azonos kóddal
elutasítva, ugyanaz a kód más ág alatt átmegy. Ugyanez a három eset azóta az
integrációs specben áll, tehát a CI tartja.

**Egy következmény, amit érdemes tudni:** a szülőre `Restrict` áll, tehát egy
`deleteMany` a fa fölött a sorrendtől függően elhasalhat. A takarítás ezért
levélről gyökér felé halad.

## ADR-011 – A telefon offline OLVAS, de nem ír, és a mentett másolat sosem néma

**Dátum:** 2026-08-27

**Döntés:** a mobil alkalmazás helyszíni eszközkatalógusa térerő nélkül is
működik OLVASÁSRA (lista, adatlap, QR-feloldás), az ÍRÁS viszont továbbra sem
sorolódik helyben. A `sync_queue` tábla marad, de nem hív senki.

**Miért nem szimmetrikus a kettő.** Az olvasás offline másolata legrosszabb
esetben elavult adatot mutat, és ezt ki lehet írni a képernyőre. Az offline
írásnál a hiba nem látszik: két kolléga ugyanazt a lapot módosítja, és az
ütközés csak a szinkronnál derül ki, amikor már mindketten továbbmentek. A
`docs/MOBILE-DEVELOPMENT.md` protokoll-szabályai (idempotencia, ütközés-kezelés,
soha nem aláírunk offline) pont ezért állnak ott: az írás külön munka, saját
bizonyítási kötelezettséggel.

**Mit tárolunk a készüléken.** Két külön táblát, és a különbségük a felületen is
látszik:

- `cached_assets`: minden aktív, szerviz partnerhez tartozó eszköz listasora. A
  lista MINDEN oldalát lehúzzuk, nem csak az első ötvenet, mert a szerelő azt a
  matricát olvassa be, amelyik előtte van.
- `cached_asset_details`: a teljes adatlap, de csak arról, amit valaki már
  megnyitott térerővel. Eszközönként egy hívás egy nagyobb partnernél percekig
  tartana, és a lista megnyitását tenné használhatatlanná.

Ezért a mentett adatlap KÉTFÉLE lehet, és a sáv kimondja, melyik: a listából
összerakott lap hiányos (leírás, beszerelés dátuma, garancia, részegységek), és
mivel a hiányzó mezők a repó szabálya szerint nem üres sorként, hanem sehogy nem
jelennek meg, a hiányukról semmi más nem szólna.

**A mentett másolat sosem néma.** Egy offline lista pontosan úgy néz ki, mint egy
online. Ha nem mondjuk ki, a szerelő a tegnapi adat alapján dönt, és nem tudja,
hogy döntött. A sáv a kor mellett azt is jelzi, ha a másolat régi, MÉG térerő
mellett -- akkor van értelme frissíteni, nem a helyszínen.

**A készülék offline jelzése nem dönt.** A `netinfo` tévedhet, ezért a lekérdezés
mindig elindul, és a mentett másolat csak akkor kerül elő, ha a hívás tényleg
elhasalt. Egy rosszul jelentő jelzés így legfeljebb egy fölösleges sávot ír ki,
nem tart vissza egy működő lekérdezést.

**Kijelentkezéskor a másolat törlődik.** Partner-eszközök adatai ülnek a
készüléken, a telefon pedig gazdát cserélhet. A törlés helyi művelet, tehát
akkor is lefut, ha maga a kijelentkezés hívása nem ért el a szerverhez.

**Ami nyitva marad:** a felső korlát (ma húsz oldal, ezer eszköz) becslés, nem
mérés. Ha egy telepítés ezt túllépi, a felület kiírja, hány eszköz maradt ki --
és akkor lesz adatunk arról, mekkora korlát kell.

## ADR-012 – A menü egy közös forrásból származik, és a telefon a szerverről kapja

**Dátum:** 2026-09-02

**Döntés:** a menü szerkezete EGY forrásból származik, amit a webes felület és a
szerver is olvas, a telefon pedig a szervertől kap meg a `GET /auth/me`
válaszában. A jogosultság marad a kapu; a menü-adat csak elrejteni tud,
engedélyezni nem.

**A mérés, amiből következik (2026-09-02):** a menü ma két helyen áll, két külön
névkészlettel. A weben 27 tétel egy kódba írt tömbben, tételenként egy
jogosultsági kulccsal. A telefonon 7 csempe, három különböző módon kapuzva: öt
tükrözött képesség-táblából (`assetsView` ott, `service.view` a szerveren), egy
szerep-listából, és a "látszik-e" külön áll a "megnyitható-e" mezőtől. Ebből jött
a korlát, amit ez az ADR old fel: a telefon menüjének megváltoztatása
kódváltozás, tehát új bolti kiadás, míg a weben ugyanaz egy sor.

### Miért a `GET /auth/me` bővítése, és nem külön végpont

Mindkét kliens **már hívja**, pontosan akkor, amikor a keretet felépíti (a mobil
induláskor, a web a munkamenet betöltésekor). Egy válaszban nincs részleges
állapot. Egy testvérvégpont két új állapotot hozna létre, amelyek ma nem
léteznek: mit rajzol a keret, amíg az a hívás tölt, és mit, ha hibázik.

**Amit ez költ:** a `/auth/me` válasza nő. Ha a menü később nagyra nő, vagy saját
gyorsítótár-élettartamot kap, a szétválasztás visszafelé kompatibilis lépés (új
végpont, a mező egy ideig mindkettőben) – ezért nem zár be semmit.

### AZ ÍGÉRET HATÁRA, SZÓ SZERINT

**Elrejteni új kiadás nélkül lehet. Megmutatni csak azt lehet, amit a TELEPÍTETT
alkalmazás már ismer: a képernyő a buildben van.** Egy új menüpont a telefonon
továbbra is kiadást igényel.

Ez a mondat azért áll itt szó szerint, mert enélkül a döntés "a menü a szerverről
jön, tehát nincs több kiadás" alakban fog továbbutazni – és az fele igaz.

Ebből következik a kliens szabálya: az **ismeretlen azonosítójú tételt hagyja ki**,
ne próbálja kirajzolni. Egy újabb szerver így nem tör el egy régebbi alkalmazást;
a verzió-csúszás normál állapot, nem kivétel.

### Az új oldal alapértelmezése: LÁTSZIK

Egy oldal, amit a kód már ismer, de a menü-adat még nem, **alapértelmezetten
látszik annak, akinek a joga megvan.**

**Az indok, és ezért áll itt, mert a fordítottja látszik biztonságosabbnak:** a
túl tág láthatóság HANGOS – valaki szól, hogy lát valamit, amit nem kellene, és
egy sorral javítható. A túl szűk NÉMA: egy kész funkció láthatatlan marad, és
senki nem keresi, mert nem tud róla. A ritkább, de rejtve maradó hiba a drágább.

Ebből következik a határ: **a jogosultság a kapu, az adat csak elrejteni tud.**
Egy adatsor sosem adhat láthatóságot annak, akinek a joga hiányzik – különben a
beállítás-felület jogosultság-osztóvá válna, és a kapu két helyre kerülne.

### A NAV-csempe: szerep-listás ág marad, lejárati feltétellel

**Mérve:** a csempe mai szerep-listája (OWNER, ADMIN, MANAGER, WAREHOUSE,
VIEWER) **pontosan** azoké, akiknek `purchasing.view` joguk van – tehát egyetlen
joggal kifejezhető, holott a kód kommentje három jogot nevez meg
(`settings.manage` + `customers.manage` + `purchasing.view`; azok `all` alakban
csak OWNER-t és ADMIN-t, `any` alakban SALES-t is adnának).

**Döntés:** a forrás ismer egy szerep-listás ágat, és azon **egyetlen** tétel áll.

**A két elvetett út, és miért – hogy fél év múlva ne kelljen újra megmérni:**

- **`purchasing.view`-ra cserélni.** Ma betűre ugyanaz a viselkedés. A tévedése
  később jön elő, és **néma**: ha valaki egyszer ad `purchasing.view` jogot a
  SALES szerepnek, a csempe megjelenik nála, és senki nem fogja egy refaktorhoz
  kötni. A két szabály ma egybeesik, de nem ugyanaz.
- **`all` a három jogra**, ahogy a komment szándéka sugallja. Ez **azonnal**
  elvenné a láthatóságot a MANAGER, a WAREHOUSE és a VIEWER szereptől, és ez is
  néma: aki eddig látta, annak eltűnik, hibaüzenet nélkül.
- A szerep-listás ág tévedése ezzel szemben **hangos**: ha rossz a lista, valaki
  azonnal szól, és egy sorral javítható.

**És a lejárat, mert egy kivétel feltétel nélkül örökre megmarad:** a
szerep-listás ág `retiredBy` mezője **kötelező**, és megnevezi, mi szünteti meg –
az a kimondott döntés, hogy a csempe joga `purchasing.view` legyen. Ma nincs
értelme megkérdezni: a csempe nem nyitható meg (`enabled={false}`), és egy nem
nyitható csempe láthatóságáról dönteni ugyanaz a hiba lenne, mint egy üres
oldalhoz jogosultsági szabályt tervezni. Amikor a funkció épül, a szabály **bele**
kerül, nem rá.

**Jog-halmaz (bármelyik/mindegyik) szándékosan nincs.** Mérve: ma egyetlen tétel
sem kéri – mind a 26 webes oldal és a 7 csempéből 6 pontosan egy jogon áll.
Előrelátást nem építünk oda, ahol a mérés azt mondja, hogy senki nem kéri, és ez
azért olcsó, mert a bővítés visszafelé kompatibilis: egy jogból bármikor lehet
egyelemű halmaz úgy, hogy a régi alak értelmezése megmarad.

### Amit ez a lépés menet közben lezárt

A webes keret és a felhasználó-szerkesztő "mely oldalakat éri el ez a szerep"
előnézete **két külön listát fűzött össze**, és el is csúsztak (mérve
2026-09-02): az előnézet kihagyta a Tartalom oldalt, és duplán sorolta a két
szerviz-menüpontot – 26 oldal helyett 27 tételt mutatott. Ez nem a telefonról
szólt, hanem ugyanarról a hibafajtáról egy felületen belül. Az összefűzés
mostantól egy helyen áll (`allNavigationPages`), tehát ez az elcsúszás nem
"javítva lett", hanem nem tud előállni.

### AZ ÁLLAPOT: MI ÁLL EBBŐL MA, ÉS MI A TERV

Ez az ADR a **döntést** rögzíti, nem a kész állapotot. A bevezetés négy lépés,
mindegyik külön PR, és a sorrend kötött: **előbb álljon az új állítás, csak
utána essen ki a régi** – nem lehet olyan kör, amelyben semmi nem méri.

1. **KÉSZ.** A forrás létrejött (`packages/types/src/navigation.ts`), a webes
   felület onnan dolgozik, és két háló őrzi, hogy a viselkedés nem változott: a
   webes menü minden szerepre azt adja, amit a korábbi, kódba írt kulcsok adtak,
   a forrás mobil nézete pedig azt, amit a telefon mai táblái.
2. **KÉSZ.** A szerver kiadja a `GET /auth/me` válaszában, a kérőre már szűrve.
   Menet közben derült ki, hogy a telefon **friss bejelentkezéskor** nem hívja az
   `/auth/me`-t, hanem a bejelentkezési válaszból veszi a felhasználót – így a
   menü csak egy alkalmazás-újraindítás után érkezett volna meg. Mindkét belépési
   pont ugyanazt adja, és állítás követeli meg, hogy egyezzenek.
3. **KÉSZ.** A telefon a kiadott válaszra áll át. A mobil táblái megmaradnak,
   tehát két független forrás áll egyszerre, és mindkettő mérve van.
4. **KÉSZ, DE NEM ÚGY, AHOGY A TERV MONDTA.** Eredetileg ez állt itt: "csak
   ezután esik ki a mobil tábla és a hozzá tartozó két ellenőrzés". A 3. lépés
   után elvégzett mérés szerint **ez nem lehetséges**, két független okból:

   - A képesség-táblákat a kezdőképernyőn **kívül** 11 képernyő használja. Ebből
     4 a `*Manage` kulcsokat, amik nem menü-kérdések: a közös forrás azt írja le,
     mit **lát** valaki, nem azt, mit **csinálhat**. Ha "manage" is bekerülne a
     kiadott válaszba, a jogosultság-táblát duplikálnánk egy menü-forrásban.
   - A `*View` kulcsok többsége **alképernyőt** véd (`assets/[id]`, `orders/[id]`,
     `assets/new`, `assets/scanner` és társaik): a 11-ből csak 4-nek van saját
     menüpontja. A menü arról szól, mi jelenjen meg a kezdőlapon; ezek sosem
     jelennek meg ott.

   **A két ellenőrzés ezért marad**, és ez nem engedmény: amíg a táblák élnek,
   van tárgyuk, és a kivételükkel épp azok a helyek maradnának őrizetlenül, ahol
   a tábla tovább él.

   **Ami valóban elvégeztetett:** a kezdőképernyő visszaesése kiesett. A telefon
   csempéi kizárólag a kiadott menüből jönnek, és a telefonon már nincs
   szerepkör-lista sem. Az indok nem az, hogy a tartalék ág fölösleges, hanem
   hogy **néma**: ha a kiszolgáló egyszer mégsem küld menüt, csendben a régi
   táblákból dolgozna, és senki nem venné észre.

   **De nem üres képernyő lett belőle, hanem megnevezett hibaállapot** (acrobot
   döntése, 2026-09-02). Az érv, amit a két felállított lehetőség nem tartalmazott:
   egy üres kezdőlap **pontosan úgy néz ki**, mint egy jogosultság nélküli
   felhasználó kezdőlapja. A helyszínen álló szerelő nem tudná megkülönböztetni a
   kettőt, és azt hinné, elvették a jogait. A képernyő ezért kimondja, hogy a menü
   nem érkezett meg, hogy **nem a jogosultságáról van szó**, és ad egy
   újrapróbálást – az a `retryRestore`, vagyis ugyanaz a lekérés, ami induláskor
   fut, kijelentkezés nélkül.

   Ez nem terméki döntés a felhasználó felé, ezért nem került a tulajdonos elé: a
   kérdés nem az, mit lásson valaki normál működésben, hanem hogy egy hibaállapot
   **nevesítve** legyen-e. A nevesítés mindig jobb.

**Az ígéret ("elrejteni új kiadás nélkül lehet") a 2. és 3. lépéssel vált igazzá.**
Mindkettő bent van; az itteni státuszok a `main` ágon mért állapotot írják le.

### Amit ez az ADR NEM dönt el

A beállítás-felület és a felhasználónkénti felülbírálat. Mindkettő külön terv, és
ez az ADR az előfeltételük, nem a helyettesítőjük.

### MEGNEVEZETT, ELHALASZTOTT MUNKA: a telefon a JOGAIT is a szerverről kapná

Ez az, ami valóban nyugdíjazná a telefon képesség-tábláit – és **ma nem
csináljuk meg**. Azért áll itt megnevezve, mert egy elhalasztott munka, aminek
nincs neve, fél év múlva újra fel lesz fedezve; és mert e nélkül a "majd a 4. lépés megoldja" tovább élne olyan várakozásként, amit senki nem mért meg.

**Mit igényelne:** új fogalom a munkamenet válaszában (a kérő jogosultságai, nem
csak a menüje); mind a **11 képernyő** átírása, amely ma a táblákból dolgozik; és
a `*Manage` jogok kliens-oldali értelmezésének eldöntése – az ugyanis nem
láthatóság, hanem művelet, és a kettő nem ugyanaz a kérdés.

**Amit ez megszüntetne:** a kézzel karbantartott tükör a telefonon, és vele a két
ellenőrzés, aminek ma van tárgya.

## ADR-013 – A hibajegy naplójában az esemény FAJTÁJA kimondott oszlop

**Dátum:** 2026-09-02

**A döntés acrobot döntése, nem a tulajdonosé.** Nincs olyan üzenete Balázstól,
ami erről szólna, tehát ez a bekezdés felülvizsgálható: ha egy mérés megdönti,
megfordul. (Azért áll itt kimondva, mert egy kölcsönvett tekintély bezár egy
kérdést, amit nyitva kellene hagyni.)

**Döntés:** a `ServiceJobEvent` sor fajtáját külön oszlop mondja meg
(`kind`, `ServiceJobEventKind`), és NEM egy másik mező hiánya. A `toStatus`
nullázhatóvá válik, de a fajtát nem ő jelzi.

**AZ INDOK, ÉS NEM SZÉPÉSZETI: a hiány rossz jel.** Ha az esemény fajtáját a
`toStatus` hiánya jelölné, akkor egy ELFELEJTETT `toStatus` pontosan ugyanúgy
nézne ki, mint egy szándékosan más fajtájú esemény. A szándékot nem lehetne
megkülönböztetni a mulasztástól, és a tévedés nem szólna: csendben egy másik
sorfajta keletkezne. Az adatbázis nem tud jelezni egy olyan hibát, amit a saját
szerkezete értelmes állapotnak lát.

**A második ok mérésből jön: a MEGLÉVŐ sorok értelme nem változhat.** A
migráció pillanatában minden tárolt sor állapotváltás volt. Ha csak a `toStatus`
válna opcionálissá, a régi sorok fajtája visszamenőleg a mező kitöltöttségéből
következne — igaz maradna, de a séma többé nem GARANTÁLNÁ. A diszkriminátor
alapértékkel ezt kimondja: minden meglévő sor explicit `STATUS_CHANGE` lesz.

**A mezők együtt állását adatbázis-szintű CHECK tartja**
(`ServiceJobEvent_kind_fields_agree`). Enélkül a `kind` csak címke volna a sor
mellett, és keletkezhetne cél-állapot nélküli `STATUS_CHANGE` — pontosan az az
állapot, amit a döntés meg akar szüntetni.

**AZ ELVETETT ALTERNATÍVÁK, ÉS MIÉRT NEM AZOK LETTEK:**

1. **Opcionális `toStatus`, külön fajta-oszlop nélkül.** Ez a legkisebb
   szerkesztés, és ez a baja: a jel és a jelentés elválik. A hiány nem hordoz
   szándékot, tehát az olvasó minden későbbi esetben KÖVETKEZTETNE, és a rossz
   következtetés néma. Ráadásul a régi sorokra visszamenőleg is elveszti a
   garanciát (lásd fent).
2. **Külön tábla eseménytípusonként.** Erősebb, mint az első: mindegyik tábla
   pontosan a maga mezőit hordozná, és nem kellene CHECK. De a napló KÉRDÉSE
   időrendi és vegyes („mi történt a jeggyel"), tehát minden olvasás
   `UNION`-ná válna, az időrendi lapozás pedig táblákon átívelő rendezéssé. Egy
   új eseményfajta ilyenkor nem egy enum-érték, hanem egy tábla, egy index és
   egy ág minden olvasóban. A közös tábla ára egy CHECK; a külön tábláké minden
   jövőbeli olvasó.

**MI FORDÍTANÁ MEG:** ha egy eseményfajta olyan mezőket hozna, amiket a
többivel semmi nem oszt meg (például egy alkatrész-rendelés a maga
mennyiségével, szállítójával, árával), akkor a közös tábla nullázható oszlopok
gyűjteményévé válna, és a CHECK ágai fajtánként külön szabályhalmazt írnának le.
Az a pont a 2. alternatíva pontja: **amikor a CHECK hosszabb lesz, mint a közös
mezők listája**, akkor a fajták már nem egy táblába valók.

**Ami ma NINCS meg, és szándékosan:** ezt a két új fajtát (`WORKSHEET_ATTACHED`,
`WORKSHEET_DETACHED`) egyelőre semmi nem ÍRJA. A séma hordozza őket, az írási út
külön szelet. Ez nem elfelejtett bekötés: a megjelenítés és az írás előtt az
adat alakjának kell állnia.

## A mértékegység törzsadat, fajtával — és nem `Unit` a neve (2026-09-16)

**A KÉRÉS.** Balázs: az eszközön legyen teljesítmény mező (szám) és mellé
mértékegység legördülő; a mértékegységek a Beállítások alá kerüljenek, saját
menübe. Globális lista, nem partnerenkénti. acrobot kikötése: „két párhuzamos
mértékegység-lista utólag nem vonható össze", tehát a modell úgy készüljön, hogy
a munkalap később ugyanezt használhassa.

**A MÉRÉS, AMIBŐL A DÖNTÉS KÖVETKEZIK.** A sémában ma **tíz** szabad szöveges
mértékegység-mező áll, és azok **legalább két, egymással nem keverhető
világból** valók:

    MENNYISÉG   db, óra, ml      ProductVariant (+secondaryUnit), StockMovementLine,
                                 SalesOrderLine, PurchaseOrderLine,
                                 PurchaseInvoiceLine, InvoiceLine, WorksheetLine
    MÉRÉS       mg/l, °C, µg/l   AquariumMeasurement, IcpResult

A `WorksheetLine` saját sémakommentje ki is mondja: „Mértékegység (db, óra) --
soronként változik, ma szabad szöveg". Az eszköz teljesítménye (W, l/h) egy
harmadik fajta.

**A DÖNTÉS.** Egy tábla (`UnitOfMeasure`), **fajta-oszloppal**
(`QUANTITY | MEASUREMENT | PERFORMANCE`). Egy karbantartott lista, egy menü; a
választók a fajtájukra szűrnek.

**AZ ELVETETT ALTERNATÍVÁK:**

1. **Egy lapos lista, fajta nélkül.** Ez pontosan az, amit a kérés szó szerint
   leír, és működne — a baja használat közben látszik meg: egy munkalap-tételsor
   felkínálná a `µg/l`-t, egy teljesítmény-mező a `db`-t. A hiba nem hangos:
   rossz értéket lehet választani, és a sor utólag helyesnek látszik.
2. **Fajtánként külön tábla.** Erősebb elhatárolás, de három tábla, három CRUD,
   három menü — és a kikötés („ne legyen két párhuzamos lista") épp ez ellen
   szól. A közös tábla ára egy enum-oszlop.
3. **A fajta a választókban, nem a táblán.** A legkisebb szerkesztés, és ez a
   baja: minden új felület ÚJRA eldöntené, mit mutat, és a tizedik választó már
   biztosan másképp döntene. A szabály ilyenkor annyi helyen él, ahány olvasó.

**MIÉRT MOST, ÉS NEM KÉSŐBB.** A megkülönböztető oszlop ma egy enum-mező.
Később azt jelentené, hogy a már felvitt sorokra vissza kell **találgatni** a
fajtát, miközben minden addigi választó úgy van megírva, hogy egy lista létezik.

**A NÉV NEM `Unit`, ÉS EZ IS MÉRÉSEN ÁLL.** A sémában a „unit" szó **három**
dolgot jelent: mértékegység, **szervezeti egység (helyszín)** és **egységár**
(`unitNet`, hatszor). A második foglalja a kódbázist: az `Asset.unitId` a
HELYSZÍN, a felület `UnitPicker`-rel választja, és tizennégy ág neve kezdődik
így. Egy `Unit` nevű tábla mellett az `asset.unitId` és az `asset.unitId` között
semmi nem mondaná meg a különbséget — és az olvasáskor nem látszik, csak
használatkor. Ezért `UnitOfMeasure`, és az eszközön `performanceUnitId`.

**A KÉT MEZŐ EGYÜTT MOZOG,** CHECK-kel a táblán
(`Asset_performance_pairing_check`). Egy „500" önmagában nem információ, hanem
találgatásra hívás. Ugyanaz az alak, mint a matrica `assignment_pairing_check`-je.

**A FAJTA AZT MONDJA MEG, MIT MÉR AZ EGYSÉG — NEM AZT, HOL VÁLASZTHATÓ.**
acrobot kérte ezt a mondatot a séma fejlécébe (2026-09-16), mert ez a fajta
oszlop két szerepet szokott összecsúsztatni: az érték fajtáját, és azt, hogy
melyik képernyőn kínálják fel. A kettő **ma egybeesik, és épp ezért nem
látszik**. Elválik abban a percben, amikor egy egység két helyen is értelmes lesz
— a `l/h` teljesítmény is, és egy tételsoron mennyiség is lehet. **Akkor nem ezt
a mezőt kell tágítani és nem a szűrőket „javítani":** akkor a használati hely
külön fogalom, és ez az oszlop marad az, ami. Aki a szűrőket igazítja, a modellt
hagyja rosszul.

**MI FORDÍTANÁ MEG.** Ha kiderülne, hogy a három fajta között rendszeresen kell
**átjárás** (ugyanaz a sor mennyiségként és mérésként is kell), akkor a fajta
nem egy érték a soron, hanem egy kapcsolótábla — és akkor ez a modell szűk. Ma
egyetlen ilyen esetet sem mértünk: a tíz meglévő mező mind egyetlen világban áll.

**AMIHEZ EZ A KÖR NEM NYÚL:** a tíz meglévő szabad szöveges mező egyikéhez sem.
Azok átállítása külön döntés és külön migráció. A tábla úgy készült, hogy oda is
használható legyen (`kind = QUANTITY`), tehát második lista nem fog kelleni.

**FRISSÍTÉSKOR A PÁRT AZ EREDMÉNY DÖNTI EL, NEM A BEKÜLDÖTT MEZŐ (2026-09-16,
a szerver oldallal együtt).** A kliens KÜLÖN is küldheti a kettő egyikét, és egy
„csak a számot írom át" kérés **teljesen érvényes**, ha az egység már áll az
eszközön. Ha a félállapotot a beküldött mezőkből ítélnénk meg, pontosan ezt
utasítanánk el: a kezelő azt látná, hogy a mentés hibás, holott a végeredmény ép.
Ezért a pár egy tiszta függvényben oldódik fel (`teljesitmenyEredmenye`), és az
ellenőrzés az EREDMÉNYEN fut. Felvitelnél a „meglévő" üres, ezért ugyanaz a
függvény szolgálja ki mindkét utat. A tárolóban a frissítési ág a tranzakción
BELÜL kérdez (ott áll a már betöltött sor), a felviteli ág kívül — eltérően a
matricakódtól, aminek az alak-ellenőrzése sosem igényli a meglévő sort.

**A `null` ITT TÖRLÉS — A MATRICAKÓD ELLENTÉTE, UGYANABBÓL A SZABÁLYBÓL.** Nem
következetlenség: a `null` törlést jelent, és a teljesítménynél a törlés
LÉTEZIK (a matricát ezen az úton nem lehet leszedni). Törölni csak MIND A KETTŐT
lehet, mert fél pár a táblán sem állhat meg.

**A FÉL PÁR 400, NEM 409 — a matricával ellentétben.** Ott a kérés alakja jó
volt, és a VILÁG állapota nem állt (a kód máson ül); itt maga a kérés hiányos. A
mondat megnevezi, MELYIK fele hiányzik, mert a két eset két külön teendő:
legördülőt választani, vagy számot írni.

**A VÁLASZTÓ KÍNÁLATA SZŰKEBB, MINT AMIT MEGMUTAT — ÉS EZ NEM KÉNYELEM.** A
legördülő az AKTÍV egységeket kínálja, de az eszközön MÁR álló egység akkor is
bekerül, ha közben kivezették. Enélkül a böngésző (és a telefonon a választó) az
ELSŐ elemre esik vissza: a kezelő megnyitja az adatlapot, egy szót sem ír, ment
— és a mértékegység megváltozik. Némán, és pont azon az úton, ahol senki nem
keresi. A kivezetés a VÁLASZTÉKOT szűkíti, nem a MÚLTAT írja át; ugyanezért jön
vissza a kivezetett egység az eszköz adatlapján is, szűrés nélkül.

**A TIZEDESVESSZŐT ÁTVESSZÜK, NEM ELUTASÍTJUK.** Mérve a valódi
`Prisma.Decimal`-on (2026-09-16): a `"0,5"` DOB, és az a hiba a szolgáltatás
`map` függvényének a végéig fut — 500 lenne belőle, nem 400. A felület magyar,
tehát ez a SZOKÁSOS bemenet, nem a ritka. A normalizálás a `packages/types`-ban
áll, mert ugyanez a kérdés három helyen áll (szerver, web, telefon); a mobil
tükröt a `performance-mirror.spec.ts` veti össze a forrással.

**AZ ELGÉPELT SZÁM NEM ESIK EGY ÁGRA AZ ÜRES MEZŐVEL,** holott a normalizálás
mind a kettőre `null`-t ad. A kettő MÁST jelent (törlés kontra elgépelés), és
egy ágon egy elgépelt szám CSENDBEN törölné a mezőt.

## ADR-014 – Nem webshopos kimenő számlázás (karbantartási lap): a számla a mérvadó, gombbal indul, a csomaggal együtt megy

**Dátum:** 2026-09-24

**Kontextus.** Balázs karbantartási keretszerződés-folyamata (emlék 1804,
2026-09-24 09:47, Discord "Partner karbantartás folyamat és rendszer" szál,
Balázs leírása): keretszerződés -> esedékeskor előre kitöltött megrendelőlap
PDF az ügyfélnek -> ügyfél aláírva visszaküldi -> karbantartási lap ->
munkalapok -> karbantartás -> munkalapok aláírásra, visszajönnek ->
teljesítési igazolás PDF -> aláírva vissza -> **számla** -> **teljes csomag**
az ügyfélnek. Ez a folyamat négy szeletre bomlik (emlék 1805): 1. szerződés +
menü (Codex, #1047), 2. megrendelőlap (nautilus), 3. teljesítési igazolás
bekötése (nautilus, a PDF-renderelő magja #1045-ben, murena), 4. **számla +
csomag** -- ez az ADR a 4. szelet első lépése.

A `docs/ACROPORA-OS-MASTER-MILESTONE-PLAN.md` M8 fejezete ezt a munkát MÁR
megnevezte, mielőtt ez a folyamat felmerült volna: **"C) Nem webshopos kimenő
számlázás"**, "önálló jövőbeli mérföldkő, még nem specifikált", példák között
kifejezetten "akvárium-karbantartás" és "végszámla". A terv saját szava
szerint ehhez **"önálló specifikáció és ADR szükséges... mielőtt
elkezdődik"** -- ez az ADR ezt a hiányt tölti ki.

**Döntés (négy rész):**

1. **A SZÁMLA a mérvadó a kerekítésnél, nem a teljesítési igazolás.** A
   teljesítési igazolás PDF-jének összeg-modulja
   (`completion-certificates/completion-certificate-amounts.ts`, #1045) MA
   soronként 2 tizedesre kerekít, majd összegez -- ez eltér a Számlázz.hu
   saját, soronkénti EGÉSZ forintos kerekítésétől, és 1 forintos eltérést
   okozhat a két dokumentum között. A modult át kell állítani a Számlázz.hu
   alakjára (soronként egész forintra kerekít, utána összegez), hogy a
   teljesítési igazolás és a számla UGYANAZT a végösszeget mutassa. Ez a 3.
   szelet bekötésekor történik (nautilus), nem ennek az ADR-nek a
   hatóköre -- itt csak az irány áll.
2. **A kiállítás GOMB-indított, az irodának, az aláírt teljesítési igazolás
   után -- nem automatikus.** Ugyanaz a minta, mint a lezárt hibajegy
   kiküldése (`HandoverMailService`, Balázs 2026-09-18-i specifikációja: "egy
   elküld gomb"). Az ok itt még erősebb, mint a hibajegy-levélnél: egy
   Számlázz.hu-n kiállított számla utólag NEM törölhető, csak sztornóval
   javítható -- egy automatikus kiállítás egy elgépelt tételt egy valódi,
   könyvelt bizonylattá tenne, mielőtt bárki ránézhetne.
3. **A csomag a számlával EGYÜTT megy ki**, a folyamat legvégén (a
   megrendelőlap, a munkalapok, a teljesítési igazolás és a számla egy
   kézbesítésben), a lezárt hibajegy csomagjának mintájára
   (`ServiceJobPackageService`,
   `service-jobs/service-job-package.service.ts`): kapu a PDF-ek gyártása
   ELŐTT, egy ZIP, egy gomb.
4. **A duplikált számlázás ellen a teljesítési igazolás (a hozzá tartozó
   rekord azonosítója) szolgál idempotencia-kulcsként.** Lásd lent, miért ez
   a réteg és miért nem az ADR-006 mechanizmusa.

**Miért NEM vonatkozik ide az ADR-006 tiltása.** Az ADR-006
(2026-07-27) kimondta: "az Acropora OS soha nem hív `createInvoice`
(vagy bármilyen Számlázz.hu Agent API) végpontot" -- DE ez a mondat
kifejezetten a WEBSHOP-rendelésekről szól, és a tiltás saját maga zárja ki
ezt az esetet, szó szerint: **"A nem-webshopos (munkalap/POS/kézi) kimenő
számlázás -- ahol Acropora OS ténylegesen kezdeményezhet Számlázz.hu
API-hívást -- külön, jövőbeli mérföldkő, ez a döntés nem vonatkozik rá."**

A különbség nem formai, hanem a KOCKÁZAT forrásában áll. Az ADR-006 oka:
"a UNAS Számlázz.hu-modulja már ki van fizetve és üzemel a webshopon -- egy
párhuzamos, Acropora OS-oldali `createInvoice`-hívás dupla számlázás... nélkül
nem építhető biztonságosan, mert nincs UNAS-oldali foglalás/zárolás a dupla
kiállítás ellen." Karbantartási lapnál **nincs második rendszer, ami már
kiállítaná a számlát** -- az Acropora OS az EGYETLEN kezdeményező. A
webshop-eset kockázata (két különböző rendszer verseng ugyanazért a
számláért) itt szerkezetileg nem áll fenn.

**Mi véd a duplikált számlázás ellen ITT, ha nincs második rendszer.** Mivel
az ADR-006 mechanizmusa (a másik oldal foglalása) nem alkalmazható, a
védelmet az Acropora OS oldalán, egyetlen ponton kell megépíteni: **a
teljesítési igazolás -- pontosabban a hozzá tartozó, egyedi rekord (a 3.
szeletben bekötendő adatmodell azonosítója) -- az idempotencia-kulcs.** Egy
adott teljesítési igazoláshoz LEGFELJEBB egy számla tartozhat; egy második
kiállítási kísérlet ugyanarra a teljesítési igazolásra a MEGLÉVŐ számlát adja
vissza, nem újat állít ki. Ez ugyanaz a minta, mint a séma már meglévő
`Invoice.@@unique([source, szamlazzInvoiceId])` és
`@@unique([source, invoiceNumber])` megkötése a UNAS-tükörnél (lásd ADR-006)
-- csak itt a párosító kulcs nem a Számlázz.hu belső azonosítója (azt csak a
sikeres hívás UTÁN kapjuk meg), hanem egy SAJÁT, a hívás ELŐTT is létező
azonosító, amin egy adatbázis-szintű egyedi megszorítás áll. Az `InvoiceSource`
enum már tartalmazza a `SZAMLAZZ` értéket (ma sehol nem használt) -- ez a
forrás-jelölés erre az útra való, megkülönböztetve a `UNAS` (read-only
tükör), `NAV`, `MANUAL` és `IMPORT` forrásoktól. A pontos mezőnév és a
migráció a 4. szelet implementációjának feladata, nem ezé az ADR-é; itt a
KÖVETELMÉNY rögzül: a kulcs a teljesítési igazolás, nem a Számlázz.hu válasza.

**Előfeltétel, ami MA hiányzik, és nem ennek az ADR-nek a hatásköre
megoldani.** A Számlázz.hu Agent kulcs élesben NINCS beállítva -- a
`SzamlazzConnectionSetting` tábla (migráció
`20260724130000_add_invoice_registry_and_szamlazz_connection`, 2026-07-24)
üres, nulla sorral, és nulla alkalmazáskód hívja (lásd
`exchange/karbantartas-4-szelet-szamlazas-terv-2026-09-24.md`). A kulcsot
Balázs adja meg, és csak akkor van értelme kérni, amikor a 2. és 3. szelet
(megrendelőlap, teljesítési igazolás) már készen áll -- előtte nincs mire
használni.

**Hatály.** Ez az ADR KIZÁRÓLAG a nem-webshopos, karbantartási-lap-alapú
számlázásról szól. Nem érinti és nem módosítja: a webshop-rendelések
read-only UNAS-tükrét (ADR-006, változatlan), a Számlázz.hu bejövő/pénzügyi
adatkapcsolatot (M8.3, önálló, még nyitott, nem ehhez a munkához kell), és
a NAV Online Számla egyeztetést (M9).

## ADR-015 – A webshop-rendelés üzleti státuszának egyetlen forrása a webshop; az OS saját mezője UNAS és POS rendelések örökölt pillanatképe

**Dátum:** 2026-11-15

**Kontextus.** Az üzleti rendelésstátusz (a hét állapot: Feldolgozásra vár,
Visszaigazolva, Készletezés alatt, Kiszállítás, Átvehető, Megrendelés
lezárva, Sikertelenül lezárt rendelés) mindkét repóban megvan, külön
modellel és külön migrációval (commerce: `Migration20260902120000`, OS:
`20260903150000_order_business_status`; a kanban kártya a79f3456,
2026-09-08). A kártya kérdése az volt, hogy az átálláskor egy rendelésnek
nem lesz-e két állapota két helyen. A két állapotgép NEM egyezik:

|                                                                                        | commerce (webshop) | OS (`SalesOrder.businessStatus`) |
| -------------------------------------------------------------------------------------- | ------------------ | -------------------------------- |
| a szállítás állapota                                                                   | `out_for_delivery` | `SHIPPING`                       |
| Feldolgozásra vár -> Készletezés alatt közvetlenül                                     | engedett           | nem                              |
| visszalépés (Visszaigazolva -> Feldolgozásra vár, Készletezés alatt -> Visszaigazolva) | nincs              | van                              |
| a sikertelenül lezárt rendelés innen folytatható                                       | Készletezés alatt  | Feldolgozásra vár                |

**Mérés a két `main` ágon (OS 2e12f2b15, commerce 4a78ff1d, 2026-11-15,
forráskódból olvasva):**

- A webshop (Medusa) rendelés **nem `SalesOrder` sor** az OS-ben:
  `SalesOrder`-t csak az UNAS rendelés-szinkron, a POS-eladás és a demó-adat
  CLI hoz létre, mind rögzített csatornával (`UNAS`, `POS`). A `MEDUSA`
  csatornájú `SalesOrder`-t semmi nem készít.
- A webshop rendelés státuszát az OS élőben a webshop admin végpontján olvassa
  és váltja (`MedusaAdminClient.orderBusinessStatus`,
  `transitionBusinessStatus`; `POST /admin/order-business-status/:id`), a
  „ki nyomta meg" nyomot az `AuditLog` őrzi. A webshop csomag-státusz szinkronja
  is ezt a végpontot használja.
- Az OS saját `SalesOrder.businessStatus` mezeje a 2026-09-03-i migrációban
  töltődött fel az UNAS szövegekből (soronként egy `MIGRATION` esemény). Az
  egyetlen író, a `CarrierShipmentService`, regisztrált, de az alkalmazásban
  semmi nem hívja. Az UNAS-szinkron és a POS új rendelése a mező alapértékét
  (`PENDING_FULFILLMENT`) kapja.

_Az adatbázis oldala NEM mért (2026-11-15), és az ok megnevezve:_ hogy a
migráció napja (2026-09-03) után van-e `OrderBusinessStatusEvent` bármely
forrásból, hogy van-e `MEDUSA` csatornájú `SalesOrder`, és hogy az UNAS-szinkron
és a POS új rendelései valóban az alapértéken állnak-e, adaton nem mértük. A
stage-en a lekérdezést a Coolify-feladat lefuttatta, de az API nem adja vissza a
feladat kimenetét; az éles adatbázison a csak olvasó szerep (`fleet_ro`)
„permission denied for table SalesOrder" hibát kapott (jogosultsági korlát,
mérve 2026-11-15). A fenti állítások tehát a kódból következnek, nem az
adatból, és az őrző-teszt is a forrást védi, nem az adatot. Ha az adat
megmérhetővé válik, a három szám ide kerül.

**Döntés.**

1. **A webshop (Medusa) rendelés üzleti státuszának egyetlen forrása a
   webshop** (`order_business_status`). Ez ma is így működik; az ADR kimondja.
   Az OS ezt a webshop admin API-ján keresztül olvassa és váltja, és nem tart
   róla második másolatot.
2. **Az OS `SalesOrder.businessStatus` mezeje az OS által tárolt rendelések
   (UNAS, POS) örökölt pillanatképe**, és ezen a körön belül marad. A két
   rendeléshalmaz diszjunkt, ezért a két állapotgép nem ütközhet; az eltérésük
   csak akkor számítana, ha valaki ugyanarra a rendelésre mindkettőbe írna.
3. **A diszjunktságot forrás-őrző teszt védi**
   (`apps/api/src/orders/order-business-status/order-status-source.spec.ts`):
   minden `SalesOrder`-t létrehozó hely egy névvel felsorolt listán áll, és
   egyik sem ír `MEDUSA` csatornát. Új létrehozási hely a teszten elbukik, és
   addig nem megy át, amíg valaki nem dönt: UNAS/POS út (a listára kerül), vagy
   webshop rendelés (akkor új döntés kell, mert két igazság keletkezne).
4. A két szolgáltatás (`OrderBusinessStatusService`, `CarrierShipmentService`)
   kommentje jelzi, hogy örökölt és csak UNAS/POS rendelésre való.

**Nincs migráció és nincs viselkedés-változás.**

**Amit ez NEM dönt el (külön, nagyobb kérdések):**

- az OS mező törlése, vagy a két állapotgép összeolvasztása;
- a ReefClub fogyás-emlékeztető (`reefclub-runout-reminder.service.ts`): csak
  `SalesOrder` sorokat és azok `OrderBusinessStatusEvent` eseményeit nézi (a
  „kilépett a boltból" napot a `SHIPPING`, `READY_FOR_PICKUP`, `CLOSED`
  eseményekből veszi, POS-nál a lezárás idejéből), tehát a webshop
  rendeléseket nem látja, és az UNAS rendelések is csak a migráció napjáig
  adnak ilyen eseményt. Hogy a Medusa rendeléseket a webshop státusz-előzményéből
  hogyan kapja meg, az külön döntés;
- az UNAS lekapcsolás utáni sorsa az OS mezőnek.

**Hatály.** A webshop-rendelések read-only UNAS-tükrét (ADR-006) és a webshop
saját átmeneti szabályait (commerce `transitions.ts`) nem érinti.

## ADR-016 – A vetítés önjavítása lassú frissítési forgással, nem elvárt-állapot összehasonlítással

**Dátum:** 2026-11-15

**Kontextus.** A Medusa-vetítő ütemező esedékessége időbélyeg-alapú
(`decideProjectionDue`): egy termék akkor esedékes, ha a bemeneti sorainak
legkésőbbi módosítása újabb az utolsó vetítésénél. Ami innen kimarad, az a
bolt oldalán álló rossz érték: egy korábbi hibás írás vagy kézi átírás addig
marad, amíg az OS-sor véletlenül meg nem mozdul. Mérve 2026-11-15-én a teszt
Medusán: hat termék leírásában négy kérdőjeles futás (elveszett emoji) állt
2026-10-07 óta, miközben a stage OS leírása mind a 13 érintett SKU-n tiszta
volt (0 kérdőjel); egy kézi vetítés a hat azonosítóra mind a hatot kijavította
(a mérés 22:45-kor: 0 futás az olvasott 1500 termék között).

**Döntés.** Új esedékességi forrás (`refresh`), a körben utolsó: körönként
legfeljebb R (alap 5, 1..50) olyan termék kerül a lista végére, amely nem
esedékes, aktív, webshopos, nem kizárt, kötött és már vetített, a
legrégebben vetítettek közül (`lastSyncedAt` növekvő). Az esedékes termék
elsőbbséget élvez, a forgás csak a maradék keretet tölti. A kapcsoló
(`MEDUSA_PROJECTION_REFRESH_ENABLED=true`) alapból KI; a jelentésben külön
szám (`candidates.refresh`, `taken.refresh`). Egy termék, amelynek a kötés
időbélyege a kiválasztás után sem lép (megállt vetítés), a sor végére kerül,
hogy ne szorítsa ki a többit. Mivel a beragadt termék időbélyege nem lép,
örökre a legrégebbiek között marad, ezért a lekérdezés ablaka a jegyzetben álló
(kipróbált, még nem lépett) termékek számával szélesedik, és a jegyzetet minden
kör a kötések mai `lastSyncedAt`-jével veti össze: a lépett vagy törölt termék
kiesik, így az ablak a katalógus méreténél nem lehet szélesebb (barracuda
észrevétele a #2623 review-ján: az ablak nélküli változat 4R beragadt termék
fölött megállt, miközben a jelentés `taken.refresh = R`-t mutatott). A
forgás beállítását az ütemező indulásakor is ellenőrizzük: egy elgépelt
darabszám az indulást állítja meg, nem minden kört.

**Elvetett változat: elvárt állapot összehasonlítása a bolt olvasásával.** Az
elvárt leírást a futtató (`medusa-projection.runner.ts`) állítja össze a
termékből (régi-bolt linkek átírása, termékismeret felülírás, összefűzés).
Egy olvasó-összehasonlító ennek az összeszerelésnek a MÁSOLATA lenne, tehát
eltérne tőle, és épp azt a hibát keltené, amit észlelni akar. A forgás ezt
megkerüli: nem számol elvárt állapotot, hanem újravetít, és az újravetítés
ugyanaz a kód, ami a rendes körben fut.

**Következmények.** Körönként R idempotens írás a boltba (a katalógus
~1900 termék: R=5 és 30 perces kör mellett kb. 8 nap alatt körbeér, ha egyéb
esedékes nincs). Ha a forgás be van kapcsolva, a kör már nem lesz `SKIPPED`
egészséges állapotban: a `SKIPPED` mostantól azt jelenti, hogy a forgás is
üres. Az éles boltnál bekapcsolni KÜLÖN döntés, és az Balázsé; a kapcsoló
ott kikapcsolva marad. Az eltérés-olvasó egy későbbi kártya, ha a forgás
drága volna.

## ADR-017 – Egy jelölt árva kötés nem esedékes, és nem teszi FAILED-dé a vetítő kört

**Dátum:** 2026-11-16

**Kontextus.** Az `orphaned-link` megállás azt jelenti, hogy az OS termék kötése egy Medusa termékre mutat, amely a boltban már nincs
(az update HTTP 404-et ad). A vetítés szándékosan megáll: nem törli a kötést és nem hoz létre újat, mert egy 404 mögött rendszerint
szándékos bolti törlés áll, amit egy csendes újralétrehozás visszacsinálna; a döntés emberé (`--forget-link`, csak a kötés sorát törli).
A kötés a megállás helyén jelet kap (`medusaOrphan` a metaadatban). A stage-en 2026-11-16 07:44Z-kor egyetlen ilyen termék volt
(`stopped {"orphaned-link": 1}`, `general` 41), a kör pedig FAILED volt. A megállt termék a kötés időbélyegének megállása miatt
minden körben újra esedékes maradt, és a futtató minden megállt termékre növeli a `failed`-et és 1-gyel lép ki.

**PONTOSÍTÁS (2026-11-16, mért adattal, acrobot 53800).** Az eredeti szöveg azt állította, hogy az árva kötés tette FAILED-dé a
köröket. Ezt a 07:44Z-i mérés nem bizonyította: a `stopped` csak azt mutatta, hogy egy árva van, az ár-futás kudarcait nem
olvastuk. A #2625 telepítése után (08:15:29Z, a teljes health) a kör továbbra is FAILED volt, miközben `stopped {}`,
`orphanedLinks 1` és `priceFailures {"ambiguous-price": 1}` állt: a kört az ÁR-FEL buktatta (egy ismert ár-adat probléma, kártya
550b80d1), az árva már nem buktat. Az árva kezelésének döntése változatlanul áll (egy megállás, ami embert kér, nem futási hiba),
de nem ez oldotta meg a FAILED kört. A kör két felének kilépési kódja (`projectionExit`, `pricingExit`) és a termék-kudarcok
fajtánként (`productFailures`) azért kerültek a `lastRound`-ba, hogy egy pillantásra látszódjon, melyik fél bukott.

**Döntés** (acrobot 53748). (1) A futtató az `orphaned-link` megállást NEM számolja futási hibának (`stoppedProductIsRunFailure`); a sora
tovább kimegy a hibakimenetre és a `lastRound.stopped`-be számít. (2) A jelölt árva kötések kimaradnak a general, az inaktivált és a
forgás listából (és a tény-, akció- és márkaváltozás listájából): a 404 egy MÁSIK Medusa azonosítóra is 404 marad, tehát az újrapróba
semmit nem old meg, és tömeges bolti törlésnél az árvák a batch keretét töltenék. (3) A jel nem tűnik el, csak nem buktat: a
`lastRound.orphanedLinks` a jelölt árva kötések száma (`null`, ha a kötések olvasása elbukott: ilyenkor semmi nem marad ki). A kötések
jelét a kód szűri, nem Prisma JSON-út szűrő, mert az helyi adatbázis nélkül nem mérhető.

**Amit nem teszünk:** automatikus `--forget-link`. Az árva kötés megszüntetése emberi döntés marad; a szám azt mondja meg, mikor kell
ránézni.

**Következmény.** A FAILED kör mostantól a valódi futási hibát jelenti, árva kötés nélkül; a kézi `medusa-projection.cli` az árva
termékre is 0-val lép ki, a MEGÁLLT sor (és benne a `--forget-link` útmutatás) viszont a hibakimeneten ott van. A futtató bekötése
(`if (stoppedProductIsRunFailure(...)) failed += 1`) kód-olvasat, nem unit-tesztelt: a `runProjectionCli` teljes láncát (leképezés,
Medusa-kliens, 404) helyben nem lehet kis dublákkal futtatni; a predikátum tesztelt.

**KIEGÉSZÍTÉS (2026-11-17, acrobot 54976 és 54985, kártya 7ee90727).** A stage-en 17:44Z-kor a kör az ÁR-FÉL miatt volt FAILED
(`priceFailures {"price-not-whole-forint": 1, "own-price-missing": 2}`, `pricingExit 1`, `orphanedLinks 1`, `projectionExit null`): három
termék, amelynél egy ember dönt az adatról. Ugyanaz a minta, mint az árvánál, és a pontosítás 11-16-án már mért egyet (`ambiguous-price`).
**Döntés.** Az ár-megállások EMBERI ADAT-ÁLLAPOTOT jelentő fajtái nem teszik FAILED-dé a kört: `price-not-whole-forint`,
`own-price-missing`, `mirror-price-missing`, `mirror-row-missing`, `authority-unknown`, `price-negative`, `ambiguous-price`,
`foreign-currency-price-present`, `ambiguous-variant` (`priceFailureIsRunFailure`). A megállás marad (az ár nem megy ki, a termék újra
próbálkozik), a fajta és a szám a `lastRound.priceFailures`-ben látszik, a nyers kód a `pricingExit`-ben. **A lista zárt, és a tévedés
iránya a hangos:** minden más FAILED-dé teszi a kört, így a bolt olvasása/írása, az `other`, a `run-failed`, a `run-threw`, és a bolti oldali
variáns-állapotok (`variant-not-found`, `variant-identity-chain-broken`, acrobot 54985: a bolt és az OS elcsúszását jelezhetik).
**Amit nem tettünk:** a kézi `medusa-pricing` parancs kilépési kódja nem változott (egy megállt termékre továbbra is 1). **Mért határ:**
a besorolás a kudarc-üzenetek fajtájára épül (`priceFailureKind`); egy új megállási fajta, amit a lista nem ismer, FAILED marad, amíg ide
fel nem veszik.

## ADR-018 – Díjbekérő, előleg és végszámla az ajánlat mérföldköveivel: mikor fizetett az előleg, mi kerül a végszámlára, mi törölhető

**Dátum:** 2026-11-16 (PR-ek: #2638, #2639, #2640, #2641, #2642; kártyák: 00926d89, 2650d371, 6a75f15c, d0f56ac0)

**Kontextus.** Az ajánlat mérföldkő-díjbekérője (`createMilestoneProforma`) a SZÁZALÉKOS rész: sávonként egy sor, "<címke> (<százalék>%), <ajánlatszám>". A
díjbekérőből előleg, az előlegből végszámla-vázlat készül (`advanceFromProforma`, `finalFromAdvance`). Három hiba jött ki egy napon, Balázs kérdéseiből:
(1) egy kifizetett díjbekérőből az előleg határidővel és a "nincs teendő" sor nélkül ment ki, mert a kérés nem küldte a `<fizetve>` jelölést; (2) egy 60
százalékos előleg végszámlája a díjbekérő sorait kapta, tehát 60 százalékot, a Számlázz.hu levonta a 60 százalékos előleget, és a végszámla nulla lett;
(3) egy vázlatot nem lehetett törölni.

**Döntés.**

1. **Az előleg akkor fizetett, ha a díjbekérőn lévő kifizetés legalább az előleg SAJÁT bruttóját fedezi** (`advancePaidByProforma`). A tényt a Számlázz.hu
   feed tükörsora adja (`externalBillingDocument`: `paidAmount`, `grossAmount`, `currency`, `cancelled`), nem egy "van rajta valamennyi kifizetés" jelző
   (`feedPaid`): a `fizetve=true` egy RENDEZETT számlát állít. Részkifizetés, más pénznem, sztornózott díjbekérő, hiányzó feed-sor és össze nem állítható
   vázlat mind "nem fizetett": a számla úgy megy ki, ahogy eddig. Fizetett esetben a kérés `fizetve=true`-t küld (az XSD `fejlecTipus` sorrendjében), a
   határidő a kiállítás napja, és az ablak összesítője (`dueDateFollowsIssueDate`) és az előnézet is ezt mutatja.
2. **A végszámla tételei az ajánlat teljes tételei**, ha a díjbekérő egy ELFOGADOTT verzió 100 százaléknál kisebb mérföldkövéhez tartozik
   (`QuotePaymentMilestone.proformaInvoiceId`, egyedi: egy mérföldkő, egy díjbekérő). A tételek az elfogadott, nem opcionális sorok és az elfogadó által kért
   opciók, az ajánlat sorrendjében, termék- és variáns-kötés NÉLKÜL (a kötött sor a kiállításkor készletet mozgatna). Minden más díjbekérő (teljes
   ellenértékű, 100 százalékos mérföldkő, mérföldkő nélküli kézi) a díjbekérő sorait kapja, mint eddig. A döntés tiszta függvény (`finalLinesSource`:
   `PROFORMA`, `QUOTE`, `EMPTY`, `REFUSED`).
3. **Több előleg-mérföldkő esetén a végszámla-vázlat ÜRESEN indul**, és a vázlat oldalán egy sáv mondja meg az okot (`finalInvoiceNotice`, kód
   `MULTIPLE_ADVANCES`, olvasáskor számolva). Ok: a Számlázz.hu a végszámlán csak az EGY előleget vonja le; az ajánlat teljes tételeivel a másik előleg
   része kétszer lenne kiszámlázva (30/30/40-nél 130 százalék). A kezelő írja be a tételeket: csak a még nem kiszámlázott részt. Az üres vázlat kapott
   elsőbbséget a 409-es elutasítással szemben, mert a végszámla csak az előlegből készülhet (`FINAL_ONLY_FROM_ADVANCE`): egy elutasítás után SEMMILYEN
   úton nem lenne végszámla. Ha a mérföldkő köthető, de az elfogadott verziónak nincs tétele, a készítés elutasít (409), nem esik vissza a százalékos sorra,
   mert az a nulla végszámlát hozná vissza csendben. A sáv olvasáskor számolódik (a #2641 és a #2642 óta), ezért egy TELJES tételekkel készült vázlaton is megjelenik, ha egy másik mérföldkő utána kapott díjbekérőt: ez az az eset, ahol a túlszámlázás ténylegesen fennállhat, és csak a sáv véd ellene; a szöveg ezért nem állítja, hogy a tételek üresek.
4. **Egy kimenő vázlat törölhető**, ha mind teljesül (`draftDeleteRefusal`): állapota `DRAFT` (az `ISSUING`, az `ISSUED` és az `ISSUE_FAILED` nem: az
   utóbbinál már volt Számlázz.hu-hívás), nincs sorszáma, más bizonylat nem hivatkozik rá, és a betöltött `updatedAt` még egyezik. A törlés EGY
   tranzakció feltételes törléssel; a mérföldkő, amelynek ez volt a díjbekérője, FELSZABADUL (a hivatkozása `Restrict`, nélküle a törlés el sem indulna), a
   tételek és a levelezési rekordok vele mennek, az előleg- és végszámla-azonosító újra szabad, és egy `billing.draft_deleted` auditsor készül. A jog
   `billing.create`, mint a vázlat mentéséé.

**Amit nem teszünk.** Egy kézi díjbekérő hivatkozásában álló `AJ-` számból NEM találgatunk ajánlatot: az nem kötés, a díjbekérő a saját sorait kapja. Új írási út
nem nyílik: a kiállítás a meglévő úton megy a Számlázz.hu-ra, csak a `fizetve` elemmel bővül; az élő boltba (webshop) ez nem ír.

**Mérési korlátok (a döntés idején).** Nem mértük éles Számlázz.hu-hívással a `fizetve=true` sort a PDF-en, és az élő rendszeren nem olvastuk ki a
mérföldkő és a díjbekérő kötését (a `fleet_ro` nem olvassa a `QuotePaymentMilestone` táblát). Ha nincs kötés, a végszámla a régi módon töltődik, és kézzel
kell javítani. A `fizetve=true` ág a stage-en nem állítható elő álszámlázóval: az "előleg fizetve" tényét a feed írja, a kézi kifizetés-rögzítés a
Számlázz.hu-ba ír (álszámlázóban semmibe), így a TESZT- sorszámú díjbekérőhöz nincs feed-sor. Az ág egységtesztekkel és a CI-vel fedett.

**Következmény.** A díjbekérő, az előleg és a végszámla lánca ajánlatból végigmegy, és minden hibás kimenet (nulla végszámla, dupla számlázás) vagy
elutasítás, vagy látható figyelmeztetés a vázlaton. A figyelmeztetés a vázlat oldalán áll, NEM a megjegyzés mezőben: azt a vevő számlája kinyomtatja.

## ADR-019 – A lezárt munkalap kiadott PDF-jének újragenerálása: a sor marad, a tartalma cserélődik, a régi bájtok archív csatolmányba kerülnek

**Dátum:** 2026-11-18 (kártya: 47e07a53; task: t-20261118-munkalap-pdf-ujra; Balázs 19:17 UTC: "legyen")

**Kontextus.** A kiadott lapot a lezárás (#847), az aláírás utáni véglegeset az aláírás tárolja, egyszer. A #2688 (élesben 2026-11-18 13:41 UTC) előtt lezárt
lapokon a régi elrendezés áll (a hosszú tárgy a számra csúszik, "Összes munkaóra: 0"), és magától soha nem frissül. A gomb ugyanabból a verzióból új bájtokat
állít elő; csak a megjelenítés változik, a verzió tartalma és az aláírás adata nem, és a régi tárolt példánynak visszakereshetőnek kell maradnia.

**Döntés.**

1. A `WorksheetDocument` sor (azonosító, verzió, típus, eredeti idő) MARAD, a tartalma (`content`, `sizeBytes`, `sha256`) cserélődik. Nincs új sor és nincs
   migráció: a `@@unique([worksheetVersionId, type])` szerkezeti ("egy verzióhoz egy hiteles lap", #847), és a lazítása minden olvasót (hibajegy-csomag,
   karbantartási csomag, partner, mobil) új szabályra kényszerítene.
2. A régi bájtok ARCHÍV sorba kerülnek: típus `OTHER`, `worksheetVersionId` nélkül, a régi hashsel, az eredeti idővel és olyan felirattal, amelyik kimondja,
   mikor és ki generálta újra. A lap Csatolmányok listáján látszik, és letölthető.
3. Verziónként EGY sort írunk át: aláírt verziónál a VÉGLEGES (`SIGNED_SHEET`) sort, egyébként a lezáráskorit. A lezáráskori sor aláírt verziónál érintetlen
   marad: az az aláírás előtti állapotot rögzíti, és aláírtként újrarajzolva olyan állapotot mutatna, amit sosem viselt. Ha az aláírt verzió végleges sora
   hiányzik, az nem újragenerálás, hanem pótlás (`worksheet-sheet-backfill`): kimondott 409.
4. A készítési idő rögzített (a sor eredeti ideje, #1582 P2 minta), ezért azonos bemenetre azonos bájt jön: ha az új hash egyezik a tároltal, nem írunk
   semmit (`changed: false`), és egy második kattintás nem szaporítja az archívumot. A cserét feltételes `updateMany` végzi a régi hashre, ugyanabban a
   tranzakcióban, mint az archív sor: ha közben más cserélt, a tranzakció visszagörög (409).
5. Belsős lépés (`SERVICE_MANAGE` és belső hatókör), a partner nem generálhatja újra.

**Amit nem teszünk.** A régi példányt nem töröljük és nem írjuk felül nyom nélkül; a lezáráskori út bájtjai nem változnak (a `creationDate` csak az
újragenerálásnál adott).

**Mérési korlátok (a döntés idején).** Az adatbázisos viselkedést (archív sor, feltételes csere, idempotencia) az integrációs készlet méri
(`worksheet-sheet-regeneration.integration.spec.ts`), helyben nem futott. Az éles lapokon (például NMD-2026-028) nem próbáltuk.

**Következmény.** A partner portál a lap ÖSSZES csatolmányát mutatja ("Munkalap fényképei és fájljai", `GET :id/documents`), ezért az újragenerált kiadott lapot
azonnal látja (ugyanaz a sor). Az archív példány belső előzmény: a partner NEM látja, sem a listában, sem azonosítóval letöltve (404), mert a szolgáltatás a
partner hatókörű olvasásból kiszűri (`isSheetArchive`: `OTHER` típus és az archív felirat eleje). A partner a saját feltöltött `OTHER` fájlját továbbra is látja.
Ismert határ: ha a kiadott sor tartalma a dokumentum-tárolóban áll (`storageKey`, `content` nélkül), az archív sor a tároló-kulcs miatt nem olvasható ki
(a kulcs a régi azonosítót hordozza); ma a kiadott lapok a soron belül állnak.

## ADR-020 – Az akció a Medusában akciós árlista, az alapár a rendes ár (áthúzott ár a kirakaton)

**Döntés (acrobot, 2026-11-19 01:05, kártya 54bb3779):** mind a saját akció (`own-sale`), mind a UNAS-tükör akciója (`mirror-sale`) egy `sale` típusú Medusa árlistaként
megy ki. A változat ALAPÁRA mindig a rendes ár. Eddig az akciós ár ment alapárként, ezért a bolt nem ismerte az eredeti árat, és nem tudott áthúzni.

**Mért alap (a teszt Medusán, 2026-11-19, `exchange/a4-arlista-proba/futas-3.log`).** Egy `sale` árlistával a kirakat `calculated_price` = az akciós ár, `original_amount` =
a rendes ár, `price_list_type` = `sale` (a kirakat erre húz át). A kosár sora az árlistás árat veszi, kedvezmény-sor (adjustment) nélkül. Az árlista vége (`ends_at`)
esemény nélkül, a Medusa óráján áll vissza a rendes árra. Az OS teljes-lista alapár-írása után az árlista sora megmarad. A törlés után az alapár érintetlen. A változat
`prices` relációja (az az út, amit az OS olvas: `GET .../variants?fields=id,sku,deleted_at,*prices`) az árlista sorát NEM hozza.

**Szabályok.**

1. Az árlista kulcsa a `description`: `os-sale:<Medusa változat azonosító>`. Az OS nem jegyzi meg az árlista azonosítóját: a boltól kérdezi vissza kulcs szerint (`findSaleLists`,
   pontos egyezés), tehát egy elveszett futás nyoma is megtalálható. Két lista egy kulcs alatt `sale-list-ambiguous` megállás: nem találgatunk, a feleslegest kézzel kell törölni.
2. A tiszta `planSaleList` dönt (none, create, update, delete, unchanged); az update a meglévő sort helyben módosítja (azonosító marad), nem töröl és újra létrehoz.
3. A SORREND számít: akció esetén az árlista kerül fel előbb, és csak utána változik az alapár; akció nélkül az alapár megy előre, és a megmaradt lista törlődik utána.
   Egy régi, akciós alapárat így nem emelünk egy pillanatra a lista fölé.
4. Árlista csak akkor megy, ha a rendes ár ismert és az akciós ár ALACSONYABB nála (`ResolvedSale`). Egy ugyanakkora vagy magasabb "akciós" ár, vagy egy tükör-sor rendes ár
   nélkül a régi utat kapja: az akciós ár megy alapárként, áthúzás nélkül.
5. Az akció KEZDETE UTÁN jön létre az árlista (az ütemező határ-köre írja, legfeljebb egy kör késéssel): az Omnibus-metaadat a termék-vetítéssel előbb kikerül, mint az
   árlista, így nincs ablak áthúzott ár referenciaár nélkül. A VÉG pontos (a Medusa vált). Az előre, jövőbeli kezdettel létrehozott árlista külön szelet: ahhoz a jövőbeli akció
   referenciaárát kellene kiszámolni.
6. Az ár-vetítés, az audit és a duplikátum-javító csak az árlista nélküli sorokat számolja (`baseRowsOf`, #2732): ha egy későbbi Medusa az árlistás sort is hozná a változat
   áraiban, az nem lesz második alapár.

**Nem döntöttük el / nincs lemérve.** Az OS-féle árlista-lekérdezés (`GET /admin/price-lists?q=...&fields=...*prices`) és az árlista módosító útjai (`POST /admin/price-lists/:id`, `.../prices/batch`) a
telepített Medusa 2.22.4 validátoraiból vannak véve, a stage-en még nem futottak. A kirakat gyorsítótára az árlista határain csak a commerce határ-jobbal ürül (commerce #810);
amíg a stage `STOREFRONT_REVALIDATE_URL`-je nincs beállítva, a lap késhet.

## ADR-021 – A végszámla maga viszi az előleg levonását: kulcsonként egy negatív sor, mert a Számlázz.hu nem von le

**Dátum:** 2026-12-16 (éles hiba, Balázs 08:52 UTC; acrobot 75004, 75010, 75022)

**Kontextus.** Az első éles végszámla (E-CRPR-2026-37, egy 60%-os ajánlat-előleg, E-CRPR-2026-24 után) a teljes 1 906 824 Ft-ot kérte:
a kiállított PDF-en nincs levonás. A végszámla útja a számlázási brief (2026-10-12) 3. pontjára épült: a `vegszamla` + `elolegSzamlaszam`
mezőkből a Számlázz.hu maga vonja le az előleget, negatív sor nélkül. Ezt soha nem mérte valódi fiók (a teszt-szerver álszámlázóval fut).
Az XSD szerint az `elolegSzamlaszam` csak AZONOSÍTJA az előleget („ha … nem azonosítható a rendelésszámmal”), tételszintű előleg-mező
nincs, és a dokumentáció sehol nem mondja, hogy a levonás automatikus. Az ADR-018 „a Számlázz.hu levonta a 60 százalékos előleget, és a
végszámla nulla lett” mondata nem mérésen alapult; ezzel az ADR-rel érvényét veszti.

**Döntés.**

1. **A kiállítás kulcsonként egy negatív sort küld** (`advanceDeductionLines`): az előleg saját, kiállított sorainak összegét azon a
   kulcson, a Számlázz.hu dokumentum-kerekítésével, „Előleg levonása (<előlegszám>, <kulcs>% ÁFA)” megnevezéssel, a tételek után. A
   `vegszamla` és az `elolegSzamlaszam` marad. Ha a kulcsonkénti összegek nem adják ki fillérre a kiállított előleg végösszegét, a
   végszámla nem megy ki.
2. **A vázlat tételei a teljes ellenérték maradnak**; a levonó sor csak a kiállításkor jön. A végszámla saját ellenőrzései (a bruttó nem
   kisebb az előlegnél, a webshop-hátralék, az N3b kulcsonkénti fedezet) a tételek összegét (`totals`) olvassák, a tárolt és a
   Számlázz.hu válaszával összevetett végösszeg a levonás utáni (`sentTotals`).
3. **Egy sztornózott végszámla helyére új készülhet** ugyanabból az előlegből, a következő szabad azonosítón (`<előleg>-vegszamla-2`, …);
   élő végszámla mellé másik nem.
4. **Valódi kiállításnál a végszámla a saját kapcsolójára vár** (`BILLING_FINAL_INVOICE_ISSUE_ENABLED`, #3531), amíg a levonó sort a
   Számlázz.hu tesztfiókja egy előnézettel vagy kiállítással el nem fogadta.

**Nem döntöttük el / nincs lemérve.** Hogy a Számlázz.hu a negatív sort a végszámlán elfogadja-e, és a NAV-adatban előleg-levonásként
jelöli-e; és hogy egy sztornózott végszámla után ugyanarra az előlegre enged-e újat. Mindkettőt csak a tesztfiók méri.

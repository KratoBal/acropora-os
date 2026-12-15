# Hűségkártya a Wallet-ben (Apple és Google)

**Kártya:** e295215d, 5. szelet. **Állapot:** a generátor, az aláíró és a végpontok kész és tesztelt teszt-tanúsítvánnyal; **a kapcsoló alapból KI**.
**Mit nem tud még:** valódi Apple tanúsítvánnyal és valódi Google kibocsátói fiókkal nem próbáltuk ki (a fiókok és titkok Balázs teendői, lásd lent).

## Hogyan működik

A vevőnek küldött törzskártya-levélben (a levél a `LoyaltyCardModule` dolga) két gomb áll: _Hozzáadás az Apple Wallethez_ és _Hozzáadás a Google Wallethez_. A levél a `LoyaltyWalletLinks.forCustomer(osCustomerId)` hívással kéri a két linket (`{ apple, google } | null`; platformonként `null`, ha az nincs beállítva; teljes `null`, ha a kapcsoló ki van).

A linkek aláírt (HMAC-SHA256), lejáró (alapból 180 nap), egy vevőhöz és egy platformhoz kötött címek a **bejelentkezés nélküli** `/api/public/loyalty-wallet/...` végpontokra:

| Végpont             | Mit ad                                                       |
| ------------------- | ------------------------------------------------------------ |
| `GET apple/:token`  | a `.pkpass` fájl (`application/vnd.apple.pkpass`), storeCard |
| `GET google/:token` | 302 a `https://pay.google.com/gp/v/save/<jwt>` címre         |
| `GET logo.png`      | a kártya logója (a Google innen tölti le), nem személyes     |
| `GET hero.png`      | a Google főképe, ha van feltöltve (a Google innen tölti le)  |

Hamis, lejárt, kikapcsolt, nem beállított vagy megszűnt vevőhöz tartozó link: mind **ugyanaz a 404**. A végpontok hívónként korlátozottak.

**A vonalkód mindkét kártyán QR, és a tartalma a nyers vevőszám** (semmi előtag, URL vagy sorvég), ugyanaz, mint a levél QR-ja, tehát a POS vevő-mezője ugyanúgy olvassa.

**Visszavonás nincs, csak a lejárat.** Ha egy levél rossz címre ment, a link a lejáratig (alapból 180 nap, `LOYALTY_WALLET_LINK_TTL_DAYS`) él, és annak, aki megnyitja, a vevő nevét és vevőszámát tartalmazó kártyát adja (a vevőszám a levél QR-jában is ott van). Sürgős esetben a `LOYALTY_WALLET_LINK_SECRET` cseréje **az összes** kiadott linket érvényteleníti (az újak az új titokkal készülnek); egyetlen vevő linkjét külön nem lehet visszavonni.

**Az egyenleg nincs a pass-on**, a pont a bolt és a webshop közös főkönyvében él. Az Apple pass szövegei és képe a **kiadás után is frissülhet**, lásd az _Az Apple pass frissítése_ szakaszt (csak azokon a kártyákon, amelyek ezzel a bekötéssel készültek).

## A webshop-fiók linkje (kártya cbbf69e9)

A regisztrált vevő a webshop fiókjában is megkapja a saját kártya-linkjét (Balázs kérése, 2026-12-15). A webshop háttere (commerce) a BEJELENTKEZETT vevő saját azonosítóját küldi az OS-nek, az OS megkeresi a hozzá kötött OS-vevőt (`CustomerExternalAccount`, MEDUSA), és ugyanazokat a linkeket adja, mint a kártya-levél (`LoyaltyWalletLinks.forCustomer`): aláírt, lejáró, vevőhöz és platformhoz kötött, tehát ez nem új út a kártyához, csak új hely a linkhez.

`GET /api/integrations/webshop-wallet/customers/:medusaCustomerId`, szolgáltatás-tokennel (`Authorization: Bearer`), **saját rekordon**: `ACROPORA_WEBSHOP_WALLET_TOKEN_ID` (üres: semmit nem enged; a levél-token és a többi szolgáltatás-token ezt nem nyitja). Válasz:

- `{ "card": true, "apple": "<https link>|null", "google": "<https link>|null" }`
- `{ "card": false }`: MINDENRE, ami nem kártya: a kártya kapcsolója ki van (`LOYALTY_CARD` nem `on`), a Wallet ki van, a webshop-vevő nincs OS-vevőhöz kötve (a vevő sosem kérte a kártyát), az OS-vevő archivált vagy nincs száma, egyik platform sincs beállítva. A webshop erre egy mondatot mutat, nem hibát, és az okokat nem is tudja megkülönböztetni.
- `400`: nem Medusa-azonosító alakú érték (betű, számjegy, `_`, `-`, legfeljebb 64). `401`: a token.

Csak olvas, nem tárol, és vevőadatot nem naplóz. A teszt környezet tokenjét a flotta hozza létre (`pnpm --filter @acropora/api service-token`), az élesét az éles kiadás listája. **A webshop oldalán** a hívás `ACROPORA_OS_WALLET_URL` és `ACROPORA_OS_WALLET_TOKEN` változókat kér (commerce).

**Amit ez nem igazol:** a teszt környezet tanúsítvány nélkül csak annyit bizonyít, hogy az OS végpont elérhető és a link megnyílik; hogy a kártya egy valódi telefonon a Wallet-be kerül, az a valódi Apple Pass Type ID tanúsítvánnyal és a Google szolgáltatásfiókkal (éles) igazolható.

## A kártya szövegei (Vevői szövegek lap)

A kártya levelének és a telefonos kártyának (Apple Wallet, Google Wallet) minden vevőnek látszó szövege a **Webshop beállítások, Vevői szövegek** lap **Törzskártya** csoportjában szerkeszthető (tárgy, üdvözlés, bevezető, a gombok és a hátoldal szövege, mezőcímkék; összesen 18 szöveg, köztük az újraküldött levél egy sora, csak magyarul). **Ahol nincs átírva, a korábbi szöveg érvényes, betűre** (a kulcsok és az alapértékek: `packages/types/src/loyalty-card-texts.ts`; a megegyezést a `loyalty-card-texts.golden.spec.ts` méri a régi kód kimenetéhez). A felülírást az OS tárolja (`LoyaltyCardText` tábla, mentésenként naplósor), a webshop nem ismeri.

- A kép alternatív szövegében a `{number}` hely a vevőszám; ennek a szövegben maradnia kell. Más `{hely}` nem vehető fel.
- **A lap ott látszik, ahol a kártya be van kapcsolva (`LOYALTY_CARD=on`), a webshop-szövegek kapcsolójától függetlenül** (t-20261203-torzskartya-szoveg-eles): élesben, ahol a `MEDUSA_WEBSHOP_CUSTOMER_TEXTS` kikapcsolt (a webshop felülírásai a teszt webshopot írnák), a lap csak a Törzskártya csoportot mutatja (szövegek és képek, az OS saját adatbázisában), a webshop szövegei és végpontjai 404-ek maradnak. Ahol a webshop kapcsolója be van (a teszt OS), a lap a webshop szövegeit is mutatja, mint eddig. Egyik kapcsoló nélkül a lap nincs.
- A már kiküldött levelek és a már hozzáadott telefonos kártyák nem változnak; az Apple pass frissül, de csak az a kártya, amely a frissítés bekötése UTÁN készült (lásd _Az Apple pass frissítése_). **A Google osztály (a szervezet és a kártya neve, a főkép) a mentés-JWT-ben utazik, és hogy egy MÁR létező osztályt a JWT frissít-e, nem igazoltuk** (barracuda szerint valószínűleg nem): ha nem, egy csere a már kiadott Google kártyáknál csak a Wallet Objects API osztály-frissítésével látszana, a következő mentésekre pedig csak akkor, ha az osztály azonosítója (`GOOGLE_WALLET_CLASS_SUFFIX`) új.

## A kártya képei (sávkép és főkép)

A Vevői szövegek lap **Törzskártya** csoportjának tetején két kép cserélhető: az **Apple Wallet sávképe** (a vevőszám mögött látszik) és a **Google Wallet főképe** (a kártya tetején, teljes szélességben). **Alapból nincs kép: a kártya a mai kinézettel megy ki**, és a kép törlése ide vissza is visz.

- A feltöltést a szerver ellenőrzi a tartalma alapján (PNG, JPG vagy WebP, legfeljebb 4 MB és 6000 képpont oldalanként; SVG és GIF nem), újrakódolja (a telefonos fotó helyadata nem marad benne), és a hely méretére **vágja, középre** (fedő méretezés), PNG-ként tárolja. Apple: 1125 × 369 (3x), ebből készül az 1x és 2x is; Google: 1032 × 812.
- Az Apple pass-ba `strip.png`, `strip@2x.png` és `strip@3x.png` kerül; a Google osztályba a `heroImage.sourceUri.uri` a nyilvános `hero.png` címre mutat, a kép lenyomatával a címben (egy csere azonnal látszik).
- **Amit nem igazoltunk:** a méretek forrása az Apple Wallet Developer Guide (2018-01-16; tárolókártya, 375 × 123 pont) és a Google Wallet arculati útmutatója (főkép: PNG, ajánlott 1032 × 812); a Google referencia a `heroImage`-ről a címtől csak annyit mond, hogy sémával rendelkezzen. **A kép megjelenése valódi telefonon (iPhone, Android) nincs kipróbálva**, és a Google csak a kibocsátói fiók beállítása és a jóváhagyás után ad meg bármit élesben. A `contentDescription` (képleírás) nincs kitöltve: a mező alakját nem igazoltuk.
- A kép a lapról ugyanott és ugyanazzal a feltétellel szerkeszthető, mint a kártya szövegei (lásd fent). Már kiküldött kártyák és már hozzáadott telefonos kártyák nem változnak; a Google főképre ugyanaz a nem igazolt pont áll, mint a szövegekre (fent: egy már létező osztályt a mentés-JWT frissíti-e).

## Az Apple pass frissítése (kártya ec749b25)

Egy Apple pass kiadás után csak akkor frissülhet, ha a `pass.json`-ban benne van a `webServiceURL` és az `authenticationToken`, és az iPhone Wallet appja regisztrálta magát nálunk. **A pass-ban ez a két kulcs mindig benne van** (`<WEB_URL>/api/public/loyalty-wallet/apple-ws`, a token a sorszámból HMAC-pel a link-titok alatt, tárolás nélkül, stabil). A webszolgáltatás (Apple: PassKit Web Service) végpontjai, mind bejelentkezés nélkül, a pass tokenjével (`Authorization: ApplePass <token>`):

| Végpont (a `webServiceURL` után)                                          | Mit tud                                                                                                                  |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `POST /v1/devices/{eszköz}/registrations/{passTypeId}/{sorszám}`          | az eszköz regisztrálja magát (`pushToken`): 201 új, 200 már regisztrált, 401 rossz token                                 |
| `DELETE` ugyanott                                                         | leiratkozás: 200, 401                                                                                                    |
| `GET /v1/devices/{eszköz}/registrations/{passTypeId}?passesUpdatedSince=` | az eszköz pass-ai, amelyek változtak: 200 `{serialNumbers, lastUpdated}` vagy 204 (az Apple szerint ennek nincs tokenje) |
| `GET /v1/passes/{passTypeId}/{sorszám}`                                   | a pass legújabb változata (ugyanazok a bájtok, mint az első letöltésnél)                                                 |
| `POST /v1/log`                                                            | az eszköz hibanaplója a mi naplónkba (hívónként 5 hívás percenként, soronként 500 karakter)                              |

- **A címke tartalom-lenyomat, nem idő.** A `lastUpdated` az eszköz pass-ainak (a `pass.json` és a sávkép lenyomata) összevont kivonata. Egy időbélyeg nem látná az ELTÁVOLÍTOTT szöveget vagy képet (a sor eltűnik, a legújabb dátum nem mozdul), a lenyomat igen; és nem mozdul olyan változásra, ami nincs a pass-on. Ha az eszköz a saját címkéjét küldi vissza, 204. Az Apple referencia a címkét "tag"-nek hívja és nem mondja, hogy időnek kell lennie; **hogy a Wallet app tényleg elfogadja a nem-idő címkét, valódi eszközön nincs kipróbálva.**
- **Egy pass változása az eszköz többi pass-át is kilistázza** (egy címke az egész eszközre); a Wallet ilyenkor újra letölti őket, ez ártalmatlan.
- **Az egy pass, két út nem térhet el:** az első letöltés és a frissítés ugyanabból a függvényből jön (`LoyaltyWalletLinks.buildApplePass`), a teszt a két `pass.json`-t egymással veti össze.
- **A már kiadott kártyák nem frissülnek.** Ami a `webServiceURL` bekötése előtt készült, az nem tartalmazza, és soha nem fog regisztrálni: a vevőnek újra kell hozzáadnia. A `LOYALTY_WALLET_LINK_SECRET` cseréje a kiadott pass-ok tokenjét is érvényteleníti (az eszközök nem frissülnek, amíg a pass újra fel nem kerül).
- **Az értesítés (APNs push) külön lépés** (nautilus): regisztráció, lista és frissített pass van, de amíg a push nem megy, nincs értesítés, ami a Wallet appot a változásra rákérdezésre késztetné; hogy az app ettől függetlenül mikor kérdez rá, nem tudjuk.
- **Nem igazolt:** a Wallet app tényleges kérései (a tokenek alakja, a címke), a valódi Pass Type ID tanúsítvánnyal; a teszt kirakaton ez nem mérhető, valódi iPhone és az Apple tanúsítvány kell (Balázs-teendő, az A/8. lépés után).

## A kártya-levél újraküldése azoknak, akiknek a pass nem frissül (kártya ec749b25)

**Felület:** a Webshop beállítások, Vevői szövegek lap Törzskártya csoportjában a _Régi Apple kártyák_ szakasz: az alapablak (az éles kártya bekapcsolásától, 2026-12-03 08:26 UTC, a frissítő kiadás telepítésének végéig, 15:45:18 UTC) a mezőkben átírható és a _Számolás_ gombbal újraszámolható; a számok mellett kimondva, hogy a szám felső korlát, és hogy a régi levél linkje is az új kártyát adja. A küldés gombja a begépelt szó (`UJRAKULDES`) és egy megerősítő ablak mögött áll, és **senki nem nyomja meg**: a küldés Balázs döntése.

A `webServiceURL` bekötése előtt hozzáadott Apple pass soha nem frissül: a vevőnek újra kell hozzáadnia. **A küldés Balázs döntése, az OS csak lehetővé teszi, és alapból senki nem nyomja meg.** A végpont a beállítások kezelőinek (`settings.manage`) szól, `/api/loyalty-card/wallet-refresh`:

- `GET ?before=<idő>[&from=<idő>]`: megszámolja és kilistázza (vevőszám és név, cím nélkül), hány vevőnek ment ki kártya-levél a `from` és a `before` között. A `before` a frissítő kiadás telepítésének ideje: ezt az OS magától nem tudja, a hívó adja meg.
- `POST` ugyanezzel az ablakkal, `expectedCount`-tal és `confirm: "UJRAKULDES"`-sel: elküldi a kártya-levelet a listának, a levél szövegében egy sorral ("A kártya frissült: ha már hozzáadtad a telefonodhoz, töröld, és add hozzá újra..."), a levél a kérés rögzített címére megy, nem a vevő mostani címére. A küldés a számot és a begépelt szót is kéri: más szám (a lista közben megváltozott) 409, rossz szó 400, 200 vevőnél nagyobb lista 422 (szűkíteni kell az ablakot). **Egy vevő legfeljebb egy levelet kap, akkor is, ha két küldés fut egyszerre vagy a hívó időtúllépés után újra küldi:** minden vevőnek legfeljebb EGY újraküldés-sora lehet (részleges egyedi index a `LoyaltyCardRequest`-en, `kind = WALLET_REFRESH`), és a sor foglalás: a küldés, amelyik megkapja, küld, a másik kihagyja a vevőt (a válaszban `skipped`). Egy hibás levél a többit nem állítja meg, és a sora `sentAt` nélkül marad; azt egy másik küldés csak a foglalás lejárta (30 perc) után veszi át. A küldés egy kérésben fut, akár percekig is: ha a válasz elvész, a kimenet a sorokban van (`sentAt`), és a lista újra kérdezése megmutatja, kinek nem ment még. **A `sentAt` nélküli sor azt jelenti: "nem tudjuk biztosan", nem azt, hogy "nem ment ki"**: ha a levél kiment, de a megjelölés elhasalt, a sor `sentAt` nélkül marad, és a foglalás lejárta (30 perc) után egy újabb küldés újra elküldi (ritka eset). Ha a Wallet ki van kapcsolva vagy nincs teljes Apple-beállítás, mind a számolás, mind a küldés 409 (a levélben nem lenne gomb).

**A szám FELSŐ KORLÁT, és ezt ki kell mondani.** Az OS nem tárolja, hogy a vevő megnyitotta-e az Apple linket vagy hozzáadta-e a pass-t, ezért a lista: azok a vevők, akiknek az első kártya-levelét a küldő elfogadta az ablakban, KIVÉVE akinek van regisztrált eszköze (az már az új pass), aki a `before` után új kártya-levelet kapott, és akinek az újraküldött levél már elment. **A link minden megnyitáskor frissen építi a pass-t**, ezért a régi levél linkje is az új, frissíthető pass-t adja: a vevő a régi levélből is újra hozzáadhatja, az újraküldés csak értesít róla.

## Az egészség végpont: `GET /api/health/wallet` (task t-20261203-wallet-egeszseg)

Csak olvas, `orders.view` jog elég (a flotta fiókjáé), és **csak darabszámot, időt és kimenet-nevet ad, vevőadatot és a Google vagy az APNs szövegét soha**. A flotta ebből valódi kártya nélkül látja, él-e a lánc (a `GET /health/pos-loyalty-unas` mintája). Tartalma:

- `switches`: a törzskártya, a Wallet, az Apple és a Google beállítása (igaz/hamis). Kikapcsolt Wallet mellett is válaszol: a "ki van kapcsolva" maga a válasz.
- `google`: az osztály állapota (`exists` / `not_found` / `unknown`), az utolsó frissítés ideje, kimenete és kódja, az utolsó sikeres (`updated`) ideje, az elmúlt 24 óra kimenetei darabra. **Az állapot az UTOLSÓ frissítés kimenete, a végpont nem hív a Google felé**; `unknown`, ha még nem volt frissítés, vagy az utolsó `rejected` / `failed` volt.
- `apple`: a regisztrációk száma (összes, külön eszköz, az elmúlt 24 órában létrejött), a push-körök utolsó ideje és kimenete (`ok` / `partial` / `failed`), az utolsó sikeres, az elmúlt 24 óra összege (körök, eszközök, elküldve, törölt regisztráció, hiba) és a hibák kódjai darabra. A `sent` az APNs elfogadása: azt nem mutatja, hogy a telefon meg is kapta.
- `apple.certificates` (task wallet-tanusitvany-lejarat): mikor jár le az Apple aláíró (Pass Type ID) tanúsítvány és a WWDR köztes tanúsítvány: `signer` és `wwdr`, mindkettő `{ notAfter, daysLeft }` (ISO idő és egész napok, lefelé kerekítve, a lejárat után nulla vagy negatív). **Az aláíró tanúsítvány egyszerre írja alá a pass-t ÉS ez a Wallet push TLS kliens-tanúsítványa, tehát egy lejárat mindkettőt elviszi.** Csak dátum és napszám megy ki, a tanúsítvány szövege, a tulajdonos neve és a sorozatszám nem. A dátum a már betöltött PEM-ből jön, ezért egy megújított fájl az újraindítással lép életbe, ugyanúgy, mint maga az aláírás. `null`, ha az Apple nincs beállítva; `notAfter: null`, ha a PEM nem értelmezhető. A mobil APNs kulcs (`APNS_PRIVATE_KEY_BASE64`) nem tanúsítvány: a kérés JWT-je a küldéskor íródik alá vele, ennek nincs lejárati dátuma itt. A flotta ellenőrzője (`os-wallet-egeszseg-ellenor.py`) 30 napnál kevesebb hátralévő napnál RIASZT.
- `oldCards`: a régi Apple kártyák (a beállítások panel számai), alapból a panel alapablakában (`2026-12-03T08:26:00Z` és `15:45:18Z`), `?from=&before=` átírja.
- `refreshMail`: a kártya-levél újraküldés sorai állapot szerint: `sent`, `pending` (foglalt, fut) és `unconfirmed` (foglalt, `sentAt` nélkül, a foglalás lejárt: nem tudjuk biztosan). Plusz `oldestOpenAt`: a legrégebbi NYITOTT (`sentAt` nélküli) sor ideje, vagy `null`; a sor LEGUTÓBBI foglalásának ideje (egy átvétel megújítja), hogy a flotta órákban mérhesse, mióta áll.

**Honnan jön a push és az osztály-frissítés kimenete: tárolva, nem memóriából.** Egy telepítés (újraindítás) a memóriát nullázza, ezek a frissítések pedig ritkák (egy szövegmentés, egy indulás), tehát egy memóriaszámláló épp egy telepítés után mutatna "nem volt semmi"-t. A `WalletRun` tábla (additív migráció, egy sor egy frissítés, név, darabszám, rövid kód) a kimenetet tárolja; a rögzítés soha nem akaszthatja meg a frissítést (a hiba elnyelődik). A kód HTTP-állapot vagy rögzített ok, nem szöveg. Egy push-kör regisztrált eszköz nélkül nem rögzül (nem küldött semmit).

## Környezeti változók

A tanúsítványok és a kulcsok **fájlból** jönnek (az útvonalat adod meg, a kulcs nem kerül a környezet szövegébe); a **link-titok** (`LOYALTY_WALLET_LINK_SECRET`) és az Apple kulcs jelszava (`APPLE_WALLET_KEY_PASSPHRASE`) **környezeti érték**, ezeket a telepítés titokkezelője adja át. A kapcsoló az utolsó lépés.

| Változó                              | Mi                                                                   |
| ------------------------------------ | -------------------------------------------------------------------- |
| `LOYALTY_WALLET`                     | `on` a bekapcsoláshoz; minden más érték: kikapcsolva                 |
| `WEB_URL`                            | a nyilvános cím (már létezik); a linkek ezen át mennek               |
| `LOYALTY_WALLET_LINK_SECRET`         | legalább 32 karakter; `openssl rand -hex 32`                         |
| `LOYALTY_WALLET_LINK_TTL_DAYS`       | a link érvényessége, alap 180                                        |
| `APPLE_WALLET_PASS_TYPE_ID`          | pl. `pass.hu.acropora.torzskartya`                                   |
| `APPLE_WALLET_TEAM_ID`               | az Apple csapat azonosítója (10 karakter)                            |
| `APPLE_WALLET_SIGNER_CERT_FILE`      | a Pass Type ID tanúsítvány, PEM                                      |
| `APPLE_WALLET_SIGNER_KEY_FILE`       | a hozzá tartozó privát kulcs, PEM                                    |
| `APPLE_WALLET_KEY_PASSPHRASE`        | csak ha a kulcs jelszóval védett                                     |
| `APPLE_WALLET_WWDR_FILE`             | az Apple WWDR köztes tanúsítvány, PEM                                |
| `APPLE_WALLET_SIGNATURE_DIGEST`      | `sha256` (alap) vagy `sha1`, lásd a bizonytalanságot lent            |
| `GOOGLE_WALLET_ISSUER_ID`            | a Google Wallet kibocsátó azonosítója (számjegyek)                   |
| `GOOGLE_WALLET_SERVICE_ACCOUNT_FILE` | a service account JSON kulcsa                                        |
| `GOOGLE_WALLET_CLASS_SUFFIX`         | az osztály azonosítója a kibocsátó után, alap `acropora_torzskartya` |

Ha egy platform beállítása hiányos, az a platform kihagyódik (a hiány okát az API indulásakor naplózza, titok nélkül), a másik működik.

## BALÁZS-TEENDŐK (lépésenként)

Új fiók és titok létrehozása nem a flotta döntése. Platformonként külön, és nem kell mindkettő egyszerre.

### A. Apple Wallet

1. **Apple Developer Program tagság** a cég nevén (fizetős, éves díjas). Ha már van, ez kimarad.
2. developer.apple.com, **Certificates, Identifiers & Profiles**, **Identifiers**, a **+**, típus: **Pass Type IDs**. Leírás: `Acropora torzskartya`. Azonosító: `pass.hu.acropora.torzskartya` (a `pass.` előtag kötelező; ha mást választasz, az `APPLE_WALLET_PASS_TYPE_ID` is az legyen).
3. A létrehozott azonosítónál **Create Certificate**. Az Apple kérelem-fájlt (CSR) kér; a kulcsot és a CSR-t a saját gépeden készítsd, a kulcs ne hagyja el:
   ```bash
   cd ~ && openssl req -new -newkey rsa:2048 -nodes -keyout apple-wallet.key -out apple-wallet.csr -subj "/CN=Acropora Pass Type ID/O=Acropora Kft./C=HU"
   ```
   A `apple-wallet.csr`-t töltsd fel, a kapott `.cer` fájlt töltsd le (`pass.cer`).
4. A tanúsítvány PEM-be:
   ```bash
   cd ~ && openssl x509 -inform DER -in pass.cer -out apple-wallet-cert.pem
   ```
5. **A WWDR köztes tanúsítvány**: apple.com/certificateauthority, _Worldwide Developer Relations_. A **Pass Type ID tanúsítványodat kiadó** köztes tanúsítványt töltsd le (a tanúsítvány részleteiben látszik, melyik a kiadó), és PEM-be:
   ```bash
   cd ~ && openssl x509 -inform DER -in AppleWWDRCA.cer -out apple-wwdr.pem
   ```
6. **Team ID**: developer.apple.com, **Membership details**, _Team ID_.
7. A három PEM fájlt (`apple-wallet-cert.pem`, `apple-wallet.key`, `apple-wwdr.pem`) tedd a szerverre egy, a repón kívüli, csak az API folyamat által olvasható helyre, és add meg az `APPLE_WALLET_*` változókat.
8. **Próba iPhone-on**: kapcsold be (alább), nyisd meg a levél Apple-linkjét Safariban: a Wallet _Hozzáadás_ felajánlja a kártyát. Ha nem fogadja el, a hiba a Wallet üzenetéből és az `APPLE_WALLET_SIGNATURE_DIGEST=sha1` kipróbálásából látszik (lásd a bizonytalanságot).

### B. Google Wallet

1. **Google Pay & Wallet Console** (pay.google.com/business/console), **Google Wallet API**: kibocsátói fiók létrehozása. Az **Issuer ID**-t (számjegyek) másold ki: `GOOGLE_WALLET_ISSUER_ID`.
2. **Google Cloud projekt** (vagy a meglévő): az API-könyvtárban kapcsold be a **Google Wallet API**-t.
3. **IAM és felügyelet, Szolgáltatásfiókok**: új service account; **Kulcsok, Kulcs hozzáadása, JSON**: a letöltött fájl az `GOOGLE_WALLET_SERVICE_ACCOUNT_FILE` (szerverre, a repón kívülre, csak az API olvassa).
4. A Wallet Console-ban **Felhasználók**: add hozzá a service account e-mail-címét (`...@...iam.gserviceaccount.com`) a kibocsátói fiókhoz.
5. **Demó mód és élesítés**: az új kibocsátói fiók kezdetben demó módban lehet, ahol csak a Console-ban megadott tesztfelhasználók adhatják hozzá a kártyát; az élesítéshez a Console-ban a közzétételi hozzáférést kell kérni, a Google jóváhagyásával. A kapott dokumentáció ezt nem mondta ki, **a Console-ban kell megerősíteni**.
6. Az osztály a mentés-linkbe van ágyazva (`reviewStatus`: `UNDER_REVIEW`), előzetes REST-hívás nem kell. Ha a Google a beágyazott osztályt nem fogadja el, a Console-ban hozd létre ugyanazzal az azonosítóval (`<IssuerID>.acropora_torzskartya`), és szólj.

### C. Bekapcsolás

1. `LOYALTY_WALLET_LINK_SECRET` beállítása (`openssl rand -hex 32`).
2. A fenti változók a szerver környezetébe.
3. **Utolsónak** `LOYALTY_WALLET=on`. Ettől kezdve a `forCustomer` linket ad, a végpontok élnek.
4. Visszaállítás: `LOYALTY_WALLET` törlése; a már kiküldött linkek 404-et adnak, a már hozzáadott kártyák a vevő telefonján maradnak.

## Amit nem igazoltunk, és miért (kimondva)

- **Apple `pass.json` kulcsai.** A csomag szerkezetét, a kötelező felső szintű kulcsokat, a SHA-1 manifestet, a leválasztott PKCS#7 aláírást (WWDR-rel és signing-time-mal), a ZIP-et, a MIME típust és az ikon/logó méretét az Apple _Wallet Developer Guide_ (2018-01-16) hivatalos oldalairól vettük. A mező-szótár (`key`, `label`, `value`), a `barcodes` tömb, a színek és a `logoText` kulcsai a mai Apple-oldalakról nem voltak lekérhetők (JavaScript-renderelés), azokat az Apple dokumentációjának általam ismert alakjából írtam. **A valódi eszközön való hozzáadás (A/8.) az igazolás.**
- **Az aláírás kivonata.** Az Apple útmutató a manifestre SHA-1-et ír, az aláírás kivonatát nem nevezi meg. Alapból `sha256`, `sha1`-re átállítható (`APPLE_WALLET_SIGNATURE_DIGEST`); mindkettő tesztelt, az OpenSSL ellenőrzi.
- **A CMS-aláírás saját kódja.** Nincs új függőség (a repóban nincs CMS-aláíró). A teszt az `openssl smime -verify`-jal, tanúsítványlánc ellen ellenőriz; a valódi Apple-lánccal ez is csak eszközön igazolható.
- **Google.** A JWT-igényeket (iss, aud=`google`, typ=`savetowallet`, iat, origins, payload), az RS256 aláírást, az osztály és az objektum kötelező mezőit, a QR vonalkódot a Google Wallet API dokumentációja mondja (a lekérés napján, 2026-12-02, dátum az oldalakon nincs). A beágyazott osztály élesben való elfogadása nem dokumentált (B/5., B/6.).
- **Megjelenés.** A pass a logóból és annak színeiből készül (fehér háttér, sötét szöveg, kék felirat); logó és szín nem a flotta döntése, a `apple-pass.ts` és a `google-pass.ts` egy-egy helyen áll, ha más kell.

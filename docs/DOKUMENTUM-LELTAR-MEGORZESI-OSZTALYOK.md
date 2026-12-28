# Dokumentum-szerkezetek leltára és javasolt megőrzési osztályok

Feladat: `t-20261204-dokumodell-leltar`. Alap: a dokumentum-modell javaslat 4. és 5. szakasza
(`DOKUMENTUM-MODELL-JAVASLAT-2026-09-18`, a flotta saját `docs` mappájában), 3. lépés.

**Mérve:** 2026-12-04, az `origin/main` `cc0548a43` állapotán, a `packages/database/prisma/schema.prisma`
és az `apps/api/src` fájljaiból. Adatbázis-sort és a tároló tartalmát **nem** mértem (lásd az utolsó
szakaszt), tehát a lapon nincs sorszám.

## 1. Mit mértem, és mit nem állítok

A tábla a séma szerkezetéből és a kód írási és törlési útjaiból készült. Négy jelölést használok a
megőrzési osztály alapjára, mert a négy nem ér ugyanannyit:

| Jel       | Jelentés                                                                           |
| --------- | ---------------------------------------------------------------------------------- |
| **[T]**   | jogszabály, a szövegét szó szerint lekértem (hely és hatály a 3. szakaszban)       |
| **[T\*]** | jogszabály, de a hatályos szövegét nem sikerült szó szerint lekérni (3. szakasz)   |
| **[J]**   | javaslat: nincs jogszabályi forrás, üzleti vagy értelmezési döntés                 |
| **[N]**   | nyitott: forrást nem találtam, **nem becsülök**, az alapértelmezés az örök osztály |

**Az alapértelmezés minden bizonytalan sorra az örök osztály.** A takarító (3. lépés) csak olyan sort
érinthet, aminek az osztálya kifejezetten, forrással ki van töltve. Ami nincs ezen a lapon, azt nem
törli.

## 2. Az osztályok

| Osztály         | Jelentés                                                                                    | Lejárat                                                 |
| --------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `PERMANENT`     | soha nem jár le; **az alapértelmezés** minden osztályozatlan vagy bizonytalan sorra         | nincs                                                   |
| `HOST_LIFETIME` | a gazda életútját követi, saját órája nincs; a gazda törlésekor megy (ma is így: `Cascade`) | nincs, a takarító nem érinti                            |
| `ACCOUNTING_8Y` | a könyvviteli elszámolást alátámasztó bizonylat: Sztv. 169. § (2), legalább 8 év **[T\*]**  | kelt éve végétől +8 év (a kezdőpont nyitott, lásd 3./a) |
| `CLAIM_5Y`      | szerződéses igény elévülése, Ptk. 6:22. §: 5 év **[T\*]**                                   | a megrendelés lezárásától +5 év **[J]** (a kezdőpont)   |
| `TRANSIENT`     | átmeneti, nincs jogszabályi alapja, napokban vagy hetekben mérjük                           | a bejegyzett napok után **[J]**                         |

Két megjegyzés, amit a takarító kódja nem hagyhat ki:

- Az `ACCOUNTING_8Y` a **legalább** 8 évet jelenti: a törlés lehetőség, nem kötelesség, és egy
  folyamatban lévő ellenőrzés vagy per alatt tilos. Ezért a 3. lépés kódjának kell egy
  **visszatartás** jelző (hold), amit a takarító mindig előbb néz, mint a lejáratot. Ez a javaslat
  kiegészítése, a modellben (4. szakasz) nincs benne.
- Az `ACCOUNTING_8Y` lejárata a hosszabb a két adójogi határidő közül: az Art. szerinti megőrzés az
  adó megállapításához való jog elévüléséig tart (naptári év vége +5 év), az Áfa tv. 179. § (1) ugyanerre
  utal. A 8 év mindkettőnél hosszabb, tehát a 8 év dönt, **kivéve ha az elévülés nyugszik vagy
  megszakad (Art. 202. §); azt a visszatartás kezeli. [J]**: az Art. 202. § további bekezdéseit szó
  szerint nem mértem (barracuda észrevétele, #3206 review).

## 3. Források

### a) Amit szó szerint lekértem

Forrás: `net.jogtar.hu` (az `njt.jog.gov.hu` a lekérőnek nem engedélyezett, az `njt.hu` minden próbára
`ECONNRESET`-et adott). A lekérő egy kis összefoglaló modellen át adja a szöveget, tehát a szóközök
eltérhetnek a forrástól.

- **Art. (2017. évi CL.) 78. § (3)**, hatály 2026.XII.1.: „Az iratokat az adózónak a nyilvántartás
  módjától függetlenül az adó megállapításához való jog elévüléséig, a halasztott adó esetén a
  halasztott adó esedékessége naptári évének utolsó napjától számított öt évig kell megőriznie."
- **Art. 202. § (1)**, ugyanaz a hatály: az adó megállapításához való jog annak a naptári évnek az utolsó
  napjától számított öt év elteltével évül el, amelyben az adóról bevallást kellett volna tenni.
- **Áfa tv. (2007. évi CXXVII.) 179. § (1)**, hatály 2026.XII.1.: „... legalább az adó megállapításához
  való jog elévüléséig megőrizni." (az általa vagy nevében kibocsátott, valamint a birtokában levő
  okiratot).
- **Áfa tv. 168/A. § (1)**: a számla kibocsátásától a megőrzési időszak végéig biztosítani kell a számla
  eredetének hitelességét, adattartalma sértetlenségét és olvashatóságát. **Ez a dokumentum-tárolóra is
  kötelez:** a megőrzés alatt a fájl nem változhat, a `sha256` oszlop ezért nem díszítés.
- **Fgtv. (1997. évi CLV.) 17/A. §**: a szóbeli panaszról felvett jegyzőkönyvet vagy az írásbeli panaszt
  és a válasz másolatát három évig kell megőrizni (a bekezdés száma a lekérésben nem látszott).
- **19/2014. (IV. 29.) NGM rendelet 4. § (6)**: a fogyasztó szavatossági vagy jótállási igényéről felvett
  jegyzőkönyvet az annak felvételétől számított három évig kell megőrizni.
- **48/2013. (XI. 15.) NGM rendelet** (pénztárgép), hatály 2025.VII.8.: 54. § (7), a pénztárgépnaplót a
  lezárásától számított nyolc évig kell megőrizni; 47. § (1), az adóügyi ellenőrző egységet az adó
  megállapításához való jog elévüléséig; 39. § (2) és 40. § (1), a szerviz jegyzőkönyve és nyilvántartása
  5 év (a szerviz és az üzemeltető kötelezettsége, a mi adatunkra nem vonatkozik).

### b) Amit nem sikerült szó szerint lekérni, ezért **[T\*]**

- **Sztv. (2000. évi C.) 169. §**. A hatályos szöveg a lekérő vágási határa után áll (a 622 000. karakter
  körül szakad meg az oldal), ezért csak az **eredeti, 2000.IX.21-i közlönyállapotot** kaptam meg: a (2)
  bekezdés szerint „a könyvviteli elszámolást közvetlenül és közvetetten alátámasztó számviteli
  bizonylatot (ideértve a főkönyvi számlákat, az analitikus, illetve részletező nyilvántartásokat is),
  legalább 8 évig kell olvasható formában, a könyvelési feljegyzések hivatkozása alapján visszakereshető
  módon megőrizni". Az (1) bekezdés (beszámoló, leltár, főkönyvi kivonat) az eredetiben 10 év.
  A hatályos 8 évet egy keresés (Adózóna, NAV számviteli kérdés hivatkozása) megerősíti, de **a hatályos
  szöveget nem láttam**. Mielőtt a takarító ezt az évszámot használja, a könyvelőnek vagy a
  Nemzeti Jogszabálytárban meg kell nézni a 169. §-t.
- **Kezdőpont.** A (2) bekezdés csak a folyószámlára mondja ki a kezdőpontot („a folyószámla megszűnésének
  időpontjával"), bizonylatra nem. A javaslat a biztonság felé téved: a bizonylat kelte szerinti naptári
  év utolsó napja + 8 év. Hogy az üzleti év egyezik-e a naptári évvel, és a könyvelő melyik kezdőpontot
  használja, az **[N]**.
- **Ptk. 6:22. § (1).** A lekérő oldala a Ptk. 6. könyvét nem tartalmazta, ezért a szöveget nem
  idézem. Az öt éves általános elévülési időt egy keresés megerősíti, de ez **[T\*]**.

### c) Amire nem találtam forrást

- A **nyugta** és a pénztárgép **OPGN fájljainak** megőrzési ideje: a rendelet lekért részében a
  pénztárgépnaplóra (8 év) és az AEE-re (elévülésig) van szabály, nyugtára és a NAV-ból letöltött
  naplófájlra nincs. A rendelet 3. és 4. melléklete és a 200 000. karakter utáni rész **nincs elolvasva**,
  tehát a hiány nem bizonyított hiány.
- Az **elhullási** és az **üzemeltetési napló** fényképeire, valamint a **jelenléti ívre**: nem találtam
  jogszabályt, amit idézhetnék. Nem becsülök.
- A tárgyi eszköz **beszerzési számlájának** megőrzése, amíg az eszköz használatban van: nem találtam
  hiteles forrást.

## 4. A leltár: a 18 szerkezet

Besorolás a javaslat 3. szakasza szerint: **rekord** (a gazdáé), **irattár** (gazdátlan, keresni kell),
**adattá válik** (a tartalma a lényeg), **nem dokumentum**. A „fájl" oszlop azt mondja meg, hogy a sor
bájtokat hordoz-e, és hol.

| Modell                          | Fájl van-e, hol                                                                 | Gazda (törlési irány)                       | Besorolás                                   | Javasolt osztály                                 |
| ------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------- | ------------------------------------------------ |
| `AiProductSearchDocument`       | **nincs**: keresési index, újraépíthető                                         | `Product` (`Cascade`)                       | **nem dokumentum**                          | nincs (a közös modellbe nem megy)                |
| `BillingDocumentMailDelivery`   | **nincs**: kiküldési kísérlet, címzettek JSON-ban (személyes adat)              | `Invoice` (`Cascade`)                       | **nem dokumentum** (naplósor)               | követi a számlát **[J]**                         |
| `ContractDocument`              | **van**: `content` vagy `storageKey`                                            | `Contract` (`Cascade`)                      | rekord                                      | `ACCOUNTING_8Y` **[J]**                          |
| `MaintenanceOrderDocument`      | **van**: `content` vagy `storageKey`                                            | `MaintenanceOrder` (`Cascade`)              | rekord                                      | `ACCOUNTING_8Y` **[J]**                          |
| `CompletionCertificateDocument` | **van**: `content` vagy `storageKey`                                            | `CompletionCertificate` (`Cascade`)         | rekord                                      | `ACCOUNTING_8Y` **[J]**                          |
| `AssetDocument`                 | **van**: `content` XOR `storageKey`, `thumbnail`                                | `Asset` (`Cascade`)                         | rekord                                      | típusfüggő, lásd lent                            |
| `WorksheetDocument`             | **van**: `content` XOR `storageKey`, `thumbnail`                                | `Worksheet` (`Cascade`)                     | rekord                                      | típusfüggő, lásd lent                            |
| `ServiceJobDocument`            | **van**: `content` XOR `storageKey`, `thumbnail`                                | `ServiceJob` (`Cascade`)                    | rekord                                      | `HOST_LIFETIME` **[J]**                          |
| `IncomingSupplierDocument`      | **van**, **csak az adatbázisban**: `content Bytes` kötelező, nincs `storageKey` | nincs (gazdátlan, amíg nincs párosítva)     | **irattár** (és a begyűjtés forrása)        | típusfüggő, lásd lent                            |
| `ExternalBillingDocument`       | **van**: a PDF a tárolóban (`pdfStorageKey`), a sor származtatott               | nincs (forrás: `SzamlazzFeedMessage`, eBIZ) | rekord (PDF) + adattá vált (sor)            | PDF: `ACCOUNTING_8Y` **[T\*]**; sor: `PERMANENT` |
| `IncomingBillingDocument`       | **nincs** (a PDF az `IncomingSupplierDocument`-en áll, `hasPdf` jelzi)          | nincs                                       | **adattá vált** (származtatott)             | `PERMANENT` **[N]**                              |
| `ServiceDraftAttachment`        | **van**, **csak az adatbázisban**: `content Bytes` kötelező                     | `ServiceTicketDraft` (`Cascade`)            | rekord, átmeneti jellegű                    | `PERMANENT` **[N]**, javaslat lent               |
| `CashRegisterFile`              | **van**, **csak az adatbázisban**: `payloadGzip` (a NAV OPGN XML-je)            | `CashRegister` (`Restrict`)                 | **adattá vált** (nyugták nyers forrása)     | `PERMANENT` **[N]**                              |
| `MessageAttachment`             | **van**: tároló, `storageKey` és `thumbnailKey` kötelező                        | `Conversation` és `Message` (`Cascade`)     | rekord (chat), személyes adat               | `HOST_LIFETIME` + `TRANSIENT` az árvára          |
| `MortalityRecordDocument`       | **van**: `content` XOR `storageKey`, `thumbnail`                                | `MortalityRecord` (`Cascade`)               | rekord                                      | `HOST_LIFETIME` **[N]**                          |
| `IncomingDocumentReading`       | **nincs**: kinyert adat (szállító, szám, összegek)                              | `IncomingSupplierDocument` (`Cascade`)      | **adattá vált**                             | követi a számlát: `PERMANENT` **[N]**            |
| `PartnerOrderDocument`          | **van**: `content` XOR `storageKey`                                             | `PartnerOrder` (**`Restrict`**)             | rekord                                      | típusfüggő, lásd lent                            |
| `OperationsLogEntryDocument`    | **van**: `content` XOR `storageKey`, `thumbnail`                                | `OperationsLogEntry` (`Cascade`)            | rekord (a bejegyzés adat, a kép bizonyíték) | `HOST_LIFETIME` **[N]**                          |
| `MplDayCloseManifest`           | **van**: a PDF a tárolóban, `storageKey` kötelező                               | `MplDayClose` (**`Restrict`**)              | rekord (feladójegyzék), személyes adat      | `PERMANENT` **[N]**                              |

### Típusfüggő osztályok

Az osztály ezeknél a sor `type` vagy `step` mezőjének függvénye. A leképezés a kódban egy helyen álljon.

| Modell és típus                                                                        | Osztály                   | Megjegyzés                                                                  |
| -------------------------------------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------- |
| `AssetDocument.INVOICE`                                                                | `PERMANENT` **[N]**       | a tárgyi eszköz használata alatti megőrzésre nincs forrásom                 |
| `AssetDocument.WARRANTY`, `MANUAL`, `OTHER`, `PHOTO`, `SERVICE_WORKSHEET`              | `HOST_LIFETIME` **[J]**   | a fogyasztói jótállási jegyzőkönyv 3 éve (19/2014. NGM) ezt nem haladja meg |
| `WorksheetDocument.SIGNED_SHEET`                                                       | `ACCOUNTING_8Y` **[J]**   | a teljesítés igazolása, közvetett alátámasztás                              |
| `WorksheetDocument.GENERATED_SHEET`, `PHOTO`, `OTHER`                                  | `HOST_LIFETIME` **[J]**   | a generált lapot az aláírt váltja, de nem írja felül                        |
| `IncomingSupplierDocument`, `kind = INVOICE`, nem a „Nem számla" kupacban              | `ACCOUNTING_8Y` **[T\*]** | bejövő számla; a kupacba tett sor és a `PROFORMA` **nem ide tartozik**      |
| `IncomingSupplierDocument`, `kind = PROFORMA` és a „Nem számla" kupac                  | `PERMANENT` **[N]**       | díjbekérő, rendelés-visszaigazolás, jogi levél: ezek az irattár tartalma    |
| `PartnerOrderDocument.INQUIRY`, `QUOTE`                                                | `CLAIM_5Y` **[J]**        | nem gazdasági esemény, csak az igény                                        |
| `PartnerOrderDocument.SIGNED_ORDER_FORM`, `COMPLETION`, `SIGNED_COMPLETION`, `INVOICE` | `ACCOUNTING_8Y` **[J]**   | a számlázást alátámasztó lánc                                               |
| `PartnerOrderDocument.OTHER`                                                           | `HOST_LIFETIME` **[J]**   |                                                                             |

### A `ServiceDraftAttachment` külön

A piszkozat elfogadásakor a melléklet **átmásolódik** egy `ServiceJobDocument` sorba
(`service-drafts.repository.ts`, a `serviceJobDocument.create` hívások), tehát az elfogadott piszkozat
melléklete duplikátum. A javaslat, ha Balázs jóváhagyja: az elfogadott vagy elutasított piszkozat
mellékletére `TRANSIENT` (a napok száma döntés, **[J]**), mert a levélből jött fájl a feladó személyes
adatát is hordozhatja. Döntésig `PERMANENT`.

## 5. A leltár hozta eredmények, amik a 3. lépés kódját érintik

1. **A névszűrő nem fogja meg az összes fájlhordozót.** A 18-as lista a modellnevekből jött. A sémában
   további **14** szerkezet hordoz bájtot vagy tároló-kulcsot, és nem `Document` a nevük. A takarító
   (és a keret-ellenőrzés) szempontjából ezek is a „tárhely" részei:

   | Modell                                                                   | Mi a fájl                                                              | Javasolt osztály                                          |
   | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- | --------------------------------------------------------- |
   | `Invoice`                                                                | `pdfStorageKey`, `rawPayloadStorageKey`                                | `ACCOUNTING_8Y` **[T\*]**                                 |
   | `QuoteVersion`                                                           | `pdfStorageKey`                                                        | `CLAIM_5Y` **[J]**                                        |
   | `FoxpostSettlement`, `FoxpostMonthlyReport`                              | XLSX és PDF bájtok az adatbázisban                                     | `ACCOUNTING_8Y` **[J]**, személyes adat is van bennük     |
   | `GlsCodReport`, `GlsInvoice`, `GlsCompensationLetter`, `SimplePayReport` | forrásfájl az adatbázisban (a SimplePay a vevő nevével és e-mailjével) | `ACCOUNTING_8Y` **[J]**, személyes adat                   |
   | `AttendanceSignedSheet`                                                  | aláírásra kiadott PDF az adatbázisban                                  | `PERMANENT` **[N]**: munkaügyi irat, forrást nem találtam |
   | `ProductImage`, `ArticleImage`, `MailImage`, `LoyaltyCardImage`          | képek (tároló vagy adatbázis)                                          | **nem dokumentum**, nem megy a közös modellbe             |
   | `TeachingOutputEdit`                                                     | feltöltött szerkesztett fájl                                           | `PERMANENT` **[N]**                                       |

   A titkosított kapcsolat-beállítások (`*ConnectionSetting`) bájtmezői **soha** nem dokumentumok, és a
   takarító hatókörén kívül kell maradniuk szerkezetileg, nem szokásból.

   **Ebből következik:** a takarító **engedélylistás** legyen (táblánként és típusonként megnevezett
   osztály), nem „minden, aminek `storageKey`-je van". Egy új tábla így alapból örök marad.

2. **A keret-összeg nem látja az egész tárolót.** A `sumDocumentBytesInUse` (`document-bytes-in-use.ts`)
   tíz táblát összegez. A tároló-egyeztető (`store-reconciliation.cli.ts`) viszont a `QuoteVersion`,
   `ProductImage`, `Invoice` és `ExternalBillingDocument` kulcsait is a tárolóhoz számolja. Ezeknek a
   fájljai tehát a lemezen vannak, de a `DOCUMENT_STORE_LIMIT_BYTES` keretbe **nem számítanak bele**.
   **Az ok szerkezeti, nem döntés:** ezeknek a tábláknak nincs méret-oszlopa (`pdfStorageKey` vagy
   `storageKey` áll rajtuk, `sizeBytes` nem), a keret pedig a `sizeBytes` összege, és a séma ALAKJÁRA
   keres (`sizeBytes` és `storageKey` együtt, `document-bytes-in-use.spec.ts`). A spec a `ProductImage`
   esetét már kimondja korlátnak; a többi három ugyanez. A számításba vételük egy új méret-oszlop
   kérdése, és a számlázási táblákon ez Balázs gondos átnézésével megy.
   Ha a keret valaha be lesz kapcsolva, a határ alulmérne. Ez a lap nem javítja, de a 3. lépés
   „a lemez nem nő korlátlanul" mércéjét érinti.
   Külön megfigyelés: a `ContractDocument`, `MaintenanceOrderDocument`, `CompletionCertificateDocument`
   és `PartnerOrderDocument` táblán van `storageKey` oszlop, de a karbantartási csomag kódja szerint
   egyetlen író sem tölti ki (mérve a kódban, adatbázis-sorból nem): a bájtjaik a soron állnak, és a
   tároló-egyeztető nem is látja őket (nincs tulajdonosuk a `DOCUMENT_OWNERS` halmazban).

3. **Három tábla bájtjai az adatbázisban élnek, a tárolón kívül**: `IncomingSupplierDocument.content`,
   `ServiceDraftAttachment.content` és `CashRegisterFile.payloadGzip` (a többi tábla a `content` és a
   `storageKey` közül az egyiket használja). Az objektum-tárolóra váltáskor (javaslat, 6. szakasz) ezek nem jönnek
   magukkal, és a takarító a törlésüket az adatbázis-sorral együtt kell hogy végezze.

4. **Ma is van törlési út**, és a takarító nem a legelső:
   - `MessageAttachment`: gazdátlan feltöltés 24 óra után (`messages.repository.ts`, `deleteOrphanAttachment`),
   - `ServiceJobDocument` és `AssetDocument` kézi törlése (`service-job-documents.repository.ts`,
     `service-assets.repository.ts`), `PartnerOrderDocument.deleteMany` (`partner-orders.repository.ts`),
   - hibajegy és munkalap törlése, ami a tárolt fájlok hivatkozását visszaadja a tároló-takarításnak
     (`service-job-delete.repository.ts`),
   - a bejövő számla javaslatának elvetése **törli** az `IncomingSupplierDocument` sort
     (`invoice-collection-suggestions.repository.ts`): egy tévesen elvetett számla nem marad meg.
   - A `Cascade` gazdatörlés a **megőrzési osztályt nem nézi**: egy `ACCOUNTING_8Y` osztályú
     `ContractDocument` egy `Contract` törlésével elvész. Ezt a takarító nem tudja megakadályozni,
     csak a gazdatörlés útja (a `PartnerOrderDocument` és a `CashRegisterFile` `Restrict` kapcsolata a
     gazda törlését blokkolja, amíg van sor: két helyen már így védettek).
   - Mintát ad a takarítóhoz az `AiContactRequestsRetention` (`ai-contact-requests.retention.ts`): ütemezett
     lépés, naplósor, a napok a beállításból.

5. **A `Document` tábla és a többi.** A 3. lépés a közös `Document` táblán dolgozik. A fenti 18 közül
   az 1. lépés a javaslat szerint csak az `AssetDocument`, `WorksheetDocument` és `ServiceJobDocument` sorait vezeti át;
   a többi a 2. lépés szeleteivel kerül oda. A tábla osztályai addig **javaslatok**, és a takarító
   a közös táblán kívüli sorokhoz nem nyúl.

## 6. Mit nem mértem

- **Sorszámot és méretet.** Nem nyúltam az éles adatbázishoz, és a teszt adatbázisból sem kérdeztem le
  számokat. A javaslat 2. szakasza szerinti 62 fájl és 108,8 MB a 2026-09-18-i mérés, ma elavult.
- **A tároló tartalmát**, és hogy az egyes táblák sorai közül hányon áll `storageKey` és hányon `content`.
- **A hatályos Sztv. 169. §-t, a Ptk. 6:22. §-t szó szerint**, és a pénztárgép-rendelet melléklet-részeit
  (3. szakasz).
- **A jelzett üzleti döntéseket** (lásd a kérdéseket lent): a **[J]** és **[N]** sorokat senki nem hagyta
  jóvá.

## 7. Nyitott kérdések, amik valódi döntést kérnek

1. **Könyvelő:** a hatályos Sztv. 169. § (2) szövege, a kezdőpont (az üzleti év vége vagy a kelt éve), és
   hogy a szerződés, a megrendelőlap és az aláírt munkalap „közvetetten alátámasztó" bizonylat-e.
2. **Balázs:** hány napig maradjon meg egy elfogadott vagy elutasított piszkozat mellékletének
   másolata (`ServiceDraftAttachment`).
3. **Balázs:** a belső chat csatolmánya mennyi ideig maradhat (a személyes adat korlátozott
   tárolásának elve, GDPR 5. cikk (1) e), nem ad fix határidőt: a határidőt az adatkezelőnek kell megadnia).
   Az AI csevegésre már van beállítás (180, 30 és 90 nap), a belső chatre nincs.
4. **Balázs:** a nem számviteli, de hosszan hasznos anyagok (fotók, kézikönyvek) maradjanak-e a gazdával
   (`HOST_LIFETIME`, a javaslat), vagy kapjanak lejáratot. Ez dönti el, hogy a takarító a lemezből
   sokat nyer-e. A 2026-09-18-i mérés szerint a nagy fájlok a fényképek voltak (galériánként átlag
   5,3 MB), a mai arányt nem mértem.

# Gazdatörlés és dokumentumok: melyik út viszi el a dokumentumot

Feladat: `t-20261204-dokumodell-leltar`, a leltár 4. pontja
(`DOKUMENTUM-LELTAR-MEGORZESI-OSZTALYOK.md`, 5. szakasz: a `Cascade` gazdatörlés a megőrzési osztályt nem nézi).
**Kérdés:** a dokumentum-hordozó táblák közül melyiket viszi el egy gazdatörlés, ez ma melyik végponton vagy
felhasználói úton érhető el, és kemény törlés-e vagy csak rejtés. Kód nincs a lapon.

**Mérve:** 2026-12-04, az `origin/main` `cc0548a43` állapotán, a sémából (`onDelete: Cascade` kapcsolatok
gráfja) és az `apps/api/src` fájljaiból (minden `delete` és `deleteMany` hívás a gazda-modelleken, minden
`@Delete` útvonal). Adatbázis-sort nem olvastam. Amit nem mértem, azt a megfelelő sor jelzi.

## 1. Mit visz el a Cascade (a séma szerint)

A 14 dokumentum- és naplótábla közül 13 `Cascade` kapcsolatot hordoz a gazdájára. A kaszkád-gráfban egy tábla
fölött legfeljebb két szint van, tehát **a törlendő gazda mindig a lenti sor első oszlopa, vagy annak a szülője**.

| Dokumentum-tábla                | Gazda, amelynek törlése elviszi                   | A gazda szülője, ha van                     |
| ------------------------------- | ------------------------------------------------- | ------------------------------------------- |
| `ContractDocument`              | `Contract`                                        | nincs                                       |
| `MaintenanceOrderDocument`      | `MaintenanceOrder`                                | nincs                                       |
| `CompletionCertificateDocument` | `CompletionCertificate`                           | nincs                                       |
| `AssetDocument`                 | `Asset`                                           | nincs                                       |
| `WorksheetDocument`             | `Worksheet`, `WorksheetVersion`                   | a verzió a `Worksheet`-től kaszkádol        |
| `ServiceJobDocument`            | `ServiceJob`                                      | nincs                                       |
| `MortalityRecordDocument`       | `MortalityRecord`                                 | nincs                                       |
| `OperationsLogEntryDocument`    | `OperationsLogEntry`                              | nincs                                       |
| `MessageAttachment`             | `Message`, `Conversation`                         | az üzenet a beszélgetéstől kaszkádol        |
| `ServiceDraftAttachment`        | `ServiceTicketDraft`                              | nincs                                       |
| `IncomingDocumentReading`       | `IncomingSupplierDocument`                        | nincs                                       |
| `BillingDocumentMailDelivery`   | `Invoice`                                         | nincs                                       |
| `AiProductSearchDocument`       | `Product`                                         | nincs                                       |
| `PartnerOrderDocument`          | **nincs kaszkád**: `Restrict` a `PartnerOrder`-re | a megrendelés törlését a sor megakadályozza |

Egy gazdának sincs `Cascade` szülője a fenti hosztok között (a `Worksheet` és a `ServiceJob` sem), tehát a
kaszkád nem fut „lánc végén" egy harmadik gazdától, például egy ügyfél törlésétől: az ügyfélre mutató
kapcsolatuk nem `Cascade` (az `Asset` ügyfél- és beszállító-kapcsolata `Restrict`, a `Contract`-é szintén).

## 2. Mely gazdatörlések érhetők el ma

**Három gazdát lehet véglegesen törölni felhasználói úton, egyet a számlázásban (csak vázlat), egyet a
bejövő számláknál (elvetett javaslat).** A többi gazdára az alkalmazás kódjában **nincs törlés**.

| Gazda                      | Végpont                                         | Jog                                            | Fajta                                   | Mi tiltja a törlést                                                                                                                                                            | Mi megy el a dokumentumokból                                                                            |
| -------------------------- | ----------------------------------------------- | ---------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `Asset`                    | `DELETE /service/assets/:id`                    | `service.asset.delete` (a menedzser sem kapja) | **kemény**                              | hibajegy, karbantartási lap, munkalapsor, alárendelt eszköz, üzemeltetési naplósablon (409)                                                                                    | **minden `AssetDocument` sor**, a számla (`INVOICE`) és a jótállási jegy (`WARRANTY`) típusú is         |
| `ServiceJob`               | `DELETE /service/jobs/:id`                      | `service.job.delete` (tulajdonos, admin)       | **kemény**                              | lezárt jegy, teljesítési igazolás, aláírt, lezárt (számozott) vagy átadott munkalap, karbantartási rendelés, folytatott munkalap, beszerzésig jutott anyagigény, készletmozgás | a jegy `ServiceJobDocument` sorai, és a fenti szabályokat átengedő munkalapok `WorksheetDocument` sorai |
| `Worksheet`                | `DELETE /service/worksheets/:id`                | `service.job.delete`                           | **kemény**                              | aláírt, számozott, átadott, folytatott munkalap, beszerzésig jutott anyagigény, készletmozgás                                                                                  | a munkalap és verzióinak `WorksheetDocument` sorai                                                      |
| `Invoice` (vázlat)         | `DELETE /billing/documents/:id`                 | `billing.create`                               | **kemény**, csak sorszám nélküli vázlat | sorszámos számla, másik bizonylat hivatkozik rá; a karbantartási vázlat törlése levelezési rekordnál is megtagadott                                                            | a `BillingDocumentMailDelivery` sorok (a vázlatnak nincs; a levelezési rekord kifejezetten tilt)        |
| `IncomingSupplierDocument` | `POST /missing-invoices/suggestions/:id/reject` | `finance.manage`                               | **kemény**                              | csak a `SUGGESTED` és `UNASSIGNED` állapotú, még elbírálatlan javaslat törölhető; nyugta és másolat nem törlődik, a „Nem számla" kupacba kerül                                 | a sor és a PDF bájtjai (az adatbázisban), az `IncomingDocumentReading` kaszkádban                       |

**Rejtés, kivezetés és archiválás, ami NEM töröl, és a dokumentum marad:**

| Gazda              | Út                                                    | Mit tesz                                                                                    |
| ------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `ServiceJob`       | `POST /service/jobs/:id/hidden` (`service.hide`)      | `hiddenAt`; visszavonható, a dokumentumok maradnak                                          |
| `Worksheet`        | ugyanaz a jog és alak a munkalapon (`hiddenAt`)       | a dokumentumok maradnak                                                                     |
| `Asset`            | állapot `RETIRED` (`archivedAt`), a szerkesztésen át  | az eszköz megmarad; a törlés jogának szövege szerint a törlés a téves felvitel visszavonása |
| `MaintenanceOrder` | `POST /partners/maintenance-orders/:id/revoke`        | `revokedAt`, a sor és a dokumentumok maradnak                                               |
| `Conversation`     | `DELETE /messages/conversations/:id` (`messages.use`) | **soft**: `archivedAt`                                                                      |
| `Message`          | `DELETE /messages/:id` (`messages.use`)               | **soft**: `deletedAt`; a csatolmány sora és fájlja marad, csak a letöltés ad 404-et         |
| `Product`          | `DELETE /products/:id` (`products.manage`)            | **archiválás** (`archiveProduct`), nem törlés                                               |

**Gazda, aminek nincs törlő útja az alkalmazásban:** `Contract`, `MaintenanceOrder` (csak visszavonás),
`CompletionCertificate`, `MortalityRecord`, `OperationsLogEntry`, `ServiceTicketDraft` és a `PartnerOrder`
(`Restrict`). Egy `grep` az `apps` és `packages` fáján erre a modellekre nem talált `delete` vagy `deleteMany`
hívást. **Ez a kódra mondott állítás, nem az adatra:** adatbázisból, migrációból vagy kézi SQL-ből törlés
ettől még lehet.

**Nem végpont, de töröl:** a `demo-data.cli.ts` (`product.deleteMany`, `incomingBillingDocument.deleteMany`)
és két mérőszkript (`apps/api/scripts/meres-eszkoz-*.mjs`, `asset.deleteMany`). Felhasználói úton nem érhetők
el; a demo CLI futhat a teszten.

## 3. A dokumentum-sor törlése is megkerüli az osztályt

A gazda marad, a dokumentum megy. Három végpont kemény törlést végez dokumentum-soron:

| Végpont                                            | Jog                              | Fájl a kötetről?                                                                                            |
| -------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DELETE /service/assets/:id/documents/:documentId` | `service.manage`                 | **nem**: a sor törlődik, a kötet fájlja árva marad (sem a service, sem a repository nem hív tároló-törlést) |
| `DELETE /service/jobs/:id/documents/:documentId`   | `service.manage`                 | igen, `discardStoredDocument` (a hibát elnyeli)                                                             |
| `DELETE /partner-orders/:id/documents/:documentId` | `quotes.view` és `quotes.manage` | sor törlése (a bájtok a soron állnak, kötet nincs)                                                          |

A `MessageAttachment` gazdátlan feltöltése 24 óra után törlődik (a leltár 5. szakasza). Az `AssetDocument.INVOICE`
sor törlése tehát ma egy `service.manage` joggal rendelkező felhasználó egy kattintása, a gazdatörlés nélkül.

## 4. Következtetés: hová kell az osztályt kötni

**A három gazdatörlésnek már van egy tiszta függvénye, ami tiltást ad vissza, és ez a természetes kapcsolódási
pont**, mert a szerviz-szolgáltatás már így dönt:

| Út               | A tiltó függvény                                          | Ahová az osztály-szabály kerülne                             |
| ---------------- | --------------------------------------------------------- | ------------------------------------------------------------ |
| eszköz törlése   | `assetDeletionRefusal` (`asset-deletion.ts`)              | új tiltó ok: lejáratlan vagy `PERMANENT` osztályú dokumentum |
| hibajegy törlése | `serviceJobDeleteRefusal` (`service-job-delete.rules.ts`) | ugyanaz, a jegy és a feloldható munkalapok dokumentumaira    |
| munkalap törlése | `worksheetDeleteRefusal` (`worksheet-delete.rules.ts`)    | ugyanaz                                                      |

A javaslat, a leltár osztályaival, **döntésre vár, nem kész szabály**:

- **Eszköz.** Az `AssetDocument` sorokra a leltár szerint `INVOICE` típusnál `PERMANENT` [N], a többinél
  `HOST_LIFETIME`. A törlés ma mindent visz, és **a kötetre írt fájlt nem takarítja el**
  (a `service-assets.service.ts` `remove` metódusa csak az adatbázis-sort törli; az eszköz egy dokumentum-sorának
  törlése sem hív tároló-törlést, a hibajegyé és a munkalapé igen). Egy tévesen felvitt eszköz törlése a
  megőrzött számlával együtt a kötet fájlját **árván** hagyja: az egyeztető `ARVA` sorként mutatja. A kódból
  mérve; hogy volt-e már ilyen eset, adatból nem néztem. Két teendő: a törlés tiltson, ha van a
  `HOST_LIFETIME`-nál erősebb osztályú dokumentum, és a törlés takarítsa a kötet fájljait (a hibajegy és a
  munkalap törlése ezt már teszi).
- **Hibajegy és munkalap.** A meglévő tiltások a megőrzés szempontjából már fedik a számviteli dokumentumot:
  az aláírt (`SIGNED_SHEET`) és a lezárt, számozott lap blokkol, és a teljesítési igazolás is. **A törölhető
  dokumentum tehát a szabály alapján fotó (`PHOTO`) és egyéb (`OTHER`), vagyis `HOST_LIFETIME`.** Ez a
  szabályokból következtetett, nem adatsoron mért állítás: azt, hogy a generált lap (`GENERATED_SHEET`) csak
  számozott lapon áll, a kód fejléc-megjegyzése mondja, sorból nem néztem.
- **Elvetett bejövő számla-javaslat.** A „elvetve a dokumentum törlődik" a leltár `ACCOUNTING_8Y` sorához
  tartozó bejövő számlát is érintheti, ha a Jev a számlát javaslatként még nem fogadta el. A javaslat: az
  elvetés ne töröljön, hanem a már létező „Nem számla" kupacba tegyen (az a nyugtáknál és másolatoknál ma is így
  megy); ez **kódváltozás és döntés**, nem ennek a lapnak a dolga.
- **A három dokumentum-sor törlése** (3. szakasz) ugyanazt az osztály-vizsgálatot kérje, mint a gazdatörlés,
  különben a gazdatörlés védelme egy kerülő úton megkerülhető.
- **Üzenet.** A gazda soha nem törlődik, csak rejtődik, tehát a csatolmány ma gyakorlatilag `PERMANENT`. A
  belső chat megőrzési ideje Balázs döntése (a leltár 7. szakasz 3. kérdése).

## 5. Mit nem mértem

- **Adatot.** Hány eszköz-, jegy- vagy munkalap-törlés történt eddig, és hány árva fájl maradt: az éles
  naplóból (`service.job_deleted` és hasonló) és az egyeztetőből mérhető, én nem nyúltam hozzá.
- **A jogokat szerepre.** Hogy `service.asset.delete`, `service.job.delete` és `finance.manage` kinél van, a
  `BASE_ROLE_PERMISSIONS`-ből és a kiosztásból derül ki; itt csak a jog neve és a kódbeli megjegyzések állnak
  (a hibajegy-törlés a tulajdonosé és az adminé, az eszköz-törlést a menedzser sem kapja).
- **A `service.hide` szerepeit** és azt, hogy a munkalap rejtésének útvonala pontosan melyik végpont (a
  hibajegyé a `POST /service/jobs/:id/hidden`, a munkalapnál a kód megjegyzése „ugyanaz az alak").
- **Más hívót**, mint amit az `apps/api/src` és a `packages` `.delete`/`.deleteMany` hívásai mutatnak: egy
  `$executeRaw` törlést vagy egy migrációba írt `DELETE`-et a keresésem nem fogott volna meg. A nyers SQL-re
  külön kerestem (`DELETE FROM` a gazda-tábláknál, a migrációkon kívül): nem találtam.

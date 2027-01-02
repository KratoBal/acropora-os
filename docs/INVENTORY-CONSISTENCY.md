# Készletkonzisztencia: Acropora OS mint a készlet hiteles forrása

Státusz: folyamatban (checkpoint 1-5 elkészült - lásd `ROADMAP.md`/audit
jegyzőkönyv). Ez a dokumentum a **leltár, beszerzés és POS folyamatok
tényleges átvezetését** (checkpoint 3), a **UNAS rendelésimport
delta-logikáját** (checkpoint 4) és a **read-only reconciliation/
diagnosztikát** (checkpoint 5) írja le úgy, ahogy ténylegesen elkészült.
A **mutáló repair API** és a **teljes health/monitoring felület**
tervezett, de még nem implementált - lásd az egyes szakaszok saját "Ismert
korlátok"/"Biztonságos javítási terv" jegyzeteit.

## Alapelv

Az Acropora OS a készlet **source of truth**-ja, nem a UNAS. A UNAS
termékadat-master (név, ár, leírás, kép), de a belső készletkönyvelést az
Acropora OS vezeti - a UNAS-ban látott készlet mindig az Acropora OS által
számított, aktuális abszolút készlet **tükörképe**, soha nem fordítva (azon
egy kivétellel, hogy a webshopon leadott rendelés maga az esemény, amit
könyvelni kell - de a _könyvelt mennyiséget_ onnantól az Acropora OS
tekinti hitelesnek).

### UNAS készletpillanatkép és csomagtermékek

A terméktörzs `getProduct` inkrementális ablaka a termék `LastModTime`
értékét követi, ezért önmagában nem alkalmas készletváltozások biztos
észlelésére. Minden kézi és időzített termékszinkron ugyanabban a futásban
lekéri a dedikált `getStock` streamet is, és abból frissíti a
`UnasProductSnapshot.reportedStock` / `reportedStockSyncedAt` mezőket. A
termék- és készletváltozások közös cursorral, közös tranzakcióban lépnek
előre; sikertelen futás nem hagy előreléptetett cursort.

Az UNAS `PackageProduct` terméke nem rendelkezik önálló fizikai készlettel:
az eladható mennyiségét a `PackageComponents` összetevőkből számítja. Az
Acropora OS ezért eltárolja a normalizált `{sku, qty}` komponenseket, és a
csomagterméket kizárja az önálló leltárból, bevételezésből,
készlet-egyeztetésből és közvetlen `setStock` publikálásból. POS- vagy
UNAS-rendeléskor a csomagsor megmarad értékesítési tételnek, de a fizikai
készletmozgás és az outbox az összetevő-variánsokra, a komponensszorzókkal
kerül. Ha bármely komponens nem oldható fel egyértelműen, részleges
könyvelés helyett a sor kontrollált hibát kap.

A szabály egy helyen van (`apps/api/src/common/package-stock.ts`), a
pénztár, a számla, a UNAS rendelés-szinkron és az audit ugyanazt hívja:

- az összetevő gazdája nem dönti el, hogy mozog-e, csak azt, hogy megy-e
  róla szám a régi boltba (UNAS-gazdájú: igen, Acropora-gazdájú: nem);
- fel nem oldható a csomag, ha egy összetevő hiányzik, inaktív vagy maga is
  csomag, vagy a csomag egyet sem nevez meg: ekkor semmi nem mozog;
- a készlet nélküli (nem készletkezelt vagy szolgáltatás) összetevő nem
  mozog, és nem buktatja meg a csomagot.

A csomag a gazdától függetlenül marad ki a leltárból, a
készlet-egyeztetésből és a beszerzés keresőjéből.

Az új boltba a csomag darabszáma az összetevőkből megy
(`integrations/medusa/medusa-package-stock.ts`):
`min(floor(szabad összetevő / darab))`, nem feloldható csomagnál 0 és
figyelmeztetés a futás naplójában, negatív összetevőnél 0. Ha nincs mit
számolni (nem készletkezelt csomag, vagy csak készlet nélküli összetevők), a
csomag saját készletsora marad. A készlet-ütemező az összetevő mozgására a
csomagot is újraküldi. A rendelhetőséget (`allow_backorder`) ez nem érinti.

## Egységes készletmódosító primitív

`apps/api/src/common/inventory-movement-writer.ts` - `postInventoryMovement`.

Minden készletet érintő folyamat (leltár, beszerzés, POS, UNAS
webshoprendelés import/módosítás/sztornó, később reconciliation-javítás)
ezen a függvényen keresztül, a saját tranzakcióján _belülről_ hívva
módosítja a készletet. Egy hívás:

1. ellenőrzi az `idempotencyKey`-t a `StockMovement` táblán - ismételt
   hívás ugyanazzal a kulccsal (retry, duplikált poll) nem könyvel
   kétszer;
2. létrehoz egy `StockMovement`-et és soronként egy `StockMovementLine`-t;
3. minden sor előjeles `quantityDelta`-ját atomian alkalmazza a
   `StockItem.onHand`-re, (variantId, warehouseId) kulcsonként
   sorosítva egy Postgres tranzakció-szintű **advisory lock**-kal;
4. ugyanabban a tranzakcióban az UNAS-szinkronra jogosult sorokhoz egy
   `UnasStockSyncOutbox` sort ír, ami az imént kiszámított ABSZOLÚT eredő
   készletet hordozza. A hívó minden soron explicit `syncToUnas` értéket ad;
   ez csak `catalogAuthority=UNAS` terméknél lehet igaz. A
   `catalogAuthority=ACROPORA` helyi termék készlete ugyanitt könyvelődik,
   de outbox nélkül.

### Miért advisory lock, és nem `Serializable`/`SELECT ... FOR UPDATE`

A `StockItem` egyedi kulcsa `(variantId, warehouseId, locationId, lotId)` -
Postgres a NULL `locationId`/`lotId` értékeket nem tekinti egyenlőnek/
ütközőnek, így `SELECT ... FOR UPDATE` nem tud zárolni egy még nem létező
sort, és két egyidejű _első_ mozgás akár `Serializable` alatt is
létrehozhatna két duplikált sort. A `pg_advisory_xact_lock(hashtextextended(
variantId || ':' || warehouseId, 0))` mindkét esetet (lost update ÉS
duplikált bootstrap-sor) egy mechanizmussal zárja ki, tranzakció-scope-pal
(automatikus feloldás commit/rollback-kor).

**Ismert, dokumentált maradék kockázat:** ha egy jövőbeli kódrészlet
megkerülné ezt a writer-t és közvetlenül írna `StockItem`-et, a fenti
védelem nem érvényesül rá. Emiatt szabály: **minden** készletmódosítás
kizárólag ezen a függvényen keresztül történhet - ezt a checkpointot
lezáró átvezetési munka (leltár/beszerzés/POS/UNAS import) pontosan ezt
garantálja majd kódszinten is.

### Negatív készlet

Üzleti döntés (2026-07-27): a POS-eladás eredményezhet negatív készletet,
figyelmeztetéssel a felhasználói felületen - a készletmozgást ettől
függetlenül mindig könyvelni kell. A webshop-import, sztornó, leltár és
bevételezés mindig a tényleges eseményt könyveli, a negatív-készlet
kérdés rájuk nem értelmezhető ugyanígy (ők nem "eladást tiltanak", hanem
egy már megtörtént eseményt rögzítenek). A writer maga sosem tiltja a
negatív eredményt - a `wentNegative` flaget visszaadja, a hívó dönt, mit
kezd vele (POS: figyelmeztetés).

### Elhullás (2026-10-07)

Az elhullási naplóba rögzített, rendszerbeli élőlény a készletből levonódik
(`apps/api/src/mortality/mortality-stock.ts`, `sourceProcess=MORTALITY`), a
bejegyzéssel egy tranzakcióban. Levonás `SCRAP`, visszaírás `RETURN_IN`
típussal; mindkettő hivatkozása `MortalityRecord` és a bejegyzés azonosítója.
A már levont mennyiséget a ledger adja (a bejegyzésre hivatkozó mozgások
összege), és egy módosítás csak a különbséget könyveli: más példányszám,
másik élőlény, szabad szöveges névre váltás. A negatív eredményt nem tiltja
(egy megtörtént eseményt rögzít, mint a sztornó), és UNAS-gazdájú terméknél
ugyanúgy outbox-sort ír, mint a POS-eladás.

## UNAS készletszinkron outbox

Modell: `UnasStockSyncOutbox` (`packages/database/prisma/schema.prisma`).
Mezők: `variantId`, `warehouseId`, `sku`, `targetOnHand` (abszolút érték),
`idempotencyKey` (egyedi), `sourceProcess`/`sourceRecordId`, `status`
(`PENDING`/`PROCESSING`/`SUCCEEDED`/`FAILED`/`DEAD_LETTER`), `attempts`,
`nextAttemptAt`, `lastError`, `resolutionNote`, `leaseExpiresAt`,
`claimedBy`, `sequence` (monoton, autoincrement), `createdAt`/`updatedAt`/
`processedAt`.

### "Régebbi esemény nem írhat felül egy újabbat" - két védelmi vonal

1. **Íráskor**: `postInventoryMovement` minden új sor létrehozása előtt
   lezárja (SUCCEEDED + `resolutionNote`) az adott (variantId,
   warehouseId) kulcshoz tartozó, még nyitott (`PENDING`/`FAILED`/
   `DEAD_LETTER`) sorokat - ténylegesen UNAS-hívás nélkül, mivel az új sor
   úgyis publikálni fogja az aktuális készletet.
2. **Feldolgozáskor** (`UnasStockSyncOutboxService.processOne`,
   közvetlenül a UNAS-hívás előtt): `isSuperseded` ellenőrzi, hogy létezik-e
   NÁLA frissebb (nagyobb `sequence`-ű) sor ugyanerre a kulcsra - ha igen,
   ez a sor UNAS-hívás nélkül SUCCEEDED-re zárul
   (`resolutionNote: superseded_by_outbox_id:<id>`). Ez fedi azt az esetet,
   amikor egy sor már `PROCESSING` volt (tehát az 1. védelmi vonal nem
   érte el), amikor egy újabb készletmozgás történt.

Mindkét eset SUCCEEDED státuszban zárul (a kért 5 státusz egyike marad),
`resolutionNote` különbözteti meg a tényleges UNAS-publikálástól.

Csomagtermékhez tartozó történeti vagy véletlenül létrehozott outbox sor
szintén UNAS-hívás nélkül zárul `SUCCEEDED` állapotba,
`resolutionNote=package_product_not_stock_managed` megjegyzéssel. A
bevezető migráció a már létező package `PENDING`/`PROCESSING`/`FAILED`/
`DEAD_LETTER` sorokat ugyanígy, törlés nélkül lezárja, így az auditnyom
megmarad.

**Miért garantált, hogy a legfrissebb állapot végül tényleg kiküldésre
kerül**: minden sikeresen könyvelt készletmozgás létrehoz egy saját outbox
sort. Ha egy sor (A) feldolgozás közben (PROCESSING) van, amikor egy újabb
mozgás egy másik sort (B) hoz létre, A nem szuperszedeálódik íráskor - de A
feldolgozásakor a worker az AKTUÁLIS
`StockItem.onHand - StockItem.reserved` értéket olvassa újra
(nem a beírt `targetOnHand`-et), tehát A vagy a B előtti, vagy a B utáni
(véletlenül helyes) értéket küldi ki - mindegy, mert B saját, önálló sorként
biztosan feldolgozásra kerül egy következő worker-tick-ben, és ekkor is
frissen olvassa újra a készletet. B nem szuperszedeálódhat (nincs nála
frissebb sor még), tehát B mindenképp lefut és a ténylegesen legfrissebb
állapotot publikálja.

### Mit publikálunk ténylegesen: outboxban tárolt érték vs friss újraolvasás

A worker a UNAS-hívás előtt **újraolvassa** a
`StockItem.onHand - StockItem.reserved` értéket (nem az outbox sorban
rögzített `targetOnHand`-et küldi). Az `onHand` a fizikailag jelen lévő
mennyiség, a `reserved` az aktív projektfoglalás; az UNAS kizárólag a szabad,
eladható készletet kaphatja. A bevételezés a fizikai mozgást, a foglalást és
az outbox végleges célértékét egy tranzakcióban írja, ezért a worker már csak
konzisztens állapotot láthat. A friss újraolvasás védekező rétegként is
megmarad: az UNAS nem kaphat elavult pillanatképet.

Sikeres `setStock` után a worker ugyanabban a helyi adatbázis-tranzakcióban
zárja `SUCCEEDED` állapotúra az outbox sort, amelyben az UNAS által éppen
elfogadott pontos mennyiséget és az időbélyegét a
`ProductVariant.unasReportedStock` / `unasReportedStockSyncedAt` mezőkbe
írja. A készlet-egyeztető oldal ezt a pillanatképet olvassa, ezért így a
sikeres publikálás azonnal látható, külön termékszinkron nélkül. Egy későbbi
időbélyegű pillanatképet egy késve befejeződő worker nem írhat felül.

## Outbox worker: claim, retry, dead-letter

Fájlok: `unas-stock-sync-outbox.repository.ts` (adat-hozzáférés + claim
SQL), `unas-stock-sync-outbox.service.ts` (feldolgozási logika,
konfiguráció, hibaosztályozás), `unas-stock-sync-outbox.scheduler.ts`
(önütemező poller), `unas-stock-sync-outbox.controller.ts` (admin
API: lista, összegzés, manuális retry, manuális azonnali futtatás).

### Egy szerver, amely nem írhat a UNAS-ba (kártya 8dddea07)

A teszt szerver UNAS-kulcsa az **élő** boltra mutat, és a worker kikapcsolása
nem elég: a rendelés frissítése a saját rendelése sorait a workertől
függetlenül küldi ki. Ezért minden OS → UNAS írás (ütemezett és célzott
készletküldés, a bolti pont `setCustomer` írása) az `unas-write-switch.ts`
kapuján megy át: `UNAS_WRITE=off`, vagy a teszt szerver kimondott
álszámlázója (`SZAMLAZZ_AGENT_MODE=stub`, élesben sosincs) tilt. Tiltva a
célzott küldés semmit nem foglal le (a sorok `PENDING` maradnak), a worker nem
indul, a kliens pedig a HTTP hívás előtt `WRITE_DISABLED` hibát ad. Állapot:
`GET /health/unas-import` (`osToUnas.writeBlockedBy`), a kimenő sor oldala és
a rendelés frissítésének üzenete kimondja. Beállítás nélkül az éles viselkedés
a mai.

### Claim: `FOR UPDATE SKIP LOCKED`

Egyetlen SQL statement (writable CTE + `UPDATE ... FROM ... RETURNING`):

```sql
WITH claimable AS (
  SELECT id FROM "UnasStockSyncOutbox"
  WHERE (status IN ('PENDING','FAILED') AND "nextAttemptAt" <= now())
     OR (status = 'PROCESSING' AND "leaseExpiresAt" < now())
  ORDER BY sequence ASC
  LIMIT :batchSize
  FOR UPDATE SKIP LOCKED
)
UPDATE "UnasStockSyncOutbox" o
SET status = 'PROCESSING', attempts = o.attempts + 1,
    "leaseExpiresAt" = now() + make_interval(secs => :leaseSeconds),
    "claimedBy" = :workerId, "updatedAt" = now()
FROM claimable c WHERE o.id = c.id
RETURNING o.*;
```

Két worker-példány (vagy egy ütemezett tick és egy manuális "futtatás
most" admin hívás) egyidejű claim-je esetén a `FOR UPDATE SKIP LOCKED` miatt
egy sor sosem kerülhet mindkét eredményhalmazba - az egyik egyszerűen
kihagyja, amit nem tud azonnal zárolni. A SELECT és az UPDATE egyetlen
statement, nincs rés a "kiválasztás" és a "megjelölés" között.

### Elárvult PROCESSING sor helyreállítása (lease)

`leaseExpiresAt`: a claim-kor kap egy `now() + leaseSeconds` értéket. Ha a
worker összeomlik feldolgozás közben, a sor `PROCESSING` marad, de a
`leaseExpiresAt` lejár - a legközelebbi claim (akár ugyanaz, akár egy másik
worker-példány) a fenti WHERE-ág alapján visszaveszi. Nincs külön "reaper"
job - maga a claim query oldja meg. `leaseSeconds` alapértéke (120s)
érdemben hosszabb, mint a `setStock` hívás legrosszabb esete (a UNAS
kliens saját, belső 3-próbálkozásos retry-jával együtt).

### Retry és backoff

Exponenciális backoff jitterrel (ugyanaz a képlet-stílus, mint
`unasRetryDelayMs`-nél a UNAS kliensben):

```
delay = min(maxBackoffMs, baseBackoffMs * 2^(attempts-1)) * (0.75 + random()*0.5)
```

`attempts` a claim által már megnövelt érték (az adott próbálkozás sorszáma).
Alapértékek (`.env.example`): `UNAS_STOCK_SYNC_WORKER_BASE_BACKOFF_SECONDS=30`,
`..._MAX_BACKOFF_SECONDS=1800`, `..._MAX_ATTEMPTS=8`,
`..._INTERVAL_SECONDS=15`, `..._LEASE_SECONDS=120`, `..._BATCH_SIZE=20`.

### Átmeneti vs végleges hiba

`classifyError` (unas-stock-sync-outbox.service.ts): a UNAS kliens
zárt hibakód-készletéből (`UnasApiErrorCode`) a `REQUEST_INVALID`,
`FIELD_FORMAT_INVALID`, `XML_FORBIDDEN`, `XML_TOO_LARGE`, `XML_INVALID`,
`RESPONSE_SHAPE_INVALID` kódok **véglegesnek** számítanak (ugyanazt a
kérést újraküldeni sosem fog sikerülni) - ezek azonnal `DEAD_LETTER`-be
kerülnek, a próbálkozási keret elfogyasztása nélkül. Minden más kód
(hálózat, timeout, rate limit, 5xx, auth, kétértelmű 4xx, üzleti
elutasítás) átmenetinek számít és backoff-fal újrapróbálkozik, amíg el nem
éri a max próbálkozásszámot - onnantól szintén `DEAD_LETTER`.

Az utolsó hiba **soha nem** a nyers hibaüzenet/stack - kizárólag a
`UnasApiError.code` zárt enum-értéke, egy már kód-alakú (`^[A-Z0-9_:.-]+$`)
`Error.message`, vagy egy fix fallback (`UNAS_STOCK_SYNC_UNEXPECTED_ERROR`)
kerül eltárolásra - így secret/token sosem íródhat ki.

### Manuális retry

`UnasStockSyncOutboxRepository.manualRetry(id, actorUserId)`: kizárólag
`FAILED`/`DEAD_LETTER` sort mozgat vissza `PENDING`-be, nullázza az
`attempts`-et, törli a lease-t. Idempotens: ha a sor közben már nem
`FAILED`/`DEAD_LETTER` (pl. a worker időközben feldolgozta, vagy egy másik
admin már visszaküldte), `{ retried: false, status: <aktuális> }`-t ad
vissza hiba helyett. Admin API: `POST
/integrations/unas/stock-sync/outbox/:id/retry`
(`PERMISSIONS.INVENTORY_MANAGE`).

### Diagnosztika (jelenlegi kör)

`GET /integrations/unas/stock-sync/outbox/summary` - worker
enabled/interval, `PENDING`/`PROCESSING`/`SUCCEEDED`/`FAILED`/
`DEAD_LETTER` darabszám, utolsó ténylegesen sikeres UNAS-publikálás
időpontja (a szuperszedeált SUCCEEDED sorokat kiszűrve). `GET
.../outbox` (lista, szűrhető státuszra) és `GET .../outbox/:id`
(`PERMISSIONS.INVENTORY_VIEW`). A teljes health-check (order sync
utolsó futása, worker fut-e stb. egy nézetben) a következő
checkpointban készül el.

## Rögzített pénztári eladás számlája (2026-12-23)

Egy pénztári eladás a készletet az eladáskor levonja. Az utólag, kézzel kiállított számla forrása `MANUAL` volt, ezért ugyanazt az árut még egyszer
levonta. Az eladás adatlapjának „Számla készítése” gombja `POS_TRANSACTION` forrású vázlatot indít (`GET /billing/documents/pos-sale/:saleId`), amit a
`planInvoiceStock` már mozgatottnak vesz. Mivel ez a forrás a számla MINDEN tételén kikapcsolja a mozgást, a szerver mentéskor és kiállításkor is
ellenőrzi (`billing-pos-sale.ts`): az eladás létezik és lezárt, nincs másik élő (kiállított vagy kiállítás alatti, nem sztornózott) számlája, és egyik
termékből sincs több a számlán, mint amennyit eladtak. A vázlat forrása később nem változtatható. A számla sztornója nem tesz vissza árut, mert a
számla nem is vett le. A pénztár „Számlázás” gombja más út: ott nincs rögzített eladás, és a számla maga mozgatja a készletet.

## Pénztári visszavétel (2026-12-23)

Egy rögzített pénztári eladás tételei, vagy azok egy része visszavehető (`POST /pos/sales/:id/returns`, `pos-return.rules.ts`; kártya 0beddccf). Az
eladás nem változik, a visszavétel (`PosReturn`) külön rekord a saját napján, a napi összesítőben külön oszlop (`returned`). A csere visszavétel és új
eladás.

- **Az áru** egy `RETURN_IN` mozgással jön vissza, a hivatkozása `PosReturn` (nem `SalesOrder`: a rendelés-ellenőrzés annak rendelést keresne), a
  UNAS-kimenő sor forrása `POS_RETURN`. Hogy megy-e szám a régi boltba, azt a termék MAI gazdája dönti el.
- **Mi jön vissza:** amit a tétel az eladáskor levont (`PosSaleLineStock`, minden új eladás írja). A mozgás változatonként összevont, abból egy
  részleges visszavétel nem tudná, melyik tétel mit vitt el. A tábla előtti eladásnál a tételekre bontás csak akkor megy, ha legfeljebb egy csomag volt
  benne, és a mai összetétele pontosan kiadja a mozgást; különben csak minden megmaradt tétel egyszerre vehető vissza, közvetlenül a mozgásból.
- **A „nem adható el” darab** nem mozgat készletet, de elszámolt (`PosReturnStock.restocked = false`). A felső határ és a maradék az elszámolttal számol,
  ezért egy későbbi visszavétel sem teszi a polcra.
- **A felső határ:** egy változatból soha nem jön vissza több, mint amennyit az eladás levont, mínusz az eddig elszámolt; az eladás zárja alatt ellenőrzött.
- **Az eladásból készült számla** a vevőnél maradt mennyiségről szól. Ha a számla a visszavétel előtt kiment, sztornózni kell, és újat készíteni a
  megmaradt tételekről; ez a számla nem mozgat készletet, a sztornója sem.
- **Hűségponttal fizetett eladás** (3b24c63d): az érték arányos része pontban jár vissza (`posReturnBack`), a beváltáskori ponttértéken, a webshop
  főkönyvébe (`pos-return:<id>` hivatkozással). `PosReturn.totalGross` az áru értéke, a visszaadott pénz ebből `loyaltyHuf` híján. Ha a pont nem ment vissza,
  a sor DIVERGED, és a `GET /pos/returns/loyalty-issues` és a `/health/pos-loyalty-unas` mutatja. A szerzett pontot az eladás lapján kell visszavonni.

## Beszállítói számla piszkozat és „Bevételezés lezárása” (2026-12-10)

A beszerzési számla piszkozatként is menthető (`draft: true`, az `PurchaseInvoiceStatus.DRAFT` érték eddig nem volt használva). A piszkozat megvan a
tételeivel, DE NEM MOZDÍT SEMMIT: nincs készletmozgás, nincs a termékre írt utolsó ár és beszállító, nincs UNAS-kimenő sor, nincs projektfoglalás (az
utóbbit a szerver piszkozaton elutasítja). A NAV bejövő számla és a várható beérkezés a mentéskor lefoglalódik, mint a rögzítésnél.

A sztornó a beérkezést és a javításokat `REVERSED`-re állítja, és a nettó beérkezett mennyiséget `RETURN_OUT` mozgással veszi vissza
(`BESZSTORNO-`), így a főkönyv-egyeztetés a sztornó után is bizonyítható (a régi, `ADJUSTMENT`-tel írt sztornókról lásd a reconciliation
szakasz (a) pontját).

A „Bevételezés lezárása” (`POST /purchasing/invoices/:id/close-receiving`, `PurchaseInvoiceCloseService`) egyszer, a számla sorzárja alatt, a látott
`updatedAt`-ra (409 `STALE_WRITE`) feladja a készletmozgást ugyanazzal a recepttel és kulccsal, mint a rögzítés (`PurchaseInvoiceRepository.postReceipt`,
egy közös hely), majd `POSTED`-re állítja a számlát. A nem kötött tételek a lezárás után sem mozdítanak készletet. A második lezárás már nem piszkozatot
talál, és megáll. A piszkozat tételei a lezárásig SZABADON szerkeszthetők (Balázs és Luca, 2026-12-10): ugyanaz a `POST /purchasing/invoices/:id/line-corrections`,
de DRAFT számlán a javító szolgáltatás mozgás nélkül írja a sort (`planLineCorrections` `draft` opcióval): a mennyiség javítható, a nem kötött tétel
termékhez kötődik, a kötött tétel terméke cserélhető, projektfoglalás nincs, készletmozgás, a termék utolsó ára és UNAS-sor nincs. A lezárás a
VÉGSŐ sorokat veszi be. Mentett piszkozathoz sor is ADHATÓ (2027-01-02): `POST /purchasing/invoices/:id/lines` (`PurchaseInvoiceDraftLinesService`), a sorzár alatt, a látott `updatedAt`-ra, mozgás nélkül; új termék és projektfoglalás itt nem vehető fel, a piszkozat jóváhagyott bejövő sora visszakerül az ellenőrzendők közé. A termékre vonatkozó szabályok (csomagtermék, Product Master besorolás) itt is állnak. A POSTED számlán a régi szabály él
(a kötött tétel terméke nem cserélhető, a foglalt tétel mennyisége nem javítható, a különbség korrekciós mozgás). A piszkozat FEJADATA is javítható ("Adatok javítása", `PurchaseInvoiceEditService`): számlaszám, kelte, határidő, fizetés, megjegyzés, és a
BESZÁLLÍTÓ (csak piszkozaton, a számla saját fajtájának megfelelő országú beszállító; NAV számlához, várható beérkezéshez vagy jóváhagyott bejövő
sorhoz kötött piszkozaton nem). Mozgás nincs: a lezárás a lezáráskori szám és beszállító szerinti kulccsal adja fel a bevételezést. A beolvasztott
számlán a beszállító nem cserélhető (a készlet és a költség hozzá kötött). A beszerzési számlák listáján a piszkozat "Piszkozat" címkét kap, hogy ne
látsszon rögzítettnek. A piszkozat sztornózható (nincs mit
visszavenni).

Ki melyik állapotot látja (a `status: "POSTED"` szűrők osztályozva, barracuda #3406 review): a piszkozat valós, beérkezett szállítói számla, csak a
készlete vár, ezért a DOKUMENTUM- és PÉNZÜGYI oldal POSTED és DRAFT számlát lát: a bejövő számlák listája és a számlaszám szerinti párosítás
(`billing/purchase-incoming.ts` `loadPurchaseSubjects`, `postedPurchaseForArrival`), a jóváhagyás őrzője (`incoming-review.service.ts`: csak a
sztornózott nem hagyható jóvá), a begyűjtő ismert számai és adatai (`invoice-collection.repository.ts` `navNumbers`, `knownNumbers`,
`knownInvoiceFacts`) és a csatolt szkennelés párosítása (`missing-invoices.repository.ts`). A KÉSZLET- és ÁR-oldal csak POSTED számlát lát, mert a
piszkozat ott helyesen nem számít: az ajánlat költsége (`quotes/quote-cost-snapshot.ts`, utolsó beszerzési ár), a sztornó, a szerkesztés és a javítás
(`purchasing/*`: saját állapot-őrzőik). A `StockMovement` `POSTED` állapota más fogalom.

## UNAS webshoprendelések: delta-alapú készletkönyvelés és sztornó

Fájl: `apps/api/src/orders/unas-order-sync/unas-order-sync.repository.ts`.
Minden rendelésimport/frissítés/sztornó a `postInventoryMovement`-en
keresztül könyvel - nincs többé közvetlen `StockItem`/`StockMovement`/
`StockMovementLine` írás vagy UNAS `setStock` hívás ebben a fájlban.

### Az utánpótló kör: a rendelés, amit a módosítás-lista nem mutatott

A szinkron 5 percenként az utolsó sikeres kör óta MÓDOSULT rendeléseket kéri
(`TimeModStart`, két perc átfedéssel). Néhány új rendelés ebben a listában csak
akkor jelenik meg, amikor a régi boltban valaki hozzányúl, addig sem a készlete
nem vonódik le, sem mi nem látjuk. Ezért óránként egy kör a FELADÁS napja
szerint is lekéri az utolsó 7 napot (`DateStart`), és ami nálunk nincs meg, azt
ugyanabban a futásban új rendelésként veszi fel. A meglévő rendeléshez nem nyúl.
Ha ez a lekérés hibázik, a rendes kör attól lefut; a talált rendelésszámok a
naplóban „UNAS order catch-up” sorral állnak.

### A könyvelt mennyiség forrása: a ledger, nem egy tárolt mező

Ahelyett, hogy egy új Prisma-mezőben tárolnánk "ennyi lett eddig levonva
ehhez a rendeléshez", ez a `StockMovement`/`StockMovementLine` ledgerből
számolódik minden alkalommal újra
(`computeBookedOutAndGeneration`): az adott rendelésre
(`referenceType="SalesOrder"`, `referenceId=orderId`) mutató összes
`SALE`/`RETURN_IN` mozgás sorait variánsonként előjelesen összegezve
(`SALE` = +, `RETURN_IN` = -) kapjuk a `bookedOut` térképet. Ez eleve
ellenálló megszakadt/replay-elt importra, párhuzamos ugyanazon-sor
variánsokra és utólagos `SalesOrderItem`-szerkesztésre, mert a ledger
maga a bizonyíték arra, mi történt ténylegesen - nincs külön "state"
mező, ami elszakadhatna tőle. **Nincs ehhez új Prisma-modell vagy
migráció** - ez tudatos döntés, nem elmaradt munka.

### Delta-algoritmus

Rendelésenként, variánsonként: `delta = targetOut - bookedOut`, ahol
`targetOut` a jelen UNAS-sighting alapján számolt, kumulált cél-mennyiség
(`aggregateTargetOut` - ugyanaz a variáns több UNAS-soron át egy célba
összegződik). `delta > 0` -> egy `SALE` mozgás sora `quantityDelta =
-delta`; `delta < 0` -> egy `RETURN_IN` mozgás sora `quantityDelta =
|delta|`; `delta = 0` -> nincs mozgás erre a variánsra. Egy hívás
(`applyOrderStockDelta`) akár mindkét irányú mozgást is posztolhatja
egyszerre (ha az egyik sor mennyisége nőtt, a másiké csökkent) - ilyenkor
két külön `postInventoryMovement`-hívás történik ugyanabban a
tranzakcióban, mert egy `StockMovement.type` csak egy érték lehet.
`targetOut` üres `Map` (minden korábban könyvelt variáns célja 0) a
sztornó/törlés esetén - ez automatikusan pontosan a még vissza nem adott
mennyiséget adja vissza, nem duplán.

Csomagterméknél a `targetOut` nem a csomag variánsára, hanem az összetevőkre
épül (`rendelt csomagmennyiség × komponens qty`). Ugyanezt a feloldást
használja a read-only történeti rendelésszinkron-audit is, ezért a csomag
sora és a komponensek ledger-mozgásai nem okoznak hamis eltérést.

### Rendeléstétel módosítása, törlése és szétbontása

Az aktuális UNAS-válasz tételei SKU-n belül egy-egyhez párosulnak a még
aktív helyi `SalesOrderLine` sorokkal. Ez azért nem egyszerű `Map<SKU, sor>`,
mert ugyanaz a SKU több külön rendeléstételen is szerepelhet; minden friss
sor legfeljebb egy helyi sort módosíthat. Az új, pár nélküli tétel új helyi
sort kap.

Ha egy korábbi tétel eltűnik a friss UNAS-válaszból, fizikailag nem töröljük:
`SalesOrderLine.unasRemovedAt` időbélyeget kap. Így az auditnyom megmarad,
de a sor nem számít bele az aktív tételszámba és a történeti stock-audit
aktuális `targetOut` értékébe. Ha ugyanaz a SKU később újra megjelenik, új
aktív sor keletkezik; a korábbi eltávolítás története nem íródik felül.

A készlethatás továbbra is kizárólag a ledger-deltából származik:

- mennyiségmódosításkor csak a különbség könyvelődik;
- termékcserénél a régi variáns `RETURN_IN`, az új variáns `SALE` deltát kap;
- teljes tételtörléskor a még kint lévő mennyiség `RETURN_IN`;
- rendelés-szétbontáskor az eredeti rendelésből kivett mennyiség visszajön,
  az új rendelés ugyanazt levonja, ezért az összesített készlet változatlan.

### Idempotenciakulcs és az A -> B -> A eset

`UNAS_ORDER:<unasKey>:g<generation>:<SALE|RETURN>`, ahol `generation` a
rendelés eddigi `SALE`/`RETURN_IN` mozgásainak SZÁMA (ugyanaz a lekérdezés
adja, ami a `bookedOut`-ot is számolja, az order-szintű advisory lock
alatt olvasva). **Ez tudatos eltérés** a checkpoint saját javasolt
hash-alapú kulcsformátumától (`<canonicalInventoryStateHash>`): a hash
maga vetette fel a checkpoint specifikációja, hogy A -> B -> A esetén a
második A ugyanazt a hash-t, tehát ugyanazt a kulcsot adná, mint az
első A - ezt `postInventoryMovement` idempotencia-ellenőrzése tévesen már
lekönyveltként kezelné. A ledger-alapú generation-számláló szigorúan
monoton (minden tényleges posztolás eggyel, vagy SALE+RETURN egyidejű
posztolásakor kettővel nő), és nem igényel se hash-t, se külön verzió-
mezőt: egy valódi retry (pl. egy összeomlott worker újrafutása, mielőtt
bármi új sighting érkezne) ugyanazt a deltát ugyanarra a generation-re
számolja újra, amit `postInventoryMovement` saját idempotencyKey-
ellenőrzése természetesen kiszűr; egy később érkező, valódi átmenet
(akár A -> B -> A) mindig magasabb generation-t lát, tehát friss kulcsot
kap.

### Konkurencia és tranzakció

`lockUnasOrder` (`pg_advisory_xact_lock(hashtextextended('UNAS_ORDER:'||
key, 0))`) az adott rendelés STABIL UNAS `key`-ére zárolva - nem a helyi
cuid-ra, mert `createNewOrder` a helyi id létrejötte előtt számolja ezt -
ugyanaz a minta, mint `inventory-movement-writer.ts`
`lockVariantWarehouse`-a, csak rendelés-szinten. A zárolás a ledger-
olvasás ELŐTT történik, hogy két egyidejű sighting (ütemezett batch-tick
és egy manuális "Rendelés frissítése" admin-hívás) sose olvashassa
ugyanazt a "már könyvelt" pillanatképet, mielőtt bármelyik commitolna.
Minden lépés (zárolás, ledger-olvasás, delta-számítás, `SalesOrder`/
`SalesOrderLine` frissítés, `postInventoryMovement` hívás(ok)) ugyanabban
a hívó-szintű tranzakcióban történik (`apply()`/`refreshOrder()` saját
`$transaction`-je, `Serializable` izolációval) -
`postInventoryMovement` sosem nyit saját tranzakciót. Több variáns esetén
a writer saját, variantId szerinti determinisztikus zárolási sorrendje
(lásd feljebb) érvényesül, változatlanul.

### Nem kapcsolt (unlinked) termékek és a FAILED -> OK előreoldás

`resolveEffectiveVariantId` egyetlen, mindkét helyen (a
`SalesOrderLine`-írásban és a `targetOut`-aggregálásban) használt szabály:
egy technikai költségsor sosem készletes; egy már OK-lekötött meglévő sor
MEGTARTJA a perzisztált variantId-ját (akkor is, ha a friss SKU-keresés
most máshogy vagy sikertelenül oldódna) - a készlettörténet sosem íródik
felül csendben; egy FAILED meglévő sor, aminek a SKU-ja most feloldódik,
előre-oldódik az új variantId-ra; minden más eset (még mindig
feloldatlan, vagy egy új sor sikertelen kereséssel) nem készletes. Ebből
következik: egy ismeretlen SKU sosem nyúl a készlethez és sosem kap
outbox-sort; amikor később linkelhetővé válik, a még szükséges delta
PONTOSAN egyszer könyvelődik (a `bookedOut` addig 0 volt rá); egy korábban
linkelt, később fel nem oldható tétel megőrzi a történeti variantId-ját,
így a sztornója biztonságos marad (a sztornó-ág nem is végez élő
SKU-keresést, csak a perzisztált `existing.lines`-ra és a ledgerre
támaszkodik).

### UNAS-státusz -> Acropora állapot mapping (a sztornó/törlés alapja)

`unas-order-status.mapper.ts`: `close_fault` -> `CANCELLED`, `close_ok`
-> `COMPLETED`, `open_prepare` -> `ON_HOLD`, `open_normal`/egyéb ->
`CONFIRMED`. Kizárólag a `CANCELLED`-be történő ÁTMENET (azaz `existing.
status !== "CANCELLED"` -> `newStatus === "CANCELLED"`) váltja ki a
sztornó-ágat (`targetOut` = üres `Map`); egy már `CANCELLED` rendelés
ismételt `CANCELLED` sightingja szándékosan semmit nem csinál a
készlettel (lásd a kód hosszú kommentjét) - a ledger-alapú `bookedOut`
ellenőrzés emiatt is biztonságos lenne, ha mégis lefutna, de az explicit
korai-kilépés elkerüli a felesleges munkát.

### Felfedezett és javított látens hiba

Egy rendelés, ami MÁR `CANCELLED`/`close_fault` állapotban érkezik meg
első sightingra (soha nem volt élő), a régi kódban feltétel nélkül kapott
egy `SALE` mozgást, amit soha nem lehetett visszafordítani (az aktív ->
CANCELLED átmenet-ág egy születésétől fogva halott rendelésre sosem fut
le). Az egységes delta-modell mellékhatásként javítja ezt: `createNewOrder`
`targetOut`-ja üres, ha a rendelés már CANCELLED-ként érkezik, így
`delta = 0` minden variánsra - nincs mozgás, nincs mit visszafordítani.

### Meglévő (checkpoint előtti) rendelések migrációs/aktiválási biztonsága

A booked mennyiséghez továbbra sincs új állapotmező vagy backfill: minden már
importált rendelés `StockMovement`/`StockMovementLine` ledgerje pontosan azt
tükrözi, ami ténylegesen lekönyvelődött a régi kóddal - ugyanaz a ledger,
amit az új `computeBookedOutAndGeneration` olvas. Az első resync
deploy után minden érintett rendelésre helyesen számolja ki a deltát a
VALÓDI ledger-állapotból, különleges eset-kezelés nélkül: ha egy rendelés
korábban pl. 3 egységet könyvelt el SALE-ként és azóta nem változott, a
következő sighting `targetOut=3`, `bookedOut=3`, `delta=0` - nincs
újra-levonás. Egyetlen előfeltétel: hogy a régi kód ugyanazt a
`referenceType="SalesOrder"`/`referenceId`-mintát használta - ez már
korábban is így volt (l. a régi `reverseOrder` és a manuális
stock-mozgás-létrehozás kódja), tehát a ledger visszamenőleg is helyesen
olvasható.

Az ettől független `SalesOrderLine.unasRemovedAt` migráció nullable oszlopot
ad hozzá, ezért a meglévő sorok alapértelmezetten aktívak maradnak. Nincs
találgató visszamenőleges eltávolítás: egy régi sort csak egy későbbi, friss
UNAS rendelésválasz igazolt hiánya jelöl eltávolítottnak.

## Készlet-reconciliation, diagnosztika és biztonságos javítási folyamat

Fájlok: `apps/api/src/common/stock-ledger.util.ts` (megosztott előjel-
konvenció), `apps/api/src/inventory/stock-reconciliation.{types,repository,
service,controller}.ts`, `apps/api/src/orders/unas-order-sync/
unas-order-stock-audit.{types,repository,service,controller}.ts`.

**Ez a modul kizárólag olvas.** Egyik fájl sem hív `create`/`update`/
`upsert`/`delete`-t semelyik táblán - lásd az egyes repository-k saját
TypeScript interfészét (`StockReconciliationDatabase`,
`UnasOrderStockAuditDatabase`), amik STRUKTURÁLISAN sem tartalmaznak
mutáló metódust, így az erre épülő kód nem is tudna véletlenül írni.

### Igazságforrások és amit önmagában bizonyítanak

1. **`StockMovement`/`StockMovementLine` ledger** - mit _könyveltünk el_.
2. **`StockItem.onHand`** - a jelenlegi, gyorsítótárazott abszolút készlet.
3. **`UnasProductSnapshot.reportedStock`** - amit a UNAS _jelent_ (termék-
   szinten, nem variánsonként - lásd alább).
4. **`UnasStockSyncOutbox`** - mi van _folyamatban_ a kettő összehangolására.

### A ledger NEM bizonyítja önmagában az abszolút készletet - miért

Két külön, egymástól független ok miatt:

**a) `ADJUSTMENT` mozgás előjele nem rekonstruálható.** A
`StockMovementLine.quantity` MINDIG abszolút értékben tárolódik
(`postInventoryMovement`: `quantity: line.quantityDelta.abs()`). Ez rendben
van azoknál a típusoknál, ahol az üzleti előjel FIX (egy `SALE` mindig
csökkent, egy `PURCHASE_RECEIPT` mindig növel) - de egy leltári
`ADJUSTMENT` delta (`countedQty - expectedQty`,
`inventory-count.repository.ts`) lehet pozitív VAGY negatív, és mindkét
eset azonos alakban tárolódik. A ledgerből utólag nem dönthető el, melyik
volt. Ez a jelenlegi séma valódi, strukturális korlátja, nem ebben a
checkpointban bevezetett hiba - `stock-ledger.util.ts` `
LEDGER_PROVABLE_MOVEMENT_SIGN`/`SIGN_AMBIGUOUS_MOVEMENT_TYPES` dokumentálja
pontosan. Bármely (variantId, warehouseId) pár, amit valaha `ADJUSTMENT`
mozgás érintett, `INVALID_LEDGER_DATA` - a ledger összege ott sosem
állítható elméleti készletnek, még akkor sem, ha véletlenül egyezne az
`onHand`-del.

**Egy kimondott kivétel: a beszállítói számla régi sztornója** (task
os-beszerzes-sztorno-mozgastipus, murena 60c1aa6b, 2026-12-10). A sztornó
(`purchase-invoice-cancel.service.ts`) a bevezetésétől (#1620, 2026-10-08)
`ADJUSTMENT` mozgást írt `PURCHASE_INVOICE_CANCEL:<számla>` kulccsal, mindig a
beérkezett mennyiség negáltjával. Ennek az előjele tehát a kódból ismert, és a
`stock-ledger.util.ts` `KNOWN_SIGN_ADJUSTMENT_KEY_PREFIXES` listája a kulcs
alapján csökkentésnek olvassa (az egyeztetés ezért a mozgás kulcsát is lekéri).
Adatmigráció nincs: a régi sorok változatlanok. 2026-12-10 óta a sztornó
`RETURN_OUT`-ot ír, a rögzítés tükrét, aminek az előjele a típusból jön. A
leltári `ADJUSTMENT` és minden más kulcsú `ADJUSTMENT` továbbra is
kétértelmű.

**b) Nem-ledgerelt történeti baseline.** A leltár "csak baseline" sora
(`inventory-count.repository.ts`, `baselineOnlyLines` ág) közvetlenül,
`setStockItemQuantity`-n keresztül állítja be az `onHand`-et, mozgás
LÉTREHOZÁSA NÉLKÜL (ez a checkpoint 3-ban elfogadott, dokumentált kivétel).
Ugyanez igaz minden, ezt a checkpointot megelőző, közvetlen `StockItem`-írásra
is. Egy ilyen variáns/raktár párnál a ledger összege triviálisan 0 (nincs
mozgás), miközben az `onHand` bármi lehet - ez `HISTORICAL_BASELINE_UNKNOWN`,
és **sosem** kezelendő úgy, mintha "a ledger szerint 0 lenne a készlet".

Csak az a (variantId, warehouseId) pár tekinthető ledger-bizonyítottnak,
ahol van legalább egy mozgás ÉS egyik sem `ADJUSTMENT`/fel nem ismert
típusú - ekkor `ledgerExpectedOnHand` = a mozgások előjeles összege, és
ez összehasonlítható `StockItem.onHand`-del.

### Reconciliation-státuszok (`ReconciliationStatus`)

Futásidőben számított TypeScript union, NEM Prisma-enum (nincs migráció
hozzá - felesleges lenne). Eldöntési sorrend (`stock-reconciliation-
status.util.ts` `computeReconciliationStatus`): `MISSING_STOCK_ITEM` (nincs
`StockItem` sor) → `HISTORICAL_BASELINE_UNKNOWN` (nincs semmilyen mozgás) →
`INVALID_LEDGER_DATA` (van mozgás, de előjel-kétértelmű) →
`LOCAL_LEDGER_MISMATCH` (a bizonyítható ledger-összeg eltér `onHand`-től) →
`SYNC_FAILED` (legutóbbi outbox-sor `DEAD_LETTER`) →
`PROCESSING_LEASE_EXPIRED` (legutóbbi sor `PROCESSING`, lejárt lease-szel)
→ `MISSING_UNAS_LINK` (nincs UNAS-termékadat) → `UNAS_BEHIND_PENDING_SYNC`
/ `UNAS_MISMATCH_NO_PENDING_SYNC` (UNAS és helyi eltér, attól függően, van-e
már várakozó korrekció) → `CONSISTENT`. A helyi integritás (ledger/onHand)
mindig megelőzi a UNAS-összevetést - egy hibás helyi szám mellett a UNAS-
eltérés vizsgálata értelmetlen lenne.

`catalogAuthority=ACROPORA` helyi terméknél az UNAS-link és
`UnasProductSnapshot` hiánya szándékos, ezért önmagában nem eredményez
`MISSING_UNAS_LINK` státuszt. A ledger és a `StockItem.onHand` egyezésekor
az ilyen sor `CONSISTENT`, `unasOnHand=null` értékkel és „UNAS-szinkron nem
alkalmazandó” megjegyzéssel. Hiányzó termékkapcsolat vagy ismeretlen
authority továbbra is fail-closed módon `MISSING_UNAS_LINK`.

**PENDING vs FAILED vs DEAD_LETTER**: egy még próbálkozási kerettel
rendelkező `FAILED` sor ugyanabba a "van már várakozó korrekció" kategóriába
esik, mint `PENDING` (`UNAS_BEHIND_PENDING_SYNC`) - csak a véglegesen
feladott `DEAD_LETTER` kap külön, `SYNC_FAILED` státuszt. Ez szándékos
egyszerűsítés: a kért 10 státusz nem tartalmaz külön "retry-ra vár, de már
egyszer elbukott" kategóriát, és a `FAILED`/`DEAD_LETTER` megkülönböztetés
maga az `OutboxDiagnosis.latestStatus` mezőben végig látható marad.

### UNAS-összevetés: miért csak variánsonként, nem raktáranként

A `UnasProductSnapshot.reportedStock` TERMÉK-szintű (`UnasProductSnapshot.
productId` egyedi), sosem variáns- vagy raktár-szintű - a UNAS nem ismeri
az Acropora OS belső raktárait. Ugyanazt a leegyszerűsítést követi, amit a
korábbi (checkpoint 3 előtti) `findStockDiscrepancies` már bevezetett:
egy több-variánsú termék csak az ELSŐ variánsával (`createdAt asc, id asc`
sorrend szerint) van összevetve, a többi variáns `unasOnHand=null`,
`MISSING_UNAS_LINK` státusszal. `unasVsLocalDelta` az érintett variáns
ÖSSZES raktárban lévő `onHand`-jét összegzi (nem csak az adott sor
raktáráét), mert a UNAS is csak egyetlen, raktár-agnosztikus számot ismer.

A rendelés-szinkron végén futó összevetés (`findStockDiscrepancies`) az
átvett (Acropora-gazdájú) terméket kihagyja: a UNAS-száma befagyott, róla
készlet már nem megy a régi boltba.

### Outbox-diagnosztika (`OutboxDiagnosis`)

Minden (variantId, warehouseId) párra: `latestStatus`, `hasPendingCorrection`
(van-e még nem szuperszedeált `PENDING`/`FAILED` sor), `processingLeaseExpired`
(csak `PROCESSING`-nál értelmezett), `onlySupersededRows`,
`latestRecordedTargetOnHand`, `latestSuccessMatchesCurrentLocal` (az utolsó
VALÓDI - nem szuperszedeált - publikálás `targetOnHand`-je egyezik-e a
jelenlegi `onHand`-del), `competingOpenRowCount`, `lastSuccessfulPublishAt`,
`lastFailureAt`.

### `GET /inventory/reconciliation` (admin, `INVENTORY_VIEW`)

Lapozott (`page`/`pageSize`, max 200), `variantId`/`warehouseId` szerint
szűrhető. `GET /inventory/reconciliation/missing-stock-item` - a
"kellene legyen `StockItem` sor, de nincs" eset (UNAS-linkelt, riportolt
készletű variáns a fő raktárban). `GET /inventory/reconciliation/summary`

- korlátozott batch-mérettel (`batchSize`, alapértelmezett 200) minden
  lapon végigmegy, és csak a státuszonkénti darabszámot adja vissza - nem
  tölt be mindent egyszerre a memóriába.

Minden lekérdezés batchelt: egy oldalnyi (variantId, warehouseId) párhoz
EGY lekérdezés megy a ledgerre, EGY a UNAS-termékadatra, EGY az outboxra -
sosem soronkénti (N+1) hívás.

### UNAS-rendelések historikus auditja (checkpoint 4 aktiválási feltétele)

`apps/api/src/orders/unas-order-sync/unas-order-stock-audit.*`. A
checkpoint 4 delta-motorja csak akkor tekinthető biztonságosan
aktiválhatónak MINDEN már importált rendelésre, ha ez az audit tiszta.

**Kockázati jelzők soronként** (`UnasOrderAuditRiskFlag`):
`MISSING_EXTERNAL_REFERENCE`, `DUPLICATE_UNAS_KEY`,
`ACTIVE_ORDER_ZERO_BOOKED` (élő rendelésnek van pozitív cél-mennyisége, de
a ledger szerint semmi nincs elkönyvelve rá - resync szükséges),
`CANCELLED_ORDER_POSITIVE_BOOKED` (sztornózott rendelésnek a ledger szerint
még van kint levő készlete), `NEGATIVE_BOOKED_QUANTITY` (szerkezetileg
lehetetlen állapot - több `RETURN_IN`, mint `SALE`).

**`targetOut` az auditban SOSEM élő UNAS-lekérdezésből származik** - a
jelenleg perzisztált `SalesOrderLine` sorokból (`variantId IS NOT NULL`
szerint összegezve). Ez pontosan ugyanazt adja, amit az élő delta-motor
`resolveEffectiveVariantId`/`aggregateTargetOut`-ja számolna, mert egy
feloldatlan/technikai sor már perzisztálva is `variantId=null`-lal
szerepel (l. `buildLineInputs`) - nincs szükség második, élesen kockázatos
UNAS-hívásra egy pusztán olvasó audithoz.

**Globális anomáliák** (nem soronkénti): `findDuplicateUnasKeys` (ugyanaz
a UNAS-kulcs több `SalesOrder`-hez), `findOrphanStockMovementReferences`
(egy `SalesOrder`-re hivatkozó `StockMovement`, ami már nem létező
rendelésre mutat).

`GET /orders/unas/stock-audit` (lapozott soronkénti audit), `GET .../
anomalies` (globális anomáliák), `GET .../summary` (a tényleges igen/nem
válasz: `safeToActivateWithoutBackfill` + `blockingReasons`).

### Meglévő UNAS-rendelések aktiválási terve

**Nincs szükség backfillre vagy migrációra**, mert a booked-mennyiség
modell (checkpoint 4) magából a ledgerből származik - minden már importált
rendelés `StockMovement`-jei pontosan azt tükrözik, amit a RÉGI kód
ténylegesen lekönyvelt, és ugyanezt a ledgert olvassa az új
`computeBookedOutAndGeneration` is. A helyes aktiválási sorrend:

1. Futtasd le `GET /orders/unas/stock-audit/summary`-t.
2. Ha `safeToActivateWithoutBackfill: false` - a `blockingReasons`/
   `auditPage` alapján derítsd ki, mely rendeléseknél mi a probléma
   (leggyakoribb várható eset: `ACTIVE_ORDER_ZERO_BOOKED` egy régi,
   checkpoint 4 előtt importált, de azóta nem resync-elt rendelésnél -
   ennek a megoldása egy egyszerű `refreshOrder`/soron következő batch-
   sync, NEM egy speciális migrációs szkript).
3. Csak ha az audit tiszta (vagy minden jelzett sor kézzel átvizsgálva és
   ártalmatlannak ítélve), tekintsd a delta-motort élesben megbízhatónak
   MINDEN meglévő rendelésre.
4. Az első resync minden érintett rendelésnél helyesen fog nulla deltát
   számolni, ha a state változatlan - nincs kockázata annak, hogy az
   éles bevezetés "újra levonná" a már meglévő rendeléseket.

### Biztonságos javítási terv (checkpoint 5: még csak terv - checkpoint 6-ban A és B megvalósult, lásd lentebb)

A checkpoint 5 kifejezetten megengedte, hogy a mutáló repair-mechanizmust
csak TERVEZZÜK, ha a jelenlegi auth/audit modell nem elég egyértelmű hozzá

- ez a döntés itt élt: a jelenlegi jogosultsági modell csak `INVENTORY_VIEW`/
  `INVENTORY_MANAGE`-et ismer (utóbbi a `WAREHOUSE` szerepkörnek is jár), és
  NINCS olyan Prisma-modell, ami egy repair-művelet reason/actor/előtte-utána
  értékét auditálhatóan rögzítené. Emiatt checkpoint 5-ben KIZÁRÓLAG a
  read-only diagnosztika készült el; az alábbi terv volt a jövőbeli, mutáló
  repair API-hoz - **checkpoint 6 ezt a tervet valósította meg A és B
  típusra, lásd a "Checkpoint 6" szakaszt lentebb a tényleges
  implementációért (a részletek némileg eltérnek az itteni eredeti
  vázlattól, pl. az idempotenciakulcs pontos formátuma és a `StockItem`
  saját üzleti kulcson - nem surrogate id-n - történő újraolvasása).**

**A. `StockItem` helyreállítása a bizonyított ledgerből** - csak
`ledgerProvable: true` párra engedhető meg; tranzakcióban, a writer saját
`lockVariantWarehouse`-ával; kötelező `reason`+`actorUserId`; előtte/utána
`onHand` rögzítve; ha a helyi abszolút készlet változik, egy `outbox` sor
is létrejön (a normál `postInventoryMovement`-en át egy dedikált
`RECONCILIATION` `sourceProcess`-szel - ez a `type` már létezik az enumban,
csak eddig senki nem használta); idempotenciakulcs
`RECONCILIATION_REPAIR:<variantId>:<warehouseId>:<expectedCurrentValue>`.

**B. UNAS újrapublikálása** - sosem közvetlen `setStock`; egy új, önálló
outbox-sor a jelenlegi helyes `onHand - reserved` értékkel, csak ha nincs már nála frissebb
várakozó sor (`isSuperseded`-hez hasonló ellenőrzéssel).

**C. Historikus baseline létrehozása** - csak kontrollált leltárból (a
meglévő `InventoryCount` folyamaton keresztül, nem egy külön "admin gomb"),
vagy explicit admin döntésből, világosan dokumentálva, hogy ez NEM
hétköznapi mozgás.

**Javasolt minimális Prisma-modell** (ha/amikor a fenti valóban
implementálásra kerül): egy `StockReconciliationRepair` tábla
(`id`, `variantId`, `warehouseId`, `reason`, `actorUserId`, `beforeOnHand`,
`afterOnHand`, `expectedCurrentValue`, `idempotencyKey` egyedi,
`createdAt`) - kizárólag audit-célra, nem egy általános workflow-motor.

**Repair API biztonsági követelmények** (a jövőbeli implementációhoz):
admin jogosultság (a jelenleginél szigorúbb, mint puszta
`INVENTORY_MANAGE` - ezt még meg kell tervezni), explicit `dryRun`,
kötelező `expectedCurrentValue` (optimista konkurencia - elutasítás, ha
időközben megváltozott), kötelező `reason`, `actorUserId` naplózása,
idempotenciakulcs, advisory tranzakciós lock, teljes tranzakció,
változás előtti újraellenőrzés, részletes eredmény visszaadása, tömeges
("minden eltérést egyszerre javíts") művelet alapértelmezetten tiltva.

## Checkpoint 6: auditálható repair, hiteles baseline és health/diagnosztika

A checkpoint 5 read-only reconciliation/diagnosztika eredményére építve ez
a checkpoint egy admin-only, EGYEDI rekordokra korlátozott, teljes
audittal rendelkező javítási mechanizmust ad hozzá, plusz egy health/
diagnosztika felületet - mindkettő szigorúan a checkpoint 5-ben már
felállított biztonsági elvek mentén (soha nem találgat, soha nem javít
tömegesen, soha nem hív élő UNAS API-t egy javításhoz).

### A legfontosabb biztonsági szabály

`LOCAL_FROM_PROVEN_LEDGER` repair KIZÁRÓLAG bizonyított abszolút
ledger-baseline esetén futhat. A `HISTORICAL_BASELINE_UNKNOWN` (és az
`INVALID_LEDGER_DATA`) állapot NEM "javítandó eltérés", hanem olyan
blokkoló bizonytalanság, amelyet csak kontrollált fizikai leltár és
explicit baseline létrehozása oldhat fel - ezt a repair-mechanizmus
(`evaluateLocalFromProvenLedgerPreconditions`,
`stock-reconciliation-repair.util.ts`) kódszinten kényszeríti ki: ha a
reconciliation `ledgerProvable: false`-t jelez, a repair `REJECTED`
státusszal (`LEDGER_NOT_PROVABLE`) áll meg, mielőtt bármit módosítana.

### Auth/audit-modell feltérképezése (a mutáció megépítése ELŐTT)

- Az aktuális felhasználó forrása mindig `@CurrentUser()`
  (`auth/decorators/current-user.decorator.ts`), ami az `AuthGuard` által
  már ellenőrzött Bearer-token vagy httpOnly session-cookie+CSRF alapján
  feloldott, szerveroldali `AuthenticatedUser`-t adja vissza - SOSEM egy
  kliens által küldött mező. A repair-kérés body-ja emiatt szándékosan NEM
  fogad el `actorUserId`-t.
- Jogosultság: bevezetve egy ÚJ, szűk `INVENTORY_RECONCILIATION_REPAIR`
  permission (`packages/types/src/auth.ts`), amit KIZÁRÓLAG `OWNER`/`ADMIN`
  kap meg - a sima `INVENTORY_MANAGE` (amit a `WAREHOUSE` szerepkör is bír
  a napi leltár/beszerzés/POS munkához) nem volt elég szűk egy olyan
  művelethez, ami közvetlenül felülírja a készlet "igazságát". A `MANAGER`
  szerepkör kifejezetten ki van zárva ez alól is (`ROLE_PERMISSIONS.MANAGER`
  szűrője).
- Audit-modell: nem volt megfelelő, általános előtte/utána+actor+reason
  napló a repóban - ezért egy célzott, KIZÁRÓLAG erre a célra szolgáló
  `StockReconciliationRepair` Prisma-modell készült (lásd lentebb), nem egy
  általános workflow-motor.
- Tranzakció/lock minta: ugyanaz az `pg_advisory_xact_lock`-alapú,
  tranzakció-scope-olt advisory lock (`lockVariantWarehouse`,
  `common/inventory-movement-writer.ts`), amit a writer és a UNAS
  rendelés-szinkron is használ - nincs új lock-mechanizmus bevezetve.

### `StockReconciliationRepair` Prisma-modell

Új migráció: `packages/database/prisma/migrations/20260728090000_add_stock_reconciliation_repair/`
(kézzel írt, mert a `prisma generate`/`migrate dev` ebben a sandboxban nem
fut - lásd "Ismert korlátok"). Csak ÚJ tábla/enum jön létre, semmilyen
meglévő adatot nem módosít. Mezők: `id`, `repairType`
(`LOCAL_FROM_PROVEN_LEDGER` | `REPUBLISH_LOCAL_TO_UNAS` - a "C" típus
szándékosan NINCS az enumban, lásd lentebb), `status` (`APPLIED` | `NOOP` |
`REJECTED` - szándékosan NINCS `FAILED`, mert egy valódi tranzakció-hiba
esetén a TELJES tranzakció visszagördül, beleértve magát az audit-sor
beszúrását is - soha nem maradhat "SUCCESS audit részleges módosítással"
állapot), `stockItemId` (nullable - egy jövőbeli baseline-típus miatt),
`variantId`, `warehouseId`, `actorUserId` (kötelező FK `User`-re),
`reason` (kötelező), `idempotencyKey` (egyedi), `expectedCurrentOnHand`,
`beforeOnHand`/`afterOnHand`/`ledgerExpectedOnHand` (mind nullable a
fenti szabályok szerint), `movementId` (fenntartva, ma mindig null - A/B
típus sosem hoz létre `StockMovement`-et), `outboxId`, `requestDetail`/
`resultDetail` (JSON, csak technikai, sosem rendelési/vevői adat),
`createdAt`/`completedAt`.

### Megvalósított repair-típusok

**A. `LOCAL_FROM_PROVEN_LEDGER`** (`stock-reconciliation-repair.repository.ts`

- `applyLocalFromProvenLedger`) - EGY tranzakción belül: advisory lock a
  (variantId, warehouseId) párra -> `StockItem` friss újraolvasása a valódi
  üzleti kulcsán (`variantId`+`warehouseId`+`locationId: null`+`lotId: null`
- NEM egy esetlegesen elavult surrogate id-n) -> a ledger-bizonyíthatóság
  ÚJRA-számítása egy, a TRANZAKCIÓS kliens köré épített
  `StockReconciliationRepository`-példánnyal (kritikus: ha ez a másik,
  külső `prisma`-hoz kötött repository-példányt használná, a "zárolás
  utáni friss újraolvasás ugyanabban a tranzakcióban" garancia csendben
  sérülne - ezt a végleges kódba kerülés előtt saját review során vettem
  észre és javítottam) -> ugyanaz a `evaluateLocalFromProvenLedgerPreconditions`
  függvény fut le, mint a dry-run előnézetnél -> elutasítás esetén egy
  `REJECTED` audit-sor (StockItem érintetlen); ha a ledger már egyezik az
  `onHand`-del, egy `NOOP` sor (szintén auditálva, de nincs írás); egyébként
  `StockItem.onHand` frissül a bizonyított ledger-értékre; explicit
  `catalogAuthority=UNAS` terméknél EGY outbox-sor is létrejön a megosztott
  `enqueueStockSyncOutboxEntry` helperen át (ugyanaz, amit
  `postInventoryMovement` is használ), helyi ACROPORA terméknél viszont
  nincs outbox. Egy `APPLIED` audit-sor zárja a tranzakciót. SOHA nem hoz
  létre `StockMovement`-et - ez egy adatintegritás-helyreállítás a ledger
  már bizonyított állapotára, nem egy új fizikai készletmozgás.

**B. `REPUBLISH_LOCAL_TO_UNAS`** (`applyRepublishLocalToUnas`) - ugyanaz a
lock+újraolvasás minta, de a cél a JELENLEGI (zárolás alatt frissen
ellenőrzött) `localOnHand` újraküldése az outboxon át - sosem közvetlen
UNAS API hívás. Elutasít, ha nincs UNAS-link, ha az `expectedCurrentOnHand`
elavult, vagy ha már létezik `PENDING`/`PROCESSING` sor ugyanarra a párra
(`ALREADY_QUEUED`).

**C. `ESTABLISH_CONTROLLED_BASELINE` - SZÁNDÉKOSAN NEM implementálva.**
A checkpoint kifejezetten megengedte ezt, ha nem egyértelműen és
biztonságosan reprezentálható a jelenlegi modellben - ez itt a helyzet.
Konkrét, jövőbeli terv (nem homályos TBD): két új, FIX előjelű
`StockMovementType` érték (`BASELINE_INCREASE`/`BASELINE_DECREASE`, a
meglévő `RETURN_IN`/`RETURN_OUT` mintájára - lásd `stock-ledger.util.ts`),
PLUSZ a reconciliation "ledger-bizonyíthatósági ablak" fogalmának
bővítése úgy, hogy egy `ADJUSTMENT`-et megelőző korábbi bizonytalanság ne
számítson bele, ha van egy ennél KÉSŐBBI, explicit baseline-esemény (azaz
a bizonyíthatóság a legutóbbi baseline-tól számítódna, nem a ledger
elejétől). Ez két okból maradt ki ebből a checkpointból: (1) egy új
kereszt-modul függőséget vezetne be a reconciliation repository és a
repair audit-modell között, (2) a checkpoint már így is nagyon nagy
terjedelmű (A/B repair, teljes health/diagnosztika, aktiválási kapu,
Postgres-teszt-futtatási kísérlet, ~30 teszt). Egy pontatlan, közelítő
megoldás megépítése itt kifejezetten kockázatosabb lett volna, mint a
tervezett elhalasztás.

### Idempotencia és tranzakcióhatár

Formátum: `RECONCILIATION_REPAIR:<repairType>:<stockItemId>:<expectedCurrentOnHand>`
(`stock-reconciliation-repair.util.ts::buildRepairIdempotencyKey`) -
SZERVEROLDALON származtatva, SOSEM a kliens által küldve (ellentétben a
checkpoint specifikáció egy lehetséges olvasatával, ami "a kérés
tartalmazza az idempotenciakulcsot" - ez a kódbázis MINDEN MÁS
idempotenciakulcsának mintáját követi: mindig az üzleti állapotból
származtatott, sosem kliens-bemenet). Nem tartalmaz érzékeny adatot, elfér
egy szöveges oszlopban, egy ismételt hívás UGYANARRA az
`expectedCurrentOnHand`-ra ugyanaz az üzleti kísérlet (a service-réteg
`findByIdempotencyKey`-jel visszaadja a korábbi eredményt, újra sem
futtatva a tranzakciót), egy KÉSŐBBI, valóban eltérő állapotú javítás
viszont automatikusan új kulcsot kap. A tranzakción belül EGY lépésben
történik: lock megszerzése -> `StockItem` és a ledger friss újraolvasása
-> `expectedCurrentOnHand` ellenőrzése -> reconciliation újraszámítása ->
audit-sor létrehozása -> `StockItem`/outbox módosítása (ha releváns) ->
mindez egyetlen `$transaction`-ben, tehát egy váratlan hiba esetén SEMMI
(még az audit-sor sem) nem marad meg részlegesen.

### Repair API felület

`stock-reconciliation-repair.controller.ts`, ugyanazon
`/inventory/reconciliation` prefix alatt, mint a checkpoint 5 read-only
végpontjai:

- `POST /inventory/reconciliation/:stockItemId/repair-local`
- `POST /inventory/reconciliation/:stockItemId/republish-unas`
- `GET /inventory/reconciliation/repairs/:repairId`

Minden mutáló kérés body-ja: `dryRun` (opcionális, alapértelmezett
`false`), `expectedCurrentOnHand` (kötelező), `reason` (kötelező,
nem-üres). `dryRun: true` esetén SEMMI nem íródik adatbázisba - még audit-
sor sem (a checkpoint kifejezett előírása szerint, mivel nincs olyan
meglévő konvenció a kódbázisban, ami ezt megkövetelné). Minden végpont
`INVENTORY_RECONCILIATION_REPAIR`-rel védett, tömeges (bulk) végpont
nincs - mindegyik pontosan egy `StockItem`-et céloz.

### Health és diagnosztika (`apps/api/src/health/`)

Négy státusz: `OK` / `DEGRADED` / `BLOCKED` / `UNKNOWN` (ez utóbbi
SZÁNDÉKOSAN a `DEGRADED` FÖLÖTT rangsorolva egy kombinált státusz
számításakor - "nem tudjuk eldönteni" sosem csúszhat el csendben "kicsi
gond, de rendben" felé). Küszöbértékek KÖZPONTOSÍTVA
(`stock-diagnostics.thresholds.ts`), nincs szórt "mágikus szám".

- `GET /health/inventory/live` - triviális liveness, publikus, nincs
  függőség-ellenőrzés.
- `GET /health/inventory/ready` - csak DB + a néhány kritikus tábla
  elérhetősége, publikus, NEM tartalmaz üzleti adatot vagy számot.
- `GET /health/inventory/diagnostics` - részletes, `INVENTORY_VIEW`-val
  védett riport: DB, kötelező táblák, outbox-torlódás (PENDING/FAILED/
  DEAD_LETTER/PROCESSING darabszám, legrégebbi PENDING kora, lejárt
  PROCESSING lease-ek), UNAS-pillanatkép frissessége
  (`UnasProductSnapshot.reportedStockSyncedAt` - NEM egy élő UNAS-hívás),
  reconciliation-összegzés (a checkpoint 5 `summarize()`-jának
  újrafelhasználásával), UNAS-rendelés-audit összegzés (a checkpoint 5
  `UnasOrderStockAuditService.summarize()` újrafelhasználásával),
  migrációk állapota (lásd lentebb), UNAS-konfiguráció megléte (kulcs/URL
  ÉRTÉKE SOSEM szerepel a válaszban, csak boolean). A
  `HISTORICAL_BASELINE_UNKNOWN` állapotú `StockItem`-ek megléte önmagában
  SOSEM teszi a teljes riportot `BLOCKED`-dá - csak egy `notes`
  figyelmeztetés.
- `GET /health/inventory/activation-readiness` - a UNAS delta-motor éles
  aktiválási kapuja: a checkpoint 5 UNAS-rendelés-audit
  `safeToActivateWithoutBackfill`/`blockingReasons`-ára épül, PLUSZ két
  további, kizárólag release-folyamat-szintű feltétel: a migrációk
  ténylegesen alkalmazva vannak-e (`_prisma_migrations` táblából
  ellenőrizve a lemezen található migrációs mappákkal szemben), és a
  Postgres konkurenciateszt lefutása - ez utóbbi MINDIG
  `"NOT_DEMONSTRATED"`, mert nincs a kódbázisban semmilyen hitelesített,
  release-idejű bizonyíték arra, hogy a `76d8c80` teszt lefutott és
  átment egy adott kiadásban - egy teszt-FÁJL megléte csak azt bizonyítja,
  hogy megírták, nem hogy lefutott. Ezt a végpontot úgy terveztem, hogy
  ezt SOHA ne állítsa magától - ez pontosan az a keveredés lenne
  (runtime health vs. release-bizonyíték), amit a checkpoint kifejezetten
  tiltott.

A migrációk saját, elérhetőségi ellenőrzése: a
`packages/database/prisma/migrations/` mappa tartalmát veti össze a
`_prisma_migrations` tábla `finished_at IS NOT NULL` soraival - ha
BÁRMELYIK oldal nem olvasható (pl. egy éles image nem tartalmazza a
migrációs forrásmappát), `UNKNOWN`-t ad vissza, SOSEM hamis "minden
rendben"-t.

### Valódi Postgres-konkurenciateszt: a futtatási kísérlet eredménye

Megkíséreltem ténylegesen lefuttatni a checkpoint 5-ben megírt
`unas-order-sync.repository.repository.integration.spec.ts` tesztet.
Pontos blokkoló ok: (1) a `.env`-ben szereplő `DATABASE_URL` a
`localhost:5432`-re mutat, de ebben a sandboxban semmi nem figyel ott
(`Connection refused`); (2) sem `psql`/`postgres` bináris, sem `docker`
nincs telepítve; (3) az `apt-get install postgresql` `Permission denied`-
del bukik (nincs root/dpkg-lock jogosultság), a `sudo` pedig explicit
tiltva van ("no new privileges" flag). Ez PONTOSAN ugyanaz a, a
checkpoint 5-ben is dokumentált korlátozás - nem egy új probléma.
Reprodukálható parancs (helyi gépen vagy CI-ban, ahol fut egy Postgres):

```
docker compose up -d postgres   # repo gyökerében, a docker-compose.yml szerint
cd apps/api
RUN_DB_INTEGRATION=1 npm run test:integration
```

Statikus felülvizsgálat (mivel futtatni nem lehetett): a teszt saját maga
hoz létre egy időbélyeggel egyedi raktárat/terméket/variánst (`before`
hook), és az `after` hook FK-biztos sorrendben törli mindet, majd
`$disconnect()`-el zár - tehát izolált és önmagát takarítja. Mindhárom
`it()` blokk explicit `{ timeout: 30_000 }`-t kap, tehát egy holtpont
(deadlock) a teszt BUKÁSÁT okozná (Postgres saját `deadlock_timeout`-ja
után), nem egy örökké lógó futást. A teszt emiatt strukturálisan
helyesnek ítélhető, de VALÓS lefutás és PASS még mindig nincs bizonyítva

- ezt a checkpoint 6 zárójelentése is így, félreérthetetlenül állítja.

### Ismert, ebben a checkpointban NEM megoldott kockázatok

- A "C" (`ESTABLISH_CONTROLLED_BASELINE`) repair-típus terv szinten van
  csak kész - lásd fent.
- A Postgres-konkurenciateszt (mind a checkpoint 4-es
  `unas-order-sync.repository.integration.spec.ts`, mind a régebbi outbox-
  worker-integrációs teszt) még mindig nincs ténylegesen lefuttatva ebben
  a projektben - ez blokkolja is az aktiválási kaput, szándékosan.
- A repair-repository és a hozzá tartozó tesztek ebben a sandboxban NEM
  futtathatók (lásd "Ismert korlátok") - kizárólag kézi kód-átvizsgálással
  (és teljes `tsc --noEmit` tisztasággal) ellenőrzöttek.

## Checkpoint 7: release evidence, valódi futási ellenőrzés

### Legfontosabb szabály (a checkpoint saját megfogalmazása)

Sem a tesztkód létezése, sem egy kézzel beállított flag nem bizonyítja a
PostgreSQL-konkurenciabiztonságot. Az activation-readiness csak a
vizsgált release commitra ténylegesen lefutott, hiteles és gépileg
ellenőrizhető PostgreSQL-teszteredményt fogadhat el.

### Valódi, izolált PostgreSQL-környezet: új felfedezés

A checkpoint 5/6 idején dokumentált korlátozás ("nincs elérhető Postgres
ebben a sandboxban") RÉSZBEN pontosításra szorult. Az `embedded-postgres`
npm csomag (portable, felhasználói jogosultsággal futtatható Postgres-
bináris, NEM az `apt`/`dpkg`-n vagy `docker`-en keresztül) sikeresen
telepíthető és futtatható volt - egy VALÓDI, izolált PostgreSQL 18.4
szerver indult el `/tmp`-ben, sosem érintve a production
`DATABASE_URL`-t. Ezzel:

- a teljes, 30 elemű migrációs láncot (checkpoint 1-től a checkpoint 7-es
  `add_release_evidence`-ig) ténylegesen lefuttattam, sorban, tranzakciónként,
  egy üres adatbázison - mind a 30 migráció `OK` státusszal futott le,
  nulla hiba; utólagos ellenőrzés: 58 tábla, a `StockReconciliationRepair`
  és `ReleaseEvidence` táblák pontosan a várt oszlopokkal/típusokkal/
  nullable-séggel/foreign key-ekkel/indexekkel jöttek létre (enumértékek,
  unique index az idempotencyKey-en, `RESTRICT`/`SET NULL` delete rule-ok
  - mind egyezik a schema.prisma-val);
- egy ÖNÁLLÓ (nem Prisma-alapú, nyers `pg` drivert használó) teszttel
  ténylegesen bebizonyítottam a `pg_advisory_xact_lock` primitívum - amire
  `lockVariantWarehouse` és `lockUnasOrder` is épül - konkurenciasemantikáját
  egy valódi Postgres ellen: (1) ugyanarra a kulcsra induló két egyidejű
  tranzakció szerializálódik (a második ténylegesen az első COMMIT-ja UTÁN
  szerzte meg a zárolást, mérve: 808ms várakozás egy 800ms-os tartás
  mellett); (2) két KÜLÖNBÖZŐ kulcs nem blokkolja egymást (0ms); (3)
  ROLLBACK ugyanúgy felszabadítja a zárolást, mint COMMIT (508ms várakozás
  egy 500ms-os tartás mellett); (4) három egyidejű, különböző kulcsú
  zárolás holtpont nélkül, azonnal lefut.

**Fontos, pontos elhatárolás**: ez NEM a tényleges
`unas-order-sync.repository.integration.spec.ts` (76d8c80) vagy bármelyik
NestJS/Prisma-alapú repository-teszt lefutása - azok továbbra sem
futtathatók, mert a Prisma CLI (generate/format/validate mind) ebben a
sandboxban a proxy szintjén, konkrétan a `binaries.prisma.sh` hoszton
kap `403 Forbidden`-t (`curl` közvetlenül is megerősítette: "Received
HTTP code 403 from proxy after CONNECT" - ez a sandbox saját proxyjának
explicit tiltása, nem javítható innen). Emiatt a Prisma-kliens generálása
kategorikusan lehetetlen itt, ami kizár minden olyan tesztet, ami
`@acropora/database`-t importál. Ez a fenti, nyers-SQL-alapú bizonyíték
tehát az ALAPMECHANIZMUS valódi, mért, végrehajtott igazolása, nem a teljes
alkalmazáskód lefutása.

Egy további, ugyanilyen fontos technikai felfedezés: ez a sandbox minden
egyes bash-hívást saját, elkülönített PID-namespace-ben indít
(`bwrap --unshare-pid`), ami a hívás végén a NAMESPACE TELJES tartalmát
leállítja - egy `nohup ... & disown`-nal indított háttérfolyamat (pl. egy
hosszan futó Postgres szerver) NEM éli túl a hívás lezárását, függetlenül
attól, hogy a fájlrendszer (pl. `/tmp`) egyébként megmarad. Emiatt minden
valódi Postgres-műveletet EGY bash-hívásban kellett elvégezni (indítás,
használat, tiszta leállítás), 45 másodperces korláton belül.

### Prisma generate/format/validate: pontosított ok

Mindhárom parancsot újra megpróbáltam, immár azután, hogy megerősítettem:
az `npm`/`github` registry elérhető ebből a sandboxból. A hiba
MINDHÁROMNÁL azonos és pontos: `Failed to fetch ... at
https://binaries.prisma.sh/... - 403 Forbidden`. Ez nem hálózati
általános hiba, hanem KIFEJEZETTEN ennek az egy hosztnak a tiltása -
minden más külső hoszt (npm registry, github.com,
zonkyio/embedded-postgres-binaries) elérhető volt. Ez egy végleges,
innen nem megkerülhető korlátozás.

### Unit/integration tesztek: megerősített, pontosított ok

`tsc -p tsconfig.test.json` (a teszt-build, amit `node --test` előtt
mindenképp le kell futtatni) 159 hibával bukik, ebből 42 pontosan a
`@prisma/client`-ből hiányzó, generálás-függő exportok (`PrismaClient`,
`Prisma`, minden modell-típus) - tehát a build maga sem készül el, a
`node --test`-hez szükséges `test-dist/` soha nem jön létre. Egyetlen
tesztfájl sem futtatható emiatt - ez pontosan ugyanaz az ok, mint
checkpoint 5/6-ban, most a Prisma-oldali gyökérokkal pontosítva.

### ReleaseEvidence modell

Két új enum (`ReleaseEvidenceType` - ma egyetlen érték,
`INVENTORY_POSTGRES_CONCURRENCY_TEST`; `ReleaseEvidenceStatus` - `SUCCESS`/
`FAILURE`) és a `ReleaseEvidence` tábla
(`packages/database/prisma/migrations/20260729090000_add_release_evidence/`).
Mezők: `commitSha`, `workflowRunId`, `environment`, `databaseEngine`+
`databaseEngineVersion`, `testSuite`, `startedAt`/`completedAt`,
`resultDetail` (JSON, csak technikai adat), `createdAt`. Nincs egyedi
kényszer az (evidenceType, commitSha) páron - egy commit többször is
tesztelhető, az activation-readiness mindig a legújabb SUCCESS sort nézi.
Ezt a migrációt is lefuttattam a fenti valódi Postgres ellen, a teljes
lánc részeként - lásd fent.

**A tábla KIZÁRÓLAG egy hiteles CI/release-folyamat által írható**: az
egyetlen írási út a `packages/database/prisma/record-release-evidence.ts`
önálló szkript, amit `tsx`-szel kell futtatni
(`pnpm --filter @acropora/database release-evidence:record`) - ez a fájl
NINCS importálva semelyik NestJS modulból, nincs hozzá route, a futó API-
ból elérhetetlen. Minden mező kötelező, környezeti változóból olvasva
(sosem CLI-flag, hogy CI natívan tudja átadni pl. `${{ github.sha }}`-t);
egyetlen mező sincs alapértelmezve (szemben `seed.ts` fejlesztői
`DATABASE_URL`-fallback-jével) - egy csendben alapértelmezett mezőjű
bizonyíték aláásná a tábla egész célját. Nincs és nem lesz általános
admin API, amivel valaki kézzel SUCCESS-re állíthatna egy sort.

`.github/workflows/ci.yml` most már, a `test:integration` lépés után, egy
`if: always()` lépésben ténylegesen meghívja ezt a szkriptet - de FONTOS,
DOKUMENTÁLT KORLÁTTAL: ez a CI job SAJÁT, a job végén megsemmisülő
ideiglenes Postgres-je ellen ír, nem production ellen - ez bizonyítja,
hogy a szkript mechanikája valódi CI-infrastruktúrán működik, de NEM teszi
automatikusan láthatóvá ezt a bizonyítékot egy futó production-példány
saját adatbázisában. A CI -> production evidence-írás egy éles
release/deploy-lépésként valósítható meg (production `DATABASE_URL`
secret-tel, amivel a CI ma nem rendelkezik) - ez szándékosan
dokumentált TERVKÉNT marad, mert a tényleges bekötése production-deploy
jellegű módosítás lenne, ami ennek a checkpointnak kifejezetten NEM
része.

### Activation-readiness: valódi evidence-integráció

`stock-diagnostics.service.ts::activationReadiness()` mostantól:

1. beolvassa a futó build saját commit SHA-ját
   (`common/release-info.util.ts`, `RELEASE_COMMIT_SHA` env - ÚJ
   konvenció, ma még semelyik deploy-lépés nem állítja be ténylegesen,
   lásd lentebb);
2. ha ez nincs beállítva: `concurrencyTestEvidence: "NOT_CONFIGURED"`,
   blokkolva;
3. ha be van állítva, lekéri a legújabb `SUCCESS` `ReleaseEvidence` sort
   PONTOSAN erre a commitra (`findLatestConcurrencyTestEvidence`) - egy
   RÉGEBBI vagy IDEGEN commit sikere SOSEM oldja fel a blokkolást (ez a
   checkpoint saját, explicit követelménye: egy N commitban javított hiba
   könnyen visszakerülhet N+5-ben, és "valamikor egy korábbi commit
   átment" semmit nem mond N+5-ről);
4. ha nincs ilyen sor: `"NOT_DEMONSTRATED"`, blokkolva;
5. ha van, de a sor `completedAt`-je `RELEASE_EVIDENCE_MAX_AGE_DAYS`-nél
   (30 nap, `stock-diagnostics.thresholds.ts`) régebbi: szintén
   `"NOT_DEMONSTRATED"`, blokkolva;
6. egyébként `"DEMONSTRATED"`, ez a blokkoló ok megszűnik (a többi -
   migráció, UNAS-rendelés-audit - továbbra is önállóan blokkolhat).

**Ebben a sandboxban `RELEASE_COMMIT_SHA` soha nincs beállítva, és nincs
is production `ReleaseEvidence` sor** - az activation-readiness emiatt
ma is, változatlanul `NOT_CONFIGURED`/`NOT_DEMONSTRATED` és BLOCKED, ahogy
lennie kell. A `DEMONSTRATED` ág kódszinten megépült és teszteltek (5 új
teszt: NOT_CONFIGURED, NOT_DEMONSTRATED ismert commitra, idegen-commit
sikere nem elég, friss egyező commit SUCCESS = DEMONSTRATED, túl régi
egyező commit SUCCESS mégsem elég), de VALÓS production-adatbázis ellen
nem lett kipróbálva - ugyanaz a Prisma-generálási korlát miatt.

### ESTABLISH_CONTROLLED_BASELINE ("C" repair-típus) - továbbra sem implementált

A checkpoint kifejezetten csak "a futási baseline stabilizálása UTÁN"
engedélyezte ennek megépítését. Ez a feltétel ebben a checkpointban SEM
teljesült: a Prisma-kliens generálása kategorikusan lehetetlen ebben a
sandboxban (proxy-szintű tiltás, nem javítható), tehát semmilyen új,
mutáló kód (mint amilyen a C típus lenne) nem lenne itt jobban
ellenőrizhető, mint az A/B típus volt checkpoint 6-ban. Új, verifikálatlan
mutáló kód hozzáadása pontosan akkor, amikor a felhasználó kifejezetten a
"ne állíts bizonyítatlan dolgokról, hogy működnek" elvet hangsúlyozza,
fegyelmezetlen döntés lenne. A checkpoint 6-ban dokumentált konkrét terv
(`BASELINE_INCREASE`/`BASELINE_DECREASE` mozgástípusok + a reconciliation
bizonyíthatósági ablakának a legutóbbi baseline-tól számított
újraszámítása) változatlanul érvényes, következő lépésként javasolt, ha a
Prisma-generálási korlát elhárul (pl. valódi CI-ban vagy egy Prisma-
binárisokat engedélyező környezetben).

## Konfiguráció

`.env.example` (production secret/config NEM módosult):

```
UNAS_STOCK_SYNC_WORKER_ENABLED=false
UNAS_STOCK_SYNC_WORKER_INTERVAL_SECONDS=15
UNAS_STOCK_SYNC_WORKER_STARTUP_DELAY_SECONDS=30
UNAS_STOCK_SYNC_WORKER_BATCH_SIZE=20
UNAS_STOCK_SYNC_WORKER_LEASE_SECONDS=120
UNAS_STOCK_SYNC_WORKER_MAX_ATTEMPTS=8
UNAS_STOCK_SYNC_WORKER_BASE_BACKOFF_SECONDS=30
UNAS_STOCK_SYNC_WORKER_MAX_BACKOFF_SECONDS=1800
STOCK_COUNT_NEW_SHOP_ONLY_FROM=
```

### Bevételezés a leltár után: benne volt-e az áru a számolásban

A leltár mindent megszámol, ami a boltban van, a bontatlan dobozt is, tehát ami
benne volt, azt utána bevételezni kétszer számítana. Ami közben jön, azt félreteszik,
nem számolják meg, és a lezárás után vételezik be. Hogy melyik áru melyik, azt egyik
adatunk sem tudja: a számla kelte mindkét irányban tévedhet. Ezért
a raktár utolsó lezárt leltára (`CORRECTED`) utáni 30 napban minden mentés, ami egy
beszerzési számla áruját készletre tenné (rögzítés, piszkozat bevételezésének
lezárása, rögzített számla tételjavítása), `arrivedAfterCount: true` választ kér
(az áru nincs benne a leltárban).
Enélkül a szerver 409-et ad (`ARRIVAL_AFTER_COUNT_REQUIRED`), és semmi nem íródik;
a felület ebből teszi fel a kérdést. „Igen, megszámoltuk”
esetén a rögzítés piszkozatként megy
(a számla megvan, a készlet nem mozdul), a másik kettő elmarad. A 30 napot a számla
RÖGZÍTÉSE dönti el, nem a mai nap: egy a leltár óta álló piszkozat később is kérdez.
A szabály egy helyen áll: `purchasing/arrival-after-count.ts`.

**A leltár előtt bevételezett számla sztornója.** A lezárás a számolt mennyiségre
állítja a készletet, tehát ami előtte érkezett, azt onnantól a leltár adja, nem a
számla. Ha egy ilyen számlát utána sztornóznak, a szerver 409-et ad
(`CANCEL_AFTER_COUNT_REQUIRED`), és semmi nem mozdul, amíg valaki meg nem mondja,
elment-e az áru a leltár óta (`countedGoodsLeft`). „Nem ment el” esetén a megszámolt
termékek készlete marad, és csak az megy ki, amit a számláról a leltár UTÁN
vételeztek be; „elment” esetén a teljes mennyiség kimegy, mint eddig. A kérdés
termékenként a mozgások idejéből jön, tehát napokhoz nem kötött: amit a leltár nem
számolt meg, vagy ami utána érkezett, arról nem kérdez. A szabály egy helyen áll:
`purchasing/cancel-after-count.ts`.

### Leltár, ami a régi (UNAS) boltba nem megy

`STOCK_COUNT_NEW_SHOP_ONLY_FROM` (ISO időpont eltolással, például `2027-01-02T00:00:00Z`; üresen a mai működés). Az ettől az
időponttól lezárt leltár:

- nem ír outbox-sort, a tételek szinkron-állapota „OK", a leltárlapon nincs „UNAS szinkron" oszlop;
- a helyi készletet és az új boltot (Medusa) ugyanúgy a leltározott számra állítja;
- a későbbi küldésekből levonódik. A UNAS abszolút számot kap, amit a worker küldéskor olvas vissza a `StockItem`-ből, ezért a
  következő eladás a leltározott számot vinné át. A kiküldött szám így a szabad készlet (`onHand - reserved`) mínusz a
  visszatartott leltári korrekciók összege: a régi bolt a leltár előtti számából megy tovább, a valódi mozgásokkal.

Ettől az időponttól a UNAS-gazdájú termék készlete is javítható egyenként a termék lapján (`stock-correction.ts`), mert a leltár egy
elszámolt darabját a katalógus átvételéig más nem teszi rendbe. A régi bolt ezt sem kapja meg: a küldésekből ugyanúgy levonódik. Amelyik
UNAS-gazdájú változatnak még nincs raktári szintű készletsora, az nem javítható: nullától indulna, és a következő eladás a teljes
javítással kevesebbet küldene a régi boltba. Az ezt nem ismerő verzióra visszaállva ugyanaz a teendő, mint lent.

A készlet-egyeztetés és a rendelés-szinkron eltérés-listája ugyanezzel a levonással számol. Az időpontot az első ilyen leltár után
nem szabad kiüríteni vagy későbbre tenni, amíg a készletküldés fut. Állapot: `GET /health/unas-import`, `osToUnas.stockCountsHeldFrom`.

Ugyanez áll a kód visszaállítására: a #3640 előtti verzió nem ismeri a levonást, ezért az első ilyen leltár után visszaállva a termékek
következő mozgása a leltározott számot küldi a régi boltba. Ha mégis vissza kell állni, előbb a készletküldést kell leállítani
(`UNAS_STOCK_SYNC_WORKER_ENABLED=false`), és csak a levonást ismerő verzióval szabad újra bekapcsolni. A kapcsoló a rendelés
oldalán a „Rendelés frissítése” gombot nem állítja le: az a rendelés sorban álló tételeit kikapcsolt kiküldőnél is kiküldi
(`unasStockSyncTargetedPublishConfig`), ezért a régi verzió alatt ezt a gombot nem szabad használni.

A kiküldött szám negatív is lehet: ha a leltár többet talált, mint amennyit a régi bolt tudott, és abból eladás történik (régi szám 0,
leltározva 5, eladva 2: a régi bolt -2-t kap). A UNAS a negatív készletet ma is megkapja, a levonás nem vágja nullára.

A szabály helye: `apps/api/src/inventory/stock-count-new-shop-only.ts`.

### Leltár lezárása: hány tétel lesz nulla

A letöltött leltárlap minden sora 0-val indul, tehát egy kitöltött sorral visszatöltve az összes többi nullának számít, és a
lezárás nem vonható vissza. Ezért (kártya ffe35453):

- a lezárás ablaka megmondja, hány tételnek van most készlete, ami a lezárás után 0 lesz (`GET /inventory/counts/:id/close-preview`);
- tíz fölött (`INVENTORY_COUNT_ZEROED_WITHOUT_TICK`, `packages/types`) külön pipa kell, és a pipa arra a számra szól;
- a lezárás a saját tranzakciójában újra megszámolja, és ha több lenne nulla, mint amennyit bepipáltak, 409-cel
  (`INVENTORY_COUNT_ZEROED_NOT_CONFIRMED`) megáll, könyvelés nélkül.

A csomagtermék sora nem számít bele, mert annak a készletét a leltár nem írja.

### Leltár lezárása: mi mozgott a leltár indítása óta

A lezárás minden tételt a leltározott számra állít, tehát ami a számolás után mozgott, azt felülírja. A lezárás ablaka ezért
felsorolja azokat a tételeket, amelyeknek a készlete a leltár indítása óta mozgott: mikor, mennyit, miből, és mikor ki számolta meg a
sort. A listához pipa kell; az „Újraszámolom” a tétel sorára visz. A lista a `close-preview` válaszában jön (`movedLines`), és a lezárás
tranzakciója újra kiolvassa: ha azóta új mozgás vagy új szám jött, 409 (`INVENTORY_COUNT_MOVED_NOT_CONFIRMED`), és semmi nem könyvelődik.
A lezárt készlet továbbra is a leltározott szám.

A mozgás ideje a `StockMovement.createdAt`, mert a bevételezés `occurredAt`-ja a számla kelte. A mérés kezdete a leltár indítása, nem a
sor számolása: a feltöltött táblázat minden sora a feltöltés idejét kapja. A foglalás nem mozgatja a polcot, kimarad.

## Ismert korlátok (folyamatosan frissül)

- Leltár, beszerzés, POS és UNAS webshoprendelés (import/módosítás/
  sztornó) **mind** a `postInventoryMovement`-en keresztül könyvelnek
  (checkpoint 3-4 lezárva) - közvetlen `StockItem`/`StockMovement` írás
  ezekben a folyamatokban nincs.
- A `StockItem` egyedi kulcsának NULL-`locationId`/`lotId` problémája
  (két duplikált sor keletkezhetne, ha valaki megkerülné az advisory
  lock-ot) máig nincs adatbázis-szinten (partial unique index)
  kikényszerítve - dokumentált, szándékos döntés a jelenlegi checkpoint
  kockázat/haszon mérlegelése alapján.
- A worker konkurencia- és lease-helyreállítási garanciáit igazoló
  integrációs teszt (`unas-stock-sync-outbox.repository.integration.spec.ts`)
  valódi Postgres-t igényel - ebben a sandboxban nem futtatható (lásd a
  projekt "sandbox limitations" jegyzetét), a usernek helyben kell
  lefuttatnia (`pnpm --filter @acropora/api test:integration`) a
  checkpoint végleges lezárásához.
- Ugyanez igaz a UNAS rendelés-delta motor `lockUnasOrder`/
  `lockVariantWarehouse` konkurenciavédelmére: a "két egyidejű import nem
  könyvel duplán" garancia valódi Postgres advisory lock-ot igényel.
  Checkpoint 5-ben elkészült ehhez a valódi Postgres integrációs teszt
  (`unas-order-sync.repository.integration.spec.ts` - két egyidejű 2->3
  resync ugyanarra a rendelésre, két különböző rendelés párhuzamos
  feldolgozása, több-variánsú rendelések ütközésmentessége), de a sandbox
  Prisma-generálási hiánya miatt itt még NEM futott le - a usernek helyben
  kell lefuttatnia (`pnpm --filter @acropora/api test:integration`) a
  checkpoint végleges lezárásához, ugyanúgy, mint az outbox worker saját
  integrációs tesztjét.
- A checkpoint 5 reconciliation/audit modulja szándékosan KIZÁRÓLAG
  read-only - nincs benne mutáló repair endpoint (lásd a "Biztonságos
  javítási terv" szakaszt a tervért) és nem hív élő UNAS API-t (a UNAS-
  összevetés a már meglévő, rendszeresen frissített
  `UnasProductSnapshot.reportedStock` mezőt használja, nem egy friss
  lekérdezést) - emiatt a "UNAS hiba ne tegye használhatatlanná a helyi
  auditot" követelmény jelenleg TRIVIÁLISAN teljesül (nincs élő UNAS-hívás,
  aminek egyáltalán el kellene tudnia hasalnia), nem egy külön
  hibakezelési logika miatt. Ha egy jövőbeli checkpoint élő UNAS-
  lekérdezést vezet be egy explicit "audit mode"-hoz, azt kötelező úgy
  megírni, hogy egy UNAS-oldali hiba a helyi ledger-vizsgálat eredményét
  ne érintse.
- A POS-eladás idempotenciájának ismert hiánya (nincs stabil kliensoldali
  checkout-azonosító) a checkpoint 3-ban elfogadott, még nyitott
  architekturális rés - ezt a UNAS-delta munka nem érinti. (LEZÁRVA
  2026-12-24, 53db2255: a pénztár kulcsot küldhet, `SalesOrder.posRequestKey`
  egyedi, az ismételt kérés a már rögzített eladást kapja vissza.)
- Checkpoint 6: `prisma validate`/`prisma format` nem futtatható ebben a
  sandboxban (a `prisma` CLI a schema-engine bináris letöltésekor
  `403 Forbidden`-nel bukik - hálózati korlátozás) - a séma és a
  migráció helyette kézi átvizsgálással lett ellenőrizve (mezőnkénti
  egyeztetés a `schema.prisma` és a migráció SQL-je között).
- Checkpoint 6: a `nest build` (teljes production build) ebben a
  sandboxban `EPERM: operation not permitted, unlink`-kel bukik a meglévő
  `apps/api/dist/` könyvtár egyes fájljainál - ez egy, a projekt korábbi
  checkpointjaiban is dokumentált mount/jogosultsági sajátosság (lásd a
  `dist.discard-*` könyvtárakat), NEM a checkpoint 6 kódjából ered. A
  `tsc --noEmit` (amit ez a checkpoint minden lépés után lefuttatott) a
  TELJES típusellenőrzést elvégzi enélkül, és 0 új hibát talált a
  checkpoint 6 kódjában a már meglévő, Prisma-generálási hiányból eredő
  159 alap-hibához képest.

## Checkpoint 8: valódi alkalmazásszintű PostgreSQL-tesztek és release-evidence deploy integráció

Munkaterület-izoláció: ez a checkpoint egy KÜLÖN git worktree-ben készült
(`/tmp/acropora-os-inventory-checkpoint-8`, a `feat/inventory-consistency-hardening`
ágból, `38ea010`-ról indulva), mert a live-mounted fő munkamappa eközben
szándékosan a `feat/field-service-mobile-foundation` ágon dolgozott
(párhuzamos, független munkafolyamat). A fő munkamappát ez a checkpoint
egyáltalán nem érintette - lásd a checkpoint elején lezajlott, a
felhasználó által jóváhagyott worktree-izolációs eljárást.

### A sandbox tényleges végrehajtási korlátai (őszinte helyzetkép)

Ebben a sandboxban nincs GitHub push-hitelesítés (nincs `gh` CLI, nincs
git credential helper; `git push --dry-run origin HEAD` `fatal: could not
read Username for 'https://github.com'`-tal bukik) - ezért ez a
checkpoint NEM tudta elindítani vagy megfigyelni a valódi GitHub Actions
CI-t. A `binaries.prisma.sh` proxyszintű 403-as blokkolása (lásd
checkpoint 7) is változatlanul fennáll - ellenőrizve újra, közvetlen
`curl`-lal és egy valódi `prisma validate` kísérlettel is, mindkettő
ugyanazt a `Failed to fetch sha256 checksum ... 403 Forbidden` hibát adta.

Emiatt ez a checkpoint alapvetően KÓD-ELŐKÉSZÍTŐ jellegű volt a CI/
release-oldali részeknél (5. rész kivételével, lásd lent) - a tényleges
GitHub Actions-futtatás és a `release-evidence-handoff.yml` valódi,
jóváhagyott lefuttatása egy, a repositoryhoz valódi jogosultsággal
rendelkező embertől (vagy egy erre képes jövőbeli sandboxtól) igényel
egy manuális lépést.

### Váratlan, de értékes felismerés: a tesztek futtathatósága pontosabban jellemezhető

A checkpoint 7 azt állította, hogy "egyetlen spec fájl sem futtatható,
mert a `tsc -p tsconfig.test.json` build maga bukik". Ez a checkpoint egy
FRISS `pnpm install`-lal (lásd lent) pontosított rajta: a `tsc` build
VALÓJÁBAN lefut és JS-t emittál annak ellenére, hogy 159 (api) / 42
(database) típushiba van - a `tsc` alapértelmezetten nem állítja le az
emittálást hibák esetén (`noEmitOnError` nincs bekapcsolva). A tényleges,
pontos blokkoló ok NEM a tsc build, hanem az, hogy `@prisma/client`
(generálás - azaz `prisma generate` - nélkül) nem tartalmaz valódi
`.prisma/client` futásidejű modult, ezért bármely teszt, ami (közvetlenül
vagy közvetve, pl. `@acropora/database`-en keresztül) importálja
`@prisma/client`-et, futásidőben `SyntaxError: Named export 'PrismaClient'
not found`-dal bukik - pontosan az a hiba, amit `apps/api/Dockerfile`
saját, bőséges kommentjei is dokumentálnak.

Ennek a pontosításnak köszönhetően kiderült: egy `@acropora/database`-től
FÜGGETLEN spec fájl VALÓBAN lefuttatható ebben a sandboxban, valódi
`node --test`-tel, valódi kimenettel. Lásd az 5. részt.

### 3-4. rész: PostgreSQL 16 migrációs lánc

Valódi PostgreSQL 16.14 szerver (`embedded-postgres@16.14.0-beta.17`,
127.0.0.1:55436, teljesen egyszer használatos, sosem érintette a valós
`DATABASE_URL`-t) - a teljes 31 migrációs mappa (a checkpoint 8 saját,
új `20260730090000_harden_release_evidence_provenance` mappájával együtt)
lefutott egy üres adatbázison: **31/31 OK**, 58 tábla, minden várt enum
érték jelen van. Izoláció: külön port, külön, egyszer használatos
adatkönyvtár (`/tmp/pgtest16/data-pg16-v2`), a futtatás után törölve.
Cleanup: `pg.stop()` + `rm -rf` az adatkönyvtáron.

`prisma generate`/`format`/`validate`: újra megkísérelve, változatlanul
403 Forbidden a `binaries.prisma.sh`-n - lásd fent.

A checkpoint 7 saját PostgreSQL 18.4 eredménye TOVÁBBRA IS érvényes,
kiegészítő kompatibilitási bizonyítékként, változatlan státusszal - nem
lett törölve vagy leminősítve.

### 5. rész: valódi unit tesztek

Egy friss `npm install pnpm@10.34.5` + `pnpm install --frozen-lockfile
--store-dir /tmp/pnpm-store-checkpoint8` (a `.pnpm-store`-ba írt szimlink
ugyanabba a mount-szintű EPERM-be ütközött, mint a git lock fájlok -
külön store-dir-rel megkerülve) telepítette a workspace függőségeit ebben
a worktree-ben. `packages/types` (nincs Prisma-függősége) és
`packages/database` (van, de a `tsc` rész külön lefut a `prisma
generate`-től) mindkettő lebuildelve sima `tsc -p tsconfig.json`-nal.

A teljes, meglévő `apps/api` teszt-lista (79 spec fájl, a `package.json`
`test` szkriptjéből) ténylegesen lefuttatva `node --test`-tel:
**191 teszt, 25 suite, 129 sikeres, 62 sikertelen.** A 62 sikertelen
MINDEGYIKE ugyanarra az egyetlen, pontosan azonosított okra vezethető
vissza: `@prisma/client` hiányzó, generálás nélküli futásidejű modulja
(lásd fent) - nem logikai hiba, nem regresszió, nem lazított feltétel.
Egyetlen assert sem lett enyhítve, mert egyetlen valódi assertion-hibát
sem találtunk - minden bukás importálási/modulbetöltési hiba volt,
még a teszt kódjának lefutása előtt.

Ez alól az egyetlen kivétel a checkpoint 8 saját, új
`common/release-info.util.spec.ts` fájlja (nincs `@acropora/database`
függősége) - ez VALÓBAN, teljes egészében lefutott: **8/8 teszt sikeres**,
valódi `node --test` kimenettel.

A checkpoint eredeti listája (inventory reconciliation, historical order
audit, movement writer, repair util/repository/service/controller,
health/diagnostics, activation-readiness, ReleaseEvidence-integráció)
KIVÉTEL NÉLKÜL `@acropora/database`-től függ, ezért ezek a konkrét
suite-ok NEM futtathatók le ebben a sandboxban - pontosan ugyanazon ok
miatt, mint a checkpoint 7-ben, csak most pontosabban jellemezve.

### 6-7. rész: 76d8c80 alkalmazásszintű integrációs teszt és a repair konkurenciateszt

NEM futtatható ebben a sandboxban - mindkettő valódi, generált
`@prisma/client`-et igényel futásidőben (a repository-kód ténylegesen
`PrismaClient`-et importál és Prisma tranzakciókat/advisory lockokat
használ), ami a fent dokumentált, kategorikus blokkoló miatt ehelyütt
lehetetlen. A checkpoint 7 raw pg-driveres advisory-lock bizonyítéka
VÁLTOZATLANUL NEM helyettesíti ezt - lásd a felhasználó saját, e
checkpointhoz fűzött minősítését. Mindkét teszt VALÓDI, generált
Prisma-klienssel, GitHub Actions CI-ban vagy egy ellenőrzött fejlesztői
gépen futtatandó le - ehhez a meglévő `ci.yml` `verify-db` job-ja (2026-10-29
előtt a `verify`) már eleve tartalmazza a szükséges lépéseket (`pnpm --filter @acropora/api
test:integration`, ami lefuttatja a 76d8c80 tesztet valódi
`postgres:16-alpine`-on).

### 8. rész: ReleaseEvidence hitelesség-modell szigorítása

Új migráció: `20260730090000_harden_release_evidence_provenance` - négy
új, kötelező mező a `ReleaseEvidence` táblán: `repository`,
`workflowName`, `jobName`, `triggerEvent`, mindegyik GitHub Actions saját,
a job kódja által felül nem írható kontextuskifejezéséből
(`github.repository`/`github.workflow`/`github.job`/`github.event_name`)
töltve ki - lásd `ci.yml` "Record release evidence" lépését. A
`record-release-evidence.ts` mind a négyet KÖTELEZŐVÉ tette (nincs
alapértelmezett érték egyikhez sem sem).

A jelenlegi folyamat pontos leírása: a `verify-db` job (2026-10-29 előtt a
`verify`, ezért a régebbi sorok `jobName` mezője `verify`) saját, egyszer
használatos `postgres:16-alpine` service konténerében fut a teszt, majd a
"Record release evidence" lépés ugyanabba az egyszer használatos
adatbázisba ír egy sort - a job végén ez az adatbázis megsemmisül. Ez a
sor NEM érhető el a production `/health/inventory/activation-readiness`
számára (az a PRODUCTION saját adatbázisát kérdezi le, ami egy teljesen
más Postgres-példány). Ez a rés - amit a checkpoint 7 már dokumentált -
VÁLTOZATLANUL fennáll; a 10. rész `release-evidence-handoff.yml`-je egy
ELŐKÉSZÍTETT (nem lefuttatott) tervet ad a lezárására.

Új, a `ci.yml` "Record release evidence" lépésén hozzáadott védelem: a
lépés `if:`-je mostantól kihagyja magát fork-eredetű pull_requestnél
(`github.event.pull_request.head.repo.full_name != github.repository`) -
defense-in-depth, mivel ma ez a lépés amúgy is csak a CI saját, egyszer
használatos adatbázisába ír.

### 9. rész: RELEASE_COMMIT_SHA build-time integráció

`apps/api/Dockerfile`: új `RELEASE_COMMIT_SHA` build ARG (alapértelmezett
üres string - a hiánya NEM hiba, hanem NOT_CONFIGURED-ot eredményez), a
`runner` stage-ben újra deklarálva és VALÓDI environment változóként
beégetve (`ENV RELEASE_COMMIT_SHA=${RELEASE_COMMIT_SHA}`), egy build-time
formátumellenőrzéssel (`grep -Eq '^[0-9a-f]{40}$'`) - egy hibás/hamis
érték BUKTATJA a buildet, egy ÜRES érték átmegy (mert az "nincs
beállítva" jogos állapot marad). `apps/api/src/common/release-info.util.ts`
saját `currentReleaseCommitSha()`-ja is ugyanezt a mintát (40 karakteres,
kisbetűs hex) validálja futásidőben, és egy hibás értéket NULL-ként kezel
(nem különálló hibaállapotként) - ez pontosan az elvárt "hibás érték
elutasítva" viselkedés.

`.github/workflows/ci.yml`: mindhárom releváns Docker build lépés
(`docker-build-scan`/api mátrix-ág, `docker-smoke-test` mindkét
buildje) mostantól átadja `--build-arg RELEASE_COMMIT_SHA=${{ github.sha
}}`-t, plusz egy új `docker inspect`-alapú ellenőrzés a
`docker-smoke-test` jobban, ami VALÓBAN összeveti a lebuildelt image-be
sütött értéket `github.sha`-val (nem csak feltételezi, hogy működik).

### 10. rész: CI → release/deploy evidence handoff

Új fájl: `.github/workflows/release-evidence-handoff.yml` - kizárólag
`workflow_dispatch`-csel indítható (nincs `push`/`pull_request` trigger),
egyetlen jobbal, ami egy `environment: production-release-evidence`
GitHub Environment-hez van kötve (ez maga - required reviewer, branch
restriction - a GitHub repo Settings-jében állítandó be, NEM ebből a
YAML-ból). A job: (1) valódi PostgreSQL 16 service konténerrel újra
lefuttatja a 76d8c80 integrációs suite-ot a pontos vizsgált commitra;
(2) csak VALÓDI, 0-ás kilépőkóddal záruló siker esetén ír SUCCESS
evidence-t egy production-scoped `DATABASE_URL` secret-tel (a secret NEM
lett létrehozva, kérve vagy felhasználva - csak a névvel hivatkozva:
`PRODUCTION_RELEASE_EVIDENCE_DATABASE_URL`); (3) sikertelen futásnál egy
KÜLÖN, kizárólagos lépés FAILURE evidence-t ír, sosem ugyanaz a lépés,
ami SUCCESS-t is írhatna; (4) a production migrációs állapotot
`prisma migrate status`-szal ELLENŐRZI (nem alkalmazza) az evidence-írás
előtt. A fájl alján részletes, manuális beüzemelési útmutató (5 lépés) -
egyike sem lett elvégezve ebből a sandboxból.

### 11. rész: activation-readiness szigorítása

`stock-diagnostics.thresholds.ts`: új konstansok -
`REQUIRED_DATABASE_ENGINE`/`REQUIRED_DATABASE_ENGINE_MAJOR_VERSION_PREFIX`
("postgres"/"16"), `EXPECTED_RELEASE_EVIDENCE_REPOSITORY`
("KratoBal/acropora-os", env-override-olható),
`TRUSTED_RELEASE_EVIDENCE_TRIGGER_EVENTS` (`push`, `workflow_dispatch` -
`pull_request`/`pull_request_target` szándékosan kizárva).

`stock-diagnostics.service.ts::activationReadiness()`: egy pontos
commitra talált, nem túl régi SUCCESS sor MOST MÁR csak akkor elég, ha
EGYSZERRE igaz: van `workflowRunId`; `repository` egyezik az elvárttal;
`triggerEvent` megbízható; `databaseEngine`/`databaseEngineVersion`
PostgreSQL 16. Minden megsértett feltétel KÜLÖN, konkrét blokkoló okot ad
hozzá (nem egy generikus "invalid evidence" üzenetet) - lásd a
`authenticityViolations` tömböt. A raw advisory-lock primitívum
bizonyítéka (checkpoint 7) ÖNMAGÁBAN továbbra sem tudja feloldani ezt a
kaput - ehhez a fenti VALAMENNYI mezőnek pontosan egyeznie kell egy
valódi CI/release-futásból származó sorral.

A gate a checkpoint 8 végén is BLOCKED marad (nincs `RELEASE_COMMIT_SHA`
beállítva ebben a sandboxban, és nincs semmilyen valódi evidence-sor sem
egy éles adatbázisban).

### 12. rész: ESTABLISH_CONTROLLED_BASELINE

A user által megfogalmazott előfeltétel-lista (Prisma generate/format/
validate siker; PostgreSQL 16 migrációs lánc siker; valódi unit suite
siker; 76d8c80 alkalmazásszintű teszt siker; repair konkurenciateszt
siker; release-evidence útvonal demonstrálva legalább CI/release
környezetben; stabil RELEASE_COMMIT_SHA szerződés) EGYIKE sem teljesül
maradéktalanul ebben a checkpointban (a Prisma generate/format/validate
kategorikusan blokkolt; a 76d8c80 és a repair konkurenciateszt nem
futtatható; a release-evidence útvonal csak KÓDSZINTEN készült el,
ténylegesen NEM lett demonstrálva egyetlen valódi CI-futásban sem, mivel
ez a sandbox nem tud GitHub Actions-t indítani). A baseline C ezért
TOVÁBBRA IS csak dokumentált terv marad - nincs implementálva.

### Ismert, nyitott kockázatok

- A `release-evidence-handoff.yml` VALÓS lefuttatásához a felhasználónak
  saját kézzel kell beállítania a GitHub Environment-et, a required
  reviewer-t és a `PRODUCTION_RELEASE_EVIDENCE_DATABASE_URL` secretet -
  ezek egyike sincs kész.
- A 76d8c80 és a repair konkurenciateszt éles, alkalmazásszintű futtatása
  továbbra is csak a valódi GitHub Actions CI-ban vagy egy fejlesztői
  gépen történhet meg - ez a checkpoint ezt nem tudta elvégezni.
- `EXPECTED_RELEASE_EVIDENCE_REPOSITORY` alapértéke ("KratoBal/acropora-os")
  a `git remote -v` kimenetéből lett levezetve ebben a sandboxban -
  érdemes megerősíteni, hogy ez pontosan egyezik a GitHub-on tényleg
  használt repository slug-gal.

## Checkpoint 9: valódi Prisma/PostgreSQL CI bizonyíték és release-evidence handoff demonstráció (részleges)

Ugyanabban a git worktree-ben folytatva (`/tmp/acropora-os-inventory-checkpoint-8`,
mert az már a helyes ágon, a helyes commiton állt - nem volt szükség új
worktree létrehozására). A fő munkamappa (`feat/field-service-mobile-foundation`,
HEAD `70ef401`) ellenőrizve, változatlan maradt.

**Fontos strukturális felismerés:** ez a worktree ugyanazt a git object
store-t osztja a fő munkamappával (linked worktree) - ezért a
`feat/inventory-consistency-hardening` ág ÚJ commitjai a fő munkamappából
(a felhasználó valós, szinkronizált `Documents/acropora-os` mappájából)
azonnal láthatók lettek, bundle vagy fájlmásolás nélkül (ellenőrizve:
`git log feat/inventory-consistency-hardening` a fő munkamappából
azonnal mutatta a checkpoint 8 commitjait).

### A legfontosabb szabály ŐSZINTE státusza

**Ez a checkpoint NEM felel meg a kimondott legfontosabb szabálynak.** A
sandboxban továbbra sincs GitHub push-hitelesítés (`gh` CLI hiányzik, nincs
credential helper, `git push --dry-run` `could not read Username`-mel
bukik - újra ellenőrizve, változatlan), ezért:

- nem tudtam GitHub Actionst indítani;
- nem tudok run ID-t mutatni;
- a `binaries.prisma.sh` továbbra is 403-mal blokkolt (újra ellenőrizve),
  ezért `prisma generate` itt sem futtatható;
- nincs `docker` a sandboxban, ezért a 9. rész image-buildje sem
  futtatható itt.

Emiatt a 3-6., 8-9. részek "ténylegesen fusson" követelménye NEM
teljesült ebben a munkamenetben - ezeket egy valódi push + GitHub Actions
futtatás nélkül nem lehet becsületesen "sikeresnek" nyilvánítani, és ez a
jelentés nem is állítja ezt.

### Amit ehelyett ténylegesen elvégeztem: célzott, valós kódszintű javítások

A checkpoint 8 kódjának újraátvizsgálásával három konkrét, valós rést
találtam és javítottam - mindegyiket statikusan (tsc --noEmit: 159 alap-
hiba, 0 új) és ahol lehetett, valós PostgreSQL 16-tal is ellenőriztem:

1. **Géppel lekérdezett PostgreSQL-verzió.** A `databaseEngineVersion`
   eddig egy kézzel beírt `"16-alpine"` sztring volt `ci.yml`-ben és
   `release-evidence-handoff.yml`-ben - ez elvben elszakadhatna a
   ténylegesen futó konténer valódi verziójától. Mindkét workflow most
   `psql -tAc "SHOW server_version;"`-vel LEKÉRDEZI a valós szervertől.
   A pontos `SHOW server_version;` szintaxist egy valós, ebben a
   sandboxban futtatott PostgreSQL 16.14 (embedded-postgres) ellen
   ellenőriztem - a lekérdezés helyesen `"16.14"`-et ad vissza.
2. **Ellentmondó SUCCESS/FAILURE evidence felismerése.** Egy GitHub
   Actions `run_id` újrafuttatás (retry) esetén is állandó marad - ezért
   elvben ugyanahhoz a workflowRunId-hoz tartozhat egy korábbi FAILURE ÉS
   egy későbbi SUCCESS sor (vagy fordítva). Az eddigi
   `findLatestConcurrencyTestEvidence` csak a SUCCESS oldalt látta, egy
   esetleges ellentmondó FAILURE sorról nem tudott. Új
   `findContradictingFailureForWorkflowRun` repository-metódus + az
   `activationReadiness()`-ben egy külön ellenőrzés: ha UGYANAHHOZ a
   workflowRunId-hoz FAILURE sor is tartozik, a gate NOT_DEMONSTRATED
   marad, függetlenül attól, hogy a SUCCESS sor minden más feltételnek
   megfelelne.
3. **testSuite tartalom-ellenőrzés.** Eddig a `testSuite` mező tárolva
   volt, de sosem lett ellenőrizve - egy másik/hiányos suite-ra rögzített
   SUCCESS elméletileg feloldhatta volna a kaput. Új
   `EXPECTED_TEST_SUITE_SUBSTRING` küszöbérték + ellenőrzés.
4. **`workflow_dispatch` input-mentesség megerősítése.** A
   `release-evidence-handoff.yml`-nek explicit módon NINCS `inputs:`
   blokkja - dokumentálva, hogy ez szándékos: semmi nem írható felül egy
   dispatch inputtal.

Mind a négy változtatás `tsc --noEmit`-tel statikusan ellenőrizve (159
alaphiba, 0 új). A `stock-diagnostics.service.spec.ts`-hez három új teszt
készült (testSuite-eltérés, ellentmondó FAILURE, nem-ellentmondó eset) -
ÍRVA és statikusan típusellenőrizve, de FUTTATVA NEM lettek, ugyanazon,
korábban dokumentált `@prisma/client` futásidejű blokkoló miatt, ami
minden más, `@acropora/database`-től függő specet is érint ebben a
sandboxban.

### A teljes 79 spec fájlos suite és a 76d8c80/repair konkurenciateszt

Nem futott újra ebben a checkpointban (a checkpoint 8-as futtatás óta nem
változott a Prisma-generálási helyzet, és a checkpoint 8-ban dokumentált
191/129/62-es eredmény pontossága nem évült el, de újbóli, valódi
generált klienssel való futtatás - ahogy a felhasználó 2. minősítése is
mondja - továbbra sincs bizonyítva).

### Handoff demonstráció (8. rész)

NEM végezhető el ebben a sandboxban: a `record-release-evidence.ts` script
maga is `@prisma/client`-et importál a fájl tetején - már ez az import
lefagyasztja a scriptet a generálás hiánya miatt, mielőtt bármilyen
validációs logika lefutna. Emiatt MÉG egy nem-production céladatbázis
elleni helyi szimuláció sem végezhető el itt.

### Docker/RELEASE_COMMIT_SHA (9. rész)

NEM végezhető el: nincs `docker` parancs ebben a sandboxban. A checkpoint
8-ban elkészült Dockerfile/ci.yml-kód változatlanul készen áll, de a
tényleges image-build és `docker inspect` ellenőrzés egy valódi GitHub
Actions futtatást (vagy egy Dockerrel rendelkező fejlesztői gépet)
igényel.

### Pontos parancssor a felhasználónak a valódi CI-futtatáshoz

Mivel ez a worktree UGYANAZT a git object store-t osztja a felhasználó
valós, szinkronizált `Documents/acropora-os` mappájával, a checkpoint 8-9
összes commitja MÁR most is látható onnan (nincs szükség bundle-re vagy
fájlmásolásra) - csak push kell, amihez ennek a sandboxnak nincs
jogosultsága. A felhasználó saját termináljából, a valós mappából:

```
cd ~/Documents/acropora-os
git fetch origin
git log feat/inventory-consistency-hardening --oneline -12   # ellenőrzés: 0c6ab2f és az új checkpoint-9 commitok látszanak-e
git push origin feat/inventory-consistency-hardening
```

Ezután a GitHub Actions felületén (`Actions` fül) a `CI` workflow
automatikusan lefut a push-ra - ennek `run_id`-ját és eredményét kell
visszaadni ehhez a beszélgetéshez, hogy a checkpoint ténylegesen
lezárható legyen a "legfontosabb szabály" szerint. A
`release-evidence-handoff.yml` ezután kézzel indítható a GitHub Actions
"Run workflow" gombjával (csak a `production-release-evidence`
Environment beállítása - required reviewer, `PRODUCTION_RELEASE_EVIDENCE_DATABASE_URL`
secret - után, lásd a fájl saját záró kommentjeit).

### Activation-readiness záró állapota

BLOCKED marad - nincs `RELEASE_COMMIT_SHA` ebben a sandboxban, és nincs
semmilyen valódi evidence-sor egyetlen adatbázisban sem (sem CI-ban, sem
productionben).

### ESTABLISH_CONTROLLED_BASELINE

Előfeltételei továbbra sem teljesülnek - a Prisma generate, a valódi
alkalmazásszintű tesztek és a release-evidence útvonal egyike sem lett
ténylegesen demonstrálva egy valódi futtatásban. Dokumentált terv marad.

## UNAS-ból fizikailag törölt rendelések: reconciliation és készlet-visszaforgatás

Ág: `fix/unas-deleted-order-reconciliation`. Ez a szakasz egy konkrét,
éles készletkonzisztencia-hibát javít: ha egy UNAS-rendelést valaki
**fizikailag törölt** a UNAS admin felületén (nem sztornózott), a
rendelés az Acropora OS-ben aktív maradt, és a korábban levont készlet
sosem került vissza.

### Gyökérok

Az inkrementális import (`UnasOrderSyncRepository.apply`) kizárólag a
UNAS `getOrder` válaszában ténylegesen megjelenő rendeléseken iterál. Egy
fizikailag törölt rendelés egyszerűen eltűnik ebből a válaszból - sosem
éri el a meglévő `targetOut=0` sztornó-ágat, mert az egy adott rendelésre
csak akkor fut le, ha az a rendelés egyáltalán szerepel a feldolgozandó
listában. Az egyedi "Rendelés frissítése" gomb
(`UnasOrderSyncService.refreshOrder`) korábban ezt egyszerűen egy
generikus 404-re fordította (`getOrderByKey` → `null` → `NotFoundException`),
reconciliation nélkül.

### Miért NEM elég a lista-válaszból hiányzás

Az UNAS API-nak számos módja van arra, hogy egy rendelés NEM szerepeljen
egy adott `getOrder` batch-válaszban anélkül, hogy fizikailag törölve
lenne: hálózati hiba, timeout, hitelesítési hiba (401/403), rate limit
(429), 5xx, hibásan formázott/váratlan válasz, üres inkrementális ablak,
lapozási hiba. Egyik eset sem bizonyítja a törlést - ezért a törlés
KIZÁRÓLAG egy **célzott, `Key` szerinti, EGYETLEN rendelésre irányuló**
lekérdezés EGYÉRTELMŰ, jól formázott, "nincs ilyen rendelés" válaszából
állapítható meg, és csak akkor, ha a rendelés helyben MÁR létezik.

`UnasApiClient.getOrderByKey(token, key)` ezt a megkülönböztetést a
visszatérési érték szintjén kényszeríti ki: `null` KIZÁRÓLAG egy
jólformázott, 200-as válaszra jön, ami genuinely nem tartalmazza a
keresett `Key`-t; minden más kimenet (hálózat/timeout/401/403/429/5xx/
hibás XML/váratlan alak) `UnasApiError`-t dob egy zárt `UnasApiErrorCode`
értékkel - sosem `null`-t. `UnasOrderSyncService.refreshOrder` csak a
`null` ágon indítja el a törlés-reconciliation-t; minden dobott hiba
egyszerűen továbbterjed, a rendelés és a készlet érintetlen marad. Az
automatikus háttérellenőrző worker (lásd lentebb) ugyanígy: egy dobott
hiba SOSEM számít törlésnek, csak a következő próbálkozás időpontját
tolja el backoff-fal.

### UNAS Key vs Id

A hivatalos UNAS API-dokumentáció (`megrendelesek-adatszerkezet`) szerint
a **Key** újra kiosztható egy korábban törölt rendelés után ("Korábban
törölt rendelés azonosítóját újra kioszthatjuk!"), az **Id** viszont a
rendelés valódi, stabil, soha nem újrafelhasznált azonosítója (csak
lekérdezésre használható, `setOrder`-nél nem). Ez azt jelenti, hogy a
`Key` önmagában NEM alkalmas egy törölt rendelés hosszú távú, biztonságos
azonosítására: ha egy UNAS-felhasználó ugyanazt a Key-t egy vadonatúj
rendeléshez rendeli hozzá, egy pusztán Key-alapú `ExternalReference`
összefüggés tévesen a régi, már törölt rendeléshez kötné az új adatokat.

Emiatt a `SalesOrder` -> UNAS összefüggés elsődleges kulcsa mostantól az
`Id` (`ExternalReference.externalId`), a `Key` pedig külön,
`ExternalReference.externalKey` mezőben marad meg (ez korábban is
létezett, csak eddig ugyanazt az értéket - a Key-t - tárolta mindkét
mezőben). Visszamenőleges kompatibilitás: `findExternalReferenceForOrder`
elsőként az `Id` szerint keres; ha nincs találat, egy **lazy backfill**
ágon a régi, Key-alapú `externalId` bejegyzést nézi meg - de KIZÁRÓLAG
akkor fogadja el találatnak, ha a hozzá kapcsolt `SalesOrder` MÉG NEM
`unasDeletedAt` (azaz nem lett fizikailag törölve). Ha talál egyezést, a
sor `externalId`-ját opportunistikusan frissíti a friss `Id`-ra. Ez
strukturálisan kizárja, hogy egy újra kiosztott Key valaha átfedésbe
kerüljön egy megőrzött, törölt renddeléssel: egy törölt rendelés Key-e a
fallback-ágban eleve nem egyezhet (a `unasDeletedAt` guard miatt), tehát
az új UNAS-rendelés mindig önálló, új helyi `SalesOrder`-ként jön létre,
nincs egyedi kulcs-ütközés és nincs téves készlet-delta. Nincs szükség
külön batch-migrációs szkriptre - a backfill magától, olvasás közben
történik meg minden érintett meglévő rendelésnél.

### A rendelés sosem törlődik fizikailag - `unasDeletedAt`

A `SalesOrderStatus` enum szándékosan NEM kapott új értéket (pl.
"DELETED") - ez összekeverné egy legitim UNAS-sztornót (`close_fault` ->
`CANCELLED`) egy fizikai törléssel minden meglévő, kimerítő
status-switch/UI-címke-map helyen. Ehelyett egy additív
`unasDeletedAt: DateTime?` oszlop szolgál egyszerre jelzőként (jelenléte
= fizikailag törölve a UNAS-ból) ÉS felismerési időbélyegként. A rendelés
`status`-a a reconciliation során `CANCELLED`-re vált (ugyanaz, mint egy
sztornó), de a UI-n külön, jól látható "Törölve a UNAS-ban (dátum)"
jelvényt kap, és a manuális frissítés eredménye is külön üzenetet mutat -
sosem keverve össze egy hétköznapi sztornóval. A rendelés sorai, korábbi
készletmozgásai és teljes története VÁLTOZATLANUL megmaradnak - nincs
`delete`/`deleteMany` hívás egyetlen érintett táblán sem.

### Készlet-visszaforgatás: a meglévő delta-motor újrahasználata

A törlés-reconciliation (`UnasOrderSyncRepository.reconcileDeletedOrder`)
NEM vezet be új készletkönyvelési logikát - pontosan ugyanazt a
`applyOrderStockDelta`/`targetOut` mechanizmust hívja, amit egy legitim
UNAS-sztornó is használ, `targetOut: new Map()` (minden korábban könyvelt
variáns célja nulla) paraméterrel. Mivel a könyvelt mennyiség mindig a
ledgerből (`computeBookedOutAndGeneration`) számolódik újra, ez a hívás
automatikusan, extra esetkezelés nélkül helyesen kezeli:

- a még semmit vissza nem adott rendelést (a teljes kint lévő mennyiség
  egy `RETURN_IN`-ként visszaáll);
- a korábbi szerkesztéssel már részben visszaadott rendelést (csak a
  ténylegesen még kint lévő maradék megy vissza);
- a már korábban sztornózott/nulla nettójú rendelést (nincs új mozgás,
  `alreadyReconciled`/`reversed: false`-hoz hasonló no-op).

A hívás a meglévő `lockUnasOrder` (`pg_advisory_xact_lock`) alá esik, egy
`Serializable` tranzakcióban, `retryOnSerializationConflict`-tal
csomagolva - ugyanaz a minta, mint minden más UNAS-rendelés-mutáció ebben
a fájlban. Egy `unasDeletedAt` már beállított rendelésre a hívás azonnal
`{ reversed: false, alreadyReconciled: true }`-t ad vissza, ÚJRA lefutás
vagy párhuzamos hívás nélkül - ez zárja ki a kétszeres visszaforgatást
akár egy ismételt manuális frissítésből, akár egy ugyanarra a rendelésre
egyszerre futó automatikus ellenőrzésből.

### Egyedi rendelésfrissítés: NOT_FOUND kezelése

`UnasOrderSyncService.refreshOrder` NOT_FOUND ága immár nem dob generikus
404-et: meghívja `reconcileDeletedOrder`-t, majd visszaadja a (immár
`unasDeletedAt`-jelölt) friss rendelésdetailt. A UI (`webshop-order-
detail-page.tsx`) ezt egy külön, jól megkülönböztethető figyelmeztető
üzenettel jelzi ("A rendelést törölték a UNAS-ban" + a visszaforgatás
ténye + a felismerés időpontja), a rendelés fejlécén pedig egy tartós
jelvény ("Törölve a UNAS-ban (dátum)") látszik, amíg a rendelés létezik -
a rendelés sosem tűnik el vagy törlődik a felületről.

### Automatikus háttérellenőrző worker

Az egyedi frissítés csak akkor old fel egy törlést, ha valaki ténylegesen
rákattint - ha egy törölt rendelést senki nem frissít kézzel, és az
sosem kerül elő újra egy inkrementális ablakban (mert végleg eltűnt),
készlet-eltérés maradhatna korlátlan ideig. Erre épült egy korlátozott,
kötegelt, alapból KIKAPCSOLT háttérellenőrző:

- `unas-order-deletion-reconciliation.repository.ts` - `claimBatch`
  ugyanazt a `FOR UPDATE SKIP LOCKED` + lease claim mintát használja, mint
  `UnasStockSyncOutboxRepository`, de közvetlenül a `SalesOrder` saját
  `unasExistenceCheck*` oszlopai ellen (nincs külön dedikált queue-tábla).
  Csak `channel='UNAS'`, `unasDeletedAt IS NULL`, nem-terminális
  (`status NOT IN ('CANCELLED','COMPLETED')`) rendelést claimel - sosem
  vizsgál újra egy már lezárt vagy már reconciliált rendelést, és sosem
  fut le a teljes rendeléstörténeten egyszerre.
- `unas-order-deletion-reconciliation.service.ts` - soronként: ha nincs
  feloldható UNAS Key, kihagyja (UNAS-hívás nélkül); ha a célzott
  `getOrderByKey` a rendelést megtalálja, csak a következő ellenőrzés
  időpontját tolja el (`recheckIntervalMs`, alapból 24 óra - ritka esemény
  elleni védőháló, nem az inkrementális szinkron helyettesítője); ha
  egyértelmű NOT_FOUND-ot ad, a PONTOSAN UGYANAZT a
  `reconcileDeletedOrder`-t hívja, amit a manuális frissítés is használ;
  ha a hívás bármilyen hibát dob, a próbálkozás átmenetinek számít,
  exponenciális backoff-fal (`computeReconciliationBackoffMs`) újra
  ütemeződik, a rendelés és a készlet érintetlen marad.
- `unas-order-deletion-reconciliation.scheduler.ts` - önütemező poller
  (`setTimeout(...).unref()`), pontosan ugyanaz a minta, mint
  `UnasStockSyncOutboxScheduler`; a `runOnce()` metódust az időzített
  ciklus ÉS egy admin "futtasd most" végpont is ugyanúgy hívja
  (`POST /orders/unas/deletion-reconciliation/run`,
  `PERMISSIONS.ORDERS_MANAGE`; állapot: `GET
/orders/unas/deletion-reconciliation/status`, `PERMISSIONS.ORDERS_VIEW`).

**Feature flag, alapból kikapcsolva**: `UNAS_ORDER_DELETION_RECONCILIATION_ENABLED`
(alapérték `false`) - üzleti szabály szerint minden új automatizálás
alapból ki van kapcsolva. Amíg ez `false`, a `runOnce()` azonnal
`"DISABLED"`-t ad vissza, a claim SQL egyszer sem fut le. További
paraméterek (`.env.example`): `..._INTERVAL_MINUTES=30`,
`..._STARTUP_DELAY_SECONDS=60`, `..._BATCH_SIZE=10` (kicsi és óvatos,
mert ugyanazt az óránkénti UNAS API-limitet osztja meg minden más
UNAS-hívással - lásd `unas.hu/tudastar/api/limitaciok`),
`..._LEASE_SECONDS=120`, `..._RECHECK_HOURS=24`,
`..._BASE_BACKOFF_SECONDS=60`, `..._MAX_BACKOFF_MINUTES=60`.

### Konkurencia

Két egyidejű ellenőrzés (akár két worker-tick, akár egy worker-tick és
egy egyidejű manuális frissítés) sosem könyvelhet kétszer: a `claimBatch`
`FOR UPDATE SKIP LOCKED` miatt egyetlen rendelést sosem claimel két
worker-példány egyszerre; a `reconcileDeletedOrder` saját
`lockUnasOrder`+`Serializable` tranzakciója pedig ugyanígy szerializálja
a manuális frissítés és a worker közötti versenyt. Amelyik hívás másodikra
fut le, a `unasDeletedAt` mezőt már beállítva találja, és
`alreadyReconciled: true`-val, új mozgás nélkül tér vissza. Egy
tranzakció közbeni hiba esetén (pl. írási hiba a
`postInventoryMovement`-en belül) a TELJES tranzakció visszagördül -
sem a rendelés állapota, sem a készletmozgás nem marad félkész -, egy
későbbi retry pedig pontosan egyszeri, teljes helyreállítást eredményez
(ugyanaz a `retryOnSerializationConflict`+`Serializable` garancia, mint
minden más UNAS-rendelés-mutációnál ebben a fájlban).

### Tesztlefedettség

Lásd `unas-order-sync.repository.spec.ts` (`UnasOrderSyncRepository.
reconcileDeletedOrder` és `UNAS Key reuse after a physical deletion`
describe blokkok), `unas-order-sync.service.spec.ts`
(`UnasOrderSyncService.refreshOrder`), valamint a három új
`unas-order-deletion-reconciliation.*.spec.ts` fájl (repository/service/
scheduler). A teljes eset-lista (normál import, mennyiség-változás,
sor-törlés, hálózati/timeout/hitelesítési/rate-limit/5xx hiba sosem
törlés, üres inkrementális lap sosem törlés, ismeretlen helyi id sosem
nyúl készlethez, Key-újrafelhasználás, párhuzamos reconciliation,
tranzakciós hiba utáni biztonságos retry stb.) a PR-leírásban és a commit
üzenetében is fel van sorolva.

### Éles hiba helyreállítása

A már érintett, éles környezetben elakadt rendelés helyreállítási
lépéseit **külön dokumentum** írja le, szándékosan NEM ebben a
munkamenetben végrehajtva: lásd
`docs/RUNBOOK-UNAS-DELETED-ORDER-RECOVERY.md`.

## Beszállítói számla: a tételek utólagos javítása (2026-12-10)

A rögzített (`POSTED`) számla tételei utólag javíthatók, sztornó nélkül
(`POST /purchasing/invoices/:id/line-corrections`,
`PurchaseInvoiceCorrectionService`). Két művelet: egy nem kötött tétel
termékhez kötése (a teljes beérkezett mennyiség most vételeződik be) és egy
tétel beérkezett mennyiségének javítása (csak a KÜLÖNBSÉG mozog).

- A rögzítés készletmozgása érintetlen marad. A különbség KÜLÖN mozgás,
  `referenceType = "PurchaseInvoiceCorrection"`: több = `PURCHASE_RECEIPT`,
  kevesebb = `RETURN_OUT`. A mozgássor csak a nagyságot tárolja, az előjelet a
  típus adja, ezért nem `ADJUSTMENT` (abból az előjel nem volna visszafejthető).
- A UNAS felé a `postInventoryMovement` küld, ABSZOLÚT értékkel
  (`onHand - reserved`), tehát a javított mennyiség sosem megy ki elavultan.
- Az újonnan kötött tétel ára és beszállítója a termék
  `lastPurchaseNetPrice` / `preferredSupplierId` mezőjébe kerül, mint a
  rögzítésnél.
- A számla sztornója a rögzítés ÉS a javítások NETTÓ összegét veszi vissza egy
  `BESZSTORNO-` mozgással, és a javítás mozgásait `REVERSED`-re állítja. Olyan
  számlán is fut, amelynek a rögzítéskor egyetlen tétele sem volt kötött.
- Nem javítható: kötött tétel terméke (sztornó és új rögzítés kell), projekt-
  foglalású tétel mennyisége, csomagtermék, Product Master besorolás nélküli
  termék, visszavont számla. Az írás a számla sorzárja alatt, a látott
  `updatedAt`-ra megy (409 `STALE_WRITE`), mindent vagy semmit.

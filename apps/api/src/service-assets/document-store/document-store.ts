import { ServiceUnavailableException } from "@nestjs/common";

/**
 * A DOKUMENTUM-TÁROLÓ PORTJA: az a felület, amin át a szolgáltatás elér egy
 * eszközhöz tartozó fájlt, anélkül hogy tudná, hol van.
 *
 * MIÉRT PORT, ÉS MIÉRT NEM EGY KÖZVETLEN FÁJLMŰVELET: a tárolónak két
 * megvalósítása lesz, egy memóriabeli és egy fájlrendszeres, és a kettőnek
 * AZONOSAN kell viselkednie. Ha a hívó közvetlenül fájlt írna, a teszt-suite
 * minden eszköz-tesztje csatolt könyvtárat kívánna, és az egy új globális
 * előfeltétel lenne az egész csomagnak.
 *
 * A KULCS KÉT RÉSZBŐL ÁLL, és ez szándékos: a fájlrendszeres megvalósításnak
 * ellenőriznie kell, hogy az összerakott útvonal a gyökér ALATT marad. Egy
 * előre összefűzött szöveg ezt már nem engedné meg, mert a határ eltűnne benne.
 */
/**
 * KI A DOKUMENTUM GAZDAJA. ZART HALMAZ, NEM SZABAD SZOVEG.
 *
 * Egy szabad string mellett egy elgepeles UJ tulajdonost hozna letre a lemezen
 * (`worksheeet/...`), es az egyeztetes vagy elarvult fajlkent latna, vagy --
 * ami rosszabb -- egyaltalan nem latna, mert a bejaras csak az ismert
 * gyokereket jarja be. Egy nem letezo halmazbol nem lehet elgepelni.
 */
export const DOCUMENT_OWNERS = [
  "asset",
  "worksheet",
  "product",
  "service-job",
  "invoice",
  // a külső kimenő számla PDF-je (ExternalBillingDocument; OTP eBIZ, 2026-10-02)
  "external-invoice",
  // az Üzenetek csatolmánya (2. fázis, kártya 51d7aba0); ownerId: a beszélgetés
  "message",
  // az elhullási napló fényképe (kártya 115c9740); ownerId: a bejegyzés
  "mortality",
  "quote",
  // az üzemeltetési napló fénykép mezőinek képei (task os-uzemeltetesi-naplo, S2b); ownerId: a bejegyzés
  "operations-log",
  // a közös dokumentum-tár saját dokumentumai (t-20261204-dokumodell-tar, 2. lépés); ownerId és documentId: a dokumentum
  // azonosítója, mert egy saját dokumentumnak több gazdája is lehet
  "document",
  // az MPL napi zárásának feladójegyzéke (card 0588e52b); ownerId: a zárás
  "mpl-day-close",
] as const;
export type DocumentOwner = (typeof DOCUMENT_OWNERS)[number];

/**
 * A KULCS HAROM RESZBOL ALL, es a harmadik (a tulajdonos) 2026-09-03-tol van
 * benne. Elotte a tarolo csak eszkoz-dokumentumot ismert, es a fajta a
 * konyvtarnevben (`assets/`) allt -- vagyis a kodban SEHOL, csak egy
 * sztringben.
 *
 * A HATAR MEGMARADT: a fajlrendszeres megvalositas tovabbra is ellenorzi, hogy
 * az osszerakott utvonal a gyoker ALATT marad, es egy elore osszefuzott szoveg
 * ezt mar nem engedne meg.
 */
export interface DocumentKey {
  owner: DocumentOwner;
  ownerId: string;
  documentId: string;
}

/**
 * A TULAJDONOS KONYVTARNEVE A TAROLOBAN.
 *
 * Az `asset` -> `assets` lekepezes NEM kozmetika: ez a MAI elrendezes, es a
 * lemezen allo fajlok ezen az uton talalhatok. Aki atirja, a meglevo fajlokat
 * teszi lathatatlanna.
 *
 * TELJES LEKEPEZES, NEM TERNARIS, ES EZ MERT KULONBSEG. Az elozo alak
 * (`owner === "asset" ? "assets" : "worksheets"`) KET ertekre volt helyes, es
 * egy harmadik CSENDBEN a `worksheets` konyvtarba esett volna -- a fordito nem
 * szolt volna, mert a tipus tovabbra is `string`.
 *
 * Igy viszont a `Record<DocumentOwner, string>` HIANYZO KULCSOT jelez: aki uj
 * gazdat vesz fel a halmazba, forditasi hibat kap, amig ide is be nem irja.
 * A vedelem tehat nem egy szabaly, hanem a tipus alakja.
 */
const OWNER_DIRECTORIES: Record<DocumentOwner, string> = {
  asset: "assets",
  worksheet: "worksheets",
  product: "products",
  "service-job": "service-jobs",
  invoice: "invoices",
  "external-invoice": "external-invoices",
  message: "messages",
  mortality: "mortality",
  quote: "quotes",
  "operations-log": "operations-log",
  document: "documents",
  "mpl-day-close": "mpl-day-closes",
};

export function ownerDirectory(owner: DocumentOwner): string {
  return OWNER_DIRECTORIES[owner];
}

/**
 * A TÁROLÓ BEÁLLÍTOTTSÁGA. Három állapot, mert kettő nem elég: az a könyvtár,
 * amit senki nem csatolt, és az a könyvtár, ami ott van, de nem írható, KÉT
 * különböző hiba, és más oldja fel őket. Egy közös „nem működik" mindkettőt
 * ugyanahhoz az emberhez küldené.
 *
 * A `reason` mező azért kötelező a két hibás ágon, mert egy állapot, ami nem
 * mondja meg, MIT mért, ugyanolyan használhatatlan, mint egy típus nélküli
 * korlát: túléli a feltételt, ami létrehozta.
 */
export type DocumentStoreStatus =
  | { state: "ready" }
  | { state: "not-configured"; reason: string }
  | { state: "broken"; reason: string };

/**
 * THE STORE REFUSED A WRITE BECAUSE IT IS NOT READY (card 3e5e85d0; barracuda on #3057): a write into a root that is not the
 * marked volume (an unmounted mount point, a wrong or new volume) would land where the next redeploy takes it, or split the
 * documents across two volumes. A 503 with the store's own reason: a caller that does not catch it answers with a sentence,
 * and the callers whose outside step already happened (an invoice issued at Számlázz.hu) catch it and keep that step.
 */
export class DocumentStoreNotReadyError extends ServiceUnavailableException {
  constructor(
    readonly storeStatus: Exclude<DocumentStoreStatus, { state: "ready" }>,
  ) {
    super(
      `A dokumentumtár nem írható, a fájl nem került mentésre: ${storeStatus.reason}`,
    );
    this.name = "DocumentStoreNotReadyError";
  }
}

export interface DocumentStore {
  put(key: DocumentKey, bytes: Uint8Array): Promise<void>;
  get(key: DocumentKey): Promise<Uint8Array | null>;
  delete(key: DocumentKey): Promise<boolean>;
  describe(): Promise<DocumentStoreStatus>;

  /**
   * AMI A TÁROLÓBAN ÁLL, a hívó kulcs-listája nélkül.
   *
   * MIÉRT KELL, HA MINDEN FÁJLNAK VAN SORA: azért, mert épp ez az, amit nem
   * tudunk. A tábla `SUM("sizeBytes")` értéke és a tárolóban álló fájlok
   * halmaza két KÜLÖN mérés, és ha eltérnek, az önmagában lelet -- vagy egy
   * elárvult fájl (van fájl, nincs sor), vagy egy elveszett sor (van sor, nincs
   * fájl). A kettő MÁS teendő, és a különbségük nélkül egyik sem látszik.
   *
   * A VISSZAADOTT ALAK A KULCS, NEM AZ ÚTVONAL: a hívónak a `DocumentKey`-jel
   * kell összevetnie, és egy útvonalból visszafejteni a kulcsot ugyanaz a
   * törékeny lépés lenne, amit a kétrészes kulcs épp elkerül.
   *
   * FOLYAM, NEM TÖMB, ÉS EZ NEM ELŐRELÁTÁS, HANEM A MÉRÉS VÉDELME: ha egyszer
   * sok ezer fájl áll a köteten, egy mindent egyszerre visszaadó hívás magát az
   * összevetést tenné kockázattá -- épp azt a mérést, aminek a baj MEGTALÁLÁSA
   * a dolga. Egy mérőeszköz, ami elszáll a nagy bemeneten, akkor mond csődöt,
   * amikor a legnagyobb szükség lenne rá.
   *
   * A hívó dönti el, gyűjt-e: a `collectDocumentKeys` segéd egybe szedi, és a
   * neve kimondja, hogy mindent bent tart.
   */
  list(): AsyncIterable<DocumentKey>;

  /**
   * EGY FAJL MERETE A TAROLOBAN -- ES A METODUS SZANDEKOSAN ELHAGYHATO.
   *
   * MIERT KELL: a kvota a TABLABOL szamol (`SUM("sizeBytes")`), es a tarolo
   * tenyleges foglaltsagat ma senki nem meri. A kulcs-osszevetes megtalalja az
   * arva es a hianyzo fajlt, de NEM azt, aminek van sora ES van fajlja, csak
   * mas a merete -- egy csonka iras vagy egy felbeszakadt feltoltes pontosan
   * igy nez ki.
   *
   * MIERT ELHAGYHATO, ES EZ NEM KENYELEM: ha kotelezo lenne, minden jovobeli
   * megvalositasnak tudnia kellene meretet adni. Egy TAVOLI tarolonal a meret
   * kulon halozati keres fajlonkent -- draga, vagy egyaltalan nem elerheto. Az
   * elhagyhato alak megengedi, hogy a futtato KIMONDJA: ez a tarolo nem ad
   * meretet. Az nem ugyanaz, mint hogy nincs elteres.
   *
   * `null` VISSZATERES: a kulcs letezik a tarolo szerint, de a merete nem
   * allapithato meg. Ez megint MAS, mint a hianyzo metodus: ott a TAROLO nem
   * tud meretet adni egyaltalan, itt EGY fajle nem allapithato meg.
   */
  size?(key: DocumentKey): Promise<number | null>;
}

/**
 * A HIANYZO FAJL UZENETE -- ES EZ MAS A TESZT SZERVEREN, MINT ELESBEN.
 *
 * Balazs kerese, 2026-09-25 21:03 UTC (emlek 1842): a `store.get(key)` NULL
 * valaszara (a sor letezik, a `storageKey` is megvan, de a lemezen a fajl
 * hianyzik) a teszt szerveren "csak elesben erheto el" jelzes kell, MERT ott
 * ez az allapot a VART allapot -- az eles adatbazis-mentesbol a sorok
 * atkerulnek, a lemezen allo fajlok viszont SZANDEKOSAN nem (lasd a
 * staging-adat-betoltes-terv-2026-09-25.md 3. pontjat).
 *
 * ELESBEN EZ AZ ALLAPOT MAS: ott a sor es a fajl EGYUTT kene alljon, tehat a
 * hianyzo fajl OTT valodi adatveszteset vagy tarolo-hibat jelent, es a MAI
 * (riasztobb hangzasu) uzenet marad -- egy "csak elesben erheto el" mondat
 * elesben HAMIS lenne, hiszen epp elesben vagyunk.
 *
 * A KAPCSOLO EZERT KULON VALTOZO, NEM AZ ATIRANYITASOK VALAMELYIKE: a
 * level- es a push-atiranyitas azt donti el, KI kapja meg az ertesitest -- ez
 * a valtozo azt, hogy EGY HIBAUZENET SZOVEGE minek mondja magat. Ket kulon
 * kerdes, ket kulon kapcsolo.
 */
export function documentUnavailableMessage(
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const stagingJelzes =
    environment.DOCUMENT_STORE_STAGING_HINT?.trim().toLowerCase() === "live";
  return stagingJelzes
    ? "A fájl csak az éles rendszerben érhető el."
    : "A csatolmány tartalma a tárolóban nem érhető el.";
}

/**
 * A FOLYAM EGYBE SZEDVE, ha a hívónak tényleg az egész halmaz kell.
 *
 * KÜLÖN FÜGGVÉNY ÉS NEM ALAPÉRTELMEZÉS, mert a neve mondja meg, mi történik:
 * ez a hívás MINDENT bent tart a memóriában. Aki ezt írja le, választott; aki
 * egy tömböt visszaadó `list()`-et hívna, nem is tudná, hogy választott.
 */
export async function collectDocumentKeys(
  keys: AsyncIterable<DocumentKey>,
): Promise<DocumentKey[]> {
  const collected: DocumentKey[] = [];
  for await (const key of keys) collected.push(key);
  return collected;
}

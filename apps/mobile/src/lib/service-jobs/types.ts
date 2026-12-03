import type { MaintenanceStepTimes } from "./general-maintenance";
/**
 * A HIBAJEGY VÁLASZ-TÍPUSAI, A HÁLÓZATTÓL KÜLÖN.
 *
 * MIÉRT KÜLÖN FÁJL, ÉS EZ A REPÓ SAJÁT MINTÁJA: az `asset-fields.ts` fejléce
 * ugyanezt mondja ki -- a típusok azért állnak külön, hogy a róluk gondolkodó
 * logika ne húzza be a klienst, ami a SecureStore-hoz és a hálózathoz nyúl.
 *
 * ÉS NÁLAM EZ NEM ELMÉLETI VOLT: az első alakban a típusok a kliensben álltak,
 * és az első spec, ami a `worksheetsOf` függvényt mérte, behúzta rajtuk
 * keresztül a `client.ts`-t -- azon át a `@/config/env` és a
 * `@/lib/auth/token-store` alakot, amit a teszt-konfig SZÁNDÉKOSAN nem old fel
 * (lásd a `tsconfig.test.json` fejlécét). A mérés tehát nem a kódon bukott el,
 * hanem azon, hogy hol álltak a típusok.
 *
 * A MEZŐNEVEKET EGY ŐRZŐ VETI ÖSSZE a közös csomaggal
 * (`apps/api/src/mobile/mobile-response-mirror.spec.ts`): egy másolat pontosan
 * addig ér valamit, amíg igaz.
 */

export type ServiceJobStatusValue =
  | "NEW"
  | "TRIAGED"
  | "SCHEDULED"
  | "IN_PROGRESS"
  | "WAITING_FOR_PARTS"
  | "WAITING_FOR_CUSTOMER"
  | "COMPLETED"
  | "CANCELLED";

export interface ServiceJobListItem {
  reporterPersonName?: string | null;
  /** Formatted once by the shared server formatter; no Expo copy. */
  reporterName?: string | null;
  id: string;
  jobNumber: string;
  title: string;
  kind: "REPAIR" | "MAINTENANCE";
  status: ServiceJobStatusValue;
  /**
   * A KÖZÖS ÁLLAPOT ÉS AZ OKA (kártya 7f23785c, 5. szelet): a szerver számolja, a telefon csak kirajzolja (`common-status.ts`). ELHAGYHATÓ ÉS
   * SZÖVEG, nem szűk típus: a régi válasz és a mentett másolat nélküle épül, egy újabb szerver pedig olyan értéket küldhet, amit ez a
   * build nem ismer; mindkettőnél a mai tartalék (a tárolt állapot neve) áll. A partner-alakban nincs.
   */
  commonStatus?: string | null;
  commonReason?: string | null;
  partnerStatusLabel: string;
  customerName: string | null;
  /** A helyszín teljes útja, a gyökértől lefelé. `null`, ha nincs helyszín. */
  departmentPath: string[] | null;
  worksheetCount: number;
  /**
   * A KARBANTARTÁS ÁLLAPOTA A LISTÁN (Balázs, 2026-11-18 11:31; acrobot 55782): minden munkalap aláírva = `true`, különben `false`. Csak a MAINTENANCE sorokon van, és a mentett sorokon is hiányozhat (a részletlap
   * nem hordozza), ezért ELHAGYHATÓ: hiány = ISMERETLEN (`cachedMaintenanceForTab`).
   */
  maintenanceDone?: boolean;
  createdAt: string;
  /**
   * WHO THE JOB IS ASSIGNED TO (service redesign, 2026-10-04): the server has
   * sent it on every list row since 2026-09-24; the phone now reads it.
   *
   * OPTIONAL ON PURPOSE. A row saved on the phone before then has no such
   * key, and that is "unknown", never "nobody": a missing field must not
   * read as "Nincs kiosztva" (`serviceJobAssigneeLine`).
   */
  assignees?: ServiceJobAssignee[];
  /**
   * THE ASSIGNEES' NAMES, IN A PARTNER'S ANSWER ONLY (card a0660885, #1449;
   * acrobot 26185, 2026-10-05): a partner gets the colleagues' names, never
   * their ids or the time of the delegation, so `assignees` is missing there
   * and the names come here.
   */
  assigneeNames?: string[];
}

export interface ServiceJobListResponse {
  items: ServiceJobListItem[];
  /**
   * A SZERVER ELVAGTA-E A LISTAT. Ketszaz sornal vagodik, es a valasz EZ ELOTT
   * is mindig kuldte -- a mobil TUKOR nem deklaralta, tehat a telefon nem
   * tudott rola.
   *
   * ES EZ NEM ELMELETI: a helyszin-letoltes epp ebbol tudja megmondani, hogy a
   * keszuleken levo masolat HIANYOS. Egy nem deklaralt mezo itt ugyanaz, mint
   * egy hianyzo: az adat a droton van, es senki nem olvassa.
   *
   * Elhagyhato, mert a tukor REGEBBI valaszokkal is talalkozhat (sorban allo,
   * mentett torzsek), es egy kotelezo mezo azokat forditaskor vagna el.
   */
  truncated?: boolean;
  /**
   * HOW MANY JOBS ARE IN EACH STATUS, over everything this user may see, not
   * only the returned rows: the list's stat tiles. Optional for the same
   * reason as `truncated`: a saved or older answer may not carry it.
   */
  counts?: Record<ServiceJobStatusValue, number>;
  /**
   * A KARBANTARTÁS FÜLEINEK SZÁMA (`kind=MAINTENANCE` kérésnél, #2711): a még nem kész és a kész lapok. A láthatóság és a keresés beleszámít, a hatókör nem. A hibajegy-listán hiányzik, és régebbi szervernél is.
   */
  maintenanceCounts?: { progress: number; done: number };
}

/**
 * EGY MUNKALAP, AMI A JEGYHEZ TARTOZIK.
 *
 * A MEZONEVEK A SZERVERTOL JONNEK, nem tolem: `number` (es `null` is lehet, ha
 * a lap meg piszkozat), `subject` a lap NEVE. Az elso alakom
 * `{ id, worksheetNumber, status }` volt -- HAROM mezo, amibol EGY sem letezik.
 * A typecheck nem szolt, mert a sajat deklaraciom onmagaval volt konzisztens.
 */
export interface ServiceJobWorksheetLink {
  id: string;
  /** `null`, amig a lap piszkozat: szama a kiadaskor keletkezik. */
  number: string | null;
  /** A lap NEVE (a `734` ota). Ez all a kepernyon, a szam melle. */
  subject: string;
  createdAt: string;
  handedOverAt: string | null;
  /**
   * THE CURRENT VERSION'S STATUS, LINE COUNT AND LABOUR HOURS (service
   * redesign E3, 2026-10-04), for the job's worksheet card.
   *
   * OPTIONAL ON PURPOSE, and for two different reasons: a job detail cached
   * on the phone before the server sent them has no such keys, and the
   * partner shape never carries them (decision 2). A missing value is
   * "unknown", never "no lines" or "0 hours".
   */
  status?: "DRAFT" | "AWAITING_SIGNATURE" | "SIGNED" | "REJECTED";
  lineCount?: number;
  laborHours?: string;
}

/**
 * EGY ESZKOZ, AMIT A JEGY ERINT.
 *
 * KET AZONOSITO: az `id` a CSATOLASE, az `assetId` az ESZKOZE. A kepernyo az
 * eszkoz lapjara navigal, tehat az `assetId` kell neki -- az elso alakom az
 * `id`-t hasznalta, ami a csatolas sora, es egy nem letezo eszkoz-lapra vitt
 * volna.
 */
export interface ServiceJobAssetLink {
  id: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  /** Lásd a szerver `ServiceJobAssetLink` fejlécét: `null`, ha az eszköznek
   * nincs kategóriája. A telefon ma nem jeleníti meg, de a mezőnév-tükör
   * (mobile-response-mirror.spec.ts) pontos egyezést kér. */
  assetCategoryName: string | null;
  attachedAt: string;
}

/**
 * A NAPLO EGY BEJEGYZESE. A MUNKALAPOK EZEN AT JONNEK, NEM KULON MEZOBEN.
 *
 * ES EZ VOLT A LEGSULYOSABB TEVEDESEM: a lap `detail.worksheets`-et olvasott,
 * ami A VALASZBAN NINCS -- `undefined.length`, vagyis az adatlap MEG SEM NYILT
 * volna meg. A kozos csomagban latott `worksheets: ServiceJobWorksheetLink[]`
 * sor a `serviceJobTimeline()` FUGGVENY parametere, nem a valasz tipusa; egy
 * grep-talalatot vettem a valasz alakjanak.
 */
/**
 * THE STATUS ROW'S EVENT AND THE REMOVAL'S DETAILS (service redesign,
 * 2026-10-04): the server has always sent them; the phone now draws "Ami
 * történt" and reads them. OPTIONAL, like every field added to this mirror:
 * a detail saved on the phone before may lack them, and the two shapes
 * differ (the internal one names the statuses and the note, the partner one
 * only the partner's label and whether it was the creation).
 */
export interface ServiceJobTimelineEvent {
  fromStatus?: ServiceJobStatusValue | null;
  toStatus?: ServiceJobStatusValue;
  note?: string | null;
  partnerStatusLabel?: string;
  isCreation?: boolean;
  actorName: string | null;
}

export interface ServiceJobTimelineRemoval {
  fileName: string;
  documentType: string;
  actorName: string | null;
}

export type ServiceJobTimelineEntry =
  | {
      kind: "status";
      at: string;
      sortKey: string;
      event?: ServiceJobTimelineEvent;
    }
  | {
      kind: "worksheet";
      at: string;
      sortKey: string;
      worksheet: ServiceJobWorksheetLink;
    }
  | { kind: "asset"; at: string; sortKey: string; asset: ServiceJobAssetLink }
  | {
      kind: "document";
      at: string;
      sortKey: string;
      removal?: ServiceJobTimelineRemoval;
    };

export interface ServiceJobDocumentSummary {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  /**
   * MIT LATUNK A KEPEN. `null`, ha nincs felirat.
   *
   * A SZERVER 2026-09-17 OTA KULDI, es a telefon EDDIG NEM IS ISMERTE: az
   * irodaban irt felirat a webes lapokon latszott, a szerelo telefonjan nem. Egy
   * hianyzo mezo a tukorben NEM hibazik -- egyszeruen nincs mit kiirni.
   *
   * A HIANY EGYFELE ALAKBAN ALL (`null`, nem ures string), ugyanugy, mint a
   * szerveren: kulonben a "nincs felirat" es a "szandekosan ures felirat" ket
   * allapota egyformanak tunne.
   */
  caption: string | null;
  createdAt: string;
}

/**
 * A HIBAJEGY ADATLAPJA PARTNER-HATOKORBEN -- ES EZ A TUKOR EDDIG NEM LETEZETT.
 *
 * A szerver a `detail` vegponton partner-hatokoru hivonak MASIK alakot ad
 * (`partnerServiceJobDetail`), ami tizenegy belso mezot szandekosan elhagy.
 * A telefon tipusa viszont MINDIG a belso alakot allitotta -- tehat HAZUDOTT,
 * es a fordito ezert nem szolt, amikor a kepernyo olyan mezot olvasott, ami
 * partnernel nincs ott.
 *
 * AZ ARA MERT ES ELES VOLT (2026-09-22 20:05, Balazs iOS build 19): partner
 * fiokkal megnyitva a jegyet az alkalmazas OSSZEOMLOTT
 * (`detail.allowedSteps.length` egy `undefined` erteken).
 *
 * A MEZOK, AMIK ITT NINCSENEK, es amiket a belso alak visz: `status`,
 * `customerName`, `customerId`, `departmentId`, `departmentName`,
 * `scheduledAt`, `startedAt`, `completedAt`, `allowedSteps`, `assignees`,
 * `hidden`. Helyettuk `partnerStatus` es `partnerStatusLabel` all.
 */
export interface ServiceJobPartnerDetail {
  reporterPersonName?: string | null;
  /** Formatted once by the shared server formatter; no Expo copy. */
  reporterName?: string | null;
  id: string;
  jobNumber: string;
  title: string;
  description: string | null;
  partnerStatus: string;
  partnerStatusLabel: string;
  departmentPath: string[] | null;
  createdAt: string;
  timeline: ServiceJobTimelineEntry[];
  assets: ServiceJobAssetLink[];
}

/**
 * A RESZLETLAP VALASZA -- ES A `worksheetCount` SZANDEKOSAN NINCS BENNE.
 *
 * MERVE 2026-09-22: a szerver a `worksheetCount` mezot CSAK a LISTA valaszaban
 * epiti fel (`service-jobs.service.ts`, a `list` metodus); a reszletlap sosem
 * kuldi. Amig ez a tipus orokolte, a telefon egy olyan mezot IGERT, ami nem
 * erkezik meg -- ugyanaz a fajta hazugsag, ami aznap este az eles
 * osszeomlast okozta, csak eppen meg senki nem olvasta ki innen.
 *
 * Az `Omit` ezt MONDJA KI, a csendes orokles helyett.
 */
// `assigneeNames` is the partner LIST's field only (#1449): the detail never carries it
// `maintenanceDone` is the LIST's field (and the partner detail's): the internal detail does not send it, so the phone derives it from the timeline (`maintenanceDoneFromDetail`)
export interface ServiceJobDetail extends Omit<
  ServiceJobListItem,
  "worksheetCount" | "assigneeNames" | "maintenanceDone"
> {
  description: string | null;
  /**
   * A JEGY PARTNERE ES HELYSZINE, AZONOSITOVAL -- ES EZ NEM UJ VEGPONT.
   *
   * A szerver MAR MA kuldi mind a kettot (`service-jobs.service.ts`, a
   * reszletlap valasza), es a kozos tipuson is ott allnak. A telefon
   * tukor-tipusa viszont nem ismerte oket, tehat a munkalap-felvitel nem tudta
   * atvenni a jegy partnerét -- holott az adat ott volt a valaszban.
   *
   * Merve 2026-09-18: nulla `customerId` talalat volt ebben a fajlban. Ez az
   * "adat megvan, a parancs nincs" fajta, es a feloldasa nem szerver-munka,
   * hanem ez a ket sor.
   */
  customerId: string | null;
  departmentId: string | null;
  departmentName: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  /**
   * MIT LÉPHET INNEN -- ÉS EZT A SZERVER MONDJA MEG, NEM EGY TÜKÖR.
   *
   * Az átmenet-szabály tiszta függvényként áll az API-ban, és a telefon nem
   * húzhatja be a munkatér csomagjait. Egy MÁSOLAT kellett volna ide -- a
   * negyedik a matricakód, a teljesítmény-alak és a jogosultság után --, ha a
   * válasz nem hozná magával a listát. Hozza, tehát nincs mit elcsúsztatni.
   */
  allowedSteps: ServiceJobStatusValue[];
  /**
   * A HAROM FORRAS EGY IDORENDI NAPLOVA. A munkalapok ES a csatolt eszkozok
   * INNEN jonnek -- a valaszban nincs kulon `worksheets` mezo.
   */
  timeline: ServiceJobTimelineEntry[];
  assets: ServiceJobAssetLink[];
  /**
   * A JEGY FELELOSEI -- ES EZT IS A SZERVER KULDI MAR MA.
   *
   * A `detail()` valasza tartalmazza (userId, name, assignedAt), a kozos tipus
   * is ismeri; a telefon tukre nem. A munkalap-felvitel emiatt nem tudta
   * atvenni a jegy feleloset. Ugyanaz a fajta, mint a `customerId`: az adat
   * megvan, a parancs nincs.
   */
  assignees: ServiceJobAssignee[];
  /** A karbantartás fajtája (c8f4ec0c): csak karbantartási lapon, ha megadták. Hiányzik a régebbi szerver válaszából. */
  maintenanceKind?: "PREVENTIVE" | "GENERAL" | null;
  /** Az általános karbantartás négy lépésének ideje (e8d15fd8): csak GENERAL lapon, egyébként `null`. */
  maintenanceSteps?: MaintenanceStepTimes | null;
  /** A szervizben keletkezett külső munkalapok az eszközök iratai közül, a lap szerint (e8d15fd8). */
  serviceWorksheets?: ServiceJobServiceWorksheet[];
}

/** Egy külső szerviz-munkalap: az eszköz dokumentuma, a karbantartási laphoz kötve (e8d15fd8). Tükör: `packages/types` `ServiceJobServiceWorksheet`. */
export interface ServiceJobServiceWorksheet {
  documentId: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
}

/** Egy felelos a jegyen. A `name` a becenev, ha van. */
export interface ServiceJobAssignee {
  userId: string;
  name: string;
  assignedAt: string;
}

/**
 * AMIT A TELEFON KULD EGY UJ JEGYHEZ -- KET UTON.
 *
 * GEP ELOL (a gyakori eset): a szerelo EGY gep elott all, es a partner meg a
 * helyszin abbol KOVETKEZIK -- az `originAssetId`-bol a SZERVER vezeti le oket
 * (`placementOfAsset`). Ilyenkor a telefon nem kuld partnert.
 *
 * MIERT NEM A TELEFON VEZETI LE: szallitoi eszkoznel a jegy partnere a szallito
 * TUKOR-sora (`Supplier.customerId`), ami a partner BELSO reszlete. Kliens-
 * szerzodesse teve nem lehetne megvaltoztatni anelkul, hogy a telefon elromoljon.
 *
 * GEP NELKUL (Balazs kerese, 2026-09-18): nincs mibol levezetni, tehat amit a
 * szerelo megad, az megy fel. A HAROM MEZO MIND ELHAGYHATO, es ez nem uj
 * szerzodes: a szerver DTO-jaban mind a harom `@IsOptional()`, a sema ket
 * oszlopa nullazhato, es a WEBES felvitel ma is igy mukodik -- `originAssetId`
 * nelkul, `customerId`/`departmentId` mezokkel. A telefon eddig csak nem
 * hasznalta ezt az utat.
 *
 * AMIT A KETTO KOZUL KULDUNK, AZT A `uj-jegy-torzs.ts` donti el, egy helyen:
 * gep mellett partner es helyszin NEM megy fel, mert a megadott ertek a
 * szerveren ELSOBBSEGET elvezne, es csendben felulirna azt, amit a gep mond.
 */
export interface CreateServiceJobInput {
  title: string;
  description?: string;
  /** Melyik eszkoznel nyitottak. Ebbol jon a partner es a helyszin. */
  originAssetId?: string;
  /** Csak gep NELKUL: amit a szerelo megadott. */
  customerId?: string;
  /** Csak gep NELKUL, es csak partnerrel egyutt -- a szerver is ezt orzi. */
  departmentId?: string;
  /** Karbantartási lap (kártya 9b2232d4); hiányában hibajegy. A szerver alapértelmezése a `REPAIR`. */
  kind?: "MAINTENANCE";
  /** A karbantartás fajtája: csak `kind: MAINTENANCE` mellett, a szerver ezt is őrzi. */
  maintenanceKind?: "PREVENTIVE" | "GENERAL";
  /**
   * A SOR AZONOSITOJA, ami a szerver IDEMPOTENCIA-KULCSA is. A sor a halozati
   * hibat SZANDEKOSAN ujraprobalja, es epp ott lehet, hogy a szerver mar
   * letrehozta a jegyet, csak a valasz veszett el.
   */
  clientOperationId?: string;
}

/**
 * A MŰVELET-AZONOSÍTÓ A TARTALOMBÓL SZÜLETIK, NEM VÉLETLENBŐL.
 *
 * Egy kétszer megnyomott gomb különben KÉT jegyet nyitna ugyanarról a hibáról,
 * és a szerelő a listán kétszer látná ugyanazt -- offline ráadásul úgy, hogy
 * mind a kettő fel is megy.
 *
 * AZ IDŐBÉLYEG BENNE VAN, ÉS EZ SZÁNDÉKOS: ugyanarról a gépről KÉT külön hibát
 * is be lehet jelenteni, akár ugyanazzal a címmel („zúg"). Az időpont az, ami
 * két valódi bejelentést megkülönböztet -- e nélkül a másodikat elnyelnénk.
 */
export function serviceJobOperationId(input: {
  originAssetId: string;
  openedAt: string;
}): string {
  return `service-job:${input.originAssetId}:${input.openedAt}`;
}

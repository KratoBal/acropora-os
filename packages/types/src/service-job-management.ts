import type {
  CommonServiceStatus,
  CommonServiceStatusReason,
  PartnerClosedReason,
} from "./common-service-status.js";
import type { WorksheetVersionStatus } from "./worksheet-management.js";
import type {
  AssetMaintenanceKind,
  MaintenanceStep,
  MaintenanceStepTimes,
} from "./asset-maintenance.js";

/**
 * A HIBAJEGY, AHOGY A FELÜLET LÁTJA.
 *
 * A nyolc belső állapot tükre. NEM a Prisma enumot importáljuk: ez a csomag a
 * kliensé is, és nem függhet az adatbázis-klienstől. A tükör viszont
 * ELCSÚSZHAT, ezért a szerveroldalon áll egy fordítási idejű őrző
 * (`service-job-status.ts`), ami `Record<ServiceJobStatus, ...>` alakban
 * kényszeríti ki, hogy a két lista ugyanaz maradjon. Ha valaki új állapotot
 * vesz fel a sémába, ott hasal el, nem itt - és nem a felhasználó előtt.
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

/**
 * A SZERVIZMUNKA ÜZLETI EREDETE -- a `ServiceJobKind` Prisma-enum tükre,
 * ugyanazért, amiért `ServiceJobStatusValue` sem importálja az enumot. A
 * régi hibajegyek REPAIR-ek (a séma alapértelmezése is ez).
 */
export type ServiceJobKind = "REPAIR" | "MAINTENANCE";

/**
 * A LEZÁRT ÁLLAPOTOK, EGY HELYEN, A KÖZÖS CSOMAGBAN.
 *
 * KÉT ÉRTÉK, NEM EGY. Egy csak `COMPLETED`-re írt feltétel a `CANCELLED`
 * jegyeket nyitottnak látná, és a különbség néma.
 *
 * === MIÉRT KÖLTÖZÖTT IDE (2026-09-22) ===
 *
 * Eddig az `apps/api` `service-job-list-scope.ts` fájljában állt, privátként, és
 * ott két dolgot szolgált ki: a lista `closed` hatókörét és a leírás-szerkesztés
 * belsős határát. Amikor a FELÜLETNEK is el kellett döntenie, hogy megjelenítse-e
 * a szerkesztőt, két rossz lehetőség maradt volna: vagy a web írja le
 * MÁSODSZOR ugyanazt a két értéket, vagy nem dönti el és a kezelő olyan
 * szerkesztőt lát, ami a mentésnél hasal el.
 *
 * A repó saját szabálya dönt (`CONTRIBUTING`, „megosztott üzleti típus ->
 * packages/types"): a fogalom közös, tehát ide tartozik, és MINDEN olvasó innen
 * veszi. Az `apps/api` mostantól ezt importálja, nem tart saját másolatot.
 */
export const SERVICE_JOB_FINISHED_STATUSES: readonly ServiceJobStatusValue[] = [
  "COMPLETED",
  "CANCELLED",
];

/** Lezárt-e a jegy. A fenti listából, nem egy második felsorolásból. */
export function isFinishedServiceJob(status: ServiceJobStatusValue): boolean {
  return SERVICE_JOB_FINISHED_STATUSES.includes(status);
}

/** A négy állapot, amit a partner lát. A nyolc ennek a részletezése. */
export type ServiceJobPartnerStatus =
  "NEW" | "IN_PROGRESS" | "COMPLETED" | "CLOSED";

/** Egy külső szerviz-munkalap: az eszköz dokumentuma, a karbantartási laphoz kötve (kártya e8d15fd8). */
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

export interface ServiceJobListItem {
  reporterPersonName?: string | null;
  /** Shared formatted label, including the partner-side person. */
  reporterName?: string | null;
  id: string;
  jobNumber: string;
  title: string;
  /** Javítás vagy szerződéses karbantartás; a kliens ebből nevezi meg a sort. */
  kind: "REPAIR" | "MAINTENANCE";
  /** A karbantartás fajtája (megelőző vagy általános); `null` a hibajegyen és a fajta nélküli lapon (kártya c8f4ec0c). */
  maintenanceKind?: AssetMaintenanceKind | null;
  status: ServiceJobStatusValue;
  partnerStatus: ServiceJobPartnerStatus;
  partnerStatusLabel: string;
  /**
   * A KÖZÖS ÁLLAPOT ÉS AZ OKA (kártya 7f23785c, `common-service-status.ts`): a
   * tárolt állapotból és a munkalapok tényeiből levezetve, a szerveren. A
   * szerver 2026-11-25 óta mindig küldi; a típusban azért opcionális, mert a
   * kliensek fixtúrái és a régi mobil buildek nélküle épülnek. A partner
   * rövidebb listája a 4. szeletben ebből készül.
   */
  commonStatus?: CommonServiceStatus;
  commonReason?: CommonServiceStatusReason | null;
  /**
   * A PARTNER LEZÁRT JEGYÉNEK KIMENETELE (kártya 7f23785c, 4. szelet; acrobot 61894): `CANCELLED`, ha a lezárt jegy meghiúsult, minden
   * más esetben `null`. A partner `Lezárva` szava a teljesült és a meghiúsult jegyre is áll; ez a mező mondja ki a különbséget
   * („Nem teljesült" második sor), és erre áll a dokumentumcsomag kapuja is. Opcionális, mint a `commonStatus`: a szerver mindig küldi.
   */
  partnerClosedReason?: PartnerClosedReason | null;
  customerName: string | null;
  /**
   * A HELYSZIN TELJES UTJA, a partner neve ala.
   *
   * A JEGY-LISTA EDDIG SEMMIT nem mondott a helyszinrol, csak a partnert. Ket
   * jegy ugyanannal a partnernel tehat megkulonboztethetetlen volt azon a
   * kepernyon, ahol a szerelo valaszt kozuluk. Balazs 2026-09-16-an a
   * munkalap-listara kerte a teljes utat, es ugyanabban a mondatban ide is.
   *
   * `null`, ha a jegynek nincs helyszine VAGY az utat nem tudjuk felepiteni.
   * A ketto a listan ugyanugy nez ki, es ez rendben van: ott nincs mit tenni
   * egyikkel sem. Az adatlap `departmentPath` mezoje ugyanezt a szabalyt
   * koveti. URES TOMB SOHA.
   */
  departmentPath: string[] | null;
  /**
   * A HELYSZIN SAJAT KODJA (a level, nem az ut eleje), pl. "AKV". Ugyanaz a
   * korlat, mint a `departmentPath`-nal: `null`, ha nincs helyszin vagy nem
   * epitheto. A ket mezo EGYUTT azonosit -- a kod onmagaban csak
   * TESTVEREK kozott egyedi (lasd `WorksheetDepartmentSummary`).
   *
   * Felvéve a Szerviz / Hibajegyek Figma-kor listaoldalahoz (2026-09-24):
   * a terv "AKV · Akvárium ház" alakban mutatja a helyszint, es ehhez a
   * meglevo `departmentPath` neve nem eleg -- a kodra KULON mezo kell.
   */
  departmentCode: string | null;
  /**
   * A JEGYRE DELEGALT KOLLEGAK -- UGYANAZ A TIPUS, MINT A RESZLETLAPON
   * (`ServiceJobDetail.assignees`). Felvéve a Figma-lista "Delegálva"
   * oszlopahoz (2026-09-24): a mai adat MAR letezik a jegyen, a listaba
   * eddig csak nem jutott el.
   *
   * PARTNERNEK NEM JAR, ES A KULCS HIANYZIK (kartya a0660885, 2026-10-05):
   * az azonosito es a delegalas ideje belso. A partner a NEVEKET kapja, kulon
   * mezoben (`assigneeNames`). A vetites: `partnerServiceJobListItem`.
   */
  assignees?: ServiceJobAssignee[];
  /**
   * A DELEGALTAK NEVE, CSAK A PARTNER VALASZABAN (kartya a0660885, acrobot
   * 26185). Ugyanaz az alak es ugyanaz a dontes, mint a munkalap-listan
   * (`WorksheetListItem.assigneeNames`, a partner portal "Felelos" oszlopa),
   * es mint a jegy-naplo kolleganeve (Balazs, 2026-09-21: "a megjegyzes nem
   * kell a nev igen"). A belso valaszban nincs: ott az `assignees` all.
   */
  assigneeNames?: string[];
  worksheetCount: number;
  /**
   * A KARBANTARTÁS ÁLLAPOTA A LISTÁN (Balázs, 2026-11-18 11:31; acrobot 55782): minden munkalap aláírva (a munkalap LEGUTOLSÓ verziója
   * aláírt) = `true`, különben `false`. Csak a MAINTENANCE sorokon van; a hibajegyén nincs (annak az állapotgép az állapota).
   */
  maintenanceDone?: boolean;
  createdAt: string;
  /**
   * EL VAN-E REJTVE. Ugyanaz a mező és ugyanaz a szabály, mint a
   * munkalap-listán: alapból minden sor `false`, mert rejtett sor nem is jön.
   *
   * A PARTNER VÁLASZÁBAN IS OTT ÁLL, és mindig `false`: a partner-úton a
   * rejtett sor soha nem értelmezett. Nem külön alakot adunk a két oldalnak,
   * mert egy elágazó válasz-típus a KÖVETKEZŐ mezőnél is elágazna.
   */
  hidden: boolean;
}

/**
 * HANY JEGY ALL EGY-EGY ALLAPOTBAN.
 *
 * A SZAMOK A TELJES LATHATO HALMAZBOL JONNEK, NEM A VISSZAADOTT LAPBOL, es ez
 * a lenyegük. Az `items` legfeljebb ketszaz sort hoz; egy lapbol szamolt
 * osszesito ugyanugy nezne ki, es CSENDBEN mast jelentene, amint a
 * ketszazadik jegy megszuletik. A `groupBy` UGYANAZT a lathatosagi szurot
 * hasznalja, mint a lista, tehat egy partner sajat magat szamolja, nem a hazat.
 *
 * Minden allapot szerepel benne, a nullas is: egy hianyzo kulcs a kliensen
 * `undefined`, es az osszeadasban csendben eltunik.
 */
export type ServiceJobStatusCounts = Record<ServiceJobStatusValue, number>;

/**
 * A HIBAJEGY-LISTA RENDEZHETŐ OSZLOPAI (picasso, f0b70dbd, 9. pont; acrobot 61735). A lista szerveroldali lapozású, ezért a rendezés a
 * szerveren történik. Három oszlop rendezhető: a hibajegy kódja, a létrehozás ideje és az állapot. Az ÁLLAPOT sorrendje a közös öt állapot
 * folyamat-sorrendje (`COMMON_SERVICE_STATUSES`: Új, Folyamatban, Vár valamire, Elkészült, Lezárt; Balázs D1, 2026-11-25), nem a felirat
 * betűrendje és nem a tárolt enum: a levezetett Elkészült a tárolt IN_PROGRESS része. Az alap sorrend a létrehozás ideje, a legújabb elöl.
 */
export const SERVICE_JOB_LIST_SORT_FIELDS = [
  "jobNumber",
  "createdAt",
  "status",
] as const;
export type ServiceJobListSortField =
  (typeof SERVICE_JOB_LIST_SORT_FIELDS)[number];

/**
 * A LISTA SZŰRŐ-LEHETŐSÉGEI (`GET /service/jobs/facets`): azok a partnerek és helyszínek, amelyekhez a szűrt halmazban van hibajegy. A
 * szűrő maga (partner, helyszín) NEM szűkíti őket, különben a választott partner mellett csak ő maradna a legördülőben.
 */
export interface ServiceJobListFacets {
  partners: { id: string; name: string }[];
  locations: { id: string; label: string }[];
}

export interface ServiceJobListResponse {
  items: ServiceJobListItem[];
  counts: ServiceJobStatusCounts;
  /**
   * A KÖZÖS ÖT ÁLLAPOT DARABSZÁMA (csempék, fülek), ugyanazzal a láthatósággal és kereséssel, mint a `counts`. Az Elkészült ugyanabból a
   * szűrőből számolódik, mint a fül szűrője és a sor felirata (terv 8/c). A régi nyolckulcsos `counts` marad: a régi mobil és a partner
   * számlálója azt olvassa.
   */
  commonCounts?: Record<CommonServiceStatus, number>;
  /**
   * A KARBANTARTÁS FÜLEINEK SZÁMA (`kind=MAINTENANCE` kérésnél): a még nem kész és a kész lapok, a jelvény szabálya szerint (minden
   * munkalap legutolsó verziója aláírt = kész). A hibajegy-listán hiányzik.
   */
  maintenanceCounts?: { progress: number; done: number };
  /**
   * IGAZ, HA A LISTA A HATARBA UTKOZOTT, tehat van tobb sor, ami nem fert bele.
   * A SZERVER mondja meg, nem a kliens szamolja: a hatar a lekerdezese, es egy
   * kliensoldali "pont ketszaz jott" osszehasonlitas nemán avulna el, amint a
   * hatar valaha valtozik.
   */
  truncated: boolean;
  /**
   * LAPOZOTT KÉRÉSNÉL (`page` megadva) a találatok száma és az oldalak. A lapozatlan, régi alakú kérésnél hiányzik, és a `truncated` az
   * ismert marad (a mobil és a régi lista nem ismeri a lapozást).
   */
  pagination?: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

/**
 * EGY LÉPÉS A JEGYEN, AHOGY A NAPLÓ MUTATJA.
 *
 * A `fromStatus` `null` a keletkezésnél: annak nincs előzménye. Az `actorName`
 * is `null` lehet, mert egy törölt felhasználó nem viheti magával a naplót -
 * ami történt, megtörtént.
 */
export interface ServiceJobStatusEvent {
  id: string;
  fromStatus: ServiceJobStatusValue | null;
  toStatus: ServiceJobStatusValue;
  note: string | null;
  actorName: string | null;
  createdAt: string;
}

/**
 * Egy munkalap a jegy mögött. A szám `null`, amíg a lap piszkozat.
 *
 * A `subject` A LAP NEVE, ÉS A LEGFRISSEBB VERZIÓJÁRÓL JÖN -- ugyanonnan,
 * ahonnan a csatoló választó is veszi. Azért kell a linknek is, mert a jegy
 * alatt eddig CSAK a szám állt, és piszkozatnál az sincs: a felhasználó egy
 * "Piszkozat" feliratot látott, ami minden számozatlan lapnál ugyanaz. Két
 * piszkozat a jegy alatt megkülönböztethetetlen volt.
 *
 * ÜRES STRING LEHET (verzió nélküli lap), és a `""` itt NEM a név hiányát
 * állítja, hanem azt, hogy nem tudjuk -- a rajzoló ezért esik vissza a
 * korábbi alakra, ahelyett hogy üres zárójelet írna ki.
 */
export interface ServiceJobWorksheetLink {
  id: string;
  number: string | null;
  subject: string;
  createdAt: string;
  handedOverAt: string | null;
  /**
   * THE CURRENT VERSION'S STATUS AND LINE COUNT (service redesign E3,
   * Balázs, 2026-10-04): the job's "Munkalapok a jegy mögött" card shows each
   * sheet's state. The two together give the display status ("Új" or
   * "Folyamatban" for a draft) through the shared `worksheetDisplayStatus`,
   * exactly as the worksheet list does; neither is computed anew here.
   */
  status: WorksheetVersionStatus;
  lineCount: number;
  /**
   * THE CURRENT VERSION'S TOTAL LABOUR HOURS, as a decimal string, from the
   * same rule as the worksheet's own "Összes munkaóra" (`sumWorksheetLaborHours`).
   */
  laborHours: string;
}

/**
 * WHAT A PARTNER SEES OF A LINKED WORKSHEET: exactly the fields it saw before
 * the redesign. The status and labour hours added for the internal card stay
 * internal (decision 2, 2026-10-04: a partner gets none of the new fields it
 * does not see today). `partnerServiceJobDetail` copies field by field, so a
 * field added to the internal link never passes through by itself.
 */
export type ServiceJobPartnerWorksheetLink = Pick<
  ServiceJobWorksheetLink,
  "id" | "number" | "subject" | "createdAt" | "handedOverAt"
>;

/** Egy eszköz, amit a jegy érint. */
export interface ServiceJobAssetLink {
  id: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  /**
   * A TÖRZSADAT KATEGÓRIÁJÁNAK NEVE -- olvasó mező, a "Eszköz" kártya
   * (Figma-igazítás, 2026-09-25) harmadik sorához. `null`, ha az eszköznek
   * nincs kategóriája (`Asset.categoryId` nullázható), nem azt jelenti,
   * hogy nem kértük le.
   */
  assetCategoryName: string | null;
  attachedAt: string;
}

/** The contract a maintenance job was opened from. No price: a service user sees none. */
export interface ServiceJobSourceContract {
  id: string;
  number: string;
  title: string;
}

/**
 * WHERE A MAINTENANCE JOB'S ITEMS COME FROM (karbantartási felmérés S7).
 *
 * The same precedence the completion certificate uses (S5): an order sheet
 * wins, otherwise the contract items recorded on the job. The server decides,
 * the client only draws it.
 *
 *     MAINTENANCE_ORDER   an order sheet (ours, signed, or the customer's own
 *                         upload: `customerForm`)
 *     CONTRACT            opened from the contract without an order sheet;
 *                         `itemDescriptions` empty means a job from before the
 *                         contract items existed: no certificate can be issued
 */
export type ServiceJobSource =
  | {
      kind: "MAINTENANCE_ORDER";
      orderId: string;
      orderNumber: string;
      customerForm: boolean;
      contract: ServiceJobSourceContract | null;
    }
  | {
      kind: "CONTRACT";
      contract: ServiceJobSourceContract;
      itemDescriptions: string[];
    };

/**
 * A JEGYRE DELEGÁLT SZERVIZES KOLLÉGA.
 *
 * Alakra azonos a `WorksheetAssignee`-vel, és ez nem véletlen egyezés: a
 * hibajegy és a munkalap ugyanannak a munkának a két oldala, a kiosztás pedig
 * ugyanaz a fogalom. KÜLÖN TÍPUS mégis, mert a kettő KÜLÖN VÁLASZBAN utazik:
 * egy közös típus a két végpontot egymáshoz kötné, és egy munkalap-oldali
 * mező-bővítés a jegy válaszát is elmozdítaná, anélkül hogy bárki kérte volna.
 */
export interface ServiceJobAssignee {
  userId: string;
  /** A felületre szánt név: a becenév, ha van (lásd `personDisplayName`). */
  name: string;
  assignedAt: string;
  /**
   * KI DELEGÁLTA -- ELHAGYHATÓ MEZŐ, ÉS EZ SZÁNDÉKOS.
   *
   * A `ServiceJobAssignee` a LISTA (`ServiceJobListItem.assignees`) ÉS a
   * RÉSZLETLAP (`ServiceJobDetail.assignees`) válaszában is szerepel -- a
   * lista "Delegálva" oszlopa csak avatarokat mutat, a delegáló nevét nem
   * kéri le, tehát ott ez a mező hiányzik. A RÉSZLETLAP viszont kitölti
   * (felvéve 2026-09-24-én, a Figma "Delegált kollégák" kártyájához, ami
   * soronként kiírja: "delegálta: X, dátum"). `null`, ha a delegáló
   * azonosítója hiányzik vagy a felhasználó azóta törölve lett.
   */
  assignedByName?: string | null;
}

/** Fénykép vagy egyéb fájl a jegyen. */
export type ServiceJobDocumentType = "PHOTO" | "OTHER";

/**
 * EGY CSATOLMÁNY A JEGYEN, TARTALOM NÉLKÜL.
 *
 * KÜLÖN TÍPUS, NEM AZ `AssetDocumentSummary` ÚJRAHASZNÁLÁSA, és ugyanabból az
 * okból, amit a `ServiceJobAssignee` már kimond: a kettő KÜLÖN VÁLASZBAN
 * utazik. Egy közös típus a két végpontot egymáshoz kötné, és egy eszköz-oldali
 * mező-bővítés a jegy válaszát is elmozdítaná, anélkül hogy bárki kérte volna.
 *
 * A `contentType` UNIÓ, NEM `string`, és ez mért tanulság, nem ízlés. Az
 * `AssetDocumentSummary`-ben egykor a rögzített `"application/pdf"` literál
 * állt, és igaz is volt addig, amíg a végpont csak PDF-et fogadott -- a képek
 * befogadása után csendben hazudni kezdett. A három érték itt azért van
 * kiírva, mert a szerver oldalán pontosan ennyit ismer a tartalom-felismerés
 * (`canonicalMimetypeFor`), és egy negyedik formátum felvétele ITT is
 * átvezetést kíván.
 *
 * ÉS A SZERVER IS EZT A TÍPUST ÍRJA KI a válaszában. Ha csak a kliens
 * deklarálná, a két oldal külön mozdulhatna el: egy elgépelt mezőnév
 * `undefined` alakban jelenne meg a képernyőn, hibaüzenet nélkül.
 */
export interface ServiceJobDocumentSummary {
  id: string;
  type: ServiceJobDocumentType;
  fileName: string;
  contentType: "application/pdf" | "image/jpeg" | "image/png";
  sizeBytes: number;
  sha256: string;
  /**
   * A CSATOLMANY FELIRATA -- MIT LATUNK A KEPEN. `null`, ha nincs.
   *
   * A HIANY EGYFELE ALAKBAN ALL (`null`, nem ures string): kulonben a "nincs
   * felirat" es a "szandekosan ures felirat" megkulonboztethetetlen lenne, es
   * a rajzolonak ket agat kellene nyitnia ugyanarra a hianyra.
   */
  caption: string | null;
  createdAt: string;
}

/**
 * A RÉSZLETLAP VÁLASZA: EGY ÖSSZEFÉSÜLT SOR, A SZERVER RENDEZI.
 *
 * NEM három lista, és ezt megmértük, nem elvből döntöttük el. Az összefésülés
 * sorrendje SZABÁLY (mi számít egyidejűnek, mi jön előbb azonos bélyegnél), és
 * egy szabály ne lakjon két helyen. Egy közös tiszta függvény ezt csak akkor
 * oldaná meg, ha MINDKÉT kliens el tudná érni - a mobil csomag viszont NEM
 * függ a `@acropora/types`-tól (mérve 2026-09-02, a web igen, a mobil nem),
 * tehát ott a fésülés újraíródna. A kliens rajzol, nem dönt.
 *
 * Ha valaha típusra kell szűrni, az a végpont paramétere legyen, ne
 * kliens-oldali válogatás.
 */
export interface ServiceJobDetail {
  reporterPersonName?: string | null;
  /** Shared formatted label, including the partner-side person. */
  reporterName?: string | null;
  id: string;
  /**
   * EL VAN-E REJTVE. A RÉSZLETLAP REJTETT SORNÁL IS ELÉRHETŐ -- egy rejtett
   * elem nem „nem létezik", csak nincs a listákban --, tehát ez a mező itt
   * MIND A KÉT értéket felveheti, szemben a lista-elemmel, ahol alapból
   * mindig hamis.
   *
   * A FELÜLET EBBŐL TUDJA, MELYIK IRÁNYT KÍNÁLJA fel: elrejtést vagy
   * visszaállítást. E nélkül a gombnak találgatnia kellene, és egy rossz
   * irányba mutató gomb visszaállítás helyett újra elrejtene.
   */
  hidden: boolean;
  jobNumber: string;
  /**
   * A KARBANTARTÁSI LAP RÉGI HJ-SZÁMA (KT-átszámozás, 2026-11-18). Csak belső nézetben; a partner-részlet
   * mezőnként másol, ezt nem viszi.
   */
  previousNumber?: string | null;
  /**
   * A LAP ÜZLETI EREDETE. Ez dönti el, jár-e hozzá "Teljesítési igazolás
   * kiállítása" gomb (csak MAINTENANCE-hez) -- lásd a felület saját
   * feltételét, nem itt.
   */
  kind: ServiceJobKind;
  /** A karbantartás fajtája (kártya c8f4ec0c): csak karbantartási lapon, és csak ha megadták. */
  maintenanceKind?: AssetMaintenanceKind | null;
  /** Az általános karbantartás lépései (kártya e8d15fd8): csak a GENERAL fajtájú lapon, egyébként `null`. */
  maintenanceSteps?: MaintenanceStepTimes | null;
  /** A szervizben keletkezett külső munkalapok az eszköz iratai közül, a lap szerint (kártya e8d15fd8). Belső nézet. */
  serviceWorksheets?: ServiceJobServiceWorksheet[];
  title: string;
  description: string | null;
  status: ServiceJobStatusValue;
  partnerStatus: ServiceJobPartnerStatus;
  partnerStatusLabel: string;
  /**
   * A KÖZÖS ÁLLAPOT ÉS AZ OKA (kártya 7f23785c, `common-service-status.ts`): a
   * tárolt állapotból és a munkalapok tényeiből levezetve, a szerveren. A
   * szerver 2026-11-25 óta mindig küldi; a típusban azért opcionális, mert a
   * kliensek fixtúrái és a régi mobil buildek nélküle épülnek. A partner
   * rövidebb listája a 4. szeletben ebből készül.
   */
  commonStatus?: CommonServiceStatus;
  commonReason?: CommonServiceStatusReason | null;
  /**
   * A PARTNER LEZÁRT JEGYÉNEK KIMENETELE (kártya 7f23785c, 4. szelet; acrobot 61894): `CANCELLED`, ha a lezárt jegy meghiúsult, minden
   * más esetben `null`. A partner `Lezárva` szava a teljesült és a meghiúsult jegyre is áll; ez a mező mondja ki a különbséget
   * („Nem teljesült" második sor), és erre áll a dokumentumcsomag kapuja is. Opcionális, mint a `commonStatus`: a szerver mindig küldi.
   */
  partnerClosedReason?: PartnerClosedReason | null;
  customerName: string | null;
  /**
   * A PARTNER AZONOSITOJA, A NEVE MELLE.
   *
   * A NEV MEGJELENITESRE JO, SZURESRE NEM. A csatolhato lapok listaja a jegy
   * partnerere szukul, es ahhoz a felhasznalonak az AZONOSITOT kell atadnia --
   * a nevbol nem lehet lekerdezni, es ket azonos nevu sor nem is
   * kulonboztethetne meg.
   *
   * `null`, ha a jegynek meg nincs partnere. Ilyenkor a felulet a listat NEM
   * keri le: partner nelkul a csatolas ugyis elutasitana, es egy ures valaszto
   * ott ugy nezne ki, mintha nem lenne mit csatolni.
   */
  customerId: string | null;
  /**
   * HOL VAN A BAJ: a partner helyszine a jegyen.
   *
   * KET MEZO, ES NEM EGY. Az azonosito szureshez es tovabbi lepesekhez kell (a
   * munkalap ugyanezt a fat hasznalja), a nev a kepernyore. Csak az azonositot
   * adni azt jelentene, hogy a kliens kulon lekerdezessel oldja fel -- csak a
   * nevet adni pedig azt, hogy nem lehet ra epiteni.
   *
   * A nev EGY SZINT SZULOVEL jon, ha van (`Nagy fokamedence / Biodom`), mert a
   * nev csak testverek kozott egyedi. A teljes ut nem fer ide: a fa melysege
   * nem korlatos.
   *
   * Mindketto `null`, ha a jegynek nincs helyszine -- es az a mai jegyek
   * mindegyike, mert a mezo 2026-09-14-en keletkezett.
   */
  departmentId: string | null;
  /**
   * A HELYSZIN TELJES UTJA, a gyokertol lefele, egy-egy elemmel szintenkent.
   *
   * MIERT NEM ELEG A NEV, ES MIERT NEM ELEG A SZULO SEM: a kod es a nev csak
   * TESTVEREK kozott egyedi, tehat ket TAVOLI ag alatt ugyanaz a "Biodóm (BIO)"
   * megengedett es termeszetes. Ez a mezo korabban a szulot es a nevet fuzte
   * ossze -- az EGY szinttel tobb, de harom szintnel meg mindig nem mondja meg,
   * melyik agrol van szo.
   *
   * Balazs merte vissza 2026-09-16-an: a munkalap adatlapjan `NMD —
   * Nagymedence` allt, es abbol nem derul ki, melyik medencerol.
   *
   * `null`, ha a jegynek nincs helyszine. URES TOMB SOHA: az azt allitana, hogy
   * az ut ismert es nulla hosszu.
   */
  departmentPath: string[] | null;
  departmentName: string | null;
  createdAt: string;
  /**
   * A TERVEZETT IDŐPONT MEZŐ MARAD, ÉS NEM SZÁRMAZTATOTT.
   *
   * Más természetű, mint a másik kettő: ez TERV, nem esemény. Valaki
   * BEÁLLÍTJA, jövőbeli időpontra, és a naplóból soha nem vezethető le, mert
   * nem történt meg semmi.
   */
  scheduledAt: string | null;
  /**
   * MA MINDKETTŐ MINDEN JEGYEN `null`, ÉS EZ SZÁNDÉKOS.
   *
   * Az időpontok FORRÁSA a napló: a `timeline` státusz-bejegyzéseiből derül ki,
   * mikor lépett a jegy `IN_PROGRESS`-be és mikor `COMPLETED`-be. A lépés
   * NEM írja ezt a két mezőt, mert az második írót csinálna egy tényre, és
   * két elcsúszott időpont NÉMA hiba: két képernyő, két válasz, és senki nem
   * keresi.
   *
   * A mezők attól szerepelnek a válaszban, hogy a séma hordozza őket, és egy
   * kihagyott mező később csendes hiánynak látszana. A séma megjegyzése mondja
   * meg, mi hozná vissza a mezős irányt (indexelt lekérdezés a számlázáshoz).
   */
  startedAt: string | null;
  completedAt: string | null;
  /** Amit a jegy tehet innen. Üres, ha a jegy lezárult. */
  allowedSteps: ServiceJobStatusValue[];
  /** A három forrás egy időrendben, legújabb felül. A szerver rendezte. */
  timeline: ServiceJobTimelineEntry[];
  /**
   * A JEGY ALTAL ERINTETT ESZKOZOK, SAJAT LISTAKENT.
   *
   * === MIERT KULON MEZO, HA A `timeline` MAR TARTALMAZZA OKET ===
   *
   * A naplo az esemenyek IDORENDJE: ott az eszkoz egy BEJEGYZES, a sorrendje a
   * fesules szabalya szerint all, es a lista barmikor szukulhet (szures,
   * lapozas) anelkul, hogy az ESZKOZOK halmaza valtozna.
   *
   * A hibajegybol nyitott munkalap ezt a halmazt orokli (2026-09-15). Ha azt a
   * naplobol olvasnank ki, a felvitel egy MEGJELENITESI dontestol fuggne -- es
   * a veszteseg NEMA lenne: a lap egyszer csak kevesebb eszkozzel indulna, es
   * senki nem keresne a naplo szurojenel.
   *
   * URES TOMB ERVENYES VALASZ, nem hiba: a jegy keletkezhet eszkoz megnevezese
   * nelkul.
   */
  assets: ServiceJobAssetLink[];
  /**
   * AKIKRE A JEGYET DELEGÁLTÁK, a kiosztás sorrendjében (a régebbi elöl).
   *
   * ÜRES LISTA IS ÉRVÉNYES VÁLASZ, és nem hiba: egy jegy megszülethet
   * delegálás nélkül, és az iroda később osztja ki. A mező attól van mindig
   * jelen, hogy egy hiányzó kulcs a felületen `undefined`-ként csendes hibát
   * adna -- egy üres tömb viszont pontosan azt mondja, amit jelent.
   */
  assignees: ServiceJobAssignee[];
  /**
   * The maintenance job's item source (`ServiceJobSource`); `null` when the
   * job has neither an order sheet nor a contract (every repair ticket).
   * Internal only: `partnerServiceJobDetail` copies field by field and does
   * not pass it.
   */
  source: ServiceJobSource | null;
}

/**
 * EGY TÖRÖLT CSATOLMÁNY NYOMA.
 *
 * A SOR AKKOR KELETKEZIK, AMIKOR A FÁJL MEGSZŰNIK, és ez a lényege: amíg a
 * csatolmány megvan, a saját létezése a nyoma - ott áll a listán, letölthető,
 * látszik a mérete. Egy törölt fájl viszont nyomtalanul eltűnik, a tárolóból is,
 * és onnantól ez az egyetlen hely, ahol megmarad, hogy VOLT, és hogy KI vette le.
 *
 * Ezért nem szimmetrikus a naplózás: a feltöltés nem kerül bele, a törlés igen.
 *
 * A `fileName` MÁSOLAT, nem hivatkozás - a dokumentum sora addigra nincs meg.
 * Az `actorName` elhagyható: egy azóta törölt felhasználó nem viszi magával a
 * naplót, ahogy az állapotváltásoknál sem.
 */
export interface ServiceJobDocumentRemoval {
  id: string;
  fileName: string;
  /**
   * A MI BESOROLASUNK, nem a fajlnev vege: egy `.pdf` lehet bizonyito fenykep
   * scannelve is. Nelkule a naplo azt mondana, hogy egy FAJL tunt el, de nem
   * azt, MILYEN.
   */
  documentType: ServiceJobDocumentType;
  /**
   * AKI TOROLTE, ES AMIKOR. Az `actorName` elhagyhato: egy azota torolt
   * felhasznalo nem viszi magaval a naplot, ahogy az allapotvaltasoknal sem.
   */
  actorName: string | null;
  removedAt: string;
  /**
   * ES AKI FELTOLTOTTE, ES AMIKOR -- A TOROLT SORBOL ATVEVE.
   *
   * A feltoltes MA IS rogzitve van, csak nem a naploban: a csatolmany sora
   * hordozza. A torles viszont AZT A SORT viszi el, tehat a feltoltes nyoma
   * vele egyutt tunne el. Ez a ket mezo azert all itt, hogy egy torles EGY
   * dolgot semmisitsen meg, ne kettot.
   *
   * Az `uploadedAt` a regebbi bejegyzeseknel `null`: a mezo 2026-09-15-en
   * keletkezett, es a korabbi sorok nem hordozzak. A `null` itt azt mondja,
   * hogy NEM TUDJUK -- nem azt, hogy nem volt feltoltve.
   */
  uploadedByName: string | null;
  uploadedAt: string | null;
}

export type ServiceJobTimelineEntry =
  | {
      kind: "status";
      at: string;
      sortKey: string;
      event: ServiceJobStatusEvent;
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
      removal: ServiceJobDocumentRemoval;
    }
  /** Az általános karbantartás egy lépése (kártya e8d15fd8, acrobot 63965): belső bejegyzés, a partner idővonalába nem kerül. */
  | {
      kind: "step";
      at: string;
      sortKey: string;
      step: MaintenanceStep;
    };

/**
 * A HÁROM FORRÁS EGY IDŐRENDI NAPLÓVÁ, LEGÚJABB FELÜL (Balázs, 2026-09-02).
 *
 * A SORREND DETERMINÁLT, és ez nem szőrszálhasogatás: azonos időbélyegnél (egy
 * tranzakcióban keletkezett sorok, vagy másodperc-pontosságú import) a
 * rendezés magától nem stabil, és ugyanaz a jegy két lekérdezésen más
 * sorrendben adná vissza ugyanazokat a sorokat. A másodlagos kulcs a fajta,
 * a harmadlagos az azonosító - mindkettő állandó.
 */
/** A rögzített lépések idővonal-bejegyzései; a `sortKey` a lépés sorszáma, hogy azonos időnél is a lépések sorrendje maradjon. */
function maintenanceStepEntries(
  steps: MaintenanceStepTimes | null | undefined,
): ServiceJobTimelineEntry[] {
  if (!steps) return [];
  const fields: Array<[MaintenanceStep, string | null]> = [
    ["REMOVED", steps.removedAt],
    ["AT_SERVICE", steps.atServiceAt],
    ["REINSTALLED", steps.reinstalledAt],
    ["COMMISSIONED", steps.commissionedAt],
  ];
  return fields.flatMap(([step, at], index) =>
    at ? [{ kind: "step" as const, at, sortKey: String(index), step }] : [],
  );
}

export function serviceJobTimeline(detail: {
  events: ServiceJobStatusEvent[];
  worksheets: ServiceJobWorksheetLink[];
  assets: ServiceJobAssetLink[];
  /**
   * KÖTELEZŐ MEZŐ, NEM ELHAGYHATÓ - ÉS EZ SZÁNDÉKOS.
   *
   * Egy `?` itt azt jelentené, hogy aki elfelejti átadni, ÜRES naplót kap a
   * törlésekről, és a hiány pontosan úgy nézne ki, mintha soha nem törölt volna
   * senki semmit. Kötelezőként a fordító kérdezi meg a hívót, nem a felhasználó.
   */
  documentRemovals: ServiceJobDocumentRemoval[];
  /** Az általános karbantartás lépései (kártya e8d15fd8): a rögzített lépések idővonal-bejegyzést kapnak. Elhagyható: hibajegyen és a nem általános lapon nincs. */
  maintenanceSteps?: MaintenanceStepTimes | null;
}): ServiceJobTimelineEntry[] {
  const entries: ServiceJobTimelineEntry[] = [
    ...detail.events.map((event): ServiceJobTimelineEntry => ({
      kind: "status",
      at: event.createdAt,
      sortKey: event.id,
      event,
    })),
    ...detail.worksheets.map((worksheet): ServiceJobTimelineEntry => ({
      kind: "worksheet",
      at: worksheet.createdAt,
      sortKey: worksheet.id,
      worksheet,
    })),
    ...detail.assets.map((asset): ServiceJobTimelineEntry => ({
      kind: "asset",
      at: asset.attachedAt,
      sortKey: asset.id,
      asset,
    })),
    ...detail.documentRemovals.map((removal): ServiceJobTimelineEntry => ({
      kind: "document",
      at: removal.removedAt,
      sortKey: removal.id,
      removal,
    })),
    ...maintenanceStepEntries(detail.maintenanceSteps),
  ];

  return entries.sort((a, b) => {
    if (a.at !== b.at) return a.at < b.at ? 1 : -1;
    if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
    if (a.sortKey === b.sortKey) return 0;
    return a.sortKey < b.sortKey ? -1 : 1;
  });
}

/**
 * EGY MUNKALAP NEVE A JEGY ALATT: NÉV, ÉS ZÁRÓJELBEN AMI AZONOSÍTJA.
 *
 * Balázs kérése, 2026-09-16: a jegy alatt eddig CSAK a szám állt, piszkozatnál
 * pedig a "Piszkozat" szó. Az utóbbi MINDEN számozatlan lapnál ugyanaz, tehát
 * két piszkozat a jegy alatt megkülönböztethetetlen volt, és a lista nem
 * mondta meg, miről szól a lap - csak azt, hogy van.
 *
 * A NÉV ELŐRE KERÜL, A ZÁRÓJELBE AZ, AMI EDDIG OTT ÁLLT. Lezárt lapnál ez a
 * szám, piszkozatnál a szó. Így a sor akkor is olvasható marad, ha valaki a
 * számot keresi - csak már nem az az első, amit lát.
 *
 * NÉV NÉLKÜL A RÉGI ALAK MARAD, üres zárójel nélkül: a `""` azt jelenti, hogy
 * nem tudjuk a nevet (a laphoz nincs verzió), és egy "(Piszkozat)" felirat egy
 * hiányzó név előtt többet állítana, mint amit tudunk.
 *
 * === MIÉRT ITT ÁLL, ÉS NEM A WEBES CSOMAGBAN (2026-09-21) ===
 *
 * 2026-09-21-ig az `apps/web` saját `service-job-labels.ts` fájljában lakott.
 * A partnerportál ugyanezt a listát rajzolja ki a jegy alatt, és az `apps/web`
 * forrását nem érheti el (a `@acropora/partner` egyetlen belső függősége a
 * `@acropora/types`). Két másolat két helyen ugyanarra a sorra: a portálon és
 * a belső lapon UGYANAZ a munkalap kétféleképpen nézne ki, és a különbség
 * néma volna.
 *
 * A HELYE NEM ÖNKÉNY: a `serviceJobTimeline` -- ugyanennek a naplónak a
 * rendezése -- már itt áll, ugyanabból az okból (a mobil és a web külön
 * írná meg, és a két sorrend elcsúszna).
 */
export function serviceJobWorksheetLabel(worksheet: {
  number: string | null;
  subject: string;
}): string {
  const azonosito = worksheet.number ?? "Piszkozat";
  const nev = worksheet.subject.trim();
  return nev ? `${nev} (${azonosito})` : azonosito;
}

/**
 * A MUNKALAP KÉT SORA A LISTÁKBAN (Balázs, 2026-10-26 12:48 UTC, OS szál, msg
 * 1564259312728150148): a fő sor a tárgy, alatta a szám vagy a „Még nincs
 * száma", mindenhol egyformán.
 *
 * ÜRES TÁRGYNÁL a szám lép a fő sorba, és a második sor elmarad: a fő sor
 * sosem üres, és a szám nem áll kétszer. Üres tárgy előfordulhat: a DTO
 * `MinLength(1)`-e a vágás ELŐTT mér, tehát egy szóközökből álló tárgy üresként
 * mentődik (barracuda, #1891 review).
 */
export function worksheetListLines(worksheet: {
  number: string | null;
  subject: string;
}): { main: string; detail: string | null } {
  const szam = worksheet.number ?? "Még nincs száma";
  const nev = worksheet.subject.trim();
  return nev ? { main: nev, detail: szam } : { main: szam, detail: null };
}

/**
 * A NÉGY LÁTSZÓ ÁLLAPOT FELIRATA, A PARTNER NYELVÉN.
 *
 * NÉGY ÁLLAPOT KIFELÉ, NYOLC BELÜL (Balázs döntése, 2026-09-02: „Legyen a
 * 4/8"). A kettő nem két rendszer: a nyolc a négynek a RÉSZLETEZÉSE. Hogy egy
 * jegy alkatrészre vár vagy az ügyfélre, az a MI munkaszervezésünk -- a
 * partnernek mindkettő egyszerűen „feldolgozás alatt".
 *
 * A NÉGY NEVE A PARTNER NYELVE, nem a miénk: „Feldolgozás alatt" -- ezt
 * Balázs 2026-08-26-án szó szerint így mondta.
 */
export const PARTNER_STATUS_LABELS: Record<ServiceJobPartnerStatus, string> = {
  NEW: "Új",
  IN_PROGRESS: "Feldolgozás alatt",
  COMPLETED: "Elkészült",
  CLOSED: "Lezárva",
};

/**
 * A nyolc belső állapot leképezése a négy látszóra.
 *
 * A `CANCELLED` a `CLOSED` alá esik: a partner felé az elállt jegy is lezárt
 * ügy. Hogy MIÉRT zárult le, az a mi oldalunk -- és egy külön „elállt" állapot
 * kifelé olyan magyarázatot kérne, amit nem minden esetben akarunk megadni.
 *
 * === MIÉRT ITT ÁLL, ÉS NEM A SZERVEREN (2026-09-21) ===
 *
 * 2026-09-21-ig az `apps/api` `service-job-status.ts` fájljában lakott, és
 * EGY HELYEN állt -- ami helyes volt, amíg egyetlen felületnek kellett. A
 * partnerportál viszont a jegy NAPLÓJÁBAN is meg akarja nevezni, melyik
 * állapotba lépett a jegy, és a napló-bejegyzés csak a BELSŐ értéket hordozza
 * (`ServiceJobStatusEvent.toStatus`). A szerver a lista- és a részletválaszba
 * beteszi a mai feliratot, a naplósorokba nem.
 *
 * A TARTALOM TEHÁT LÉTEZETT, csak nem volt olyan helye, ahonnan a portál
 * elérhette volna -- a partner saját, letölthető dokumentumcsomagja MA IS
 * ezzel a felirattal írja ki ugyanazt az eseményt.
 *
 * AMI NEM VÁLTOZIK: a szerver továbbra is ugyanezt küldi a válaszban, és a
 * leképezés továbbra is EGY helyen áll. Az `apps/api` innen olvassa, a saját
 * Prisma-típusára szabott burkolókkal, és a séma-tükör őrzője ott is marad --
 * ez a csomag a kliensé is, tehát nem függhet az adatbázis-klienstől.
 *
 * === A COMPLETED 2026-11-25 ÓTA LEZÁRVA, NEM ELKÉSZÜLT (kártya 7f23785c) ===
 *
 * A közös állapot-listában az Elkészült a kész, de még aláírásra vagy
 * átadásra váró munka, a lezárt (aláírt és átadott) jegy Lezárva. Ez a tábla
 * a munkalapok tényei NÉLKÜL képez (napló-esemény, kimutatás, csomag-napló),
 * tehát pontosan azt adja, amit a közös leképezés tények nélkül
 * (`partnerStatusFromCommon(commonJobStatus(s, []))`; a teszt soronként
 * összeveti). Az Elkészült így csak a lista és az adatlap jegyére áll be, ahol
 * a szerver a lapokat is olvassa.
 */
const PARTNER_STATUS: Record<ServiceJobStatusValue, ServiceJobPartnerStatus> = {
  NEW: "NEW",
  TRIAGED: "IN_PROGRESS",
  SCHEDULED: "IN_PROGRESS",
  IN_PROGRESS: "IN_PROGRESS",
  WAITING_FOR_PARTS: "IN_PROGRESS",
  WAITING_FOR_CUSTOMER: "IN_PROGRESS",
  COMPLETED: "CLOSED",
  CANCELLED: "CLOSED",
};

/**
 * A NYOLC ÁLLAPOT, FUTÁSIDŐBEN -- ÉS NEM KÉZZEL ÍRT LISTAKÉNT.
 *
 * A `PARTNER_STATUS` típusa `Record<ServiceJobStatusValue, ...>`, tehát a
 * FORDÍTÓ követeli meg, hogy minden állapot szerepeljen benne. A kulcsai így
 * egy TELJES felsorolást adnak, ami egy kilencedik állapot felvételekor
 * magától bővül -- egy külön, kézzel írt tömb épp az új esetet hagyná ki, és
 * nem szólna róla semmi.
 */
export const ALL_SERVICE_JOB_STATUS_VALUES = Object.keys(
  PARTNER_STATUS,
) as ServiceJobStatusValue[];

export function partnerVisibleStatus(
  status: ServiceJobStatusValue,
): ServiceJobPartnerStatus {
  return PARTNER_STATUS[status];
}

export function partnerStatusLabel(status: ServiceJobStatusValue): string {
  return PARTNER_STATUS_LABELS[partnerVisibleStatus(status)];
}

/**
 * A NEGY LATSZO ALLAPOT SZINE, A PARTNER-PORTAL JELVENYENEK.
 *
 * UJ, 2026-09-24 (a hibajegy-lista es -adatlap arculati parositasa a
 * regi `service-job-list-page.tsx` mintaja szerint, 2026-11-26 ota torolve). A visszateresi ertek SZO
 * SZERINT ugyanaz a hat-erteku unio, mint a `@acropora/ui`
 * `ServiceTone`-ja -- a tipust itt NEM importaljuk onnan, mert az egy React-
 * komponens-csomag, ez a fajl pedig keret- es UI-fuggetlen marad (lasd a
 * `@acropora/ui` `service-detail-chrome.tsx` fejleceben a hasonlo dontest a
 * `ServiceBackLink`-nel). A strukturalis egyezes eleg ahhoz, hogy a hivo
 * kozvetlenul atadhassa a `ServiceStatusBadge`-nek.
 *
 * A NEGY SZIN NEM TALALGATAS: az internal `JOB_STATUS_TONE`
 * (`apps/web/.../service-job-labels.ts`) nyolc allapotanak a tobbsegi
 * hangulatat kovetik -- NEW=kek, a harom "aktivan dolgozunk rajta" allapot
 * kozul ketto (TRIAGED, SCHEDULED, IN_PROGRESS) lila, COMPLETED=zold,
 * CANCELLED=semleges. A partner IN_PROGRESS bucketje ket tovabbi belso
 * allapotot is elnyel (WAITING_FOR_PARTS, WAITING_FOR_CUSTOMER, mindketto
 * belul sargas/amber), ezert ITT a lila NEM azonos allitas, csak a
 * legjellemzobb valasztas a bucket tobbsegere -- ha ez valaha ferehelyre
 * vezetne, a bontas maga (nem a szin) az, amit ujra kell gondolni.
 *
 * A PARAMETER SZANDEKOSAN A NEGYERTEKU `ServiceJobPartnerStatus`, NEM A
 * NYOLCERTEKU BELSO ALLAPOT. A hivo (partner-portal) oldalan MINDEN listaelem
 * es reszletlap MAR hordozza a `partnerStatus` mezot -- ugyanugy, ahogy a
 * `partnerStatusLabel`-t is a szerver szamolja ki elore -- tehat a belso
 * `status` mezonek a kliens oldalon SOHA nincs ra szuksege. Ha a fuggveny a
 * nyolcerteku bemenetet fogadna, egy jovobeli hivo konnyen atadhatna a
 * `ticket.status`-t (a nyers belso allapotot) a kliens kodban, pontosan azt a
 * mintat torve, amit a partner-portal tobbi fajlja tudatosan kerul.
 */
const PARTNER_STATUS_TONE: Record<
  ServiceJobPartnerStatus,
  "neutral" | "purple" | "green" | "amber" | "red" | "blue"
> = {
  NEW: "blue",
  IN_PROGRESS: "purple",
  COMPLETED: "green",
  CLOSED: "neutral",
};

export function partnerStatusTone(
  status: ServiceJobPartnerStatus,
): "neutral" | "purple" | "green" | "amber" | "red" | "blue" {
  return PARTNER_STATUS_TONE[status];
}

/**
 * A PARTNERNEK KULDOTT RESZLETLAP -- SAJAT TIPUS, NEM A BELSO MEGSZURVE.
 *
 * === A DONTES, ES AMIERT NEM SZURO-LISTA ===
 *
 * Balazs, 2026-09-21 12:07:32 UTC (Discord, fo csatorna, message_id
 * 1551565542886740020): "elfogadom a javaslatodat, johet a kovetkezo".
 * A javaslat: a partner PARTNER ALAKU valaszt kapjon, ne a belso reszletlapot
 * egy kepernyovel megszurve. Az indok: a "nem latja" NEM vedelem -- a bongeszo
 * fejlesztoi ablaka elolvassa a valaszt.
 *
 * A KULONBSEG AZ ALAPERTELMEZESBEN VAN, es ez a lenyeg: ha valaki holnap uj
 * mezot tesz a belso reszletlapra, a SAJAT TIPUS mellett az NEM megy ki
 * magatol. Egy szuro-lista ("ezeket vedd ki") mellett igen. Ugyanaz az elv,
 * mint a default-deny.
 *
 * === MI HIANYZIK A BELSOHOZ KEPEST, ES MIERT ===
 *
 * Tizenegy mezo, amit a portal MA SEM olvas (merve 2026-09-21, ket modszerrel
 * es kontrollal): hidden, status, customerName, customerId, departmentId,
 * departmentName, scheduledAt, startedAt, completedAt, allowedSteps,
 * assignees.
 *
 * A `status` kulon emlitest erdemel: a partner a `partnerStatus` es a
 * `partnerStatusLabel` mezot kapja. A belso, nyolc erteku allapot SOHA nem
 * megy ki -- pontosan ezert letezik a ket partner-mezo.
 */
export interface ServiceJobPartnerDetail {
  /**
   * A LAP FAJTÁJA (Luca, 2026-11-18; acrobot 55980): a partner portál ebből dönti el, melyik menüpont alatt (Hibajegyek vagy Karbantartás) és milyen szavakkal mutatja.
   */
  kind: ServiceJobKind;
  /**
   * KARBANTARTÁSNÁL: minden munkalap aláírva (a karbantartásnak nincs állapotgépe, a partneri állapot-felirat nem értelmezhető rá). Csak a MAINTENANCE lapon van.
   */
  maintenanceDone?: boolean;
  reporterPersonName?: string | null;
  /** Shared formatted label, including the partner-side person. */
  reporterName?: string | null;
  id: string;
  jobNumber: string;
  title: string;
  description: string | null;
  partnerStatus: ServiceJobPartnerStatus;
  partnerStatusLabel: string;
  /** Lásd `ServiceJobDetail.partnerClosedReason`: a „Nem teljesült" sor és a csomag kapuja. */
  partnerClosedReason?: PartnerClosedReason | null;
  departmentPath: string[] | null;
  createdAt: string;
  timeline: ServiceJobPartnerTimelineEntry[];
  assets: ServiceJobAssetLink[];
}

/**
 * A NAPLO-SOR PARTNER ALAKJA.
 *
 * KET DOLOG HIANYZIK A BELSOHOZ KEPEST, ES KET KULON DONTES ALL MOGOTTUK:
 *
 *   a MEGJEGYZES (`note`)   Balazs, 2026-09-21 10:5x: "a megjegyzes nem kell a
 *                           nev igen". A kezelo szabad szoveget ir a
 *                           statuszvaltashoz; semmi nem mondja ki rola, hogy
 *                           ugyfelnek szol.
 *   a BELSO ALLAPOT         a `fromStatus` es a `toStatus` a nyolc erteku belso
 *                           enum. Helyettuk `isCreation` all -- a portal
 *                           EDDIG IS csak annyit hasznalt beloluk, hogy a
 *                           `fromStatus` null-e (merve: `naplo-sor.ts`).
 *
 * A NEV MARAD (`actorName`), mert Balazs kimondta. Kulon allitas orzi,
 * kulonben a takaritas azt is elvinne.
 *
 * AZ `isCreation` NEVE SZANDEKOSAN NEM UTAL AZ ENUM ERTEKEIRE. Egy
 * `fromStatusWasNew` alaku nev a szokincset a NEVEN keresztul szivarogtatna ki.
 *
 * === A PARTNERI FELIRAT (2026-09-21 delutan) ===
 *
 * A belso enum kivetele utan a portal naplosora nem tudta MEGNEVEZNI, milyen
 * allapotba lepett a jegy -- nem azert, mert nem fert hozza a lekepezeshez
 * (az ITT all, ebben a fajlban), hanem mert az ERTEK nem volt a kezeben.
 *
 * A `partnerStatusLabel` ezt a hianyt zarja be, es NEM TAGITJA vissza a
 * szukitest. Harom fuggetlen merés all mogotte:
 *
 *   1. ugyanez a felirat MA IS kimegy a JEGY szintjen
 *      (`ServiceJobPartnerDetail.partnerStatusLabel`);
 *   2. ugyanez a felirat MA IS kimegy UGYANERRE AZ ESEMENYRE a partner
 *      letoltheto dokumentumcsomagjaban (`service-job-package-log.ts`, a
 *      `belso` kapcsolo `scope.kind === "internal"`-bol jon, tehat partnernel
 *      hamis -- es a felirat akkor is ott van);
 *   3. a szokincs a NEGY erteku partner-tabla, nem a nyolcé.
 *
 * AZ ATFEDES, MERVE, MERT KULONBEN FELREVEZET: a nyolc belso es a negy partneri
 * felirat KET SZON azonos (`Uj`, `Elkeszult`), mert azokra a lekepezes
 * azonossag (NEW -> NEW, COMPLETED -> COMPLETED). Ez NEM szivargas: ugyanaz a
 * szo ugyanazt az allapotot jelenti mind a ket szokincsben. Ami kifele SOHA nem
 * mehet, az a hat tobbi belso felirat (`Felmerve`, `Utemezve`, `Folyamatban`,
 * `Alkatreszre var`, `Ugyfelre var`, `Meghiusult`) es maga az enum.
 *
 * A MEZO A FELIRAT, NEM AZ ALLAPOT. A negy erteku `partnerStatus` enumot
 * SZANDEKOSAN nem tesszuk ide: a portal ma szoveget rajzol, es egy mezo, amit
 * senki nem olvas, ugyanugy a droton van.
 */
export interface ServiceJobPartnerStatusEvent {
  id: string;
  /** Igaz, ha ez a sor a jegy KELETKEZESE, nem egy kesobbi allapotvaltas. */
  isCreation: boolean;
  /**
   * A PARTNERI felirat ahhoz az allapothoz, amibe a jegy ekkor lepett
   * (`PARTNER_STATUS_LABELS`, negy ertek). A belso, nyolc erteku felirat
   * SOHA nem kerul ide -- lasd a fejlec atfedes-bekezdeset.
   */
  partnerStatusLabel: string;
  actorName: string | null;
  createdAt: string;
}

export type ServiceJobPartnerTimelineEntry =
  | {
      kind: "status";
      at: string;
      sortKey: string;
      event: ServiceJobPartnerStatusEvent;
    }
  | {
      kind: "worksheet";
      at: string;
      sortKey: string;
      worksheet: ServiceJobPartnerWorksheetLink;
    }
  | { kind: "asset"; at: string; sortKey: string; asset: ServiceJobAssetLink }
  | {
      kind: "document";
      at: string;
      sortKey: string;
      removal: ServiceJobDocumentRemoval;
    };

/**
 * A BELSO RESZLETLAPBOL A PARTNER ALAKJA -- TISZTA FUGGVENY.
 *
 * ITT, A KOZOS CSOMAGBAN ALL, nem az API-ban: igy a partner kliens ugyanazt a
 * TIPUST latja, amit a szerver eloallit, es a ketto nem tud elcsuszni.
 *
 * MINDEN MEZO KIIRVA, nem `...detail` szorassal. Ez nem stilus: a szoras
 * pontosan azt az alapertelmezest venne el, amiert ez a tipus letezik -- egy
 * holnap felvett belso mezo magatol atmenne rajta.
 */
/**
 * A LISTA-SOR PARTNER ALAKJA (kartya a0660885, 2026-10-05).
 *
 * A 10-04-i szerviz-felmeres merte: a `GET /service/jobs` lista partnernek is
 * kiadta a delegaltak teljes rekordjat (nev, felhasznalo-azonosito, a
 * delegalas ideje). A dontes (acrobot 26185): a kollega NEVE a partnernek
 * lathato, ugyanugy, mint a munkalap-listan es a jegy-naplon; az azonosito es
 * az ido nem. Ugyanaz az elv, mint a reszletlapon (Balazs, 2026-09-21
 * 12:07:32 UTC): a partner SAJAT ALAKOT kap, mert a "nem latja" nem vedelem.
 *
 * A belso allapot (`status`) es a szamlalo-kulcsok maradnak: a partner portal
 * a `counts`-ot a belso allapotok szerint osszegzi
 * (`apps/partner/src/lib/ticket-scope-counts.ts`). Szemelyes adat nincs bennuk.
 *
 * A KOZOS ALLAPOT ES AZ OKA NEM MEGY KI (kartya 7f23785c, 4. szelet; barracuda
 * 61910 kerdese): a `commonReason` belso munkaszervezes („alkatreszre",
 * „atadasra var"), a partner a rovidebb listat kapja a `partnerStatus`-ban es a
 * `partnerClosedReason`-ben. Ugyanaz az elv, mint a reszletlapon (2026-10-04, 2.
 * dontes): a partner nem kap uj mezot, amit ma sem lat.
 */
export function partnerServiceJobListItem(
  item: ServiceJobListItem,
): ServiceJobListItem {
  const {
    assignees,
    commonStatus: _commonStatus,
    commonReason: _commonReason,
    ...partner
  } = item;
  return {
    ...partner,
    assigneeNames: (assignees ?? []).map((assignee) => assignee.name),
  };
}

export function partnerServiceJobDetail(
  detail: ServiceJobDetail,
): ServiceJobPartnerDetail {
  const sheets = detail.timeline.flatMap((entry) =>
    entry.kind === "worksheet" ? [entry.worksheet] : [],
  );
  return {
    id: detail.id,
    jobNumber: detail.jobNumber,
    kind: detail.kind,
    ...(detail.kind === "MAINTENANCE"
      ? {
          maintenanceDone:
            sheets.length > 0 &&
            sheets.every((sheet) => sheet.status === "SIGNED"),
        }
      : {}),
    title: detail.title,
    description: detail.description,
    ...(detail.reporterPersonName
      ? {
          reporterPersonName: detail.reporterPersonName,
          reporterName: detail.reporterName ?? null,
        }
      : {}),
    partnerStatus: detail.partnerStatus,
    partnerStatusLabel: detail.partnerStatusLabel,
    partnerClosedReason: detail.partnerClosedReason ?? null,
    departmentPath: detail.departmentPath,
    createdAt: detail.createdAt,
    assets: detail.assets,
    // az általános karbantartás lépései belső bejegyzések: a partner idővonalába nem kerülnek
    timeline: detail.timeline
      .filter(
        (entry): entry is Exclude<typeof entry, { kind: "step" }> =>
          entry.kind !== "step",
      )
      .map((entry) =>
        entry.kind === "status"
          ? {
              kind: "status" as const,
              at: entry.at,
              sortKey: entry.sortKey,
              event: {
                id: entry.event.id,
                isCreation: entry.event.fromStatus === null,
                /*
                A BELSO ERTEKBOL LESZ PARTNERI FELIRAT, ES A NYERS ERTEK ITT
                MARAD. Ez a fuggveny az EGYETLEN hely, ahol a ketto talalkozik
                -- ezert all a lekepezes ugyanebben a fajlban, es ezert nem kell
                hozza sem uj vegpont, sem szerver-oldali szamitas.
              */
                partnerStatusLabel: partnerStatusLabel(entry.event.toStatus),
                actorName: entry.event.actorName,
                createdAt: entry.event.createdAt,
              },
            }
          : entry.kind === "worksheet"
            ? {
                kind: "worksheet" as const,
                at: entry.at,
                sortKey: entry.sortKey,
                worksheet: {
                  id: entry.worksheet.id,
                  number: entry.worksheet.number,
                  subject: entry.worksheet.subject,
                  createdAt: entry.worksheet.createdAt,
                  handedOverAt: entry.worksheet.handedOverAt,
                },
              }
            : entry,
      ),
  };
}

/**
 * MELYIK ALAKOT KAPTUK -- ES MIERT KELL EZ KIMONDOTTAN.
 *
 * A `detail` vegpont ket kulonbozo alakot ad vissza a hivo hatokoretol
 * fuggoen. Aki a valaszt olvassa, ezzel valaszthat kozottuk.
 *
 * A JELOLO MEZO AZ `assignees`: a delegaltak listaja BELSO munkaszervezes, es
 * a partner alakjaban SOHA nem szerepel. Egy kulon `kind` mezo olcsobbnak
 * latszana, de AZ IS kimenne a droton -- egy mezo, ami csak arrol szol, hogy
 * mit NEM kuldtunk.
 */
export function isPartnerServiceJobDetail(
  detail: ServiceJobDetail | ServiceJobPartnerDetail,
): detail is ServiceJobPartnerDetail {
  return !("assignees" in detail);
}

/**
 * A LEZART HIBAJEGY KIKULDESE: MIERT NEM MEGY KI.
 *
 * === A NEGY OK NEGY KULON SOR, ES EZ NEM RESZLETEZES ===
 *
 * Mindegyikhez MAS a teendo, es ezert nem lehet egy kozos "nem kuldheto"
 * allapot:
 *
 *     mail-off        a FO kapcsolo zarva       -> a kornyezetet kell megnezni
 *     path-off        EZ az ut zarva            -> a TICKET_MAIL_HANDOVER
 *                     kulcsot kell kinyitni, es semmi mast
 *     no-department   a jegyen nincs helyszin   -> a jegy adata hianyos
 *     no-customer     a helyszinnek nincs gazdaja -> torzsadat-hiba
 *     no-recipient    a gazdanak nincs AKTIV portal-fiokja -> a vevonel
 *                     nincs kinek kikuldeni, es ez NEM a mi hibank
 *
 * === MIERT ITT ALL, ES NEM CSAK A SZERVEREN ===
 *
 * A doentes maga a szerveren szuletik (`handoverMailDecision`), es a felulet
 * CSAK MEGJELENITI. Ha az ot ok a kliensen KULON lenne felsorolva, a ket
 * lista elcsuszhatna -- egy uj ok a szerveren ugy jelenne meg a kezelonek,
 * hogy "ismeretlen", vagy ami rosszabb, egy regi mondat allna mellette.
 *
 * Ezert EGY lista van, itt, es a szerver oldali `HandoverMailSkipReason` ennek
 * az ALIASA (`handover-mail-recipients.ts`), nem masolata.
 */
export type ServiceJobHandoverMailSkipReason =
  | "mail-off"
  | "path-off"
  | "no-redirect"
  | "no-department"
  | "no-customer"
  | "no-recipient";

/**
 * EGY CIMZETT, AHOGY A KEZELO LATJA A KULDES ELOTT.
 *
 * Balazs specje, 2026-09-18 11:29 UTC, szo szerint: az ablakban "latszik a
 * cimzett, cimzettek neve, email cime". A CIM tehat SZANDEKOSAN benne van --
 * es epp ezert all a hozza tartozo vegpont BELSOS hatokorre zarva: a jegy
 * naploja es a partner-portal cimet nem lat, es ez a ketto nem keveredhet.
 */
export interface ServiceJobHandoverMailRecipient {
  readonly name: string;
  readonly email: string;
}

/**
 * A KULDES ELONEZETE: KI KAPNA MEG, ES MI AZ ELOTOLTOTT TARGY.
 *
 * === MIERT KULON LEKERDEZES, ES NEM A KULDES VALASZA ===
 *
 * A specben a kezelo ELOSZOR latja a cimzetteket, es AZUTAN dont. Egy level,
 * amit mar elkuldtunk, nem vonhato vissza -- tehat a cimzett-lista nem lehet
 * a kuldes MELLEKTERMEKE, mert akkor a kezelo utolag tudna meg, kinek irt.
 */
export type ServiceJobHandoverMailPreview =
  | {
      readonly kind: "send";
      readonly recipients: readonly ServiceJobHandoverMailRecipient[];
      /** Az elotoltott targy. A kezelo atirhatja, es akkor az ove megy ki. */
      readonly subject: string;
      /**
       * A mondat a hibajegy linkjevel a partner-portalon, SZO SZERINT, ahogy a level a kezelo szovege ala kerul
       * (Balazs 2026-10-08). A szerver adja, a felulet nem epiti ujra: egy forras. Ures string, ha a szerver nem
       * ismeri a portal webcimet: akkor nem kerul a levelbe semmi.
       */
      readonly portalLinkLine?: string;
    }
  | {
      readonly kind: "skip";
      readonly reason: ServiceJobHandoverMailSkipReason;
    };

/**
 * A KULDES KIMENETELE.
 *
 * A `skipped` NEM hiba: az ot kihagyasi ok barmelyike eloallhat a ket
 * lekerdezes KOZOTT is (a vevo portal-fiokjat kozben inaktivaljak). Ezert a
 * felulet nem feltetelezheti, hogy az elonezet `send` valasza utan a kuldes
 * is `sent` lesz.
 */
/**
 * A KULDES KIHAGYASI OKAI -- HETEN, EGGYEL TOBBEN, MINT AZ ELONEZETE.
 *
 * === MIERT NEM UGYANAZ A HALMAZ, ES MIERT NEM BOVITHETO A MASIK ===
 *
 * A `no-sender` a levelkuldo HIANYA. Az elonezet ezt SZERKEZETILEG nem tudja
 * adni: a kuldot csak a kuldes utja nezi meg (`handover-mail.service.ts`, a
 * `this.sender` ket elofordulasa), az elonezet a cimzett-dontest adja tovabb.
 *
 * Ezert nem szabad a `ServiceJobHandoverMailSkipReason`-t hetedik ertekkel
 * bovíteni: az azt allitana, hogy az elonezet is adhat `no-sender`-t, es a
 * felulet egy olyan agra irna szoveget, ami ott sosem all elo.
 *
 * === ES MIERT NEM MARAD `string` (2026-09-22) ===
 *
 * Eddig az volt. A felulet emiatt a `reason`-t EL SEM OLVASTA: minden kihagyott
 * kuldesre ugyanazt mondta ("nezd meg ujra a cimzetteket") -- es `no-sender`
 * eseten a cimzettekkel semmi baj nincs, tehat a mondat a rossz helyre kuldte a
 * kezelot. Egy `string` mellett a `Record<..., string>` teljessegi orzo nem tud
 * elsulni, mert nincs mire: egy uj ok csendben altalanos szoveget kapna.
 */
export type ServiceJobHandoverMailSendSkipReason =
  | ServiceJobHandoverMailSkipReason
  | "no-sender"
  /**
   * A NYOLCADIK OK, AMIT A SZUKITES TALALT MEG (2026-09-22).
   *
   * A felmeresem HETET mondott; a fordito megallt egy nyolcadikon, amit a
   * `string` elrejtett. A `no-job` akkor all elo, ha a jegy feloldasa `null`-t
   * ad a kuldes kozben -- a lap nyitva volt, tehat a jegy letezett, amikor a
   * kezelo megnyomta a gombot.
   *
   * ES EGY ELTERES, AMIT EZ HOZOTT ELO, DE NEM EZ A PR ZAR LE: ugyanerre az
   * esetre az ELONEZET 404-et dob (`handover-mail.controller.ts`, a preview
   * `null` aga), a KULDES viszont `skipped`-et ad. Ket ut, ugyanaz az allapot,
   * ket kulonbozo valasz. Az egysegesites DONTES, nem tipus-kerdes, ezert itt
   * csak a mai viselkedes kap nevet es szoveget.
   */
  | "no-job";

export type ServiceJobHandoverMailResult =
  | { readonly kind: "sent"; readonly recipients: number }
  | {
      readonly kind: "skipped";
      readonly reason: ServiceJobHandoverMailSendSkipReason;
    }
  | { readonly kind: "refused"; readonly message: string };

/**
 * A KARBANTARTÁSI CSOMAG KIKÜLDÉSE -- UGYANAZ A HÁROM ALAK, MINT A
 * HIBAJEGYES HANDOVER-EN FENT, EGGYEL RÖVIDEBB KIHAGYÁSI LISTÁVAL: a
 * karbantartási lap `customerId`-ja közvetlenül a szerződés vevőjére mutat,
 * nincs `WorksheetDepartment` közbeeső lépés, tehát a `no-department` ok
 * nem értelmezhető itt -- lásd `maintenance-mail-recipients.ts` fejlécét.
 *
 * EGY LISTA VAN, ITT, ugyanazért, amiért a hibajegyes okoknál: a szerver
 * oldali `MaintenanceMailSkipReason` ennek az ALIASA, nem másolata.
 */
export type MaintenancePackageMailSkipReason =
  "mail-off" | "path-off" | "no-redirect" | "no-customer" | "no-recipient";

export interface MaintenancePackageMailRecipient {
  readonly name: string;
  readonly email: string;
}

export type MaintenancePackageMailPreview =
  | {
      readonly kind: "send";
      readonly recipients: readonly MaintenancePackageMailRecipient[];
      readonly subject: string;
    }
  | {
      readonly kind: "skip";
      readonly reason: MaintenancePackageMailSkipReason;
    };

export type MaintenancePackageMailSendSkipReason =
  MaintenancePackageMailSkipReason | "no-sender" | "no-job";

export type MaintenancePackageMailResult =
  | { readonly kind: "sent"; readonly recipients: number }
  | {
      readonly kind: "skipped";
      readonly reason: MaintenancePackageMailSendSkipReason;
    }
  | { readonly kind: "refused"; readonly message: string };

/**
 * A WORKSHEET REFERENCED ON A MAINTENANCE SHEET (card 5b366f5d, Luca 2026-11-19). A REFERENCE, NOT A MOVE: the worksheet stays
 * where it is (its `serviceJobId` does not change) and counts into no sum, settlement or invoice of the maintenance sheet; the
 * link only makes the settlement traceable. Deliberately WITHOUT labour hours and price: a field added here would invite a sum.
 */
export interface ServiceJobLinkedWorksheet {
  worksheetId: string;
  number: string | null;
  subject: string;
  createdAt: string;
  handedOverAt: string | null;
  status: WorksheetVersionStatus;
  /** The location of the worksheet, root first; `null` when it cannot be derived. */
  departmentPath: string[] | null;
  /** The number of the ticket or maintenance sheet the worksheet lives under; `null` for a standalone worksheet. */
  homeJobNumber: string | null;
  /** When the link was made. */
  linkedAt: string;
  /** Internal only: a partner never sees who linked. */
  linkedByName: string | null;
}

/** One entry of the link history (internal only): who linked or unlinked which worksheet, and when. */
export interface ServiceJobLinkedWorksheetEvent {
  id: string;
  kind: "LINKED" | "UNLINKED";
  worksheetId: string | null;
  /** The worksheet number and subject as they were when the event happened. */
  note: string | null;
  actorName: string | null;
  createdAt: string;
}

export interface ServiceJobLinkedWorksheetsResponse {
  items: ServiceJobLinkedWorksheet[];
  /** Empty for a partner: the history is the internal log. */
  history: ServiceJobLinkedWorksheetEvent[];
}

/** A worksheet offered for linking. The ones in the maintenance sheet's own location (and below it) come first. */
export interface ServiceJobLinkableWorksheet {
  worksheetId: string;
  number: string | null;
  subject: string;
  createdAt: string;
  status: WorksheetVersionStatus;
  departmentPath: string[] | null;
  homeJobNumber: string | null;
  inSameLocation: boolean;
}

export interface ServiceJobLinkableWorksheetsResponse {
  items: ServiceJobLinkableWorksheet[];
  /** True when more matched than the page shows: the picker asks for a narrower search. */
  truncated: boolean;
}

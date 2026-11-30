import { apiRequest } from "./client";
import type { ServiceDocumentSummary } from "@/lib/documents/document-view";
import { buildDocumentUpload, type PickedFile } from "./document-upload";
import type { WorksheetLineKind } from "../worksheets/worksheet-line-kind";
import type { WorksheetPhotoPhase } from "../worksheets/maintenance-steps";

/*
  A FAJTA TIPUSA FUGGOSEG NELKULI MODULBOL JON, es ez a fajl csak
  UJRA-EXPORTALJA. Az indok ott all leirva: a teszt-forditas nem oldja fel a
  `@/` aliast, tehat ami a teszt ala eso modulokba is kell, az nem szarmazhat
  innen.

  AZ IMPORT A TOBBI KOZOTT ALL, NEM A FAJL TORZSEBEN: az `import/first` szabaly
  kulonben figyelmeztet -- es a mobil lintje az EGYETLEN valodi linter a
  repoban, tehat ott egy figyelmeztetes sem maradhat.
*/
export type { WorksheetLineKind };

/**
 * A végpont előtagja EGY HELYEN. Ez a fájl korábban 3-szer írta le ugyanezt, és
 * 2026-08-27-én a munkalap-kliens pontosan ezért tudott HÁROM helyen egyszerre
 * rossz előtaggal hívni: a szerkezet megengedte, hogy egy helyen javuljon és a
 * másik kettőben ne. Egy konstansnál ez a hiba nem tud részlegesen megtörténni.
 */
const BASE = "/service/worksheets";

/**
 * MUNKALAPOK A TELEFONON.
 *
 * A telefonon a munkalap MUNKAUTASÍTÁS: a szerelő azt nézi meg, mit kell
 * csinálni, hol, és kire van kiosztva. A lap MEGNYITÁSA, a tételek rögzítése és
 * az ALÁÍRÁS innen is megy; a lezárás és az ár az irodáé (lásd lent).
 *
 * A szerver ugyanazzal a jogosultsággal védi a munkalapot, mint az eszközöket
 * (`service.view` az olvasáshoz, `service.manage` az íráshoz).
 *
 * === EZ A MODUL 2026-09-03 ÓTA ÍR IS, ÉS A KORÁBBI SZŰKÍTÉS INDOKA MEGDŐLT ===
 *
 * Itt korábban az állt, hogy a telefonon szándékosan nincs írás, mert egy
 * félkész lap-írás olyan állapotot hozna létre, amit csak a webes felület tud
 * befejezni. A LAP MEGNYITÁSA nem ilyen: a szerver három mezőt kér
 * (`customerId`, `departmentId`, `subject`), a tételek listája alapértelmezetten
 * ÜRES, tehát a helyszínen nyitott lap TELJES ÉRTÉKŰ, csak még nincs rajta tétel.
 *
 * === ÉS AZ ALÁÍRÁS IS ITT VAN, 2026-09-03 ÓTA ===
 *
 * Itt korábban az állt, hogy az aláíratás az irodai oldalon dől el. Ez a mondat
 * MA MÁR NEM IGAZ: Balázs döntése szerint a lapot a SZERELŐ írja alá, a saját
 * nevében, a telefonon. A régi mondatot nem kiegészítettem, hanem átírtam --
 * egy megjegyzés, ami egy megváltozott szabályt ír le, rosszabb a semminél.
 *
 * Ami továbbra sem itt van: a LEZÁRÁS és az ÁR. Azok az irodai oldalon dőlnek
 * el (Balázs döntése, 2026-09-02), és ez az aláírás előfeltétele is: a szerver
 * csak `AWAITING_SIGNATURE` állapotú verziót ír alá, oda pedig a lezárás visz.
 *
 * A típusok SAJÁT másolatok, nem a `@acropora/types` csomagból jönnek: az Expo
 * app szándékosan nem húzza be a pnpm munkatér csomagjait (lásd
 * `docs/MOBILE-DEVELOPMENT.md`). A neveik a szerveréi, hogy a két oldal
 * összevetése olvasásra is elvégezhető legyen.
 */

export type WorksheetVersionStatus =
  "DRAFT" | "AWAITING_SIGNATURE" | "SIGNED" | "REJECTED";

export interface WorksheetListItem {
  id: string;
  /** `null`, amíg a lap piszkozat: a sorszám a lezáráskor keletkezik. */
  number: string | null;
  /** A szám a verzióval együtt (`BIO-2026-001/2`), vagy `null` piszkozaton. */
  label: string | null;
  customerName: string;
  departmentCode: string;
  subject: string;
  status: WorksheetVersionStatus;
  /**
   * A JELENLEGI VERZIO TETELEINEK SZAMA. Ebbol dol el, hogy egy piszkozat
   * "Új" vagy "Folyamatban". ELHAGYHATO: a 2026-10-01 elotti szerver nem
   * kuldi, es akkor az osszevont nev latszik (`worksheetDisplayLabel`).
   */
  lineCount?: number;
  /**
   * A KÖZÖS ÁLLAPOT ÉS AZ OKA (kártya 7f23785c, acrobot 62402; API #2983): szöveg és elhagyható, mint a hibajegyé (`commonStatus` a
   * `service-jobs/types.ts`-ben): a régi szerver nem küldi, egy újabb ismeretlen értéket küldhet; mindkettőnél a megjelenített állapot áll
   * (`worksheetStateText`).
   */
  commonStatus?: string | null;
  commonReason?: string | null;
  version: number;
  versionCount: number;
  grossAmount: string;
  /** A felelősök neve. Üres tömb, ha a lap még nincs kiosztva. */
  assigneeNames: string[];
  /**
   * THE SHEET'S TOTAL LABOUR HOURS AND ITS SERVICE JOB (service redesign E4,
   * 2026-10-04), for "Felelős: … · 4 óra" and the job link on the card.
   * OPTIONAL: an older server does not send them, and then nothing is shown
   * rather than "0 óra" or "no job".
   */
  laborHours?: string;
  serviceJob?: {
    id: string;
    jobNumber: string;
    /** A lap fajtája: a karbantartási lap nem hibajegy, a mondatok ennek megfelelően szólnak (Balázs, 2026-11-18). Hiányzik a régi válaszból. */
    kind?: "REPAIR" | "MAINTENANCE";
  } | null;
  updatedAt: string;
}

export interface WorksheetListResponse {
  items: WorksheetListItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
  /**
   * HOW MANY SHEETS ARE IN EACH STATUS (the latest version's), for the list's
   * tiles. Optional, like every field added to this mirror.
   */
  counts?: Record<WorksheetVersionStatus, number>;
}

export interface WorksheetAssignee {
  userId: string;
  name: string;
  assignedAt: string;
}

export interface WorksheetLineDetail {
  id: string;
  position: number;
  description: string;
  detail: string | null;
  assetId: string | null;
  assetNumber: string | null;
  /**
   * Az ugyfel sajat eszkozkodja, elo hivatkozassal: a szerver olvasaskor huzza
   * az eszkozrol, a soron nincs masolata.
   *
   * A MEZO NEVE 2026-09-23-IG "inventoryNumber" VOLT -- Balazs kerese: ez
   * mindig a partner sajat kodja volt.
   */
  partnerInternalCode: string | null;
  quantity: string;
  unit: string;
  /**
   * A TETEL FAJTAJA. Csak a `LABOR` szamit bele az osszesitett munkaoraba -- a
   * `unit` szovege NEM, mert az szabad szoveg.
   */
  kind: WorksheetLineKind;
  /** Hanyan dolgoztak a tetelen. A szerver mindig kuldi, a hianya ott 1. */
  workerCount: number;
  /**
   * A TETEL MUNKAORAJA, MAR KISZAMOLVA: `quantity * workerCount`, de csak
   * `LABOR` fajtanal -- egyebkent `"0"`.
   *
   * A SZAMOLAS A SZERVEREN ALL, es ez nem kenyelmi kerdes: ha a telefon
   * szorozna, ugyanaz a szabaly KET feluleten allna (itt es a weben), es a
   * ketto elcsuszasa NEMA lenne -- ugyanarra a munkara ket kulonbozo ora
   * latszana ket kepernyon.
   */
  laborHours: string;
  unitNet: string;
  vatRatePercent: string;
  netAmount: string;
  vatAmount: string;
  grossAmount: string;
}

export interface WorksheetSignatureDetail {
  decision: "ACCEPTED" | "REJECTED";
  signerName: string;
  signedByName: string | null;
  signedAt: string;
  note: string | null;
}

export interface WorksheetVersionSummary {
  id: string;
  version: number;
  label: string | null;
  status: WorksheetVersionStatus;
  changeReason: string | null;
  createdByName: string | null;
  createdAt: string;
  closedAt: string | null;
  closedByName: string | null;
  /**
   * MIKOR KULDTUK KI ALAIRASRA, ES KINEK.
   *
   * A ket mezo valasztja szet a "kiallitottuk" es a "ki is kuldtuk" allapotot.
   * 2026-09-21-ig ilyen lepes nem letezett: a lezaras MAGA tette alairhatova a
   * lapot, tehat a portalon MINDEN lezart lap alairhatonak latszott.
   *
   * A FELULET A DATUMRA KAPUZZON, NE A NEVRE: a cimzett fiokja torolheto
   * (`SetNull` a semaban), es a kikuldes tenye ilyenkor is all. Egy torolt
   * cimzett nem teheti ujra kikuldhetove a lapot.
   *
   * A MEZONEVEK A SZERVER TIPUSABOL VANNAK MASOLVA, nem gepelve: a telefon
   * sajat tipus-masolatot tart (lasd a fajl fejlecet), tehat a ket oldal kozott
   * NINCS forditoi kapcsolat -- egy elgepelt mezonev `undefined`-kent jelenne
   * meg a kepernyon, hibauzenet nelkul.
   */
  sentForSignatureAt: string | null;
  sentForSignatureToName: string | null;
  netAmount: string;
  vatAmount: string;
  grossAmount: string;
  signature: WorksheetSignatureDetail | null;
}

export interface WorksheetVersionDetail extends WorksheetVersionSummary {
  subject: string;
  unitName: string | null;
  description: string | null;
  issueDate: string | null;
  fulfillmentDate: string | null;
  dueDate: string | null;
  currency: string;
  /**
   * A LAP OSSZESITETT MUNKAORAJA, a szerveren kiszamolva: a `LABOR` fajtaju
   * tetelek `quantity * workerCount` ertekeinek osszege.
   *
   * Balazs kerese es egyben a merce (2026-09-17, szo szerint): "ha egy tetel
   * 0.5 ora de ketten dolgoztak rajta akkor az 1 ora es ha harom ilyen tetel
   * van akkor osszesen 3 ora".
   */
  laborHours: string;
  lines: WorksheetLineDetail[];
}

/** Egy szem a folytatás-láncban. A szám `null`, amíg az a lap piszkozat. */
export interface WorksheetChainLink {
  id: string;
  number: string | null;
}

/** Egy a laphoz rendelt eszközök közül -- lásd a `WorksheetDetail.assets` fejlécét. */
export interface WorksheetAssetLink {
  id: string;
  assetId: string;
  assetNumber: string;
  assetName: string;
  attachedAt: string;
}

export interface WorksheetDetail {
  id: string;
  /** A KÖZÖS ÁLLAPOT ÉS AZ OKA, mint a lista-soron (kártya 7f23785c); elhagyható. */
  commonStatus?: string | null;
  commonReason?: string | null;
  number: string | null;
  customer: {
    id: string;
    customerNumber: string;
    displayName: string;
    worksheetPartnerCode: string | null;
  };
  department: {
    id: string;
    code: string;
    name: string;
  };
  createdByName: string | null;
  /**
   * A HIBAJEGY, AMI MOGOTT EZ A LAP ALL -- vagy `null`, ha nincs.
   *
   * A `null` NEM hianyzo adat, hanem a folyamat egyik rendes allapota: a lap
   * keletkezhet hibajegy nelkul (a szerelo a helyszinen felveszi, a jegy nalunk
   * szuletik meg utolag). A kepernyo ezert nem elrejti, hanem kimondja.
   *
   * A SZERVER EZT MAR REGOTA KULDI, es a webes lap ki is rajzolja. A telefon
   * tipusabol hianyzott, tehat a mezo megerkezett es eldobodott -- nem hianyzo
   * kepesseg volt, hanem be nem kotott.
   */
  serviceJob: {
    id: string;
    jobNumber: string;
    /** A lap fajtája: a karbantartási lap nem hibajegy, a mondatok ennek megfelelően szólnak (Balázs, 2026-11-18). Hiányzik a régi válaszból. */
    kind?: "REPAIR" | "MAINTENANCE";
  } | null;
  /**
   * AZ ATADAS: VISSZAKERULT-E AZ UGYFEL ESZKOZE, ES KITOL.
   *
   * `null`, amig nem adtuk at. Balazs dontese, 2026-09-21: a SZERELO jeloli
   * meg a telefonjan, amikor visszaadja -- tehat ez a ket mezo NEM csak
   * kijelzesre kell itt, hanem a gomb IRANYAT is ez adja.
   *
   * A NEV kulon agon all a datumtol: egy azota torolt kollega neve `null`
   * lesz, az atadas tenye viszont megmarad. A ketto osszevonasa epp azt a
   * lapot allitana vissza nalunk levonek, amit visszaadtunk.
   */
  handedOverAt: string | null;
  handedOverByName: string | null;
  /** A KARBANTARTÁS KEZDETE ÉS BEFEJEZÉSE A HELYSZÍNEN, és ki rögzítette (kártya 593d8014). Hiányzik a régebbi szerver válaszából. */
  workStartedAt?: string | null;
  workStartedByName?: string | null;
  workFinishedAt?: string | null;
  workFinishedByName?: string | null;
  assignees: WorksheetAssignee[];
  /**
   * AZ ESZKOZOK, AMIKROL A LAP SZOL.
   *
   * UGYANOTT ALL, AHOL A FELELOSOK: a MUNKALAP azonossagahoz tartozik, nem a
   * verziohoz, tehat lezart lapon is javithato. A szerver mar 2026-09-16 ota
   * kuldi (`WorksheetDetail.assets`, `packages/types`), a telefon tipusabol
   * eddig hianyzott -- ugyanaz a "megerkezett es eldobodott" mintazat, mint a
   * hibajegy-hivatkozasnal (`serviceJob`) korabban.
   *
   * URES TOMB ERVENYES VALASZ: a lap keletkezhet eszkoz megnevezese nelkul.
   */
  assets: WorksheetAssetLink[];
  createdAt: string;
  updatedAt: string;
  continues: WorksheetChainLink | null;
  continuedBy: WorksheetChainLink[];
  currentVersion: WorksheetVersionDetail;
  versions: WorksheetVersionSummary[];
}

export interface WorksheetListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  /**
   * A SAJÁT LAPOK szűrője. A szerver szűr, nem a telefon: egy már lapozott
   * halmazból itt kiszedni az idegen sorokat annyi lenne, mint huszonöt sor
   * helyett hármat mutatni egy oldalon, miközben a darabszám a többit is
   * beleszámolja.
   */
  assigneeId?: string;
  /**
   * A PARTNER szűrője. A `customerId` a munkalapé, nem a partneré: a szerviz
   * partner lapjait egy saját vevő-sor hordozza, és a választó ezt a
   * azonosítót adja vissza.
   */
  customerId?: string;
  /**
   * A HELYSZÍN szűrője, RÉSZFÁSTUL.
   *
   * A szerver `WorksheetListQueryDto`-ja MÁR fogadja (mérve 2026-09-21) -- a
   * telefon egyszerűen nem küldte. A helyszín-letöltés ebből tudja lekérni
   * EGY helyszín lapjait anélkül, hogy a betöltött oldal fölött szűrne: egy
   * lapozott halmazon a böngésző-oldali szűrés csendben hiányos lenne.
   */
  departmentId?: string;
  /**
   * ÁLLAPOT SZERINTI SZŰRÉS, a LEGUTOLSÓ verzió állapotára.
   *
   * A szerver ezt `DISTINCT ON`-nal oldja meg, tehát egy háromszor átírt, ma
   * már aláírt lap NEM jön fel „piszkozat" szűrőre. A telefonon ugyanez a
   * szabály áll, mert ugyanaz a végpont felel.
   */
  status?: WorksheetVersionStatus;
}

/**
 * AKIRE MUNKALAPOT LEHET ÍRNI, tehát akire szűrni is érdemes.
 *
 * Ugyanaz a végpont, amit a webes felvitel használ, és `service.view` jogot
 * kér -- a szerelőnek megvan. A lista SZŰKEBB, mint a partnerek listája: aki
 * nincs szerviz jelöléssel vagy nincs rövidítése, az ide nem kerül be, mert a
 * lapját nem lehetne lezárni.
 */
export interface WorksheetSelectablePartner {
  /** A munkalapé, nem a partneré: a szűrő ezt küldi. */
  customerId: string;
  name: string;
  partnerCode: string;
}

export function listSelectableWorksheetPartners() {
  return apiRequest<{ items: WorksheetSelectablePartner[] }>(
    `${BASE}/selectable-partners`,
  );
}

/**
 * AKIRE A LAP KIOSZTHATÓ.
 *
 * `service.view` jogot kér, tehát a szerelőnek megvan -- a MENTÉS viszont
 * `service.manage` alatt áll (`PUT :id/assignees`). A kettő szándékosan nem
 * ugyanaz: a nevek MEGNÉZÉSE nem ugyanaz a döntés, mint az átírásuk.
 *
 * A LISTA ÜRES IS LEHET, és ez nem hiba: partner-hatókörű felhasználónál a
 * szerver `{ items: [] }`-t ad (a kiosztás belső munkaszervezés). Aki ezt
 * hívja, MONDJA KI az üres esetet -- egy üres doboz a „Felelősök" felirat
 * alatt úgy néz ki, mintha a betöltés akadt volna el.
 */
export interface WorksheetAssignableUser {
  id: string;
  name: string;
  role: string;
}

export function listAssignableWorksheetUsers() {
  return apiRequest<{ items: WorksheetAssignableUser[] }>(
    `${BASE}/assignable-users`,
  );
}

/**
 * A LAP FELELŐSEI, TELJES ÁLLAPOTKÉNT.
 *
 * `PUT`, és a beküldött névsor a lap felelőseinek TELJES állapota, nem egy
 * hozzáadás -- a szerver kommentje ezt külön kimondja. Vagyis aki hívja, a
 * teljes listát küldi, és ha közben egy másik szerelő is szerkesztett, az ő
 * választása ELVÉSZ. Ez ma a weben is így van; nem a telefon vezeti be.
 *
 * ÁLLAPOT-FELTÉTEL NINCS, és ez sem mulasztás: a kiosztás munkaszervezés, nem a
 * dokumentum tartalma. Egy tévesen kiosztott lapot a lezárás pillanatában sem
 * szabad javíthatatlanul otthagyni.
 *
 * A válasz a TELJES lap, tehát a képernyő frissül külön lekérdezés nélkül.
 */
/**
 * A KÉRÉS TÖRZSE NEVESÍTETT TÍPUS, HOLOTT EGY MEZŐ.
 *
 * Nem stílus: az `apps/api/src/mobile/mobile-request-body.spec.ts` hálója a
 * NEVESÍTETT típusokat tudja a szerver DTO-jához mérni. Egy helyben megírt
 * `{ userIds }` objektumnak nincs mihez kötni a nevét, tehát abba a halmazba
 * kerülne, amit ma semmi nem mér -- és épp az a hibafajta maradna fedetlen,
 * amiért az a háló létezik: egy mezőnév, amit a telefon küld és a DTO nem
 * ismer, 400-at ad, térerő nélkül pedig a sorban ragad.
 */
export interface SetWorksheetAssigneesInput {
  userIds: string[];
}

export function setWorksheetAssignees(id: string, userIds: readonly string[]) {
  const torzs: SetWorksheetAssigneesInput = { userIds: [...userIds] };
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/assignees`,
    { method: "PUT", body: JSON.stringify(torzs) },
  );
}

/**
 * A LAP ERINTETT ESZKOZEI, TELJES ALLAPOTKENT -- ugyanaz az alak, mint a
 * felelosoknel (lasd `setWorksheetAssignees` fejleceit): `PUT`, es a bekuldott
 * lista a lap eszkozeinek TELJES allapota, nem hozzaadas.
 *
 * A KERES TORZSE NEVESITETT TIPUS, UGYANAZERT, mint a felelosoknel: a
 * `mobile-request-body.spec.ts` halojaba csak nevesitett tipus kerulhet be.
 */
export interface SetWorksheetAssetsInput {
  assetIds: string[];
}

export function setWorksheetAssets(id: string, assetIds: readonly string[]) {
  const torzs: SetWorksheetAssetsInput = { assetIds: [...assetIds] };
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/assets`,
    { method: "PUT", body: JSON.stringify(torzs) },
  );
}

export function listWorksheets({
  page = 1,
  pageSize = 25,
  search = "",
  assigneeId,
  customerId,
  departmentId,
  status,
}: WorksheetListParams = {}) {
  const query = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  if (search.trim()) query.set("search", search.trim());
  if (assigneeId) query.set("assigneeId", assigneeId);
  if (customerId) query.set("customerId", customerId);
  if (departmentId) query.set("departmentId", departmentId);
  if (status) query.set("status", status);
  return apiRequest<WorksheetListResponse>(`${BASE}?${query}`);
}

export function getWorksheet(id: string) {
  return apiRequest<WorksheetDetail>(`${BASE}/${encodeURIComponent(id)}`);
}

/**
 * A PARTNER HELYSZÍNEI (alegységei), a munkalap oldaláról nézve.
 *
 * NEM a `partners.ts` `listPartnerUnits` hívása: az a PARTNER azonosítójára
 * megy, a munkalap viszont `customerId` szerint gondolkodik, és a kettő nem
 * ugyanaz. A webes szerkesztő is ezt a végpontot hívja.
 *
 * A lista LAPOSAN jön vissza, a fát a `parentId` mezőből lehet felépíteni.
 */
export interface WorksheetDepartment {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  isActive: boolean;
}

export function listWorksheetDepartments(customerId: string) {
  return apiRequest<{ items: WorksheetDepartment[] }>(
    `${BASE}/customers/${encodeURIComponent(customerId)}/departments`,
  );
}

/**
 * UJ ALEGYSEG FELVITELE, HELYSZINEN -- a Figma 8. kor terve keri (acrobot
 * dontese, 2026-09-25), a "Szulo helyszin" / "Uj alegyseg kodja" / "Uj
 * alegyseg neve" harom mezovel, INLINE az Alegyseg mezo alatt.
 *
 * A KERES TORZSE NEVESITETT TIPUS, ugyanazert, mint a tobbi irasnal: a
 * `mobile-request-body.spec.ts` halojaba csak nevesitett tipus kerulhet be.
 *
 * A `code`/`name` SZABALYAI A SZERVEREN allnak (`CreateWorksheetDepartmentDto`,
 * `worksheet.dto.ts`), es itt nem masoljuk ujra -- a szerver valasza a
 * hitelesito.
 */
export interface CreateWorksheetDepartmentInput {
  parentId?: string;
  code: string;
  name: string;
}

export function createWorksheetDepartment(
  customerId: string,
  input: CreateWorksheetDepartmentInput,
) {
  return apiRequest<WorksheetDepartment>(
    `${BASE}/customers/${encodeURIComponent(customerId)}/departments`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export interface CreateWorksheetInput {
  customerId: string;
  departmentId: string;
  subject: string;
  description?: string;
  /**
   * A HELYSZINI ROGZITES IDEMPOTENCIA-KULCSA, a sor azonositoja.
   *
   * Elhagyhato: terero mellett a felvitel nem all sorba, tehat nincs mit
   * ujrakuldeni. A sorbol indulo kuldes viszont MINDIG viszi, mert ott a
   * halozati hiba utani ujraprobalas a normalis ut.
   */
  clientOperationId?: string;
  /**
   * A HIBAJEGY, AMI ALA A LAP KERUL.
   *
   * ELHAGYHATO, es a szerver is annak veszi (`CreateWorksheetDto.serviceJobId`):
   * a lap KELETKEZHET jegy nelkul is -- karbantartas kozben derul ki, hogy
   * valami elromlott.
   *
   * ES AMIT A SZERVER ELLENORIZ, MERT A KEPERNYONEK ELORE KI KELL MONDANIA:
   * a jegy PARTNERENEK egyeznie kell a lapevel. Partner NELKULI jegy ala nem
   * megy lap (`mayWorksheetJoinTicket` -> `ticket-has-no-partner`), es ez a
   * telefonon valos eset: szallitoi gepnel a jegy tukor-sor hianyaban partner
   * nelkul szuletik.
   */
  serviceJobId?: string;
}

/**
 * ÚJ MUNKALAP A HELYSZÍNRŐL.
 *
 * A válasz a teljes lap, ugyanaz az alak, amit a `getWorksheet` ad -- a
 * képernyő ebből lép tovább a lap adatlapjára, szerver-oldali azonosítóval.
 */
export function createWorksheet(input: CreateWorksheetInput) {
  return apiRequest<WorksheetDetail>(BASE, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * FENYKEP A MUNKALAPHOZ.
 *
 * UGYANAZ AZ ALAK, MINT AZ ESZKOZNEL (`uploadAssetDocuments`): a torzset a
 * kozos `buildDocumentUpload` allitja ossze, mert a szerver mindket
 * vegponton ugyanazt a mezonevet es ugyanazt a darabszam-hatart varja. Ket
 * kulon osszerako ket helyen romlana el.
 */
/**
 * A LAP CSATOLMANYAI.
 *
 * `service.view` jogot ker, ugyanugy, mint maga a lap -- aki a lapot latja,
 * a hozza tartozo fenykepeket is lathatja.
 *
 * A LISTA A LEIRO ADAT, NEM A BAJTOK. A kepet magat a
 * `<gazda>/documents/<id>` ut adja, es azt a kepernyo HITELESITETT
 * kep-forraskent keri le (`lib/documents/document-view.ts`) -- ez a vegpont
 * csak azt mondja meg, MI van a lapon.
 */
export function listWorksheetDocuments(id: string) {
  return apiRequest<{ items: ServiceDocumentSummary[] }>(
    `${BASE}/${encodeURIComponent(id)}/documents`,
  );
}

export async function uploadWorksheetDocuments(
  id: string,
  input: {
    files: readonly PickedFile[];
    /**
     * A KARBANTARTÁSI FÁZIS, AZ ESZKÖZ ÉS A KÉP KULCSA (kártya 593d8014). Kulccsal a szerver egy fájlt fogad, és az újraküldött kép a
     * korábbi sort kapja vissza; ezért a karbantartási kép egyesével megy. A régi hívók egyiket sem adják.
     */
    phase?: WorksheetPhotoPhase;
    assetId?: string;
    clientOperationId?: string;
  },
): Promise<{ id: string; fileName: string }[]> {
  const built = buildDocumentUpload({ type: "PHOTO", files: input.files });
  if (!built.ok) throw new Error(built.reason);
  if (input.phase) built.body.append("phase", input.phase);
  if (input.assetId) built.body.append("assetId", input.assetId);
  if (input.clientOperationId)
    built.body.append("clientOperationId", input.clientOperationId);

  return apiRequest<{ id: string; fileName: string }[]>(
    `${BASE}/${encodeURIComponent(id)}/documents`,
    { method: "POST", body: built.body },
  );
}

/**
 * EGY TETEL HOZZAADASA A PISZKOZATHOZ.
 *
 * SOR-SZINTU MUVELET, NEM TELJES CSERE, es ezt a szerver kommentje is
 * kimondja: egy lapnak TOBB felelose lehet, es a teljes tartalmat cserelo
 * mentes a masik szerelo sorait torolne -- nem versenyhelyzetkent, hanem
 * MINDEN mentesnel.
 *
 * A valasz a TELJES lap, tehat a keperno frissul, es nem kell kulon lekerdezni.
 */
export function addWorksheetLine(
  id: string,
  input: { id: string; description: string; quantity: number; unit: string },
) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/lines`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

/** Egy tetel torlese a piszkozatrol. A valasz szinten a teljes lap. */
export function removeWorksheetLine(id: string, lineId: string) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}`,
    { method: "DELETE" },
  );
}

/**
 * A LAP ALAIRASA A HELYSZINEN.
 *
 * A DONTES a `lib/worksheets/worksheet-signature.ts`-ben all (ki ir ala, mikor
 * all ott a gomb, mit kell megadni) -- ez a fuggveny csak elviszi.
 *
 * A valasz a TELJES lap, ugyanaz az alak, mint a `getWorksheet`-nel: a kepernyo
 * ebbol frissul, es nem kell kulon lekerdezni.
 *
 * A `signerName` ITT NEM opcionalis es nem is szamit ki magatol: a hivo adja
 * meg. Egy alapertelmezett ertek ("a bejelentkezett felhasznalo") ebben a
 * fuggvenyben azt jelentene, hogy a webes felulettel kozos szerzodes ket
 * kulonbozo dolgot jelent a ket oldalon.
 */
/**
 * A MUNKALAP ALAIRASANAK TORZSE -- NEVESITETT TIPUS, ES EZ NEM STILUS.
 *
 * A nev azert kell, mert igy kerul bele a szerzodes-orzobe
 * (`apps/api/src/mobile/mobile-request-body.spec.ts`), ami a telefon altal
 * KULDOTT mezoket veti ossze a szerver DTO-javal.
 *
 * MIERT EPP ITT SZAMIT: a `signSelf` az EGYETLEN kapcsolodasi pont a telefon es
 * a szerver belsos alairas-aga kozott, es MIND A KET oldalon sztring. Egy
 * elgepeles a telefon oldalan forditasidoben NEMA -- a keres kimegy, a szerver
 * a mezot nem ismeri fel, es a nev nelkuli agra fut. A hiba hangos, de CSAK
 * telefonon derul ki. (A szerver oldali atnevezest a fordito mar ma megfogja:
 * a szolgaltatas olvassa a mezot.)
 */
export interface SignWorksheetInput {
  decision: "ACCEPTED" | "REJECTED";
  /** CSAK az "egyik sem" agon. Listarol valasztva a szerver adja a nevet. */
  signerName?: string;
  /** A valasztott munkatars. A szerver ebbol szamolja a forrast. */
  signerUserId?: string;
  /**
   * A SAJAT KOLLEGANK IRJA ALA, AZONOSITVA.
   *
   * AZONOSITOT NEM KULDUNK: a szerver a hitelesitett aktort veszi. Ha a
   * kliens valaszthatna alairot, ez a mezo nevesitve adna at egy hatalmat,
   * amit ma senki nem kapott meg.
   *
   * A szerver a masik ket alairo-mezovel EGYUTT elutasitja: az utkozes hiba,
   * nem valasztas.
   */
  signSelf?: boolean;
  note: string | null;
}

export function signWorksheet(id: string, input: SignWorksheetInput) {
  return apiRequest<WorksheetDetail>(`${BASE}/${encodeURIComponent(id)}/sign`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/**
 * A MUNKALAP LEZARASA A HELYSZINEN.
 *
 * A vegpont MAR MA LETEZIK (`POST :id/close`, `service.manage` joggal), csak a
 * telefon nem hivta: a lezaras 2026-09-18-ig az irodae volt. A valasz a TELJES
 * lap, tehat a kepernyo frissul, es az alairas gombja ugyanabban a korben
 * megjelenhet -- Balazs egy mozdulatban varja a kettot.
 */
export function closeWorksheet(id: string) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/close`,
    { method: "POST" },
  );
}

/**
 * AZ ATADAS JELOLESE VAGY VISSZAVONASA A HELYSZINEN.
 *
 * Balazs dontese, 2026-09-21 11:10 UTC: a szerelo jeloli meg, amikor
 * visszaadja a gepet. KULON LEPES, nem a lezaras vagy az alairas melleke --
 * a muhelyben javitott gepnel az alairas hetekkel megelozheti a
 * visszaszallitast.
 *
 * A JELOLO A TORZSBEN MEGY, nem az utvonalban: a gomb megmondja, melyik
 * iranyba indul. Egy allapot-fordito ut ket kezelonel csendben az
 * ellenkezojet csinalna.
 *
 * A valasz a TELJES lap, tehat a kepernyo ugyanabban a korben frissul.
 */
/**
 * KIKULDES ALAIRASRA -- A LEZARAS UTANI, KULON LEPES.
 *
 * A vegpont 2026-09-21 ota all a szerveren (#912), es a WEB hivta, a telefon
 * nem: a kepesseg megvolt, csak senki nem kototte be innen. Balazs specje
 * (2026-09-18 07:01 UTC) viszont a TELEFONRA kerte: "Az elozo oldalon az a
 * Alairas gomb ala Elkuldom alairasra gomb."
 *
 * A CIMZETT AZONOSITOJA KOTELEZO, es ugyanabbol a `signers` listabol jon,
 * amibol a helyszini alairas valasztoja. Ket lista ugyanarra a kerdesre elso
 * nap kette valna.
 *
 * A valasz a TELJES lap, tehat a kepernyo ugyanabban a korben frissul --
 * ugyanaz az alak, mint az atadasnal.
 */
export function sendWorksheetForSignature(id: string, signerUserId: string) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/send-for-signature`,
    { method: "POST", body: JSON.stringify({ signerUserId }) },
  );
}

/**
 * A KARBANTARTÁS KEZDÉSE ÉS BEFEJEZÉSE (kártya 593d8014). Az időpont a TELEFONÉ: térerő nélkül a lépés a sorba kerül, és a szerver a valódi
 * időt kapja, nem a beérkezését. A befejezés a kezdés idejét is viszi: ha a kezdés a sorban még nem ért be, a szerver ebből pótolja.
 */
export interface StartWorksheetWorkInput {
  at: string;
}

export interface FinishWorksheetWorkInput {
  at: string;
  startedAt?: string;
  description: string;
}

export function startWorksheetWork(id: string, input: StartWorksheetWorkInput) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/start`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function finishWorksheetWork(
  id: string,
  input: FinishWorksheetWorkInput,
) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/finish`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function setWorksheetHandedOver(id: string, handedOver: boolean) {
  return apiRequest<WorksheetDetail>(
    `${BASE}/${encodeURIComponent(id)}/handover`,
    { method: "POST", body: JSON.stringify({ handedOver }) },
  );
}

/**
 * A MUNKALAP MUNKANAPLOJA.
 *
 * A `canEdit` es az `editRefusal` A SZERVERTOL JON, es a telefon NEM szamolja
 * ujra. A szabaly (a lap keszitoje vagy a jegy letrehozoja szerkeszthet)
 * jogosultsagi szabaly, tehat a szerver a KERESt is elutasitja; ha a telefon
 * kulon szamolna, ket masolat allna ugyanarra, es a ketto elcsuszhatna.
 */
export interface WorksheetEntry {
  id: string;
  body: string;
  /** `null`, ha a szerzo azota torolt kollega. A keperno KIMONDJA. */
  authorName: string | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  editRefusal: string | null;
}

export function listWorksheetEntries(id: string) {
  return apiRequest<{ items: WorksheetEntry[] }>(
    `${BASE}/${encodeURIComponent(id)}/entries`,
  );
}

export function addWorksheetEntry(id: string, body: string) {
  return apiRequest<{ items: WorksheetEntry[] }>(
    `${BASE}/${encodeURIComponent(id)}/entries`,
    { method: "POST", body: JSON.stringify({ body }) },
  );
}

/**
 * A valasz a TELJES lista, nem az egy sor: a keperno igy egy korbol frissul, es
 * nem all elo az az allapot, amikor az atirt sor mar uj, a tobbi meg regi.
 */
export function updateWorksheetEntry(
  id: string,
  entryId: string,
  body: string,
) {
  return apiRequest<{ items: WorksheetEntry[] }>(
    `${BASE}/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`,
    { method: "PATCH", body: JSON.stringify({ body }) },
  );
}

/**
 * AKI ALAIRHATJA EZT A LAPOT: a lap partnerenek nyilvantartott munkatarsai.
 *
 * Az `emptyReason` A SZERVERTOL JON, es nem dísz: ket kulonbozo ok van, es a
 * teendojuk MAS (nincs hozzakotott munkatars kontra a partner torzsadata
 * hianyzik). Egy nema ures lista mind a kettore raillik, es a szerelo egyiket
 * sem tudja megoldani a helyszinen.
 */
export interface WorksheetSignerCandidate {
  id: string;
  name: string;
}

export function listWorksheetSigners(id: string) {
  return apiRequest<{
    items: WorksheetSignerCandidate[];
    emptyReason: string | null;
  }>(`${BASE}/${encodeURIComponent(id)}/signers`);
}

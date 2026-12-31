import {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
} from "@acropora/types";
import type {
  CommonServiceStatus,
  MaintenanceStep,
  ServiceJobDeletePreview,
  ServiceJobDeleteResult,
  ServiceJobDetail,
  ServiceJobDocumentSummary,
  ServiceJobDocumentType,
  ServiceJobHandoverMailPreview,
  ServiceJobHandoverMailResult,
  ServiceJobLinkableWorksheetsResponse,
  ServiceJobLinkedWorksheetsResponse,
  ServiceJobListFacets,
  ServiceJobListResponse,
  ServiceJobListSortField,
  ServiceJobStatusValue,
} from "@acropora/types";

import { apiAuthHeaders, apiRequest } from "./client";
import { API_PREFIX } from "./api-prefix";

const base = "/service/jobs";

function jobPath(id: string, suffix = "") {
  return `${base}/${encodeURIComponent(id)}${suffix}`;
}

export interface ServiceJobListExtra {
  page?: number;
  pageSize?: number;
  sort?: ServiceJobListSortField;
  direction?: "asc" | "desc";
  /** Az állapot-szűrő (a fülek): a szerver szűr, hogy a fül száma, az oldalszám és a sorok egyezzenek. */
  statuses?: readonly ServiceJobStatusValue[] | null;
  /** A közös állapot-szűrő (a hibajegy-lista fülei, kártya 7f23785c): a levezetett Elkészültet csak a szerver tudja szűrni. */
  commonStatuses?: readonly CommonServiceStatus[] | null;
  customerId?: string;
  departmentId?: string;
}

/** A lista és a szűrő-lehetőségek KÖZÖS paraméterei: egy helyen, hogy a két kérés ne csússzon szét. */
function listQueryParams(
  scope: "open" | "all",
  search: string | undefined,
  includeHidden: boolean | undefined,
  kind: "REPAIR" | "MAINTENANCE",
  maintenanceState: "progress" | "done" | undefined,
  created: { from?: string; to?: string } | undefined,
  statuses: readonly string[] | null | undefined,
  commonStatuses?: readonly string[] | null,
): URLSearchParams {
  const query = new URLSearchParams({ scope });
  query.set("kind", kind);
  if (maintenanceState) query.set("maintenanceState", maintenanceState);
  if (created?.from) query.set("createdFrom", created.from);
  if (created?.to) query.set("createdTo", created.to);
  if (statuses?.length) query.set("statuses", statuses.join(","));
  if (commonStatuses?.length)
    query.set("commonStatuses", commonStatuses.join(","));
  const trimmed = search?.trim();
  if (trimmed) query.set("search", trimmed);
  /**
   * CSAK AKKOR KERUL BE, HA KERTEK. Egy `includeHidden=false` ugyanazt
   * jelentene a szervernek, mint a hianyzo mezo, es minden lekerest
   * megkulonboztethetetlenne tenne a naplokban attol, amelyik tenyleg kerte.
   */
  if (includeHidden) query.set("includeHidden", "true");
  return query;
}

export const serviceJobsApi = {
  /**
   * A KERESES A SZERVERRE MEGY, nem a betoltott lapon szur. Ket szerviz-lista
   * (munkalap, hibajegy), egy szabaly -- es egy kliensoldali szuro azt igerne,
   * hogy az egesz halmazban keres, holott csak a visszaadott ketszaz soron.
   */
  list(
    token: string,
    scope: "open" | "all",
    signal?: AbortSignal,
    search?: string,
    includeHidden?: boolean,
    kind: "REPAIR" | "MAINTENANCE" = "REPAIR",
    /** A karbantartás füle: a szerver szűr rá (f4590db6). Hiányzik: minden lap. */
    maintenanceState?: "progress" | "done",
    /** A létrehozás napjának tól-ig szűrője (`ÉÉÉÉ-HH-NN`, Luca 2026-11-20): a szerver szűr, mindkét határnap benne van. */
    created?: { from?: string; to?: string },
    /**
     * A HIBAJEGY-LISTA SZERVEROLDALI LAPOZÁSA, RENDEZÉSE ÉS ÚJ SZŰRŐI (f0b70dbd): a `page` megadása kapcsolja be a lapozást (a válasz
     * `pagination`-t kap); nélküle a régi alak jön (a legújabb kétszáz sor és a `truncated`), amit a mobil és a karbantartási lista ismer.
     */
    extra?: ServiceJobListExtra,
  ) {
    const query = listQueryParams(
      scope,
      search,
      includeHidden,
      kind,
      maintenanceState,
      created,
      extra?.statuses,
      extra?.commonStatuses,
    );
    if (extra?.page) query.set("page", String(extra.page));
    if (extra?.pageSize) query.set("pageSize", String(extra.pageSize));
    if (extra?.sort) query.set("sort", extra.sort);
    if (extra?.direction) query.set("direction", extra.direction);
    if (extra?.customerId) query.set("customerId", extra.customerId);
    if (extra?.departmentId) query.set("departmentId", extra.departmentId);
    return apiRequest<ServiceJobListResponse>(`${base}?${query}`, token, {
      signal,
    });
  },
  /**
   * A LISTA SZŰRŐ-LEHETŐSÉGEI: a szűrt halmaz (keresés, hatókör, állapotok, létrehozás napja) partnerei és helyszínei, a partner- és
   * helyszín-szűrő NÉLKÜL. Ugyanazok a paraméterek, mint a listán, hogy a legördülők a listát mondják.
   */
  facets(
    token: string,
    scope: "open" | "all",
    signal?: AbortSignal,
    search?: string,
    includeHidden?: boolean,
    created?: { from?: string; to?: string },
    statuses?: readonly string[],
    commonStatuses?: readonly CommonServiceStatus[],
  ) {
    const query = listQueryParams(
      scope,
      search,
      includeHidden,
      "REPAIR",
      undefined,
      created,
      statuses,
      commonStatuses,
    );
    return apiRequest<ServiceJobListFacets>(`${base}/facets?${query}`, token, {
      signal,
    });
  },
  /**
   * UJ HIBAJEGY. A valasz az AZONOSITOT es a SZAMOT hozza, mert a felvitel utan
   * a felulet a friss jegy lapjara visz -- egy sikeruzenet a listan azt hagyna
   * a felhasznalora, hogy megkeresse, amit epp letrehozott.
   */
  create(
    token: string,
    input: {
      title: string;
      description?: string | null;
      customerId?: string | null;
      /** A partner helyszine. Csak partnerrel egyutt ervenyes; a szerver
       * ellenorzi, hogy az egyseg tenyleg a megadott partnere. */
      departmentId?: string | null;
      /** A helyszinen allo eszkozok, amikrol a jegy szol. Csak helyszinnel
       * egyutt ervenyes; a szerver a helyszin RESZFAJAT fogadja el. */
      assetIds?: string[];
      /** The form's idempotency key: a press after a lost answer finds the ticket the first one made. */
      clientOperationId?: string;
      /**
       * A JEGYRE DELEGALT KOLLEGAK, MAR A FELVITELKOR.
       *
       * Az iroda nyitja a jegyet a szervizesnek: a delegalas abban a
       * pillanatban ismert, amikor a jegy megszuletik. Kulon lepesre bizva a
       * felvivo azt hiszi, kiadta a munkat, kozben a jegy senki listajan nem
       * jelenik meg -- es errol semmi nem szol, mert a delegalatlan jegy nem
       * hibas allapot.
       */
      assigneeIds?: string[];
      kind?: "REPAIR" | "MAINTENANCE";
      /** A karbantartás fajtája (kártya c8f4ec0c): csak karbantartási laphoz. */
      maintenanceKind?: "PREVENTIVE" | "GENERAL" | null;
      contractId?: string | null;
    },
  ) {
    return apiRequest<{ id: string; jobNumber: string }>(base, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<ServiceJobDetail>(jobPath(id), token, { signal });
  },
  /**
   * EGY MEGLEVO LAP A JEGY ALA. A valasz itt is csak nyugta, tehat a hivo
   * ujratolt - a csatolt lap a naploban ES a lista-szakaszban is megjelenik,
   * es azt egy nyugtabol nem lehet felepiteni.
   */
  attachWorksheet(token: string, id: string, worksheetId: string) {
    return apiRequest<{ ok: true }>(jobPath(id, "/worksheets"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ worksheetId }),
    });
  },
  /** The worksheets linked to a maintenance sheet (card 5b366f5d): a reference list, not the sheet's own worksheets. */
  linkedWorksheets(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<ServiceJobLinkedWorksheetsResponse>(
      jobPath(id, "/linked-worksheets"),
      token,
      { signal },
    );
  },
  /** What the picker offers for linking; the search runs on the server (the customer can have thousands of worksheets). */
  linkableWorksheets(
    token: string,
    id: string,
    filter: { q?: string; createdFrom?: string; createdTo?: string },
    signal?: AbortSignal,
  ) {
    const query = new URLSearchParams();
    if (filter.q?.trim()) query.set("q", filter.q.trim());
    if (filter.createdFrom) query.set("createdFrom", filter.createdFrom);
    if (filter.createdTo) query.set("createdTo", filter.createdTo);
    const suffix = query.size ? `?${query}` : "";
    return apiRequest<ServiceJobLinkableWorksheetsResponse>(
      jobPath(id, `/linkable-worksheets${suffix}`),
      token,
      { signal },
    );
  },
  linkWorksheet(token: string, id: string, worksheetId: string) {
    return apiRequest<{ ok: true }>(jobPath(id, "/linked-worksheets"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ worksheetId }),
    });
  },
  unlinkWorksheet(token: string, id: string, worksheetId: string) {
    return apiRequest<{ ok: true }>(
      jobPath(id, `/linked-worksheets/${encodeURIComponent(worksheetId)}`),
      token,
      { method: "DELETE" },
    );
  },
  /**
   * PARTNER EGY MEG PARTNER NELKULI JEGYRE. A valasz nyugta, tehat a hivo
   * ujratolt: a partner neve a fejlecben es a csatolo doboz megjelenese is
   * ettol fugg.
   */
  setPartner(token: string, id: string, customerId: string) {
    return apiRequest<{ ok: true }>(jobPath(id, "/partner"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customerId }),
    });
  },
  /**
   * A CSATOLAS VISSZAUTJA. Enelkul egy rossz valasztas a legordulobol orokre
   * ott hagyna a lapot a jegy alatt.
   */
  detachWorksheet(token: string, id: string, worksheetId: string) {
    return apiRequest<{ ok: true }>(
      jobPath(id, `/worksheets/${encodeURIComponent(worksheetId)}`),
      token,
      { method: "DELETE" },
    );
  },
  /**
   * A LATHATOSAGI HOZZARENDELESEK EGY FELHASZNALOHOZ.
   *
   * A HAROM HIVAS UGYANAZON A JOGON ALL (`service.visibility.assign`), a
   * felhasznalo-lap viszont `users.manage` alatt: ma a ket halmaz egybeesik
   * (OWNER es ADMIN), de nem ugyanaz a szabaly. A szakaszt ezert a SAJAT jogan
   * kapuzzuk a kepernyon, nem a lapera bizva.
   */
  visibilityAssignments(token: string, userId: string, signal?: AbortSignal) {
    return apiRequest<
      {
        departmentId: string;
        createdAt: string;
        department: { name: string; code: string };
      }[]
    >(`${base}/visibility/${encodeURIComponent(userId)}`, token, { signal });
  },
  /**
   * AMIBOL VALASZTANI LEHET. A szerver rakja ossze a lancot (felhasznalo ->
   * szallito -> tukor-vevo sor -> alegysegek), mert a felulet a masodik
   * lepeshez nem lat utat: a `UserDetail` `supplierId`-t ad, a partner-lista
   * `customerId`-t, es a ketto nem parosithato.
   */
  selectableUnits(token: string, userId: string, signal?: AbortSignal) {
    return apiRequest<{
      items: {
        id: string;
        name: string;
        code: string;
        parentId: string | null;
      }[];
    }>(`${base}/visibility/${encodeURIComponent(userId)}/units`, token, {
      signal,
    });
  },
  assignUnit(token: string, userId: string, departmentId: string) {
    return apiRequest<{ departmentId: string }>(
      `${base}/visibility/${encodeURIComponent(userId)}`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ departmentId }),
      },
    );
  },
  unassignUnit(token: string, userId: string, departmentId: string) {
    return apiRequest<{ ok: true }>(
      `${base}/visibility/${encodeURIComponent(userId)}/${encodeURIComponent(departmentId)}`,
      token,
      { method: "DELETE" },
    );
  },
  /**
   * A JEGYRE DELEGALT KOLLEGAK TELJES NEVSORA.
   *
   * A VALASZ A TELJES RESZLETLAP, NEM NYUGTA, es ez elter a tobbi
   * jegy-muvelettol (`move`, `attachWorksheet`, `setPartner`). Azok utan a hivo
   * ujratolt; itt NEM kell, mert a szerver ugyanazt a sort adja vissza, amit a
   * kepernyo rajzol. Egy reflexbol beirt ujratoltes itt egy folosleges kort
   * tenne be.
   *
   * A MEZO NEVE `userIds`, nem `assigneeIds` -- a KET vegpont ket kulon DTO-t
   * hasznal, es a felvitelkori mezo hivjak `assigneeIds`-nek. Lemerve a
   * `SetServiceJobAssigneesDto`-n: egy elgepelt nev itt nem forditasi hiba
   * lenne, hanem 400-as valasz a kepernyon.
   */
  setAssignees(token: string, id: string, input: { userIds: string[] }) {
    return apiRequest<ServiceJobDetail>(jobPath(id, "/assignees"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * A JEGY HELYSZINE ES AZ OTT ALLO ESZKOZOK, EGY HIVASBAN.
   *
   * EGY VEGPONT A KETTORE, es nem kenyelem: a felvitelen is EGY szabaly koti
   * ossze oket (eszkozt csak helyszinnel egyutt, es a helyszin RESZFAJAROL).
   * Ket kulon hivas sorrend-fuggo kozbenso allapotot engedne: uj helyszin a
   * regi eszkozokkel, vagy forditva -- es ha a masodik elhasal, az az allapot
   * ITT MARAD, ranezesre hibatlanul.
   *
   * AZ `assetIds` A TELJES HALMAZ: aki nincs rajta, lekerul. Helyszin-valtaskor
   * EZ a megerosites helye -- a felulet megnevezi a leeso eszkozoket, es amit a
   * felhasznalo jovahagy, az utazik itt.
   */
  /**
   * A JEGY SZERKESZTHETO MEZOI (cim, leiras).
   *
   * `PATCH`, es nem `POST`: RESZLEGES frissites. A hianyzo mezo azt jelenti,
   * hogy NE NYULJ hozza -- a `description` `null` erteke viszont ERVENYES, az
   * az urites. A cim `null`-t nem vesz fel: a semaban kotelezo.
   *
   * A HATART A SZERVER DONTI EL, nem ez a fuggveny. Ha a jegy mar nem
   * szerkesztheto, 409 (allapot-hatar) vagy 403 (hatokor) jon, es az uzenet
   * MEGNEVEZI az okot -- a felulet azt mutatja meg, nem egy sajat mondatot.
   */
  updateFields(
    token: string,
    id: string,
    input: { title?: string; description?: string | null },
  ) {
    return apiRequest<ServiceJobDetail>(jobPath(id), token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * AZ ÁLTALÁNOS KARBANTARTÁS EGY LÉPÉSE (kártya e8d15fd8): kiszerelve, szervizben, visszaszerelve, beüzemelve. Az `at` a rögzítés ideje (a szerver a mostanira vágja); a későbbi lépés kitölti a hiányzó korábbiakat.
   */
  recordMaintenanceStep(
    token: string,
    id: string,
    step: MaintenanceStep,
    at?: string,
  ) {
    return apiRequest<ServiceJobDetail>(
      `${jobPath(id)}/maintenance-steps`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(at ? { step, at } : { step }),
      },
    );
  },
  /** A karbantartási lap fajtájának átállítása az aláírás előtt (kártya c8f4ec0c); az aláírás utáni kérést a szerver 409-cel utasítja el, és megnevezi az okot. */
  setMaintenanceKind(
    token: string,
    id: string,
    maintenanceKind: "PREVENTIVE" | "GENERAL",
  ) {
    return apiRequest<ServiceJobDetail>(
      `${jobPath(id)}/maintenance-kind`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ maintenanceKind }),
      },
    );
  },
  setPlacement(
    token: string,
    id: string,
    input: {
      departmentId: string;
      assetIds: string[];
      /**
       * A KOTOTT LAPOKON MARADO, KIVUL ESO ESZKOZOK TUDOMASULVETELE.
       *
       * A szerver ELSO korben MEGNEVEZI oket (409, mondatokkal), es csak a
       * masodik, kimondott korben ir. Elhagyva a felhasznalo nem mondott igent.
       */
      acceptWorksheetAssetsOutsideSite?: boolean;
    },
  ) {
    return apiRequest<ServiceJobDetail>(jobPath(id, "/placement"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * A JEGY CSATOLMANYAI. KULON HIVAS, nem a reszletlap resze.
   *
   * MIERT NEM A `ServiceJobDetail`-BEN: az eszkoznel a dokumentumok a
   * reszletlap valaszaban utaznak, itt nem. A jegy reszletlapja HAROM listat
   * fesul ossze egy naploba (allapotvaltas, munkalap, eszkoz), es a csatolmany
   * nem naplo-elem -- egy kesobb erkezo fenykep nem esemeny a jegy eleteben,
   * hanem allomany rajta. Kulon hivas mellett a lista FRISSITHETO feltoltes
   * utan anelkul, hogy a teljes reszletlapot (es vele a naplot) ujra le kellene
   * kerni.
   */
  documents(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<{ items: ServiceJobDocumentSummary[] }>(
      jobPath(id, "/documents"),
      token,
      { signal },
    );
  },
  /**
   * FELTOLTES. LISTAT AD VISSZA, EGY FAJLNAL IS.
   *
   * A vegpont tobb fajlt fogad ugyanezen a mezonéven (`file`), es MINDIG
   * listaval valaszol. Egy valasz, aminek a TIPUSA a bemenettol fugg, minden
   * hivot arra kenyszeritene, hogy kitalalja, melyik agon jar.
   */
  /**
   * A `caption` EGY KERESRE EGY FELIRAT, es ez a szerver alakja, nem itteni
   * egyszerusites: a vegpont tiz fajlt fogad, es ez az egy szoveg MINDEGYIKRE
   * rakerul. Kepenkent mast a `setDocumentCaption` ir.
   */
  uploadDocument(
    token: string,
    id: string,
    type: ServiceJobDocumentType,
    files: File[],
    caption?: string,
  ) {
    const body = new FormData();
    body.append("type", type);
    // CSAK AKKOR MEGY EL, HA VAN: egy ures mezo `""` erteket kuldene, amit a
    // szerver ugyan semminek vesz, de a keresben akkor is ott allna mint
    // kitoltott mezo.
    if (caption?.trim()) body.append("caption", caption.trim());
    // UGYANAZ A MEZONEV MINDEN FAJLHOZ: a szerver `FilesInterceptor("file")`
    // alakban olvassa, tehat a tobbes szam a MEZO ISMETLESE, nem egy `file[]`
    // nevu mezo.
    for (const file of files) body.append("file", file);
    return apiRequest<ServiceJobDocumentSummary[]>(
      jobPath(id, "/documents"),
      token,
      { method: "POST", body },
    );
  },
  /**
   * LETOLTES. NYERS `fetch`, NEM `apiRequest`: a valasz BAJT, nem JSON.
   *
   * Ugyanaz az alak, amit az eszkoz-oldal hasznal. A `credentials` es a fejlec
   * kezzel kerul ra, mert az `apiRequest` a valaszt JSON-kent olvasna.
   */
  /**
   * A CSEMPE KEPE -- KULON FUGGVENY, ES EZ SZANDEKOS.
   *
   * MIERT NEM EGY ELHAGYHATO PARAMETER a `downloadDocument`-en: egy
   * alapertelmezett ertek mellett a MENTES is kaphatna belyegkepet, ha valaki
   * elgepeli vagy elfelejti. Ket kulon nev mellett ez nem lehetseges: a
   * `downloadDocument` SOHA nem ker valtozatot.
   *
   * A HIANYZO BELYEGKEP NEM HIBA: a szerver ilyenkor az EREDETIT adja vissza.
   * Regi sor, PDF vagy egy epp most feltoltott kep eseten a csempe tehat
   * ugyanugy megjelenik, csak nem gyorsabban.
   */
  async downloadDocumentThumbnail(
    token: string,
    id: string,
    documentId: string,
  ) {
    const response = await fetch(
      /*
        A CIM ITT KIIRVA ALL, A VALTOZAT-PARAMETERREL EGYUTT -- ES EZ MERT
        MEGKOTES. A repo utvonal-meroje (`mobile-api-routes.spec.ts`) a
        kliens-fajlokbol olvassa ki a hivott cimeket, es egy MASIK fajlbol
        hozott helper-hivast nem tud feloldani: nem hagyja ki nemán, hanem
        ELHASAL. Merve 2026-09-18: a `withThumbnailVariant(...)` alak ket
        allitast dontott pirosra.
      */
      `${API_PREFIX}/service/jobs/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}?${DOCUMENT_VARIANT_PARAM}=${DOCUMENT_THUMBNAIL_VARIANT}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw new Error("A csatolmány nem tölthető le.");
    return response.blob();
  },
  async downloadDocument(token: string, id: string, documentId: string) {
    const response = await fetch(
      /*
        A CIM ITT KIIRVA ALL, NEM a `jobPath` helperrel osszerakva -- es ez
        MERT megkotes, nem stilus. A repo hasonlosag-meroje
        (`mobile-api-routes.spec.ts`) a kliens-fajlokbol olvassa ki a hivott
        cimeket, es a helper-hivast egy sablonon BELUL nem tudja feloldani: a
        kimenete egy ertelmetlen ut lett, es a mero pirosra valtott. Szandekosan
        szuk, tehat a helyes valasz nem a mero tagitasa, hanem a kiirt alak --
        ugyanaz, amit az eszkoz-oldali letoltes is hasznal.
      */
      `${API_PREFIX}/service/jobs/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw new Error("A csatolmány nem tölthető le.");
    return response.blob();
  },
  /**
   * KI KAPNA MEG A KIKULDOTT LEVELET -- A DIALOGUS MEGNYITASAKOR.
   *
   * KULON LEKERDEZES, NEM A KULDES MELLEKTERMEKE. Balazs specje szerint a
   * kezelo ELOSZOR latja a cimzetteket, es azutan dont; egy elkuldott level
   * pedig nem vonhato vissza.
   */
  handoverMailPreview(token: string, id: string) {
    return apiRequest<ServiceJobHandoverMailPreview>(
      jobPath(id, "/mail"),
      token,
    );
  },

  /**
   * A LEZART HIBAJEGY KIKULDESE.
   *
   * A `subject` ELHAGYHATO: ha a kezelo nem irja at, a szerver ugyanazt az
   * elotoltott mondatot hasznalja, amit az elonezet adott. A kliens ezert NEM
   * kuldi vissza valtozatlanul az elonezetbol kapott szoveget -- akkor egy
   * kesobbi szerver-oldali valtozas eszrevetlenul a REGI targyat rogzitene.
   */
  sendHandoverMail(
    token: string,
    id: string,
    input: { subject?: string; message: string },
  ) {
    return apiRequest<ServiceJobHandoverMailResult>(
      jobPath(id, "/mail"),
      token,
      {
        method: "POST",
        body: JSON.stringify(input),
      },
    );
  },

  async downloadPackage(token: string, id: string) {
    const response = await fetch(
      `${API_PREFIX}/service/jobs/${encodeURIComponent(id)}/download`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    if (!response.ok) throw new Error("A dokumentumcsomag nem tölthető le.");
    return response.blob();
  },
  /**
   * A FELIRAT ATIRASA EGY MAR FELTOLTOTT CSATOLMANYON.
   *
   * A `null` a TORLES, es ez nem kenyelmi alak: a szerver a hianyt EGYFELE
   * alakban tarolja, tehat az ures szoveg is `null`-kent er le. Ha a kliens
   * ures stringet kuldene, a "nincs felirat" es a "szandekosan ures felirat"
   * ket allapota egyformanak tunne.
   */
  setDocumentCaption(
    token: string,
    id: string,
    documentId: string,
    caption: string | null,
  ) {
    return apiRequest<{ ok: true }>(
      jobPath(id, `/documents/${encodeURIComponent(documentId)}`),
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption }),
      },
    );
  },
  /** `reason`: an administrator's reason for a document under retention (t-20261205-dokumodell-torlo); it goes in the body. */
  deleteDocument(
    token: string,
    id: string,
    documentId: string,
    reason?: string,
  ) {
    return apiRequest<{ removed: true }>(
      jobPath(id, `/documents/${encodeURIComponent(documentId)}`),
      token,
      {
        method: "DELETE",
        ...(reason ? { body: JSON.stringify({ reason }) } : {}),
      },
    );
  },
  /**
   * A LÉPÉS VÁLASZA 2026-09-17 ÓTA A FRISS RÉSZLETLAP, nem nyugta.
   *
   * A korábbi `{ ok: true }` alak egy éles hibán bukott meg a TELEFONON (a
   * léptetés kiléptette az alkalmazást), ezért a szerver most a teljes lapot
   * adja vissza -- ugyanúgy, mint a felelős-kiosztás és a helyszín beállítása.
   *
   * A HÍVÓ ITT TOVÁBBRA IS ÚJRATÖLT, és ez nem feledékenység: a lépés a
   * választó-listákat is elavulttá teszi, azokat pedig ez a válasz nem hozza.
   * A típus viszont attól még IGAZAT mondjon: egy `{ ok: true }` deklaráció a
   * mai válaszra hamis, és épp egy ilyen hamis deklaráció volt a telefonos
   * hiba oka.
   */
  /**
   * A JEGY ELREJTESE VAGY VISSZAALLITASA. Ugyanaz az alak, mint a
   * munkalapnal: a jelolo a torzsben megy, egy uton.
   *
   * A valasz URES, es ez nem hianyossag: a rejtes a jegy egyetlen mezojet
   * mozditja, a reszletlap pedig ugyis ujratoltodik utana. Egy fel-frissitett
   * reszlet-objektum visszaadasa azt igerne, hogy a tobbi mezo is friss.
   */
  /** A TÖRLÉS ELŐNÉZETE (acrobot 55766): mit töröl a gomb, szabad-e. A törlés a szerveren újra dönt. */
  deletePreview(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<ServiceJobDeletePreview>(
      jobPath(id, "/delete-preview"),
      token,
      { signal },
    );
  },
  /** A HIBAJEGY VÉGLEGES TÖRLÉSE (409 az okkal, ha nem szabad). */
  deleteJob(token: string, id: string) {
    return apiRequest<ServiceJobDeleteResult>(jobPath(id, ""), token, {
      method: "DELETE",
    });
  },
  setHidden(token: string, id: string, hidden: boolean) {
    return apiRequest<void>(jobPath(id, "/hidden"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ hidden }),
    });
  },
  move(
    token: string,
    id: string,
    input: { to: ServiceJobStatusValue; note?: string | null },
  ) {
    return apiRequest<ServiceJobDetail>(jobPath(id, "/move"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
};

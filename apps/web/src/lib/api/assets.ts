import {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
} from "@acropora/types";
import type {
  AssetLabelBatchSummary,
  AssetMaintenanceDueResponse,
  AssetMaintenanceStart,
} from "@acropora/types";
import type {
  AssetDetail,
  AssetLabelScanResult,
  AssetListItem,
  AssetListNeighbors,
  AssetListResponse,
  AssetDocumentSummary,
  AssetDocumentType,
  AssetOwnerListResponse,
  AssetOwnerType,
  AssetQrCode,
  CreateAssetInput,
  UpdateAssetInput,
} from "@acropora/types";

import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";
import { API_PREFIX } from "./api-prefix";
import { readExport, type FileExport } from "./file-export";

/** A kategoria-javaslat bemenete: az urlap vetulet-mezoi (#1199 P-004/P-013). */
export interface AssetCategorySuggestionInput {
  clientOperationId: string;
  name: string;
  manufacturer?: string;
  model?: string;
  kind?: string;
  performance?: string;
  performanceUnitId?: string;
  parentAssetId?: string;
  departmentId?: string;
}

export const assetLabelsApi = {
  /**
   * A KORABBI GENERALASOK: mikor, hany kod, hany szabad meg.
   *
   * A "szabad" a MEG NEM REGISZTRALT kodok szama, es a szerver SZAMOLJA. Hogy
   * hany matrica van meg KINYOMTATATLANUL, arra ma nincs forras -- a nyomtatas
   * tenyet sehol nem rogzitjuk.
   */
  batches(token: string, signal?: AbortSignal) {
    return apiRequest<AssetLabelBatchSummary[]>(
      "/service/assets/label-batches",
      token,
      { signal },
    );
  },
  /**
   * MAR KINYOMTATOTT KODOK BETOLTESE UJ KOTEGKENT.
   *
   * MEGISMETELHETO, es a valasz megmondja, mi tortent: az `imported` az UJAK, az
   * `alreadyExisted` azok, amik mar a keszletben voltak. A ketto kulon all,
   * mert a teendo mas -- az elso siker, a masodik arra utal, hogy a listat mar
   * betoltottek egyszer.
   */
  importCodes(token: string, codes: string[]) {
    return apiRequest<{
      batchId: string;
      imported: string[];
      alreadyExisted: string[];
    }>("/service/assets/label-batches/import", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ codes }),
    });
  },
  /**
   * A SZABAD MATRICAK, KOTEGTOL FUGGETLENUL.
   *
   * A VALASZ LIMITALT (a vegpont alapja 100, felso hatara 500), tehat a lista
   * HOSSZA NEM a teljes szabad keszlet szama. A hivo ezert nem irhat ki belole
   * darabszamot ugy, mintha az az osszes lenne -- a lapon a limit is ott all.
   */
  free(token: string, limit: number, signal?: AbortSignal) {
    return apiRequest<{ id: string; code: string; issuedAt: string }[]>(
      `/service/assets/labels/free?limit=${limit}`,
      token,
      { signal },
    );
  },
  /**
   * EGY KOTEG KODJAI, A LETOLTESHEZ.
   *
   * KULON HIVAS, ES NEM A LISTA RESZE: a `batches` valasza otven kotegre
   * szolna, egyenkent akar otszaz koddal -- az akkor is atmenne a halon, ha
   * senki nem tolt le semmit. Ez EGY kotegrol szol, es akkor fut, amikor a
   * kezelo tenylegesen letoltene.
   */
  codes(token: string, batchId: string, signal?: AbortSignal) {
    return apiRequest<{ codes: string[] }>(
      `/service/assets/label-batches/${encodeURIComponent(batchId)}/codes`,
      token,
      { signal },
    );
  },
  /**
   * UJ TETEL GENERALASA. A valasz a kodokat IS visszaadja, hogy a letoltes
   * azonnal eloallithato legyen belole -- kulon lekerdezes nelkul.
   */
  issue(token: string, count: number, signal?: AbortSignal) {
    return apiRequest<{ batchId: string; codes: string[] }>(
      "/service/assets/label-batches",
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count }),
        signal,
      },
    );
  },
};

export const assetsApi = {
  /** Az "Esedékes karbantartások" lista (kártya c8f4ec0c): fajta, partner, helyszín szűrővel; `withinDays` a közelgőket is hozza. */
  maintenanceDue(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<AssetMaintenanceDueResponse>(
      `/service/assets/maintenance-due?${query}`,
      token,
      { signal },
    );
  },
  /** A "Karbantartás indítása" előtöltése az eszközből: partner, helyszín, javasolt fajta. */
  maintenanceStart(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<AssetMaintenanceStart>(
      `/service/assets/${encodeURIComponent(id)}/maintenance-start`,
      token,
      { signal },
    );
  },
  list(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<AssetListResponse>(`/service/assets?${query}`, token, {
      signal,
    });
  },
  /**
   * A NYOMTATÁS ÉS AZ EXCEL (kártya 323e9b38): a lista szűrői, lapozás
   * nélkül, a teljes szűrt halmaz. A `page`/`pageSize` paramétert a szerver
   * itt nem használja.
   */
  exportItems(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<{ items: AssetListItem[] }>(
      `/service/assets/export?${query}`,
      token,
      { signal },
    );
  },
  async exportXlsx(token: string, query: URLSearchParams): Promise<FileExport> {
    const response = await fetch(
      `${API_PREFIX}/service/assets/export.xlsx?${query}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return readExport(
      response,
      "eszkozlista.xlsx",
      "Az eszközlista nem tölthető le.",
    );
  },
  /** Az adatlap Előző/Következő gombja: a lista kérésével a két szomszéd. */
  neighbors(
    token: string,
    id: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ) {
    return apiRequest<AssetListNeighbors>(
      `/service/assets/${encodeURIComponent(id)}/neighbors?${query}`,
      token,
      { signal },
    );
  },
  /**
   * A választható tulajdonosok: a szerviz-jelölt partnerek.
   *
   * A `keep` egy MÁR RÖGZÍTETT eszköz tulajdonosa. Aki szerkeszt, annak akkor is
   * látnia kell a saját tulajdonosát, ha az ma nem lenne választható -- különben
   * a kötelező mező üresen állna, és a mentés vagy elakadna, vagy más
   * tulajdonost írna a helyére.
   */
  owners(
    token: string,
    signal?: AbortSignal,
    keep?: { type: AssetOwnerType; id: string } | null,
  ) {
    const query = keep
      ? `?${new URLSearchParams({ ownerType: keep.type, ownerId: keep.id })}`
      : "";
    return apiRequest<AssetOwnerListResponse>(
      `/service/assets/owners${query}`,
      token,
      { signal },
    );
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<AssetDetail>(
      `/service/assets/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  /**
   * ESZKOZ A MATRICAKODROL, A HATOKORON BELUL.
   *
   * MIRE VALO ES MIRE NEM: a kod -> eszkoz lekepezest oldja fel. Azt NEM
   * mondja meg, hogy a talalat egy valasztott helyszin RESZFAJAN all-e -- a
   * valaszban allo `unit.path` neveket hordoz, nem azonositokat. Aki ezt akarja
   * tudni, a listat kerdezze a `labelCode` szurovel.
   *
   * A NEM LETEZO ES A NEM LATHATO KOD UGYANAZT A 404-et adja, es ez a szerver
   * szandekos dontese (`detailByLabelCode` jegyzete): ha a ketto kulonbozne, a
   * valaszokbol felterkepezheto lenne, mely kodok vannak kiadva es kihez
   * tartoznak. A hivo tehat a ket esetet EGY mondattal mondja ki.
   */
  /**
   * A VALASZ 2026-09-22 OTA UNIO, NEM ESZKOZ.
   *
   * A vegpont megkulonbozteti a SZABAD kodot (kiadott, de eszkozhoz nem
   * rendelt) attol, amit nem talalt. A regi alak (`AssetDetail`) ezt nem tudta
   * kifejezni, es egy opcionalis mezo sem lenne eleg: a hivo CSENDBEN tovabb
   * mukodne, es a szabad eset ugy nezne ki, mintha nem talalt volna semmit.
   */
  scanLabel(token: string, code: string, signal?: AbortSignal) {
    return apiRequest<AssetLabelScanResult>(
      `/service/assets/scan-label/${encodeURIComponent(code)}`,
      token,
      { signal },
    );
  },
  /**
   * A JEV KATEGORIA-JAVASLAT A LETREHOZO URLAPHOZ (V1 pilot, #1199 P-012/P-013).
   * `categoryId` CSAK lathato javaslatnal jon; rejtettnel, kikapcsolt pilotnal
   * vagy hibanal `null`. `enabled: false` utan az urlap ne kerdezzen tobbet.
   */
  categorySuggestion(
    token: string,
    input: AssetCategorySuggestionInput,
    signal?: AbortSignal,
  ) {
    return apiRequest<{ enabled: boolean; categoryId: string | null }>(
      "/service/assets/category-suggestion",
      token,
      { method: "POST", body: JSON.stringify(input), signal },
    );
  },
  create(token: string, input: CreateAssetInput) {
    return apiRequest<AssetDetail>("/service/assets", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * A NÉV-ÜTKÖZÉS ELLENŐRZÉSE, A MENTÉS ELŐTT. Nem ír, nem foglal, csak
   * megnevezi, ha már létezik ugyanilyen nevű eszköz -- lásd a szerver
   * vezérlőjének jegyzetét. A `create` fentebb emiatt VÁLTOZATLAN marad.
   */
  nameCheck(token: string, name: string, signal?: AbortSignal) {
    return apiRequest<AssetListItem[]>(
      `/service/assets/name-check?${new URLSearchParams({ name })}`,
      token,
      { signal },
    );
  },
  update(token: string, id: string, input: UpdateAssetInput) {
    return apiRequest<AssetDetail>(
      `/service/assets/${encodeURIComponent(id)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /**
   * VEGLEGES TORLES. Kulon jog all rajta (`SERVICE_ASSET_DELETE`), es a szerver
   * megtagadja, ha az eszkozhoz hibajegy, munkalapsor vagy alarendelt eszkoz
   * tartozik -- a valasz MEGNEVEZI, melyik. A hivo ezt a szoveget adja tovabb,
   * nem forditja altalanosra.
   */
  remove(token: string, id: string) {
    return apiRequest<{ ok: true }>(
      `/service/assets/${encodeURIComponent(id)}`,
      token,
      { method: "DELETE" },
    );
  },
  qr(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<AssetQrCode>(
      `/service/assets/${encodeURIComponent(id)}/qr`,
      token,
      { signal },
    );
  },
  rotateQr(token: string, id: string) {
    return apiRequest<AssetDetail>(
      `/service/assets/${encodeURIComponent(id)}/qr/rotate`,
      token,
      { method: "POST" },
    );
  },
  uploadDocument(
    token: string,
    id: string,
    type: AssetDocumentType,
    file: File,
    /** A karbantartási lap, ha a dokumentum a szervizben keletkezett külső munkalap (kártya e8d15fd8): `type=SERVICE_WORKSHEET` mellett kötelező, máskor nem adható meg. */
    serviceJobId?: string,
  ) {
    const body = new FormData();
    body.append("type", type);
    if (serviceJobId) body.append("serviceJobId", serviceJobId);
    body.append("file", file);
    // LISTÁT AD VISSZA, EGY FÁJLNÁL IS. A végpont több fájlt fogad ugyanezen a
    // mezőnéven, és mindig listával válaszol. Ez a felület ma egy fájlt
    // választ, tehát a lista egyelemű - de a TÍPUSNAK azt kell mondania, ami
    // érkezik: ezt a fordító nem tudja ellenőrizni a szerver felé, mert a két
    // oldal külön deklarálja, és egy hazug típusparaméter itt csendben marad.
    return apiRequest<AssetDocumentSummary[]>(
      `/service/assets/${encodeURIComponent(id)}/documents`,
      token,
      { method: "POST", body },
    );
  },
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
      `${API_PREFIX}/service/assets/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}?${DOCUMENT_VARIANT_PARAM}=${DOCUMENT_THUMBNAIL_VARIANT}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    // the server's own reason, the same error every apiRequest call gives (barracuda on #2695)
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  async downloadDocument(token: string, id: string, documentId: string) {
    const response = await fetch(
      `${API_PREFIX}/service/assets/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    // the server's own reason, the same error every apiRequest call gives (barracuda on #2695)
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  /** `reason`: an administrator's reason for a document under retention (t-20261205-dokumodell-torlo); it goes in the body. */
  deleteDocument(
    token: string,
    id: string,
    documentId: string,
    reason?: string,
  ) {
    return apiRequest<{ ok: true }>(
      `/service/assets/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`,
      token,
      {
        method: "DELETE",
        ...(reason ? { body: JSON.stringify({ reason }) } : {}),
      },
    );
  },
  /**
   * A FELIRAT ATIRASA EGY MAR FELTOLTOTT CSATOLMANYON.
   *
   * A VEGPONT 2026-09-17 OTA ALL (a #762 vitte be, a semaval egyutt), es
   * eddig CSAK a hibajegy oldalarol volt hivva. Az eszkoz adatlapja ugyanazt a
   * galeriat rajzolja, tehat ugyanezt az utat hasznalja -- egy masodik alak
   * ugyanarra a mezore ket kulon viselkedest jelentene.
   *
   * A `null` a TORLES, nem az ures string: a szerver ugyanezt a szabalyt
   * mondja ki, es ket alak mellett a "nincs felirat" es a "szandekosan ures
   * felirat" megkulonboztethetetlen lenne.
   */
  setDocumentCaption(
    token: string,
    id: string,
    documentId: string,
    caption: string | null,
  ) {
    return apiRequest<{ ok: true }>(
      `/service/assets/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ caption }),
      },
    );
  },
};

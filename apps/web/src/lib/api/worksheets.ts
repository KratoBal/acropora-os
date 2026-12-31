import {
  DOCUMENT_THUMBNAIL_VARIANT,
  DOCUMENT_VARIANT_PARAM,
} from "@acropora/types";
import type {
  CreateWorksheetDepartmentInput,
  CreateWorksheetInput,
  SetWorksheetAssigneesInput,
  SignWorksheetVersionInput,
  UpdateWorksheetDraftInput,
  WorksheetAssignableUserListResponse,
  WorksheetAttachableListResponse,
  WorksheetCopyResult,
  WorksheetSelectablePartnerListResponse,
  WorksheetDepartmentListResponse,
  WorksheetDepartmentSummary,
  WorksheetDeletePreview,
  WorksheetDeleteResult,
  WorksheetDetail,
  WorksheetDocumentListResponse,
  WorksheetSheetRegeneration,
  WorksheetEntryListResponse,
  WorksheetListResponse,
  WorksheetSignerListResponse,
} from "@acropora/types";

import { apiAuthHeaders, apiErrorOf, apiRequest } from "./client";
import { API_PREFIX } from "./api-prefix";

const base = "/service/worksheets";

function worksheetPath(id: string, suffix = "") {
  return `${base}/${encodeURIComponent(id)}${suffix}`;
}

/** A kijelölt lapok kiadott PDF-jei egy fájlban: a fájl és a kihagyottakról szóló fejlécek (kártya a785e580). */
export interface BulkSheetsResult {
  blob: Blob;
  fileName: string;
  included: number;
  skipped: number;
  /** A kihagyott lapok sorszámai (a sorszám nélküli piszkozat nem szerepel, de a `skipped` számolja). */
  skippedNumbers: string[];
}

/** A `Content-Disposition` fájlneve (`filename*=UTF-8''...`), vagy az alapérték. */
export function dispositionFileName(
  header: string | null,
  fallback: string,
): string {
  const match = /filename\*=UTF-8''([^;]+)/i.exec(header ?? "");
  if (!match) return fallback;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return fallback;
  }
}

export const worksheetsApi = {
  /**
   * A kijelölt lapok kiadott PDF-jei: `zip` a letöltéshez, `merged` a nyomtatáshoz. A kihagyottak (nincs még
   * kiadott PDF-jük) száma és sorszámai a válasz fejlécében jönnek.
   */
  async bulkSheets(
    token: string,
    ids: readonly string[],
    format: "zip" | "merged",
  ): Promise<BulkSheetsResult> {
    const response = await fetch(`${API_PREFIX}${base}/bulk/sheets`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        ...apiAuthHeaders(token, "POST"),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ids, format }),
    });
    if (!response.ok) throw await apiErrorOf(response);
    const numbers = response.headers.get("X-Sheets-Skipped-Numbers") ?? "";
    return {
      blob: await response.blob(),
      fileName: dispositionFileName(
        response.headers.get("Content-Disposition"),
        format === "zip" ? "munkalapok.zip" : "munkalapok.pdf",
      ),
      included: Number(response.headers.get("X-Sheets-Included") ?? "0"),
      skipped: Number(response.headers.get("X-Sheets-Skipped") ?? "0"),
      skippedNumbers: numbers ? numbers.split(",") : [],
    };
  },
  /**
   * A kijelölt lapok másolata: laponként egy új piszkozat ugyanazon a szülőn, laponként eredménnyel. Ugyanazzal a
   * `requestId`-vel újraküldve a szerver a már elkészült másolatokat adja vissza, nem újakat.
   */
  copy(token: string, ids: readonly string[], requestId: string) {
    return apiRequest<WorksheetCopyResult>(`${base}/bulk/copy`, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, requestId }),
    });
  },
  list(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<WorksheetListResponse>(`${base}?${query}`, token, {
      signal,
    });
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WorksheetDetail>(worksheetPath(id), token, { signal });
  },
  /** A lapok, amik alatt meg nincs hibajegy. A hibajegy felulete keri. */
  attachable(token: string, customerId: string, signal?: AbortSignal) {
    return apiRequest<WorksheetAttachableListResponse>(
      `${base}/attachable?customerId=${encodeURIComponent(customerId)}`,
      token,
      { signal },
    );
  },
  selectablePartners(token: string, signal?: AbortSignal) {
    return apiRequest<WorksheetSelectablePartnerListResponse>(
      `${base}/selectable-partners`,
      token,
      { signal },
    );
  },
  assignableUsers(token: string, signal?: AbortSignal) {
    return apiRequest<WorksheetAssignableUserListResponse>(
      `${base}/assignable-users`,
      token,
      { signal },
    );
  },
  departments(token: string, customerId: string, signal?: AbortSignal) {
    return apiRequest<WorksheetDepartmentListResponse>(
      `${base}/customers/${encodeURIComponent(customerId)}/departments`,
      token,
      { signal },
    );
  },
  createDepartment(
    token: string,
    customerId: string,
    input: CreateWorksheetDepartmentInput,
  ) {
    return apiRequest<WorksheetDepartmentSummary>(
      `${base}/customers/${encodeURIComponent(customerId)}/departments`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  create(token: string, input: CreateWorksheetInput) {
    return apiRequest<WorksheetDetail>(base, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  updateDraft(token: string, id: string, input: UpdateWorksheetDraftInput) {
    return apiRequest<WorksheetDetail>(worksheetPath(id), token, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  setAssignees(token: string, id: string, input: SetWorksheetAssigneesInput) {
    return apiRequest<WorksheetDetail>(worksheetPath(id, "/assignees"), token, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * A LAP ESZKOZEI, TELJES LISTAKENT.
   *
   * `PUT`, ugyanabbol az okbol, amiert a felelosoknel: a bekuldott lista a lap
   * eszkozeinek TELJES allapota, nem hozzaadas.
   *
   * HELYSZIN NINCS A TORZSBEN, ES EZ ELTER A HIBAJEGYTOL: a lap helyszine a
   * felvitelkor eldolt es nincs ut, ami megvaltoztatna -- a szerver a lap SAJAT
   * helyszinere ellenoriz.
   */
  setAssets(token: string, id: string, input: { assetIds: string[] }) {
    return apiRequest<WorksheetDetail>(worksheetPath(id, "/assets"), token, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * A LAP CSATOLMANYAI -- KULON HIVAS, NEM A RESZLETLAP RESZE.
   *
   * Ugyanaz az indok, ami a hibajegynel: a csatolmany nem a lap TARTALMA,
   * hanem allomany rajta. Kulon hivas mellett a lista frissitheto feltoltes
   * utan anelkul, hogy a teljes lapot (es vele a naplot) ujra le kellene kerni.
   */
  documents(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WorksheetDocumentListResponse>(
      worksheetPath(id, "/documents"),
      token,
      { signal },
    );
  },
  /**
   * FOTO VAGY FAJL FELTOLTESE A LAPRA A WEBRŐL (Luca, 2026-12-11: a webes reszletlapon eddig nem lehetett csatolni, csak a mobilrol). A vegpont a mobilé
   * (`POST :id/documents`, `FilesInterceptor("file")`): UGYANAZ A MEZONEV MINDEN FAJLHOZ, a tobbes szam a mezo ismetlese. Egy keresben egy FAJTA
   * (`PHOTO` vagy `OTHER`): a hivo a fenykepeket es a PDF-et kulon kerésben kuldi. Mindig lista jon vissza.
   */
  uploadDocuments(
    token: string,
    id: string,
    type: "PHOTO" | "OTHER",
    files: File[],
  ) {
    const body = new FormData();
    body.append("type", type);
    for (const file of files) body.append("file", file);
    return apiRequest<WorksheetDocumentListResponse["items"]>(
      worksheetPath(id, "/documents"),
      token,
      { method: "POST", body },
    );
  },
  /**
   * A LEZART LAP KIADOTT PDF-JE UJRA, A MOSTANI ELRENDEZESSEL (kartya 47e07a53). A regi peldany a lap csatolmanyai kozott marad; a valasz megmondja, tortent-e valtozas.
   */
  regenerateIssuedSheet(token: string, id: string) {
    return apiRequest<WorksheetSheetRegeneration>(
      worksheetPath(id, "/sheet/regenerate"),
      token,
      { method: "POST" },
    );
  },
  /**
   * LETOLTES. NYERS `fetch`, NEM `apiRequest`: a valasz BAJT, nem JSON.
   *
   * A CIM ITT KIIRVA ALL, NEM a `worksheetPath` helperrel osszerakva -- es ez
   * MERT megkotes, nem stilus. A repo hasonlosag-meroje
   * (`mobile-api-routes.spec.ts`) a kliens-fajlokbol olvassa ki a hivott
   * cimeket, es a helper-hivast egy sablonon BELUL nem tudja feloldani. A
   * hibajegy es az eszkoz oldali letoltes ugyanezt az alakot hasznalja, es a
   * sajat kommentjuk ugyanezt mondja ki.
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
      `${API_PREFIX}/service/worksheets/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}?${DOCUMENT_VARIANT_PARAM}=${DOCUMENT_THUMBNAIL_VARIANT}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    // the server's own reason, the same error every apiRequest call gives (barracuda on #2695)
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  async downloadDocument(token: string, id: string, documentId: string) {
    const response = await fetch(
      `${API_PREFIX}/service/worksheets/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    // the server's own reason, the same error every apiRequest call gives (barracuda on #2695)
    if (!response.ok) throw await apiErrorOf(response);
    return response.blob();
  },
  /** A TÖRLÉS ELŐNÉZETE (a hibajegy-törlés 2. szelete): mit töröl a gomb, szabad-e. A törlés a szerveren újra dönt. */
  deletePreview(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WorksheetDeletePreview>(
      worksheetPath(id, "/delete-preview"),
      token,
      { signal },
    );
  },
  /** AZ ÖNÁLLÓ MUNKALAP VÉGLEGES TÖRLÉSE (409 az okkal, ha nem szabad). */
  deleteWorksheet(token: string, id: string) {
    return apiRequest<WorksheetDeleteResult>(worksheetPath(id), token, {
      method: "DELETE",
    });
  },
  /**
   * A LAP ELREJTESE VAGY VISSZAALLITASA -- EGY HIVAS KET IRANYRA.
   *
   * A jelolo a TORZSBEN megy, nem az utvonalban: ket kulon ut eseten a
   * visszaallitas konnyen kapna eltero kezelest, es az elteres nema lenne.
   */
  setHidden(token: string, id: string, hidden: boolean) {
    return apiRequest<WorksheetDetail>(worksheetPath(id, "/hidden"), token, {
      method: "POST",
      body: JSON.stringify({ hidden }),
    });
  },
  /**
   * AZ ATADAS JELOLESE VAGY VISSZAVONASA -- EGY HIVAS KET IRANYRA.
   *
   * Ugyanaz az alak, mint a rejtesnel, es ugyanabbol az okbol: a jelolo a
   * TORZSBEN megy, tehat a gomb megmondja, melyik iranyba indul. Egy
   * ALLAPOT-FORDITO ut (ugyanaz a hivas oda-vissza) ket egymast koveto
   * kattintasnal vagy ket kezelonel csendben az ellenkezojet csinalna.
   */
  setHandedOver(token: string, id: string, handedOver: boolean) {
    return apiRequest<WorksheetDetail>(worksheetPath(id, "/handover"), token, {
      method: "POST",
      body: JSON.stringify({ handedOver }),
    });
  },
  close(token: string, id: string) {
    return apiRequest<WorksheetDetail>(worksheetPath(id, "/close"), token, {
      method: "POST",
    });
  },
  /**
   * KIKULDES ALAIRASRA -- A LEZARAS UTANI, KULON LEPES.
   *
   * A CIMZETT KOTELEZO, es ezt a szerver is megkoveteli: a lap tetejen meg kell
   * jelennie, KINEK kuldtuk el (Balazs dontese, 2026-09-21 14:00:58). Egy
   * cimzett nelkuli kikuldes olyan allapotot hozna letre, amirol a felulet nem
   * tud mit mondani.
   */
  sendForSignature(token: string, id: string, signerUserId: string) {
    return apiRequest<WorksheetDetail>(
      worksheetPath(id, "/send-for-signature"),
      token,
      { method: "POST", body: JSON.stringify({ signerUserId }) },
    );
  },
  continueFrom(token: string, id: string) {
    return apiRequest<WorksheetDetail>(`${worksheetPath(id)}/continue`, token, {
      method: "POST",
    });
  },
  /**
   * A MUNKALAP MUNKANAPLOJA.
   *
   * A `canEdit` es az `editRefusal` A SZERVERTOL JON, es a felulet NEM szamolja
   * ujra. A szabaly (a lap keszitoje vagy a hibajegy letrehozoja szerkeszthet)
   * jogosultsagi szabaly: a szerver a KEREST is elutasitja. Ket masolat
   * ugyanarra a szabalyra elcsuszhatna, es a felulete lenne a hangosabb --
   * vagyis a rosszabbik iranyba.
   */
  entries(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WorksheetEntryListResponse>(
      worksheetPath(id, "/entries"),
      token,
      { signal },
    );
  },
  addEntry(token: string, id: string, body: string) {
    return apiRequest<WorksheetEntryListResponse>(
      worksheetPath(id, "/entries"),
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      },
    );
  },
  /**
   * A valasz a TELJES lista, nem az egy sor: a felulet igy egy korbol frissul,
   * es nem all elo az az allapot, amikor az atirt sor mar uj, a tobbi meg regi.
   */
  updateEntry(token: string, id: string, entryId: string, body: string) {
    return apiRequest<WorksheetEntryListResponse>(
      `${worksheetPath(id, "/entries")}/${encodeURIComponent(entryId)}`,
      token,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      },
    );
  },
  /** Aki alairhatja a lapot: a lap partnerenek nyilvantartott munkatarsai. */
  signers(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WorksheetSignerListResponse>(
      worksheetPath(id, "/signers"),
      token,
      { signal },
    );
  },
  sign(token: string, id: string, input: SignWorksheetVersionInput) {
    return apiRequest<WorksheetDetail>(worksheetPath(id, "/sign"), token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
};

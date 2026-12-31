import type {
  BankStatementImportResult,
  InvoiceCollectionItemsResponse,
  AcceptWithRuleInput,
  AcceptWithRuleResult,
  AutoAcceptUndoResult,
  AutoAcceptedView,
  InvoiceCollectionBeforeBankData,
  InvoiceCollectionNotInvoiceResponse,
  InvoiceCollectionRejectBeforeResult,
  InvoiceCollectionSuggestionsResponse,
  SupplierRulePreview,
  SupplierRuleView,
  MissingInvoiceDuplicateResult,
  MissingInvoiceDuplicatesResponse,
  MissingInvoiceJevSuggestion,
  MissingInvoicePackageCheck,
  MissingInvoiceSortDirection,
  MissingInvoiceSortField,
} from "@acropora/types";
import type {
  MissingInvoiceItemDetail,
  MissingInvoiceMonthDetail,
  MissingInvoiceMonthsResponse,
} from "@/components/finance/missing-invoices/missing-invoices-wire";
import type {
  ChargeCategory,
  ChargeTab,
} from "@/components/finance/missing-invoices/missing-invoices-model";

import { API_PREFIX } from "./api-prefix";
import { apiAuthHeaders, apiRequest } from "./client";
import { readExport, type FileExport } from "./file-export";

/** Egy letöltött export: a fájl és a szerver adta név (a közös olvasó: `file-export.ts`). */
export type MissingInvoicesExport = FileExport;

/**
 * A HIÁNYZÓ SZÁMLÁK VÉGPONTJAI (nautilus szerződése,
 * agents/nautilus/megosztas/hianyzo-szamlak-vegpontok.md). Olvasás
 * `finance.view`, minden módosítás `finance.manage`, és a frissített tételt
 * adja vissza (nautilus #1295, #1297, #1303, #1305). Az exportok fájlt adnak
 * (nautilus #1308), `finance.manage` joggal.
 */
const base = "/missing-invoices";

export interface MonthQuery {
  tab: ChargeTab;
  q: string;
  category: ChargeCategory | "";
  accountId: string;
  /** `MISSING`: csak a csomagból PDF nélkül hiányzó tételek (a szerver a lapozás előtt szűr). */
  packagePdf?: "MISSING";
  page: number;
  pageSize: number;
  /** A rendezés: az oszlop és az irány; a szerver a lapozás előtt rendez. */
  sort?: MissingInvoiceSortField;
  direction?: MissingInvoiceSortDirection;
}

function monthQueryString(query: MonthQuery): string {
  const params = new URLSearchParams({
    tab: query.tab,
    page: String(query.page),
    pageSize: String(query.pageSize),
  });
  if (query.q) params.set("q", query.q);
  if (query.category) params.set("category", query.category);
  if (query.accountId) params.set("accountId", query.accountId);
  if (query.packagePdf) params.set("packagePdf", query.packagePdf);
  if (query.sort) {
    params.set("sort", query.sort);
    params.set("direction", query.direction ?? "asc");
  }
  return params.toString();
}

function collectionItemsQueryString(query: {
  verdict?: string;
  source?: string;
}): string {
  const params = new URLSearchParams();
  if (query.verdict) params.set("verdict", query.verdict);
  if (query.source) params.set("source", query.source);
  return params.toString();
}

export const missingInvoicesApi = {
  /**
   * A JEV JAVASLATAI A BEGYŰJTÉSBŐL (levél-válogatás, 4. szelet; acrobot 25803):
   * a döntésre váró bejövő-számla javaslatok. Elfogadva jelölt lesz, elvetve
   * törlődik.
   */
  suggestions(token: string, signal?: AbortSignal) {
    return apiRequest<InvoiceCollectionSuggestionsResponse>(
      `${base}/suggestions`,
      token,
      { signal },
    );
  },
  /** A "Nem számla" kupac (Balázs 2026-12-02): ami nem olvasható számla, okkal; visszaállítható. */
  suggestionsNotInvoice(token: string, signal?: AbortSignal) {
    return apiRequest<InvoiceCollectionNotInvoiceResponse>(
      `${base}/suggestions/not-invoice`,
      token,
      { signal },
    );
  },
  restoreSuggestion(token: string, id: string) {
    return apiRequest<void>(
      `${base}/suggestions/${encodeURIComponent(id)}/restore`,
      token,
      { method: "POST" },
    );
  },
  /**
   * A GYŰJTŐ ÍTÉLETEI (acrobot 35522): mi lett a levelekből. Csak olvas; a fájl
   * tartalma nem jön ki, és a nem tárolt fájloké nincs is meg.
   */
  collectionItems(
    token: string,
    query: { verdict?: string; source?: string },
    signal?: AbortSignal,
  ) {
    return apiRequest<InvoiceCollectionItemsResponse>(
      `${base}/collection-items?${collectionItemsQueryString(query)}`,
      token,
      { signal },
    );
  },
  async suggestionFile(
    token: string,
    id: string,
  ): Promise<MissingInvoicesExport> {
    const response = await fetch(
      `${API_PREFIX}${base}/suggestions/${encodeURIComponent(id)}/file`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return readExport(response, "javaslat.pdf", "A PDF nem tölthető be.");
  },
  acceptSuggestion(token: string, id: string) {
    return apiRequest<void>(
      `${base}/suggestions/${encodeURIComponent(id)}/accept`,
      token,
      { method: "POST" },
    );
  },
  /** Az ismert szállító szabálya egy döntésre váró PDF-re: kulcs, feladó, hány másik PDF fogadódna el (acrobot 57881). */
  supplierRulePreview(
    token: string,
    id: string,
    vendorName?: string,
    signal?: AbortSignal,
  ) {
    const query = vendorName?.trim()
      ? `?${new URLSearchParams({ vendorName: vendorName.trim() }).toString()}`
      : "";
    return apiRequest<SupplierRulePreview>(
      `${base}/suggestions/${encodeURIComponent(id)}/rule-preview${query}`,
      token,
      { signal },
    );
  },
  acceptWithRule(token: string, id: string, input: AcceptWithRuleInput) {
    return apiRequest<AcceptWithRuleResult>(
      `${base}/suggestions/${encodeURIComponent(id)}/accept-with-rule`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  supplierRules(token: string, signal?: AbortSignal) {
    return apiRequest<SupplierRuleView[]>(`${base}/supplier-rules`, token, {
      signal,
    });
  },
  disableSupplierRule(token: string, ruleId: string) {
    return apiRequest<void>(
      `${base}/supplier-rules/${encodeURIComponent(ruleId)}/disable`,
      token,
      { method: "POST" },
    );
  },
  autoAccepted(token: string, signal?: AbortSignal) {
    return apiRequest<AutoAcceptedView[]>(`${base}/auto-accepted`, token, {
      signal,
    });
  },
  undoAutoAccepted(token: string, id: string) {
    return apiRequest<AutoAcceptUndoResult>(
      `${base}/auto-accepted/${encodeURIComponent(id)}/undo`,
      token,
      { method: "POST" },
    );
  },
  /** A banki adat előtt érkezett javaslatok száma és a dátum (task os-javaslat-tomeges-elvetes). */
  suggestionsBeforeBankData(token: string, signal?: AbortSignal) {
    return apiRequest<InvoiceCollectionBeforeBankData>(
      `${base}/suggestions/before-bank-data`,
      token,
      { signal },
    );
  },
  /** A dátum előtt érkezett javaslatok elvetése egyszerre: a „Nem számla” kupacba, egyenként visszaállítható. */
  rejectSuggestionsBefore(token: string, before: string) {
    return apiRequest<InvoiceCollectionRejectBeforeResult>(
      `${base}/suggestions/reject-before`,
      token,
      { method: "POST", body: JSON.stringify({ before }) },
    );
  },
  rejectSuggestion(token: string, id: string) {
    return apiRequest<void>(
      `${base}/suggestions/${encodeURIComponent(id)}/reject`,
      token,
      { method: "POST" },
    );
  },
  months(token: string, signal?: AbortSignal) {
    return apiRequest<MissingInvoiceMonthsResponse>(`${base}/months`, token, {
      signal,
    });
  },
  month(token: string, month: string, query: MonthQuery, signal?: AbortSignal) {
    return apiRequest<MissingInvoiceMonthDetail>(
      `${base}/months/${encodeURIComponent(month)}?${monthQueryString(query)}`,
      token,
      { signal },
    );
  },
  /**
   * A HÓNAP LAPJA A KÖNYVELŐI CSOMAG SZEMÉVEL: melyik Megvan tételnek és ki nem
   * fizetett számlának hiányzik a PDF-je. A szerver a csomag PDF-jével azonos
   * döntésből számol, a fájlok fejlécét olvasva.
   */
  packageCheck(token: string, month: string, signal?: AbortSignal) {
    return apiRequest<MissingInvoicePackageCheck>(
      `${base}/months/${encodeURIComponent(month)}/package-check`,
      token,
      { signal },
    );
  },
  item(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  /**
   * A JEV PÁROSÍTÁSI JAVASLATA (nautilus #1324 végpontja; a #1324 óta nem volt
   * hívója). Árnyék-módban és kikapcsolva a `documentId` mindig `null`.
   */
  jevSuggestion(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<MissingInvoiceJevSuggestion>(
      `${base}/items/${encodeURIComponent(id)}/jev-suggestion`,
      token,
      { signal },
    );
  },
  /**
   * KÉZI PÁROSÍTÁS. A törzs csak a dokumentum (nautilus #1303); ha a számlát
   * már egy másik terheléshez párosították kézzel, a szerver 409-et ad egy
   * kiírható mondattal.
   */
  match(token: string, id: string, documentId: string) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/match`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId }),
      },
    );
  },
  unmatch(token: string, id: string) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/match`,
      token,
      { method: "DELETE" },
    );
  },
  /** EGY fájl levétele a sorról (a terhelés többi kézi párosítása marad). */
  unmatchOne(token: string, id: string, documentId: string) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/match/${encodeURIComponent(documentId)}`,
      token,
      { method: "DELETE" },
    );
  },
  comment(token: string, id: string, comment: string | null) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/comment`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comment }),
      },
    );
  },
  category(token: string, id: string, category: ChargeCategory | null) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/category`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category }),
      },
    );
  },
  /**
   * DUPLIKÁTUM-JELÖLÉS (task bank-dupla-import): a tétel az ugyanazon fizetés második példánya; a hiányzók és az
   * összegzések kihagyják, `marked: false` visszavonja. Számlához párosított tételen a szerver 409-et ad.
   */
  markDuplicate(token: string, id: string, marked: boolean) {
    return apiRequest<MissingInvoiceDuplicateResult>(
      `${base}/items/${encodeURIComponent(id)}/duplicate`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marked }),
      },
    );
  },
  /** A duplikátumnak jelölt tételek egy hónapban: a visszavonáshoz. */
  duplicates(token: string, month: string, signal?: AbortSignal) {
    return apiRequest<MissingInvoiceDuplicatesResponse>(
      `${base}/duplicates?month=${encodeURIComponent(month)}`,
      token,
      { signal },
    );
  },
  paperOriginal(token: string, id: string, marked: boolean) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/paper-original`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marked }),
      },
    );
  },
  /**
   * A VEVŐ KÉZI JELÖLÉSE (acrobot 25633): a beszkennelt számla vevője nem
   * olvasható, a kezelő mondja meg. Csak a nem ellenőrizhető vagy már kézzel
   * jelölt vevőjű párosított számlán; máshol a szerver 409-cel elutasítja.
   */
  markPayee(
    token: string,
    id: string,
    documentId: string,
    payee: "COMPANY" | "NOT_COMPANY",
  ) {
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}/payee`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ payee }),
      },
    );
  },
  /**
   * SZÁMLA FELTÖLTÉSE A DRAWERBŐL (nautilus #1305): a PDF a postafiókkal közös
   * helyre kerül, a bevételezési láncba nem, és ugyanabban a lépésben párosul
   * a terheléshez. Ami nem PDF, azt a szerver elutasítja.
   */
  uploadDocument(
    token: string,
    id: string,
    file: File,
    kind: "INVOICE" | "PREMIUM_NOTICE",
  ) {
    const form = new FormData();
    form.append("file", file);
    form.append("kind", kind);
    return apiRequest<MissingInvoiceItemDetail>(
      `${base}/items/${encodeURIComponent(id)}/documents`,
      token,
      { method: "POST", body: form },
    );
  },
  /** A hiánylista (xlsx) a hónap Hiányzik fülének tételeivel (nautilus #1308). */
  async missingXlsx(
    token: string,
    month: string,
  ): Promise<MissingInvoicesExport> {
    const response = await fetch(
      `${API_PREFIX}${base}/months/${encodeURIComponent(month)}/missing.xlsx`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return readExport(
      response,
      `hianyzo-szamlak-${month}.xlsx`,
      "A hiánylista nem tölthető le.",
    );
  },
  /**
   * A könyvelői csomag (PDF): a hónap bejövő számlái a számla kelte
   * szerint, kifizetve vagy sem, a PDF-jeikkel egyben (nautilus #1308).
   */
  async accountantPackage(
    token: string,
    month: string,
  ): Promise<MissingInvoicesExport> {
    const response = await fetch(
      `${API_PREFIX}${base}/months/${encodeURIComponent(month)}/accountant-package.pdf`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return readExport(
      response,
      `konyveloi-csomag-${month}.pdf`,
      "A könyvelői csomag nem tölthető le.",
    );
  },
  /**
   * A havi KIMENŐ csomag (PDF, hétfői lista N1): a hónap összes kimenő
   * számlája, OS, Számlázz.hu és eBIZ, számlaszámonként egy, a PDF-jeikkel.
   */
  async outgoingPackage(
    token: string,
    month: string,
  ): Promise<MissingInvoicesExport> {
    const response = await fetch(
      `${API_PREFIX}/billing/outgoing-package/${encodeURIComponent(month)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return readExport(
      response,
      `kimeno-szamlak-${month}.pdf`,
      "A kimenő számlák csomagja nem tölthető le.",
    );
  },
  uploadStatement(token: string, file: File) {
    const form = new FormData();
    form.append("file", file);
    return apiRequest<BankStatementImportResult>(
      `${base}/bank-statements`,
      token,
      {
        method: "POST",
        body: form,
      },
    );
  },
};

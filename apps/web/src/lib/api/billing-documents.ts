import type {
  BillingDocumentDetail,
  BillingIssueConfirmation,
  BillingIssueSummary,
  BillingIssuingCheck,
  BillingIssuingResolveInput,
  BillingPosSale,
  BillingDocumentDraftInput,
  BillingDocumentEmailInput,
  BillingDocumentListResponse,
  BillingExternalDocumentDetail,
  IncomingClosedAsCopy,
  IncomingDocumentDetail,
  IncomingDocumentListResponse,
  IncomingDocumentReview,
  IncomingApprovalInput,
  IncomingReviewInput,
  MailTemplateVariable,
  ReceiptsResponse,
  CashRegisterReceiptListResponse,
} from "@acropora/types";

import { API_PREFIX } from "./api-prefix";
import { ApiError, apiAuthHeaders, apiRequest } from "./client";

/** `GET /billing/documents/:id/email-draft` válasza (nautilus #1293). */
export interface BillingEmailTemplateDraft {
  /** `stored`: a Levelezés oldalon átírt szöveg; `default`: az alapszöveg. */
  source: "stored" | "default";
  subject: string;
  body: string;
  /**
   * A formázott törzs, ha a Levelezés oldalon formázottként mentették
   * (nautilus #1301); `null`: a sablon szöveges, a fiók alakítja formázottá.
   */
  bodyHtml: string | null;
  variables: readonly MailTemplateVariable[];
}

/**
 * EGY PDF-VÁLASZ BLOBKÉNT. A hiba szövege a szerveré, ha ad (nautilus #1283:
 * vázlat, vagy nincs PDF), mert az kiírható; különben a tartalék.
 *
 * Az útvonal SZÁNDÉKOSAN a hívó `fetch`-jében áll, literálként: az útvonal-őr
 * (`mobile-api-routes.spec`) csak a hívás helyén álló szöveget látja.
 */
/** A PDF-válasz Blob-ként, vagy a szerver mondatával `ApiError` (a webshop csomagcímke is ezt használja). */
export async function pdfBlob(
  response: Response,
  fallback: string,
): Promise<Blob> {
  if (!response.ok) {
    let message: string | undefined;
    try {
      const payload = (await response.json()) as {
        message?: string | string[];
      };
      message = Array.isArray(payload.message)
        ? payload.message.join("\n")
        : payload.message;
    } catch {
      message = undefined;
    }
    throw new ApiError(message ?? fallback, response.status);
  }
  return response.blob();
}

/** A kimenő számla kézi kifizetése (a Számlázz.hu-ba ír, `POST /billing/outgoing-payments`). */
export type ManualOutgoingPaymentInput = {
  invoiceNumber: string;
  /** ÉÉÉÉ-HH-NN */
  date: string;
  amount: string;
  note?: string;
  requestId: string;
};

export type ManualOutgoingPaymentResult = {
  state: "WRITTEN" | "ALREADY_RECORDED";
  outstanding: number | null;
  message: string;
};

/** egy függő (PLANNED vagy UNKNOWN) saját kifizetés-jelölés */
export type PendingPaymentMark = {
  id: string;
  source: string;
  state: "PLANNED" | "UNKNOWN";
  date: string;
  amount: string;
  createdAt: string;
  responseMessage: string | null;
  /** a PLANNED that may still be inside its Számlázz.hu call: not closable yet */
  inFlight: boolean;
};

export const billingDocumentsApi = {
  pendingPaymentMarks(token: string, invoiceNumber: string) {
    return apiRequest<PendingPaymentMark[]>(
      `/billing/outgoing-payments/pending?${new URLSearchParams({ invoiceNumber })}`,
      token,
    );
  },
  resolvePaymentMark(token: string, id: string, outcome: "WRITTEN" | "FAILED") {
    return apiRequest<{ ok: true }>(
      `/billing/outgoing-payments/marks/${encodeURIComponent(id)}/resolve`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome }),
      },
    );
  },
  recordOutgoingPayment(token: string, input: ManualOutgoingPaymentInput) {
    return apiRequest<ManualOutgoingPaymentResult>(
      "/billing/outgoing-payments",
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  cashRegisterReceipts(
    token: string,
    day: string,
    page: number,
    signal?: AbortSignal,
    /** A rendezett oszlop és az irány (`CASH_REGISTER_RECEIPT_SORT_FIELDS`); nélküle az alap sorrend. */
    sort?: { sort: string; direction: "asc" | "desc" } | null,
  ) {
    // a lekérdezés a sablonon KÍVÜL áll: a telefon-végpont őr (`mobile-api-routes.spec`) a sablon-szövegből olvassa az útvonalat
    const query = new URLSearchParams({ day, page: String(page) });
    if (sort) {
      query.set("sort", sort.sort);
      query.set("direction", sort.direction);
    }
    return apiRequest<CashRegisterReceiptListResponse>(
      `/billing/cash-register-receipts?${query}`,
      token,
      { signal },
    );
  },
  list(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<BillingDocumentListResponse>(
      `/billing/documents?${query}`,
      token,
      { signal },
    );
  },
  /**
   * A HIVATALOS PDF, ahogy a Számlázz.hu visszaadta és eltároltuk. A szerver
   * soha nem gyárt "hasonló" PDF-et; vázlatnál és PDF nélkül 409-et ad.
   */
  async pdf(token: string, id: string): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/billing/documents/${encodeURIComponent(id)}/pdf`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A bizonylat PDF-je nem tölthető le.");
  },
  /** A Számlázz.hu-ból kapott bejövő számlák (a Számlázás „Bejövő” nézete). */
  incomingList(token: string, query: URLSearchParams, signal?: AbortSignal) {
    return apiRequest<IncomingDocumentListResponse>(
      `/billing/incoming-documents?${query}`,
      token,
      { signal },
    );
  },
  /**
   * EGY NEM PÁROSODOTT, TÁROLT LEVÉL-PDF HOZZÁRENDELÉSE A BEJÖVŐ SZÁMLÁHOZ
   * (acrobot 35522/35529). A sornak még nem lehet PDF-je (409).
   */
  assignIncomingDocument(
    token: string,
    rowId: string,
    documentId: string,
    /** after a `PDF_NUMBER_MISMATCH` (see `isPdfNumberMismatch`): the person confirmed the file carries another number */
    confirmNumberCheck = false,
  ) {
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(rowId)}/assign-document`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          confirmNumberCheck
            ? { documentId, confirmNumberCheck: true }
            : { documentId },
        ),
      },
    );
  },
  /**
   * „NEM KÖNYVELENDŐ” be- vagy kikapcsolása (Balázs, 2026-10-26). Csak a
   * táblába írt soron (nem a `mailbox:` és `purchase:` előtagún); a válasz a
   * frissített adatlap.
   */
  setIncomingNotBookable(token: string, id: string, notBookable: boolean) {
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/not-bookable`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ notBookable }),
      },
    );
  },
  /**
   * A jóváhagyott postafiókos sor számának és keltének javítása (acrobot
   * 49617): ha a szám elírás, és egy másik bent lévő számla számát viseli.
   * Csak a `MAILBOX` eredetű soron; a válasz a frissített adatlap, 409, ha a
   * szám ennél a szállítónál már egy másik soré.
   */
  correctIncomingNumber(
    token: string,
    id: string,
    value: { documentNumber: string; issueDate: string },
  ) {
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/number`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(value),
      },
    );
  },
  /**
   * „PAPÍRON MEGVAN” be- vagy kikapcsolása a soron (Balázs, 2026-11-02). Csak
   * a táblába írt soron (nem a `mailbox:` és `purchase:` előtagún); a válasz a
   * frissített adatlap.
   */
  setIncomingPaperOriginal(token: string, id: string, marked: boolean) {
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/paper-original`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marked }),
      },
    );
  },
  incomingDetail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  /**
   * Ahol `hasPdf` igaz: a Számlázz.hu PDF-je, vagy ha az nincs, a begyűjtött
   * PDF (számlaszám és adószám-törzs szerint). A csak postafiókos sor
   * (`mailbox:<id>`) a postafiókos dokumentum PDF-jét kapja. Nincs ilyen
   * számla: 404; PDF nélkül: 409.
   */
  async incomingPdf(token: string, id: string): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/billing/incoming-documents/${encodeURIComponent(id)}/pdf`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A számla PDF-je nem tölthető le.");
  },
  /**
   * PDF CSATOLÁSA egy bejövő számlához, amelyhez nem érkezett (acrobot 34672):
   * a feed-sor azonosítójával; PDF-es sorra a szerver 409-et ad. A válasz a sor
   * friss adatlapja.
   */
  attachIncomingPdf(
    token: string,
    id: string,
    file: File,
    /** after a `PDF_NUMBER_MISMATCH` (see `isPdfNumberMismatch`): the person confirmed the PDF carries another number */
    confirmNumberCheck = false,
  ) {
    const body = new FormData();
    body.append("file", file);
    if (confirmNumberCheck) body.append("confirmNumberCheck", "true");
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/pdf`,
      token,
      { method: "POST", body },
    );
  },
  /**
   * A POSTAFIÓKOS SOR ELLENŐRZÉSE (kártya e4c3b0fb): a kinyert adat, a
   * forrásaival és a figyelmeztetésekkel. Az azonosító a lista sorának
   * azonosítója (`mailbox:<id>`). Az olvasás nem ír.
   */
  incomingReview(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<IncomingDocumentReview>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/review`,
      token,
      { signal },
    );
  },
  /** A javított mezők mentése, jóváhagyás nélkül (`billing.create`). */
  saveIncomingReview(token: string, id: string, input: IncomingReviewInput) {
    return apiRequest<IncomingDocumentReview>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/review`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /**
   * Jóváhagyás a megadott értékekkel: utána a sor rendes bejövő számla.
   * Hiányos vagy ellentmondó adatnál 400, magyar üzenettel; már
   * jóváhagyottnál 409. `possible_duplicate` kódú 409-nél a kolléga dönt, és a
   * `confirmedNotDuplicate` jelzéssel küldi újra.
   */
  approveIncomingReview(
    token: string,
    id: string,
    input: IncomingApprovalInput,
  ) {
    return apiRequest<IncomingDocumentReview>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/review/approve`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /** A sor egy bent lévő számla másolata: lezárja, és megmondja, melyiké. */
  closeIncomingReviewAsCopy(token: string, id: string) {
    return apiRequest<IncomingClosedAsCopy>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/review/close-as-copy`,
      token,
      { method: "POST" },
    );
  },
  /** Egy lezárt másolat saját PDF-je. */
  async incomingCopyPdf(
    token: string,
    id: string,
    documentId: string,
  ): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/billing/incoming-documents/${encodeURIComponent(id)}/copies/${encodeURIComponent(documentId)}/pdf`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A másolat PDF-je nem tölthető le.");
  },
  /** A lezárt másolat újra átnézésre vár. */
  reopenIncomingCopy(token: string, id: string, documentId: string) {
    return apiRequest<IncomingDocumentDetail>(
      `/billing/incoming-documents/${encodeURIComponent(id)}/copies/${encodeURIComponent(documentId)}/reopen`,
      token,
      { method: "POST" },
    );
  },
  /** A nyugták: a C szeletig csak a beérkezett darabszám. */
  receipts(token: string, signal?: AbortSignal) {
    return apiRequest<ReceiptsResponse>(`/billing/receipts`, token, {
      signal,
    });
  },
  /**
   * A KIKÜLDŐ FIÓK KIINDULÓ SZÖVEGE (nautilus #1293): a Levelezés oldal
   * `BILLING_DOCUMENT_MANUAL` sablonja, ahogy átírták, vagy az alapszövege;
   * nyers, `{{név}}` alakú változókkal. `billing.resend` jog kell hozzá.
   */
  /**
   * UGYANAZ A SABLON, BIZONYLAT NÉLKÜL (nautilus #1300): egy még nem mentett
   * új számla fiókja is a Levelezés oldalon beállított szövegből induljon
   * (Balázs a stage-en, acrobot 25337). `billing.resend` jog kell hozzá.
   */
  templateDraft(token: string, signal?: AbortSignal) {
    return apiRequest<BillingEmailTemplateDraft>(
      `/billing/email-draft`,
      token,
      {
        signal,
      },
    );
  },
  emailDraft(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<BillingEmailTemplateDraft>(
      `/billing/documents/${encodeURIComponent(id)}/email-draft`,
      token,
      { signal },
    );
  },
  /**
   * Kiküldés, hiba utáni újrapróbálás vagy újraküldés (nautilus #1288). SOHA
   * nem állít ki új bizonylatot; ugyanazzal a `requestId`-val egy kézbesítés.
   */
  email(token: string, id: string, input: BillingDocumentEmailInput) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}/email`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /**
   * A külső bizonylat eltárolt PDF-je (az OTP eBIZ-ből jöttnél a szinkron
   * tölti le); ahol nincs, 404.
   */
  async externalPdf(token: string, id: string): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/billing/external-documents/${encodeURIComponent(id)}/pdf`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A számla PDF-je nem tölthető le.");
  },
  /**
   * „PAPÍRON MEGVAN” be- vagy kikapcsolása a külső kimenő számlán (Balázs, 2026-11-03); a válasz a
   * frissített adatlap.
   */
  setExternalPaperOriginal(token: string, id: string, marked: boolean) {
    return apiRequest<BillingExternalDocumentDetail>(
      `/billing/external-documents/${encodeURIComponent(id)}/paper-original`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marked }),
      },
    );
  },
  /** Ugyanez a saját kiállított számlán (vázlaton 409). */
  setOwnPaperOriginal(token: string, id: string, marked: boolean) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}/paper-original`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ marked }),
      },
    );
  },
  /** A Számlázz.hu-ból kapott külső bizonylat, csak olvasásra (acrobot 25812). */
  externalDetail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<BillingExternalDocumentDetail>(
      `/billing/external-documents/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
  /** A recorded till sale as the start of its invoice, and its live invoice or draft (card 159ffef1). */
  posSale(token: string, saleId: string, signal?: AbortSignal) {
    return apiRequest<BillingPosSale>(
      `/billing/documents/pos-sale/${encodeURIComponent(saleId)}`,
      token,
      { signal },
    );
  },
  create(token: string, input: BillingDocumentDraftInput) {
    return apiRequest<BillingDocumentDetail>("/billing/documents", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  },
  /**
   * EGY VÁZLAT TÖRLÉSE (kártya 6a75f15c): csak sorszám nélküli vázlat, amire nem hivatkozik másik bizonylat. Az `expectedUpdatedAt` a
   * legutóbb betöltött állapot; ha közben mentették, 409 (a szerver mondata az okkal).
   */
  deleteDraft(token: string, id: string, expectedUpdatedAt: string) {
    return apiRequest<{ deleted: true }>(
      `/billing/documents/${encodeURIComponent(id)}?expectedUpdatedAt=${encodeURIComponent(expectedUpdatedAt)}`,
      token,
      { method: "DELETE" },
    );
  },
  /**
   * DÍJBEKÉRŐBŐL ELŐLEGSZÁMLA (számlázási brief, 2. pont, #1670): kitöltött
   * előleg-vázlat, díjbekérőnként egy; a második hívás ugyanazt adja.
   */
  advance(token: string, proformaId: string) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(proformaId)}/advance`,
      token,
      { method: "POST" },
    );
  },
  /**
   * KIÁLLÍTOTT BIZONYLAT MÁSOLÁSA ÚJ VÁZLATBA (os-szamla-masolas): minden
   * hívás egy ÚJ vázlatot ad (a dátumok üresek, a forrás kézi); számot nem
   * foglal és nem állít ki.
   */
  copy(token: string, sourceId: string) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(sourceId)}/copy`,
      token,
      { method: "POST" },
    );
  },
  /**
   * ELŐLEGSZÁMLÁBÓL VÉGSZÁMLA (számlázási brief, 3. pont, #1672): kitöltött
   * végszámla-vázlat, előlegenként egy; a második hívás ugyanazt adja.
   */
  final(token: string, advanceId: string) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(advanceId)}/final`,
      token,
      { method: "POST" },
    );
  },
  /** A végszámla-vázlat tételei újra az ajánlat mostani verziójából (2026-12-15), a legutóbb betöltött állapot őrével. */
  refreshFinalLines(token: string, id: string, expectedUpdatedAt: string) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}/final-lines`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedUpdatedAt }),
      },
    );
  },
  /**
   * SZTORNÓ (számlázási brief, 1. pont, #1667): a kiállított számla
   * visszavonása a Számlázz.hu-n, `billing.issue` joggal. A második hívás a
   * már sztornózottat adja; ahol a szerver nem engedi (kikapcsolt kiállítás,
   * folyamatban lévő sztornó, az előleget levonó végszámla), 409 az okkal.
   */
  storno(token: string, id: string) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}/storno`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
  },
  /** A sztornó bizonylat tárolt PDF-je; ahol nincs, 404 a szerver mondatával. */
  async stornoPdf(token: string, id: string): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/billing/documents/${encodeURIComponent(id)}/storno-pdf`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A sztornó PDF-je nem tölthető le.");
  },
  /**
   * A VALÓDI KIÁLLÍTÁS (#1279, nautilus). Valódi Számlázz.hu-bizonylatot hoz
   * létre; a szerver kapcsolója (`BILLING_ISSUE_ENABLED`) nélkül elutasítja,
   * hívás előtt. Az ütközés-őr ugyanaz, mint a mentésnél.
   */
  issue(
    token: string,
    id: string,
    expectedUpdatedAt: string,
    confirmation: BillingIssueConfirmation,
  ) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}/issue`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedUpdatedAt, ...confirmation }),
      },
    );
  },
  /**
   * A KIÁLLÍTÁS MEGERŐSÍTŐ ABLAKÁNAK ADATAI (kártya 7ba97e0d): a vevő, a három
   * dátum és a fizetési mód, ahogy a kiállítás küldené (ugyanabból az építőből).
   */
  /** A kiállítás módja ezen a szerveren (barracuda 76010): `testIssuer`, ha álszámlázó állítana ki. Az összegzőtől független. */
  issueMode(token: string) {
    return apiRequest<{ testIssuer: boolean }>("/billing/issue-mode", token);
  },
  issueSummary(token: string, id: string) {
    return apiRequest<BillingIssueSummary>(
      `/billing/documents/${encodeURIComponent(id)}/issue-summary`,
      token,
    );
  },
  /**
   * A KIÁLLÍTÁS VÉSZÁLLAPOTÁBÓL KIVEZETŐ ÚT, 1. LÉPÉS (`finance.manage`): a
   * szerver lekérdezi a Számlázz.hu-t (csak olvas), és javaslatot ad. Állapotot
   * nem ír.
   */
  issuingCheck(token: string, id: string) {
    return apiRequest<BillingIssuingCheck>(
      `/billing/documents/${encodeURIComponent(id)}/issuing-check`,
      token,
      { method: "POST" },
    );
  },
  /**
   * 2. LÉPÉS: az ellenőrzés javaslatának megerősítése. A szerver újra
   * lekérdez, és csak ugyanarra a javaslatra ír (egyébként 409).
   */
  issuingResolve(token: string, id: string, input: BillingIssuingResolveInput) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}/issuing-resolve`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
  /**
   * AZ ELŐNÉZET KIÁLLÍTÁS ELŐTT: a Számlázz.hu előnézeti PDF-je a TÁROLT
   * vázlatból. Nem állít ki, nem foglal számot, nem tárol PDF-et. Az útvonal
   * literálként áll a `fetch` hívásban (útvonal-őr).
   */
  async preview(token: string, id: string): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/billing/documents/${encodeURIComponent(id)}/preview`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: apiAuthHeaders(token, "POST"),
      },
    );
    return pdfBlob(response, "Az előnézet nem készíthető el.");
  },
  update(token: string, id: string, input: BillingDocumentDraftInput) {
    return apiRequest<BillingDocumentDetail>(
      `/billing/documents/${encodeURIComponent(id)}`,
      token,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      },
    );
  },
};

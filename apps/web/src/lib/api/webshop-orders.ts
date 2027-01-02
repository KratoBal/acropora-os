import type {
  BillingEmailMode,
  BillingIssueConfirmation,
  WebshopInvoiceConfirmation,
  WebshopInvoiceIssueResult,
  WebshopInvoiceSummary,
  WebshopProformaAdvance,
  WebshopProformaSummary,
  WebshopOrderAttentionResponse,
  WebshopOrderDetail,
  WebshopOrderListQuery,
  WebshopOrderListResponse,
  WebshopOrderParcelCancel,
  WebshopOrderParcelCancelResult,
  WebshopOrderParcelResult,
  WebshopOrderStatus,
  WebshopOrderStatusChangeResult,
  WebshopOrderCustomLineAdd,
  WebshopOrderLineAdd,
  WebshopOrderLineEdit,
  WebshopLoyaltyAdjustmentInput,
  WebshopLoyaltyAdjustmentResult,
  WebshopOrderLoyalty,
  WebshopVariantOption,
  WebshopStaleThreshold,
  WebshopOrderAddressInput,
  WebshopParcelSize,
  WebshopOrderMethodInput,
  WebshopOrderMethodResult,
  WebshopOrderNotesInput,
  WebshopSentBackRef,
  WebshopSentBackSettleInput,
  WebshopSignalRef,
  WebshopSignalSettleInput,
  WebshopShippingOptions,
  WebshopParcelTracking,
  WebshopOrderSplitInput,
  WebshopOrderSplitResult,
  WebshopOrderShortageAgreementInput,
  WebshopOrderShortageOpenInput,
  WebshopOrderShortageResolveInput,
  WebshopOrderShortageView,
  WebshopPickupCloseChoice,
  WebshopPickupPointSearch,
  WebshopTransferReceiptInput,
  WebshopTransferRefundInput,
  WebshopOrderTaxCheck,
  WebshopOrderTransferSwitchResult,
  WebshopMplDayCloseListResponse,
  WebshopMplDayCloseResult,
} from "@acropora/types";
import { API_PREFIX } from "./api-prefix";
import { pdfBlob } from "./billing-documents";
import { apiAuthHeaders, apiRequest } from "./client";

/** Az oldal URL-jének ismert mezői; minden más kimarad a kérésből. */
export const WEBSHOP_ORDER_QUERY_KEYS = [
  "view",
  "stage",
  "q",
  "from",
  "to",
  "status",
  "shippingMethod",
  "paymentMethod",
  "paymentState",
  "invoice",
  "customerType",
  "newCustomer",
  "shortage",
  "transferRefund",
  "invoiceOwed",
  "sort",
  "direction",
  "page",
] as const satisfies readonly (keyof WebshopOrderListQuery)[];

/** Webshop / Rendelések: az új (Medusa) webshop rendelései. */
/** The advance as the proforma routes read it: one of the two fields. */
const advanceBody = (advance: WebshopProformaAdvance) =>
  "percent" in advance
    ? { advancePercent: advance.percent }
    : { advanceAmount: advance.amount };

/** A bolti átvétel lezárásának kimondott választásai: a számla helyett mi van, és hogy a pénz nélkül is zárható. */
export interface PickupCloseInput {
  withoutInvoice?: WebshopPickupCloseChoice;
  closeUnpaid?: true;
}

export const webshopOrdersApi = {
  /** A rendelés adószáma a NAV-nál (c977aed2, P2): kérésre, minden hívás egy NAV-kérés. */
  taxCheck(token: string, id: string) {
    return apiRequest<WebshopOrderTaxCheck>(
      `/webshop-orders/${encodeURIComponent(id)}/tax-check`,
      token,
    );
  },
  list(token: string, params: URLSearchParams, signal?: AbortSignal) {
    const query = new URLSearchParams();
    for (const key of WEBSHOP_ORDER_QUERY_KEYS) {
      const value = params.get(key);
      if (value) query.set(key, value);
    }
    return apiRequest<WebshopOrderListResponse>(
      `/webshop-orders?${query.toString()}`,
      token,
      { signal },
    );
  },
  /**
   * Státuszváltás a webshopban, a „Vevő értesítése” jelölővel; a válasz a
   * friss adatlap és a státuszlevél sorsa.
   */
  changeStatus(
    token: string,
    id: string,
    status: WebshopOrderStatus,
    notifyCustomer = true,
    /** A kiszállítási kapu felülbírálásának indoka (kártya 33a0d3c7); csak akkor megy, ha van. */
    overrideReason?: string,
    /** A személyes kiszállítás választása (Luca, 2026-11-20): csak akkor megy, ha igaz. */
    personalDelivery?: boolean,
    /** Bolti átvétel lezárása számla vagy beérkezett pénz nélkül. Csak az megy, amit a kezelő jelölt. */
    pickup?: PickupCloseInput,
  ) {
    return apiRequest<WebshopOrderStatusChangeResult>(
      `/webshop-orders/${encodeURIComponent(id)}/status`,
      token,
      {
        method: "POST",
        body: JSON.stringify({
          status,
          notifyCustomer,
          ...(overrideReason ? { overrideReason } : {}),
          ...(personalDelivery ? { personalDelivery: true } : {}),
          ...pickup,
        }),
      },
    );
  },
  /** Tételművelet (mennyiség, csere, törlés); a válasz a friss adatlap. */
  editLine(
    token: string,
    id: string,
    itemId: string,
    edit: WebshopOrderLineEdit,
  ) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/lines/${encodeURIComponent(itemId)}`,
      token,
      { method: "POST", body: JSON.stringify(edit) },
    );
  },
  /** One more product on the order, at the price said on the phone; the answer is the fresh order. */
  addLine(token: string, id: string, line: WebshopOrderLineAdd) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/lines`,
      token,
      { method: "POST", body: JSON.stringify(line) },
    );
  },
  /** A line named by hand; the same `requestId` never gives a second one. */
  addCustomLine(token: string, id: string, line: WebshopOrderCustomLineAdd) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/custom-lines`,
      token,
      { method: "POST", body: JSON.stringify(line) },
    );
  },
  /** Termékváltozatok a cseréhez. */
  replacementVariants(token: string, id: string, query: string) {
    return apiRequest<WebshopVariantOption[]>(
      `/webshop-orders/${encodeURIComponent(id)}/replacement-variants?${new URLSearchParams({ q: query })}`,
      token,
    );
  },
  /** „Átállítás előre utalásra” (kártya d31a66a3): előleghez, a vevő beleegyezése után; a „ki” a szerveren a bejelentkezett felhasználó. */
  switchToTransfer(token: string, id: string) {
    return apiRequest<WebshopOrderTransferSwitchResult>(
      `/webshop-orders/${encodeURIComponent(id)}/payment/switch-to-transfer`,
      token,
      { method: "POST", body: JSON.stringify({}) },
    );
  },
  /** „Csúszik a szállítás”: a kártyás zárolás feloldása, levél a vevőnek. */
  releaseHold(token: string, id: string, notifyCustomer: boolean) {
    return apiRequest<WebshopOrderStatusChangeResult>(
      `/webshop-orders/${encodeURIComponent(id)}/payment/release-hold`,
      token,
      { method: "POST", body: JSON.stringify({ notifyCustomer }) },
    );
  },
  /** „Visszatérítve” (kártya abf3f8f4): a kézi kártya-visszatérítés rendezése; a „ki” a szerveren a bejelentkezett felhasználó. */
  settleManualRefund(token: string, id: string, note: string) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/manual-refund-settled`,
      token,
      { method: "POST", body: JSON.stringify(note.trim() ? { note } : {}) },
    );
  },
  /** A card refund the bank sent back was put right (card a8daad20); the server says who and when. */
  settleSentBackRefund(
    token: string,
    id: string,
    input: WebshopSentBackSettleInput,
  ) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/sent-back-refunds/settle`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  reopenSentBackRefund(token: string, id: string, input: WebshopSentBackRef) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/sent-back-refunds/reopen`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** „Rendezve” (card 95d0169f): a signal settled by hand; the server says who and when. */
  settleSignal(token: string, id: string, input: WebshopSignalSettleInput) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/signals/settle`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** Takes a settling back: the signal stands again. */
  reopenSignal(token: string, id: string, input: WebshopSignalRef) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/signals/reopen`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** „Fizetési link küldése” a rendelés mostani végösszegére. */
  sendPaymentLink(token: string, id: string, notifyCustomer: boolean) {
    return apiRequest<WebshopOrderStatusChangeResult>(
      `/webshop-orders/${encodeURIComponent(id)}/payment/link`,
      token,
      { method: "POST", body: JSON.stringify({ notifyCustomer }) },
    );
  },
  /** Egy cím szerkesztése (a név a szállítási címen); a válasz a friss adatlap. */
  updateAddress(token: string, id: string, input: WebshopOrderAddressInput) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/address`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  /** A csomag állapota a szállítónál (csak olvasás). */
  parcelTracking(token: string, id: string) {
    return apiRequest<WebshopParcelTracking>(
      `/webshop-orders/${encodeURIComponent(id)}/parcel/tracking`,
      token,
    );
  },
  /** A rendelés módjához választható csomagpontok (commerce #494). */
  pickupPoints(token: string, id: string, query: string) {
    return apiRequest<WebshopPickupPointSearch>(
      `/webshop-orders/${encodeURIComponent(id)}/pickup-points?q=${encodeURIComponent(query)}`,
      token,
    );
  },
  /** A csomagpont cseréje; a válasz a friss adatlap. */
  changePoint(token: string, id: string, pointId: string) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/pickup-point`,
      token,
      { method: "PUT", body: JSON.stringify({ pointId }) },
    );
  },
  /**
   * A kijelölt tételek új, kapcsolt rendelésbe (kártya 0a14f739 C/3). A
   * `requestId` a párbeszédablaké: az újraküldés nem bont kétszer.
   */
  split(token: string, id: string, input: WebshopOrderSplitInput) {
    return apiRequest<WebshopOrderSplitResult>(
      `/webshop-orders/${encodeURIComponent(id)}/split`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A rendelés készlethiány-rekordjai (kártya ac167fc2; `GET webshop-orders/:id/shortages`). */
  shortages(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WebshopOrderShortageView[]>(
      `/webshop-orders/${encodeURIComponent(id)}/shortages`,
      token,
      { signal },
    );
  },
  /** Hiány felvétele a rendelés tételeire; a rendelt mennyiséget a szerver olvassa a rendelésből. */
  openShortage(
    token: string,
    id: string,
    input: WebshopOrderShortageOpenInput,
  ) {
    return apiRequest<WebshopOrderShortageView>(
      `/webshop-orders/${encodeURIComponent(id)}/shortages`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A vevővel kötött megállapodás rögzítése (újrarögzíthető, amíg nincs lezárva). */
  agreeShortage(
    token: string,
    id: string,
    shortageId: string,
    input: WebshopOrderShortageAgreementInput,
  ) {
    return apiRequest<WebshopOrderShortageView>(
      `/webshop-orders/${encodeURIComponent(id)}/shortages/${encodeURIComponent(shortageId)}/agreement`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  /** Lezárás (megállapodás végrehajtva) vagy visszavonás (indokkal). */
  resolveShortage(
    token: string,
    id: string,
    shortageId: string,
    input: WebshopOrderShortageResolveInput,
  ) {
    return apiRequest<WebshopOrderShortageView>(
      `/webshop-orders/${encodeURIComponent(id)}/shortages/${encodeURIComponent(shortageId)}/resolve`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A rendelés választható futáros módjai az új díjjal (kártya 0a14f739 C/2). */
  shippingOptions(token: string, id: string) {
    return apiRequest<WebshopShippingOptions>(
      `/webshop-orders/${encodeURIComponent(id)}/shipping-options`,
      token,
    );
  },
  /** Egy választható mód csomagpontjai (a mód cseréjéhez). */
  shippingOptionPoints(
    token: string,
    id: string,
    optionId: string,
    query: string,
  ) {
    return apiRequest<WebshopPickupPointSearch>(
      `/webshop-orders/${encodeURIComponent(id)}/shipping-options/${encodeURIComponent(optionId)}/pickup-points?q=${encodeURIComponent(query)}`,
      token,
    );
  },
  /** A szállítási mód cseréje; drágulásnál a különbözet linkje kimegy a vevőnek. */
  changeShippingMethod(
    token: string,
    id: string,
    input: WebshopOrderMethodInput,
  ) {
    return apiRequest<WebshopOrderMethodResult>(
      `/webshop-orders/${encodeURIComponent(id)}/shipping-method`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  /** A vevő és a szállító megjegyzése (a hiányzó mező nem változik, az üres töröl). */
  saveNotes(token: string, id: string, input: WebshopOrderNotesInput) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/notes`,
      token,
      { method: "PUT", body: JSON.stringify(input) },
    );
  },
  /** A rendelés vevőjének hűségpontjai (egyenleg és a legújabb sorok); vendég rendelésnél `available: false`. */
  loyalty(token: string, id: string) {
    return apiRequest<WebshopOrderLoyalty>(
      `/webshop-orders/${encodeURIComponent(id)}/loyalty`,
      token,
    );
  },
  /** Kézi hűségpont-jóírás (pozitív) vagy -levonás; a `requestId` az újraküldés kulcsa. */
  adjustLoyalty(
    token: string,
    id: string,
    input: WebshopLoyaltyAdjustmentInput & { requestId: string },
  ) {
    return apiRequest<WebshopLoyaltyAdjustmentResult>(
      `/webshop-orders/${encodeURIComponent(id)}/loyalty/adjustments`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A rendelés gyűjtött pontjának visszavétele; a szerver csak akkor von, ha ő is ennyit számol. */
  takeBackLoyalty(token: string, id: string, points: number, taken: number) {
    return apiRequest<WebshopLoyaltyAdjustmentResult>(
      `/webshop-orders/${encodeURIComponent(id)}/loyalty/take-back`,
      token,
      { method: "POST", body: JSON.stringify({ points, taken }) },
    );
  },
  /** A belső megjegyzés (üres szöveg törli). */
  saveInternalNote(token: string, id: string, text: string) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/internal-note`,
      token,
      { method: "PUT", body: JSON.stringify({ text }) },
    );
  },
  /** A figyelmet kérő rendelések: hiányzó bolti rendelés, lejárt előre utalás. */
  attention(token: string, signal?: AbortSignal) {
    return apiRequest<WebshopOrderAttentionResponse>(
      "/webshop-orders/attention",
      token,
      { signal },
    );
  },
  /** Az elavulási küszöbök (Beállítások). */
  staleThresholds(token: string, signal?: AbortSignal) {
    return apiRequest<WebshopStaleThreshold[]>(
      "/webshop-orders/settings/stale-thresholds",
      token,
      { signal },
    );
  },
  saveStaleThresholds(token: string, thresholds: WebshopStaleThreshold[]) {
    return apiRequest<WebshopStaleThreshold[]>(
      "/webshop-orders/settings/stale-thresholds",
      token,
      { method: "PUT", body: JSON.stringify({ thresholds }) },
    );
  },
  recordTransferRefund(
    token: string,
    id: string,
    input: WebshopTransferRefundInput,
  ) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/transfer-refund`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A legutóbbi státuszlevél újraküldése. */
  resendStatusMail(token: string, id: string) {
    return apiRequest<WebshopOrderStatusChangeResult>(
      `/webshop-orders/${encodeURIComponent(id)}/status-mail/resend`,
      token,
      { method: "POST" },
    );
  },
  /**
   * A rendelés számlája: vázlat a rendelésből és kiállítás (a teszt-szerveren
   * az álszámlázóval). A válasz a friss adatlap; a kiállított számlára a
   * második hívás nem állít ki újat.
   */
  issueInvoice(
    token: string,
    id: string,
    confirmation: WebshopInvoiceConfirmation,
  ) {
    return apiRequest<WebshopInvoiceIssueResult<WebshopOrderDetail>>(
      `/webshop-orders/${encodeURIComponent(id)}/invoice`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(confirmation),
      },
    );
  },
  /**
   * A SZÁMLA MEGERŐSÍTŐ ABLAKÁNAK ADATAI (kártya 7ba97e0d, S2): a rendelés
   * számla-vázlata, ahogy a kiállítás építené (elmentve), és az összesítője.
   */
  /** "Partner frissítése a rendelés adataival" (75969): the invoice's partner takes the order's billing data. */
  syncInvoiceBuyer(token: string, id: string) {
    return apiRequest<{ customerId: string }>(
      `/webshop-orders/${encodeURIComponent(id)}/invoice/buyer-sync`,
      token,
      { method: "POST" },
    );
  },
  invoiceSummary(token: string, id: string, paymentMethod?: string | null) {
    return apiRequest<WebshopInvoiceSummary>(
      `/webshop-orders/${encodeURIComponent(id)}/invoice/summary`,
      token,
      paymentMethod
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ paymentMethod }),
          }
        : { method: "POST" },
    );
  },
  /**
   * AZ ELŐLEGSZÁMLA (kártya d31a66a3, S2): az előleg-díjbekérő rögzített beérkezésére, ugyanazzal a megerősítő ablakkal, mint a
   * számla. A válasz a friss adatlap; a kiállított előlegszámlára a második hívás nem állít ki újat.
   */
  issueAdvanceInvoice(
    token: string,
    id: string,
    confirmation: WebshopInvoiceConfirmation,
  ) {
    return apiRequest<WebshopInvoiceIssueResult<WebshopOrderDetail>>(
      `/webshop-orders/${encodeURIComponent(id)}/advance-invoice`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(confirmation),
      },
    );
  },
  /** A végszámla a hátralékra (d31a66a3, S4): ugyanaz a megerősítés, mint a számláé. */
  issueFinalInvoice(
    token: string,
    id: string,
    confirmation: WebshopInvoiceConfirmation,
  ) {
    return apiRequest<WebshopInvoiceIssueResult<WebshopOrderDetail>>(
      `/webshop-orders/${encodeURIComponent(id)}/final-invoice`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(confirmation),
      },
    );
  },
  finalInvoiceSummary(token: string, id: string) {
    return apiRequest<WebshopInvoiceSummary>(
      `/webshop-orders/${encodeURIComponent(id)}/final-invoice/summary`,
      token,
      { method: "POST" },
    );
  },
  /** Az előlegszámla megerősítő ablakának adatai: a vázlat, ahogy a kiállítás építené (elmentve), és az összesítője. */
  advanceInvoiceSummary(token: string, id: string) {
    return apiRequest<WebshopInvoiceSummary>(
      `/webshop-orders/${encodeURIComponent(id)}/advance-invoice/summary`,
      token,
      { method: "POST" },
    );
  },
  /**
   * A rendelés szállítólevele a kiállított számla tételeiből (kártya 0a14f739
   * C/1). A válasz a friss adatlap; a kiállított szállítólevélre a második
   * hívás nem állít ki újat.
   */
  issueDeliveryNote(token: string, id: string) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/delivery-note`,
      token,
      { method: "POST" },
    );
  },
  /**
   * A díjbekérő kiküldése a vevőnek (bb3a6bd5): az első hívás kiállítja a
   * Számlázz.hu-n és elküldi, a kiállított díjbekérőt a további hívások csak
   * újraküldik. A válasz a friss adatlap.
   */
  sendProforma(
    token: string,
    id: string,
    /** What the window showed (card 7ba97e0d follow-up): the first send issues with it; a resend sends none. */
    confirmation?: BillingIssueConfirmation,
    /** What the window was opened with (an advance, card d31a66a3, 2a) and the amount it showed: every first send carries it. */
    shown?: { advance?: WebshopProformaAdvance; grossAmount: string },
    /** Which send this press is (card 67fea282): a press after a lost answer repeats it, so one letter goes. */
    press?: { requestId: string; mode: BillingEmailMode },
  ) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/proforma`,
      token,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...confirmation,
          ...(shown?.advance ? advanceBody(shown.advance) : {}),
          ...(shown ? { grossAmount: shown.grossAmount } : {}),
          ...press,
        }),
      },
    );
  },
  /** The proforma's confirmation window: the draft the first send would issue, and where it goes (the order's e-mail). */
  proformaSummary(token: string, id: string, advance?: WebshopProformaAdvance) {
    return apiRequest<WebshopProformaSummary>(
      `/webshop-orders/${encodeURIComponent(id)}/proforma/summary`,
      token,
      advance
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(advanceBody(advance)),
          }
        : { method: "POST" },
    );
  },
  /** „Utalás beérkezett” kézzel (bb3a6bd5); a válasz a friss adatlap. */
  recordTransferReceived(
    token: string,
    id: string,
    input: WebshopTransferReceiptInput,
  ) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/transfer-received`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** „Hátralék beérkezett” kézzel (d31a66a3, S3): az előleg utáni maradék; az összeget a szerver számolja. */
  recordBalanceReceived(
    token: string,
    id: string,
    input: WebshopTransferReceiptInput,
  ) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/balance-received`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** „Webshop fizetés lezárása”: a rögzített beérkezés újraküldése a webshopnak. */
  syncTransferToShop(token: string, id: string) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/transfer-received/shop`,
      token,
      { method: "POST" },
    );
  },
  /** Csomagfeladás a szállítónál; a válasz a friss adatlap és a „Feladtuk” levél sorsa. */
  /** `weightKg`: MPL only (the Posta asks it), with an MPL size (card 0588e52b). */
  createParcel(
    token: string,
    id: string,
    size?: WebshopParcelSize,
    weightKg?: number,
  ) {
    return apiRequest<WebshopOrderParcelResult>(
      `/webshop-orders/${encodeURIComponent(id)}/parcel`,
      token,
      {
        method: "POST",
        body: JSON.stringify({
          ...(size ? { size } : {}),
          ...(weightKg !== undefined ? { weightKg } : {}),
        }),
      },
    );
  },
  /** Az MPL napi zárása (card 0588e52b, d2): a Posta lezárja a nap MPL-csomagjait, és a feladójegyzéket adja. */
  closeMplDay(token: string) {
    return apiRequest<WebshopMplDayCloseResult>(
      "/webshop-orders/mpl/day-close",
      token,
      { method: "POST", body: "{}" },
    );
  },
  /** A korábbi MPL-zárások, a legújabb elöl (card 0588e52b). */
  mplDayCloses(token: string, page: number) {
    return apiRequest<WebshopMplDayCloseListResponse>(
      `/webshop-orders/mpl/day-closes?page=${page}`,
      token,
    );
  },
  async mplManifest(
    token: string,
    closeId: string,
    manifestId: string,
  ): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/webshop-orders/mpl/day-closes/${encodeURIComponent(closeId)}/manifests/${encodeURIComponent(manifestId)}`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A feladójegyzék nem tölthető le.");
  },
  /** A meglévő csomag címkéje (újranyomtatás is: új csomagot sosem hoz létre). */
  async parcelLabel(token: string, id: string): Promise<Blob> {
    const response = await fetch(
      `${API_PREFIX}/webshop-orders/${encodeURIComponent(id)}/parcel/label`,
      { credentials: "same-origin", headers: apiAuthHeaders(token) },
    );
    return pdfBlob(response, "A címke nem tölthető le.");
  },
  /** A lapon látott csomag törlése a szállítónál: MPL a napi zárásig, GLS és Foxpost, amíg nem mozdult (card c66f0758). */
  cancelParcel(token: string, id: string, input: WebshopOrderParcelCancel) {
    return apiRequest<WebshopOrderParcelCancelResult>(
      `/webshop-orders/${encodeURIComponent(id)}/parcel/cancel`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A lapon látott csomagot a szállító felületén törölték: itt csak a mi oldalunk zárul. */
  parcelCancelledAtCarrier(
    token: string,
    id: string,
    input: WebshopOrderParcelCancel,
  ) {
    return apiRequest<WebshopOrderParcelCancelResult>(
      `/webshop-orders/${encodeURIComponent(id)}/parcel/cancelled-at-carrier`,
      token,
      { method: "POST", body: JSON.stringify(input) },
    );
  },
  /** A bizonytalan csomag-foglalás feloldása (a szállító felületén ellenőrzés után). */
  releaseParcel(token: string, id: string) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}/parcel/release`,
      token,
      { method: "POST" },
    );
  },
  detail(token: string, id: string, signal?: AbortSignal) {
    return apiRequest<WebshopOrderDetail>(
      `/webshop-orders/${encodeURIComponent(id)}`,
      token,
      { signal },
    );
  },
};

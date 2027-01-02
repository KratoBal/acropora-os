import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
} from "@nestjs/common";
import {
  hasPermission,
  PERMISSIONS,
  type AuthenticatedUser,
} from "@acropora/types";

import { CurrentUser } from "../../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../../auth/decorators/require-permissions.decorator.js";
import {
  WebshopSentBackRefDto,
  WebshopSentBackSettleDto,
} from "./dto/webshop-order-sent-back.dto.js";
import {
  WebshopOrderSignalRefDto,
  WebshopOrderSignalSettleDto,
} from "./dto/webshop-order-signal-settle.dto.js";
import { WebshopOrderStatusChangeDto } from "./dto/webshop-order-status-change.dto.js";
import { WebshopOrderListQueryDto } from "./dto/webshop-order-list-query.dto.js";
import {
  WebshopOrderCustomLineAddDto,
  WebshopOrderLineAddDto,
  WebshopOrderLineEditDto,
  lineEditOf,
} from "./dto/webshop-order-line-edit.dto.js";
import { WebshopOrderParcelCancelDto } from "./dto/webshop-order-parcel-cancel.dto.js";
import { WebshopOrderParcelCreateDto } from "./dto/webshop-order-parcel-create.dto.js";
import { WebshopOrderLinesService } from "./webshop-order-lines.service.js";
import { WebshopOrderNotifyDto } from "./dto/webshop-order-notify.dto.js";
import {
  WebshopOrderAddressDto,
  WebshopOrderNoteDto,
  WebshopLoyaltyAdjustmentDto,
  WebshopLoyaltyTakeBackDto,
  WebshopOrderManualRefundSettleDto,
  WebshopTransferRefundDto,
  WebshopOrderNotesDto,
  WebshopOrderMethodDto,
  WebshopOrderPointDto,
  WebshopOrderSplitDto,
} from "./dto/webshop-order-edits.dto.js";
import { WebshopOrderEditsService } from "./webshop-order-edits.service.js";
import { WebshopOrderLoyaltyService } from "./webshop-order-loyalty.service.js";
import { WebshopOrderSplitService } from "./webshop-order-split.service.js";
import { WebshopOrderShippingMethodService } from "./webshop-order-shipping-method.service.js";
import { WebshopStaleThresholdsDto } from "./dto/webshop-order-stale-thresholds.dto.js";
import { WebshopOrderPaymentService } from "./webshop-order-payment.service.js";
import { WebshopOrderInvoiceService } from "./webshop-order-invoice.service.js";
import { WebshopOrderTaxCheckService } from "./webshop-order-tax-check.service.js";
import {
  WebshopOrderInvoiceIssueDto,
  WebshopOrderInvoiceSummaryDto,
  WebshopProformaAdvanceDto,
  WebshopProformaSendDto,
  proformaAdvanceOf,
} from "./dto/webshop-order-invoice-issue.dto.js";
import { WebshopOrderParcelService } from "./webshop-order-parcel.service.js";
import { WebshopOrdersService } from "./webshop-orders.service.js";
import { loadTransferPairing } from "./webshop-transfer-pairing.dry-run.js";
import { WebshopOrderTransferService } from "./webshop-order-transfer.service.js";
import { WebshopTransferReceiptDto } from "./dto/webshop-transfer-receipt.dto.js";

/** Webshop / Rendelések: az új webshop rendelései (nem a UNAS-é, az a `integrations/unas/orders`). */
@Controller("webshop-orders")
export class WebshopOrdersController {
  constructor(
    private readonly orders: WebshopOrdersService,
    private readonly invoices: WebshopOrderInvoiceService,
    private readonly taxCheck: WebshopOrderTaxCheckService,
    private readonly parcels: WebshopOrderParcelService,
    private readonly lines: WebshopOrderLinesService,
    private readonly payments: WebshopOrderPaymentService,
    private readonly edits: WebshopOrderEditsService,
    private readonly loyaltyPoints: WebshopOrderLoyaltyService,
    private readonly splits: WebshopOrderSplitService,
    private readonly methods: WebshopOrderShippingMethodService,
    private readonly transfers: WebshopOrderTransferService,
  ) {}

  /**
   * AZ ELŐRE UTALÁS PÁROSÍTÁSÁNAK PRÓBAFUTÁSA (bb3a6bd5): mit párosítana a
   * szabály a tárolt jóváírásokból, írás nélkül. A banki közlemény pénzügyi
   * adat, ezért a pénzügy olvasása is kell hozzá. A `:id` útvonalak ELŐTT áll,
   * hogy ne rendelés-azonosítónak olvassa a nevét.
   */
  @Get("transfer-pairing")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.FINANCE_VIEW)
  transferPairing() {
    return loadTransferPairing();
  }

  /**
   * AZ MPL NAPI ZÁRÁSA (card 0588e52b, d2): a Posta lezárja a nap MPL-csomagjait, és a feladójegyzéket adja (a csomagokkal együtt a
   * postára kell vinni). Gombnyomásra, soha nem magától. A `:id` útvonalak előtt áll, hogy az `mpl` ne rendelés-azonosító legyen.
   */
  @Post("mpl/day-close")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  closeMplDay(@CurrentUser() user: AuthenticatedUser) {
    return this.parcels.closeMplDay(user);
  }

  /** A számlázási vagy a szállítási cím (a név is) szerkesztése. */
  @Put(":id/address")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  updateAddress(
    @Param("id") id: string,
    @Body() body: WebshopOrderAddressDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.updateAddress(id, body, user);
  }

  /** A belső megjegyzés (csak OS); üres szöveg törli. */
  @Put(":id/internal-note")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  saveInternalNote(
    @Param("id") id: string,
    @Body() body: WebshopOrderNoteDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.saveInternalNote(id, body.text, user);
  }

  /** A rendelés módjához választható csomagpontok (commerce #494). */
  @Get(":id/pickup-points")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  pickupPoints(@Param("id") id: string, @Query("q") q = "") {
    return this.edits.pickupPoints(id, q);
  }

  /** A rendelés választható futáros módjai az új díjjal (kártya 0a14f739 C/2). */
  @Get(":id/shipping-options")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  shippingOptions(@Param("id") id: string) {
    return this.methods.options(id);
  }

  /** Egy választható mód csomagpontjai (a mód cseréjéhez). */
  @Get(":id/shipping-options/:optionId/pickup-points")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  shippingOptionPoints(
    @Param("id") id: string,
    @Param("optionId") optionId: string,
    @Query("q") q = "",
  ) {
    return this.methods.points(id, optionId, q);
  }

  /**
   * A szállítási mód cseréje, pontos módnál a ponttal együtt. Drágulásnál a
   * különbözet linkje kimegy a vevőnek; a válasz a friss adatlap és a csere.
   */
  @Put(":id/shipping-method")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  changeShippingMethod(
    @Param("id") id: string,
    @Body() body: WebshopOrderMethodDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.methods.change(id, body, user);
  }

  /** A csomagpont cseréje (commerce #494). */
  @Put(":id/pickup-point")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  changePoint(
    @Param("id") id: string,
    @Body() body: WebshopOrderPointDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.changePoint(id, body.pointId, user);
  }

  /**
   * A kijelölt tételek új, kapcsolt rendelésbe (kártya 0a14f739 C/3). A
   * válasz a friss adatlap és az új rendelés.
   */
  @Post(":id/split")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  split(
    @Param("id") id: string,
    @Body() body: WebshopOrderSplitDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.splits.split(id, body, user);
  }

  /** A vevő és a szállító megjegyzése (commerce #493). */
  @Put(":id/notes")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  saveNotes(
    @Param("id") id: string,
    @Body() body: WebshopOrderNotesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.saveNotes(id, body, user);
  }

  /** A kézi kártya-visszatérítés rendezése („Visszatérítve”, kártya abf3f8f4): a „ki” a bejelentkezett felhasználó. */
  @Post(":id/manual-refund-settled")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  settleManualRefund(
    @Param("id") id: string,
    @Body() body: WebshopOrderManualRefundSettleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.settleManualRefund(id, body, user);
  }

  /** A card refund the bank sent back was put right by a person (card a8daad20): the shop keeps it on the order; no money moves. */
  @Post(":id/sent-back-refunds/settle")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  settleSentBackRefund(
    @Param("id") id: string,
    @Body() body: WebshopSentBackSettleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.settleSentBackRefund(id, body, user);
  }

  @Post(":id/sent-back-refunds/reopen")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  reopenSentBackRefund(
    @Param("id") id: string,
    @Body() body: WebshopSentBackRefDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.reopenSentBackRefund(id, body, user);
  }

  /** „Rendezve” (card 95d0169f): a signal settled by hand, with the reason; nothing else changes on the order. */
  @Post(":id/signals/settle")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  settleSignal(
    @Param("id") id: string,
    @Body() body: WebshopOrderSignalSettleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orders.settleSignal(id, body, user.id);
  }

  /** A settling taken back: the signal stands again, both rows stay in the journal. */
  @Post(":id/signals/reopen")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  reopenSignal(
    @Param("id") id: string,
    @Body() body: WebshopOrderSignalRefDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orders.reopenSignal(id, body, user.id);
  }

  /** "Visszautaltuk" (card 30372fb9): records that a canceled order's bank transfer was sent back; moves no money. */
  @Post(":id/transfer-refund")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  recordTransferRefund(
    @Param("id") id: string,
    @Body() body: WebshopTransferRefundDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.edits.recordTransferRefund(id, body, user);
  }

  /** A rendelés vevőjének hűségpontjai: egyenleg és a legújabb sorok (commerce #808). Vendég rendelésnél `available: false`. */
  @Get(":id/loyalty")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  loyalty(@Param("id") id: string) {
    return this.loyaltyPoints.read(id);
  }

  /** Kézi hűségpont-jóírás vagy -levonás; a `requestId` az újraküldés kulcsa. */
  @Post(":id/loyalty/adjustments")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  adjustLoyalty(
    @Param("id") id: string,
    @Body() body: WebshopLoyaltyAdjustmentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.loyaltyPoints.adjust(id, body, user);
  }

  /** A rendelés gyűjtött pontjának visszavétele a jelzés alapján; a pontszámot a szerver számolja. */
  @Post(":id/loyalty/take-back")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  takeBackLoyalty(
    @Param("id") id: string,
    @Body() body: WebshopLoyaltyTakeBackDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.loyaltyPoints.takeBack(id, body.points, body.taken, user);
  }

  /** „Csúszik a szállítás”: a kártyás zárolás feloldása, levél a vevőnek. */
  @Post(":id/payment/release-hold")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  releaseHold(
    @Param("id") id: string,
    @Body() body: WebshopOrderNotifyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payments.releaseHold(id, body.notifyCustomer ?? true, user);
  }

  /** „Átállítás előre utalásra” (kártya d31a66a3): előleghez, a vevő beleegyezése után. */
  @Post(":id/payment/switch-to-transfer")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  switchToTransfer(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payments.switchToTransfer(id, user);
  }

  /** „Fizetési link küldése”: a rendelés mostani végösszegére. */
  @Post(":id/payment/link")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  sendPaymentLink(
    @Param("id") id: string,
    @Body() body: WebshopOrderNotifyDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.payments.sendPaymentLink(id, body.notifyCustomer ?? true, user);
  }

  /**
   * TÉTELMŰVELET (mennyiség, csere, törlés) a webshop szerkesztési útján, a
   * Kiszállítás előtt. A válasz a friss adatlap.
   */
  @Post(":id/lines/:itemId")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  editLine(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Body() body: WebshopOrderLineEditDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lines.edit(id, itemId, lineEditOf(body), user);
  }

  /** One more product on the order, at the price the operator said (card 551c792e); before the Kiszállítás, as the other line operations. */
  @Post(":id/lines")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  addLine(
    @Param("id") id: string,
    @Body() body: WebshopOrderLineAddDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lines.add(id, body, user);
  }

  /** A line named by hand, no product behind it (card 551c792e, 2). */
  @Post(":id/custom-lines")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  addCustomLine(
    @Param("id") id: string,
    @Body() body: WebshopOrderCustomLineAddDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.lines.addCustom(id, body, user);
  }

  /** Termékváltozatok a tétel cseréjéhez (név vagy cikkszám). */
  @Get(":id/replacement-variants")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  replacementVariants(@Query("q") query = "") {
    return this.lines.variants(query);
  }

  /**
   * A FIGYELMET KÉRŐ RENDELÉSEK (commerce-audit-p1, P1/6): a hiányzó bolti
   * rendelés. Csak olvasás. A
   * `:id` útvonalak ELŐTT áll, hogy ne rendelés-azonosítónak olvassa a nevét.
   */
  @Get("attention")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  attention() {
    return this.orders.attention();
  }

  @Get()
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  list(@Query() query: WebshopOrderListQueryDto) {
    return this.orders.list(query);
  }

  /** Az elavulási küszöbök státuszonként (Beállítások; a lista is ezekkel jelez). */
  @Get("settings/stale-thresholds")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  staleThresholds() {
    return this.orders.staleThresholds();
  }

  /** A küszöbök mentése; ugyanaz a jog, ami a rendelést kezeli. */
  @Put("settings/stale-thresholds")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  saveStaleThresholds(
    @Body() body: WebshopStaleThresholdsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orders.saveStaleThresholds(body.thresholds, user.id);
  }

  /**
   * A RENDELÉS ADÓSZÁMA A NAV-NÁL (kártya c977aed2, P2): kérésre, nem az adatlap minden megnyitásakor (minden hívás egy NAV-kérés).
   * Csak olvas. A számla kiállítása ugyanezt az ellenőrzést futtatja, és csak a NAV "nincs ilyen" válaszánál áll meg.
   */
  @Get(":id/tax-check")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  checkTaxNumber(@Param("id") id: string) {
    return this.taxCheck.checkOrder(id);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  detail(@Param("id") id: string) {
    return this.orders.detail(id);
  }

  /** Státuszváltás a webshopban; a válasz a friss adatlap. */
  @Post(":id/status")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  changeStatus(
    @Param("id") id: string,
    @Body() body: WebshopOrderStatusChangeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orders.changeStatus(
      id,
      body.status,
      user.id,
      body.notifyCustomer ?? true,
      new Date(),
      {
        overrideReason: body.overrideReason,
        personalDelivery: body.personalDelivery === true,
        withoutInvoice: body.withoutInvoice,
        closeUnpaid: body.closeUnpaid === true,
        // a külön jog dönti el, nem a rendelés-kezelés: a kapu felülbírálása számla és csomag nélkül mozgat pénzt (33a0d3c7)
        canOverride: hasPermission(user, PERMISSIONS.ORDERS_SHIPPING_OVERRIDE),
      },
    );
  }

  /** A legutóbbi státuszlevél újraküldése; a válasz a friss adatlap és a levél sorsa. */
  @Post(":id/status-mail/resend")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  resendStatusMail(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.orders.resendStatusMail(id, user.id);
  }

  /**
   * A RENDELÉS SZÁMLÁJA: vázlat a rendelésből, és kiállítás. Mindkét jog
   * kell: a rendelés kezelése és a számla kiállítása (ugyanaz, ami a
   * Számlázás kiállítás-gombja mögött áll). A válasz a friss adatlap.
   */
  @Post(":id/invoice")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  issueInvoice(
    @Param("id") id: string,
    @Body() input: WebshopOrderInvoiceIssueDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.issue(id, user, new Date(), {
      issueDate: input.issueDate,
      fulfillmentDate: input.fulfillmentDate,
      dueDate: input.dueDate ?? null,
      fingerprint: input.fingerprint,
      send: input.send,
      paymentMethod: input.paymentMethod ?? null,
    });
  }

  /**
   * "PARTNER FRISSÍTÉSE A RENDELÉS ADATAIVAL" (Balázs 2026-12-17, acrobot 75969): a kiállítás ablakából, ha az OS-partner adatai
   * eltérnek a rendelés számlázási adataitól. A partner (a kiállítás által választott) a rendelés nevét, adószámát és számlázási címét
   * kapja; az előzőek az auditsorba kerülnek. A számla jogai, és a partneré is.
   */
  @Post(":id/invoice/buyer-sync")
  @HttpCode(200)
  @RequirePermissions(
    PERMISSIONS.ORDERS_MANAGE,
    PERMISSIONS.BILLING_ISSUE,
    PERMISSIONS.CUSTOMERS_MANAGE,
  )
  syncInvoiceBuyer(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.syncBuyer(id, user);
  }

  /**
   * THE CONFIRMATION WINDOW'S VALUES FOR THE ORDER'S INVOICE (card 7ba97e0d, S2). POST, not GET: it makes and saves the
   * order's invoice draft (and the customer, if missing) the way the issue does, so what it shows is what is issued.
   * The same two rights as the issue.
   */
  @Post(":id/invoice/summary")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  invoiceSummary(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: WebshopOrderInvoiceSummaryDto = {},
  ) {
    return this.invoices.invoiceSummary(
      id,
      user,
      new Date(),
      input?.paymentMethod ?? null,
    );
  }

  /**
   * AZ ELŐLEGSZÁMLA (kártya d31a66a3, S2): az előleg-díjbekérő rögzített beérkezésére, a rendelés számlájával azonos két joggal,
   * megerősítő ablakkal. A válasz a friss adatlap.
   */
  @Post(":id/advance-invoice")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  issueAdvanceInvoice(
    @Param("id") id: string,
    @Body() input: WebshopOrderInvoiceIssueDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.issueAdvance(id, user, new Date(), {
      issueDate: input.issueDate,
      fulfillmentDate: input.fulfillmentDate,
      dueDate: input.dueDate ?? null,
      fingerprint: input.fingerprint,
      send: input.send,
    });
  }

  /** Az előlegszámla megerősítő ablakának értékei; POST, mert a vázlatot elkészíti és menti, ahogy a kiállítás. */
  @Post(":id/advance-invoice/summary")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  advanceInvoiceSummary(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.advanceSummary(id, user);
  }

  /**
   * A VÉGSZÁMLA A HÁTRALÉKRA (kártya d31a66a3, S4): a hátralék rögzített beérkezése és a kiállított előlegszámla után, a rendelés
   * számlájával azonos két joggal, megerősítő ablakkal. A válasz a friss adatlap.
   */
  @Post(":id/final-invoice")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  issueFinalInvoice(
    @Param("id") id: string,
    @Body() input: WebshopOrderInvoiceIssueDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.issueFinal(id, user, new Date(), {
      issueDate: input.issueDate,
      fulfillmentDate: input.fulfillmentDate,
      dueDate: input.dueDate ?? null,
      fingerprint: input.fingerprint,
      send: input.send,
    });
  }

  /** A végszámla megerősítő ablakának értékei; POST, mert a vázlatot elkészíti és menti, ahogy a kiállítás. */
  @Post(":id/final-invoice/summary")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  finalInvoiceSummary(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.finalSummary(id, user);
  }

  /**
   * A RENDELÉS SZÁLLÍTÓLEVELE a kiállított számla tételeiből, ugyanazzal a
   * kiállítással (kártya 0a14f739 C/1). Ugyanaz a két jog kell, mint a
   * számlához. A válasz a friss adatlap.
   */
  @Post(":id/delivery-note")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.BILLING_ISSUE)
  issueDeliveryNote(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.issueDeliveryNote(id, user);
  }

  /**
   * „UTALÁS BEÉRKEZETT” (bb3a6bd5): a kézi tartalék, ha a banki párosítás nem
   * találta meg a pénzt. FIZETÉS RÖGZÍTÉSE, nem kiállítás, ezért a Pénzügy
   * írási joga kell (`finance.manage`), nem a `billing.issue`: az értékesítő
   * 2026-10-08 óta kiállíthat, de fizetést nem rögzít. A `finance.manage` ma
   * pontosan ugyanazoknál a szerepköröknél áll, akiknél a `billing.issue` addig.
   */
  /**
   * „WEBSHOP FIZETÉS LEZÁRÁSA” (bb3a6bd5): a rögzített beérkezés újraküldése
   * a webshopnak, ha az első küldés elhasalt. Ugyanaz a jog, mint a
   * rögzítésé; a webshop ismétlésre nem ír újra.
   */
  @Post(":id/transfer-received/shop")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.FINANCE_MANAGE)
  syncTransferToShop(@Param("id") id: string) {
    return this.transfers.syncShop(id);
  }

  @Post(":id/transfer-received")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.FINANCE_MANAGE)
  recordTransferReceived(
    @Param("id") id: string,
    @Body() body: WebshopTransferReceiptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transfers.recordManual(id, body, user);
  }

  /**
   * „HÁTRALÉK BEÉRKEZETT” (kártya d31a66a3, S3): az előleg utáni maradék kézi rögzítése; ugyanaz a jog és ugyanaz a bemenet, mint
   * az előleg beérkezésénél. Az összeget a szerver számolja (a rendelés végösszege mínusz az előleg).
   */
  @Post(":id/balance-received")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE, PERMISSIONS.FINANCE_MANAGE)
  recordBalanceReceived(
    @Param("id") id: string,
    @Body() body: WebshopTransferReceiptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.transfers.recordBalanceManual(id, body, user);
  }

  /**
   * A DÍJBEKÉRŐ KIÁLLÍTÁSA ÉS KIKÜLDÉSE (kártya bb3a6bd5), előre utalásos
   * rendelésnél; ha már kiment, újraküldés. Ugyanaz a két jog, mint a
   * számlához, plusz a kiküldésé. A válasz a friss adatlap.
   */
  @Post(":id/proforma")
  @HttpCode(200)
  @RequirePermissions(
    PERMISSIONS.ORDERS_MANAGE,
    PERMISSIONS.BILLING_ISSUE,
    PERMISSIONS.BILLING_RESEND,
  )
  sendProforma(
    @Param("id") id: string,
    @Body() input: WebshopProformaSendDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.sendProforma(
      id,
      user,
      new Date(),
      input?.fingerprint
        ? {
            issueDate: input.issueDate ?? "",
            fulfillmentDate: input.fulfillmentDate ?? "",
            dueDate: input.dueDate ?? null,
            fingerprint: input.fingerprint,
          }
        : undefined,
      proformaAdvanceOf(input),
      input?.grossAmount,
      { requestId: input?.requestId, mode: input?.mode },
    );
  }

  /**
   * THE PROFORMA'S CONFIRMATION WINDOW (card 7ba97e0d follow-up): the draft the first send would issue, saved, and its
   * summary; the send address is the order's e-mail. Only before the first issue. The send's rights.
   */
  @Post(":id/proforma/summary")
  @HttpCode(200)
  @Header("Cache-Control", "private, no-store")
  @RequirePermissions(
    PERMISSIONS.ORDERS_MANAGE,
    PERMISSIONS.BILLING_ISSUE,
    PERMISSIONS.BILLING_RESEND,
  )
  proformaSummary(
    @Param("id") id: string,
    @Body() input: WebshopProformaAdvanceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invoices.proformaSummary(
      id,
      user,
      new Date(),
      proformaAdvanceOf(input),
    );
  }

  /**
   * CSOMAGFELADÁS: a szállítónál létrejön a csomag (a számla után), és a
   * webshop elküldi a „Feladtuk” levelet. A válasz a friss adatlap és a levél
   * sorsa.
   */
  @Post(":id/parcel")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  createParcel(
    @Param("id") id: string,
    @Body() body: WebshopOrderParcelCreateDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.parcels.create(
      id,
      { size: body.size, weightKg: body.weightKg },
      user,
    );
  }

  /** A címke: a meglévő csomagé, újranyomtatáshoz is. */
  @Get(":id/parcel/label")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  @Header("Cache-Control", "private, no-store")
  async parcelLabel(@Param("id") id: string) {
    const bytes = await this.parcels.label(id);
    return new StreamableFile(bytes, {
      type: "application/pdf",
      length: bytes.length,
      disposition: `inline; filename*=UTF-8''${encodeURIComponent(`cimke-${id}.pdf`)}`,
    });
  }

  /** A csomag állapota a szállítónál (csak olvasás). */
  @Get(":id/parcel/tracking")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  parcelTracking(@Param("id") id: string) {
    return this.parcels.tracking(id);
  }

  /** A kész csomag törlése a szállítónál: MPL a napi zárásig (card 0588e52b), GLS és Foxpost, amíg nem mozdult (card c66f0758). */
  @Post(":id/parcel/cancel")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  cancelParcel(
    @Param("id") id: string,
    @Body() dto: WebshopOrderParcelCancelDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.parcels.cancel(id, user, dto.parcelNumber);
  }

  /** A GLS- vagy Foxpost-csomagot a szállító felületén törölték: itt csak a mi oldalunk zárul (card c66f0758). */
  @Post(":id/parcel/cancelled-at-carrier")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  parcelCancelledAtCarrier(
    @Param("id") id: string,
    @Body() dto: WebshopOrderParcelCancelDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.parcels.cancelledAtCarrier(id, user, dto.parcelNumber);
  }

  /** A bizonytalan foglalás feloldása, miután a szállító felületén megnézték. */
  @Post(":id/parcel/release")
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  releaseParcel(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.parcels.release(id, user);
  }
}

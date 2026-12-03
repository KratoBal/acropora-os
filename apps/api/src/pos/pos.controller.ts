import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { CreatePosInternalUseDto } from "./dto/create-pos-internal-use.dto.js";
import { CreatePosLoyaltyReversalDto } from "./dto/create-pos-loyalty-reversal.dto.js";
import { CreatePosSaleDto } from "./dto/create-pos-sale.dto.js";
import { PosCustomerLookupQueryDto } from "./dto/pos-customer-lookup-query.dto.js";
import { PosLoyaltyUnasDryRunQueryDto } from "./dto/pos-loyalty-unas-dry-run-query.dto.js";
import { PosPaymentSummaryQueryDto } from "./dto/pos-payment-summary-query.dto.js";
import { PosProductSearchQueryDto } from "./dto/pos-product-search-query.dto.js";
import { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import { ResolvePosRedemptionDto } from "./dto/resolve-pos-redemption.dto.js";
import { PosLoyaltyUnasRedemptionService } from "./pos-loyalty-unas-redemption.service.js";
import { PosInternalUseService } from "./pos-internal-use.service.js";
import { PosLoyaltyService } from "./pos-loyalty.service.js";
import { PosLoyaltyReversalService } from "./pos-loyalty-reversal.service.js";
import { PosLoyaltyUnasService } from "./pos-loyalty-unas.service.js";
import { PosProductSearchService } from "./pos-product-search.service.js";
import { PosSaleService } from "./pos-sale.service.js";

@Controller("pos")
export class PosController {
  constructor(
    private readonly search: PosProductSearchService,
    private readonly sales: PosSaleService,
    private readonly internalUses: PosInternalUseService,
    private readonly loyalty: PosLoyaltyService,
    private readonly unas: PosLoyaltyUnasService,
    private readonly reversals: PosLoyaltyReversalService,
    @Optional() private readonly redemptions?: PosLoyaltyUnasRedemptionService,
  ) {}

  /*
    EGY ELLENŐRZÉSRE VÁRÓ (DIVERGED) UNAS-BEVÁLTÁS LEZÁRÁSA (e295215d; barracuda, #432): miután valaki a webshopban (UNAS) ellenőrizte
    és ha kellett, kézzel rendezte a vevő egyenlegét. UNDONE lesz, a lezáró neve és megjegyzése az audit-naplóba kerül; a UNAS-ba nem ír.
  */
  @Post("loyalty-unas/redemptions/:id/resolve")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  resolveRedemption(
    @Param("id") id: string,
    @Body() dto: ResolvePosRedemptionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (!this.redemptions)
      throw new NotFoundException("A bolti beváltás nem érhető el.");
    return this.redemptions.resolveDiverged(id, user.id, dto.note);
  }

  /*
    A VEVŐ-MEZŐ (e295215d, 3. szelet): vevőszám szerint, a QR is ezt hordozza (a szkenner billentyűzetként írja). Az egyenleg a
    webshop főkönyvéből jön, ha a vevőnek már van kötése és a webshop elérhető, különben nincs egyenleg-mező érték.
  */
  @Get("customers/lookup")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  async lookupCustomer(@Query() query: PosCustomerLookupQueryDto) {
    const found = await this.loyalty.lookup(query.number);
    if (!found) throw new NotFoundException("Nincs ilyen vevőszám.");
    return found;
  }

  /** A bolti pont UNAS-egyenlegén emberi döntésre váró sorok (c6607f50): eltérés és meg nem történt sztornó. */
  @Get("loyalty-unas/issues")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  loyaltyUnasIssues() {
    return this.unas.issues();
  }

  /*
    A UNAS-ÍRÁS PRÓBAFUTTATÁSA EGY VEVŐN (c6607f50, acrobot 65316): mit olvasna és mit írna, írás és sor nélkül. A vevő
    azonosítója jön, a cím a szerveren marad; a válaszban a UNAS vevő-azonosító, a kapcsolók és a számok.
  */
  @Get("loyalty-unas/dry-run")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  loyaltyUnasDryRun(@Query() query: PosLoyaltyUnasDryRunQueryDto) {
    return this.unas.dryRunForCustomer({
      customerId: query.customerId,
      basisGross: query.gross,
    });
  }

  /** A pont-visszavonás (d21d0594) emberi döntésre váró sorai: nem vont le (pl. kevesebb az egyenleg), vagy nem tudni, mi történt. */
  @Get("loyalty-reversals/issues")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  loyaltyReversalIssues() {
    return this.reversals.issues();
  }

  @Get("products")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  searchProducts(@Query() query: PosProductSearchQueryDto) {
    return this.search.search(query.q);
  }

  @Get("sales")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  listSales(@Query() query: PosSaleListQueryDto) {
    return this.sales.list(query);
  }

  @Get("summary")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  paymentSummary(@Query() query: PosPaymentSummaryQueryDto) {
    return this.sales.paymentSummary(query);
  }

  @Get("sales/:id")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  getSale(@Param("id") id: string) {
    return this.sales.getDetail(id);
  }

  /** Az eladás pontja és visszavonásai, tételenként a még visszavonható darabbal (d21d0594). */
  @Get("sales/:id/loyalty-reversals")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  saleLoyaltyReversals(@Param("id") id: string) {
    return this.reversals.summary(id);
  }

  /*
    A PONT VISSZAVONÁSA EGY ELADÁS TÉTELEIRE (d21d0594, ac1ef733; acrobot 65293): ugyanaz a jog, mint az eladásnál. Csak a pont: a
    pénz, a készlet és a bizonylat nem változik. Ugyanaz a kulcs újra ugyanazt a sort adja.
  */
  @Post("sales/:id/loyalty-reversals")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  reverseSaleLoyalty(
    @Param("id") id: string,
    @Body() dto: CreatePosLoyaltyReversalDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.reversals.request(id, dto, user.id);
  }

  @Post("sales")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  createSale(
    @Body() dto: CreatePosSaleDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sales.createSale(dto, user.id);
  }

  /*
    A BELSŐ FELHASZNÁLÁS (kártya ec51e614): ugyanazok a jogok, mint az eladásnál (aki a POS-t használhatja). Saját útvonal és
    saját rekord, nem `sales`: a bevétel-összesítők a `sales` sorait olvassák.
  */
  @Get("internal-uses")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  listInternalUses(@Query() query: PosSaleListQueryDto) {
    return this.internalUses.list(query);
  }

  // a budapesti napok (from..to, alapból a mai) rögzítései beszerzési értéken, az ár nélküli tételek külön (kártya ada14a7c);
  // a `:id` előtt, hogy a "summary" ne azonosítóként illeszkedjen
  @Get("internal-uses/summary")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  internalUseSummary(@Query() query: PosPaymentSummaryQueryDto) {
    return this.internalUses.summary(query);
  }

  @Get("internal-uses/:id")
  @RequirePermissions(PERMISSIONS.ORDERS_VIEW)
  getInternalUse(@Param("id") id: string) {
    return this.internalUses.getDetail(id);
  }

  @Post("internal-uses")
  @RequirePermissions(PERMISSIONS.ORDERS_MANAGE)
  createInternalUse(
    @Body() dto: CreatePosInternalUseDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.internalUses.create(dto, user.id);
  }
}

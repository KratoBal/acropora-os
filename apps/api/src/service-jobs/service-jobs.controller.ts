import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import {
  AssignVisibilityUnitDto,
  AttachWorksheetDto,
  CreateServiceJobDto,
  MoveServiceJobDto,
  ServiceJobListQueryDto,
  SetServiceJobAssigneesDto,
  SetServiceJobHiddenDto,
  SetServiceJobPartnerDto,
  RecordMaintenanceStepDto,
  SetMaintenanceKindDto,
  SetServiceJobPlacementDto,
  UpdateServiceJobFieldsDto,
} from "./dto.js";
import { ServiceJobsService } from "./service-jobs.service.js";
import { ServiceJobPackageService } from "./service-job-package.service.js";

/**
 * A HIBAJEGY MODUL ELSŐ SZELETE: felvitel és lista.
 *
 * A jogosultság a SZERVIZÉ (`service.view` / `service.manage`), nem külön
 * hibajegy-jog. A hibajegy és a munkalap ugyanannak a munkának a két oldala,
 * és aki az egyiket viszi, a másikat is - egy külön jogkör ma csak azt
 * jelentené, hogy valakinél elfelejtjük bekapcsolni.
 *
 * AMI EBBEN A SZELETBEN NINCS, ÉS SZÁNDÉKOSAN: az állapotváltás, a részletlap
 * és a munkalap-csatolás. Az utóbbi kettő két meglévő oldalt köt össze, tehát
 * akkor van értelme, amikor mindkettő áll.
 *
 * ÉS AMI NEM KÉSZÜLT EL: a PARTNER FELÉ MENŐ ÉRTESÍTÉS. A négy látszó állapot
 * megvan (`service-job-status.ts`), de értesítési út ma nem létezik a
 * rendszerben - se email, se partner-címzett a push-ban. A leképezés a
 * felületnek is kell, tehát önmagában is hasznos; az értesítés külön tétel.
 */
@Controller("service/jobs")
export class ServiceJobsController {
  constructor(
    private readonly service: ServiceJobsService,
    private readonly packageService: ServiceJobPackageService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SERVICE_VIEW)
  list(
    @Query() query: ServiceJobListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.list(query, user);
  }

  /**
   * A LISTA SZŰRŐ-LEHETŐSÉGEI (partnerek, helyszínek): KONKRÉT ÚT, A `:id` ELÉ.
   */
  @Get("facets")
  @RequirePermissions(PERMISSIONS.SERVICE_VIEW)
  listFacets(
    @Query() query: ServiceJobListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.listFacets(query, user);
  }

  /**
   * A LATHATOSAGI HOZZARENDELESEK -- KONKRET UT, A `:id` ELE.
   *
   * A `:id` mintat a `visibility` szo kulonben elnyelne, es a hibajegy-reszletlap
   * probalna feloldani egy felhasznalo-azonositot. Ugyanaz a sorrend-szabaly,
   * amit a fajl mar kimond a `@Get(":id")` folott.
   *
   * SAJAT JOGKOR, NEM `service.manage`: ez azt szabalyozza, KI MIT LAT, nem azt,
   * hogy mi tortenik egy jeggyel. A MANAGER szandekosan NEM kapja meg (lasd az
   * `auth.ts` tiltolistajat es a hozza tartozo allitast).
   */
  @Get("visibility/:userId")
  @RequirePermissions(PERMISSIONS.SERVICE_VISIBILITY_ASSIGN)
  listAssignments(@Param("userId") userId: string) {
    return this.service.listAssignments(userId);
  }

  /**
   * A VALASZTHATO ALEGYSEGEK -- A KONKRET UT A `:userId` UTAN, `units` NEVEN.
   *
   * UGYANAZ A JOG, mint a hozzarendeles irasae: aki nem allithat
   * hozzarendelest, annak a valaszthato alegysegek listaja sem tartozik ra --
   * az maga is adat a partner szervezeterol.
   */
  @Get("visibility/:userId/units")
  @RequirePermissions(PERMISSIONS.SERVICE_VISIBILITY_ASSIGN)
  selectableUnits(@Param("userId") userId: string) {
    return this.service.selectableUnits(userId);
  }

  @Post("visibility/:userId")
  @RequirePermissions(PERMISSIONS.SERVICE_VISIBILITY_ASSIGN)
  assignUnit(
    @Param("userId") userId: string,
    @Body() body: AssignVisibilityUnitDto,
  ) {
    return this.service.assignUnit(userId, body.departmentId);
  }

  @Delete("visibility/:userId/:departmentId")
  @RequirePermissions(PERMISSIONS.SERVICE_VISIBILITY_ASSIGN)
  unassignUnit(
    @Param("userId") userId: string,
    @Param("departmentId") departmentId: string,
  ) {
    return this.service.unassignUnit(userId, departmentId);
  }

  /**
   * A RÉSZLETLAP `SERVICE_VIEW` ALATT ÁLL, nem `SERVICE_MANAGE` alatt: aki a
   * listát látja, a jegyet is elolvashatja. A lépés az, ami kezelői jog.
   *
   * A `:id` útvonal a `@Get()` UTÁN áll, de a konkrét utak (ha lesznek) elé
   * kell kerülniük, különben a `:id` elnyeli őket.
   */
  @Get(":id/download")
  @RequirePermissions(PERMISSIONS.SERVICE_VIEW)
  @Header("Cache-Control", "private, no-store")
  async downloadPackage(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const packageFile = await this.packageService.download(id, user);
    return new StreamableFile(packageFile.bytes, {
      type: "application/zip",
      length: packageFile.bytes.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(packageFile.fileName)}`,
    });
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.SERVICE_VIEW)
  detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  create(
    @Body() input: CreateServiceJobDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(input, user);
  }

  /**
   * A PARTNER BEALLITASA. `SERVICE_MANAGE`, mert a jegy adatat valtoztatja --
   * es csak ott, ahol MEG NINCS partner: a csere atsorolas, arra nincs ut.
   */
  @Post(":id/partner")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  async setPartner(
    @Param("id") id: string,
    @Body() input: SetServiceJobPartnerDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.service.rejectIfMaintenance(id, "setPartner", user);
    return this.service.setPartner(id, input.customerId, user);
  }

  /**
   * A CSATOLAS A JEGY OLDALAN ALL, NEM A LAPEN, es ez a folyamatot koveti: a
   * felelos letrehozza a jegyet, es hozzaveszi a mar meglevo lapot. A
   * valaszto-listat viszont a munkalap-modul adja (`GET
   * /service/worksheets/attachable`), mert az a tudas ott lakik.
   */
  @Post(":id/worksheets")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  async attachWorksheet(
    @Param("id") id: string,
    @Body() input: AttachWorksheetDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.service.rejectIfMaintenance(id, "attachWorksheet", user);
    return this.service.attachWorksheet(id, input.worksheetId, user);
  }

  /**
   * A LEVALASZTAS, mert a csatolas kulonben visszafordithatatlan lenne: egy
   * legordulobol valasztunk, sorszam nelkuli lapok kozul is.
   */
  @Delete(":id/worksheets/:worksheetId")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  async detachWorksheet(
    @Param("id") id: string,
    @Param("worksheetId") worksheetId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.service.rejectIfMaintenance(id, "detachWorksheet", user);
    return this.service.detachWorksheet(id, worksheetId, user);
  }

  /**
   * A DELEGALAS SAJAT VEGPONT, `SERVICE_MANAGE` ALATT.
   *
   * UGYANAZ A JOG, mint a jegy tobbi irasae: aki a jegyet kezeli, az adja ki a
   * munkat. Kulon jogkor ma csak azt jelentene, hogy valakinel elfelejtjuk
   * bekapcsolni -- ugyanaz az erveles, amit a fajl fejlece a hibajegy-jogrol
   * mar kimond.
   *
   * ES NEM A LATHATOSAGI JOG (`service.visibility.assign`): az azt szabalyozza,
   * KI MIT LAT, ez pedig azt, KI DOLGOZIK a jegyen. A kettot osszevonva egy
   * szervizvezeto, aki munkat oszt, egyuttal a partner-oldali lathatosagot is
   * atirhatna.
   *
   * A VALASZ A TELJES RESZLETLAP, nem nyugta: a felulet ugyanazt a sort rajzolja
   * ujra, tehat egy `{ ok: true }` utan MEG egy lekerdezest kellene inditania --
   * es a ket valasz kozott a jegy mar mozdulhatott.
   */
  @Post(":id/assignees")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  setAssignees(
    @Param("id") id: string,
    @Body() input: SetServiceJobAssigneesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setAssignees(id, input, user);
  }

  /**
   * A HELYSZIN ES AZ OTT ALLO ESZKOZOK, A FELVITEL UTAN. `SERVICE_MANAGE`.
   *
   * EGY VEGPONT A KETTORE, es nem kenyelem: a felvitelen is EGY szabaly koti
   * ossze oket (eszkozt csak helyszinnel egyutt, es a helyszin RESZFAJAROL).
   * Ket kulon ut ugyanazt a szabalyt ket helyen mondana ki, es sorrend-fuggo
   * kozbenso allapotot engedne -- a DTO jegyzete leirja, melyiket.
   *
   * A VALASZ A TELJES RESZLETLAP, nem nyugta, ugyanabbol az okbol, amit a
   * `setAssignees` folott mar kimondtunk: egy `{ ok: true }` utan a felulet
   * MEG egy lekerdezest inditana, es a ket valasz kozott a jegy mar
   * mozdulhatott.
   */
  /**
   * A JEGY MEZOINEK SZERKESZTESE (ma: a leiras).
   *
   * `PATCH`, es nem `POST`: RESZLEGES frissites. A szomszedos
   * `:id/placement` azert `POST`, mert TELJES halmazt allit be.
   *
   * A `SERVICE_MANAGE` NEM zarja ki a partnert, es ezt lemertem, nem
   * feltetelezem: a `PARTNER_SERVICE` szerep is viseli
   * (`packages/types/src/auth.ts:388`), ezert tud ma is jegyet nyitni a
   * `@Post()` vegponton, ami ugyanezt a jogot koveteli. A ket hatokor NEM itt
   * valik szet, hanem a szolgaltatasban, a hatar-fuggvenyben.
   */
  @Patch(":id")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  updateFields(
    @Param("id") id: string,
    @Body() input: UpdateServiceJobFieldsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.updateFields(id, input, user);
  }

  /** A karbantartási lap fajtájának átállítása az aláírás előtt (kártya c8f4ec0c). */
  @Patch(":id/maintenance-kind")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  setMaintenanceKind(
    @Param("id") id: string,
    @Body() input: SetMaintenanceKindDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setMaintenanceKind(id, input, user);
  }

  /** Az általános karbantartás egy lépése (kártya e8d15fd8): kiszerelve, szervizben, visszaszerelve, beüzemelve. */
  @Post(":id/maintenance-steps")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  recordMaintenanceStep(
    @Param("id") id: string,
    @Body() input: RecordMaintenanceStepDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.recordMaintenanceStep(id, input, user);
  }

  @Post(":id/placement")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  setPlacement(
    @Param("id") id: string,
    @Body() input: SetServiceJobPlacementDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.setPlacement(id, input, user);
  }

  /**
   * A LÉPÉS SAJÁT VÉGPONT, ÉS `SERVICE_MANAGE` ALATT ÁLL.
   *
   * Hogy egy sürgős jegy kihagyhatja-e a mérlegelést, azt az ÁTMENET-TÁBLA
   * engedi; hogy KI teheti meg, az ez a jogkör. A kettő szándékosan külön:
   * egy táblába gyúrva egy meg nem hozott döntést rögzítenénk.
   */
  /**
   * A JEGY ELREJTESE ES VISSZAALLITASA -- EGY UT, TORZSBEN KAPOTT JELOLOVEL.
   *
   * Ugyanaz a jog es ugyanaz az alak, mint a munkalapnal. A rejtes nem uj
   * hatalom, hanem ugyanannak a jegynek a kezelese.
   */
  @Post(":id/hidden")
  @RequirePermissions(PERMISSIONS.SERVICE_HIDE)
  async setHidden(
    @Param("id") id: string,
    @Body() input: SetServiceJobHiddenDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // csak az ELREJTÉS tiltott karbantartáson; a visszavonás nem, hogy egy már elrejtett lap ne ragadjon be (maintenance-guard.ts)
    if (input.hidden) await this.service.rejectIfMaintenance(id, "hide", user);
    return this.service.setHidden(id, input.hidden, user);
  }

  @Post(":id/move")
  @RequirePermissions(PERMISSIONS.SERVICE_MANAGE)
  async move(
    @Param("id") id: string,
    @Body() input: MoveServiceJobDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    // a HTTP-belépőn, nem a `move()` belsejében: a karbantartási rendelés belsőleg is lemond egy lapot (maintenance-guard.ts)
    await this.service.rejectIfMaintenance(id, "move", user);
    return this.service.move(id, input, user.id, user);
  }
}

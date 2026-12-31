import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  StreamableFile,
} from "@nestjs/common";
import { PERMISSIONS, type AuthenticatedUser } from "@acropora/types";

import { CurrentUser } from "../auth/decorators/current-user.decorator.js";
import { RequirePermissions } from "../auth/decorators/require-permissions.decorator.js";
import { AquariumMaintainersService } from "./aquarium-maintainers.service.js";
import { AquariumMeasurementAggregateService } from "./aquarium-measurement-aggregate.service.js";
import { AquariumMeasurementsService } from "./aquarium-measurements.service.js";
import { AquariumsService } from "./aquariums.service.js";
import {
  ApproveMeasurementRecommendationDto,
  UpdateMeasurementRecommendationDto,
} from "./dto/measurement-recommendation.dto.js";
import { MeasurementRecommendationService } from "./recommendation/measurement-recommendation.service.js";
import { AquariumMeasurementAggregateQueryDto } from "./dto/aquarium-measurement-aggregate.dto.js";
import {
  AquariumListQueryDto,
  AquariumSelectableCustomerQueryDto,
  CreateAquariumDto,
  CreateAquariumEquipmentDto,
  UpdateAquariumDto,
} from "./dto/aquarium.dto.js";
import {
  AquariumMeasurementListQueryDto,
  CreateAquariumMeasurementDto,
  SetAquariumMaintainersDto,
} from "./dto/aquarium-measurement.dto.js";

/** Ugyanaz a MIME, mint az `InventoryCountController` letöltésénél. */
const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

@Controller("aquariums")
export class AquariumsController {
  constructor(
    private readonly service: AquariumsService,
    private readonly measurements: AquariumMeasurementsService,
    private readonly maintainers: AquariumMaintainersService,
    private readonly recommendations: MeasurementRecommendationService,
    private readonly aggregates: AquariumMeasurementAggregateService,
  ) {}

  @Get()
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  list(
    @Query() query: AquariumListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.list(query, user);
  }

  /**
   * A MEGLÉVŐ ÜGYFÉL KERESÉSE, AZ AKVÁRIUM FELVITEL VÁLASZTÓJÁHOZ.
   *
   * A FIX SZAKASZ A `:id` FÖLÖTT ÁLL, mint a `service-assets` `owners` vagy a
   * `worksheets` `selectable-partners` végpontja -- különben a Nest a
   * "customers" szót akvárium-azonosítónak olvasná.
   */
  @Get("customers")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  selectableCustomers(
    @Query() query: AquariumSelectableCustomerQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.searchSelectableCustomers(user, query.search);
  }

  /**
   * STATIKUS ÚTVONAL A `:id` ELŐTT -- egyébként a "maintainers" szó a
   * `:id` paraméterbe esne. Lásd `worksheets.controller.ts`
   * `assignable-users`-ét, ugyanez a minta.
   */
  @Get("maintainers/selectable")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  selectableMaintainers(@CurrentUser() user: AuthenticatedUser) {
    return this.maintainers.selectable(user);
  }

  /**
   * AZ AJÁNLÁSOK ÖSSZESÍTŐJE (kártya 2b3983e1, t-20261205-ajanlas-osszesito): csak olvas, szöveg nélkül. A FIX SZAKASZ A `:id`
   * FÖLÖTT ÁLL, különben a Nest akvárium-azonosítónak olvasná.
   */
  @Get("measurement-recommendations/summary")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  measurementRecommendationSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.recommendations.summary(user);
  }

  /**
   * A VÍZMÉRÉSEK ÖSSZESÍTÉSE EGY PARAMÉTERRE (task os-vizmeres-osszesites): CSAK ÖSSZESÍTETT SZÁM, nyers sor soha, és CSAK az admin kapja (a
   * `settings.manage` jog az OWNER-é és az ADMIN-é; új jog nem készült). A FIX SZAKASZ A `:id` FÖLÖTT ÁLL, különben a Nest akvárium-azonosítónak olvasná.
   */
  @Get("measurement-aggregate")
  @RequirePermissions(PERMISSIONS.SETTINGS_MANAGE)
  measurementAggregate(@Query() query: AquariumMeasurementAggregateQueryDto) {
    return this.aggregates.aggregate(query);
  }

  @Get(":id")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  detail(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.service.detail(id, user);
  }

  @Post()
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  create(
    @Body() input: CreateAquariumDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.create(input, user.id, user);
  }

  @Patch(":id")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  update(
    @Param("id") id: string,
    @Body() input: UpdateAquariumDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.update(id, input, user.id, user);
  }

  @Post(":id/equipment")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  addEquipment(
    @Param("id") id: string,
    @Body() input: CreateAquariumEquipmentDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.addEquipment(id, input, user);
  }

  @Delete(":id/equipment/:equipmentId")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  removeEquipment(
    @Param("id") id: string,
    @Param("equipmentId") equipmentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.removeEquipment(id, equipmentId, user);
  }

  /**
   * THE LIST, with an OPTIONAL source, range and cursor page (task os-meresnaplo-lapozas). No query is today's full answer (an old mobile
   * build, the partner portal); `nextBefore` comes back only with a `limit`.
   */
  @Get(":id/measurements")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  listMeasurements(
    @Param("id") id: string,
    @Query() query: AquariumMeasurementListQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.measurements.list(id, user, {
      source: query.source,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      before: query.before ? new Date(query.before) : undefined,
      limit: query.limit,
    });
  }

  /** Each parameter's most recent value (the calculators'); the same right and guard as the list. A route-spec pins that it lands here. */
  @Get(":id/measurements/latest")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  latestMeasurements(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.measurements.latest(id, user);
  }

  /**
   * STATIKUS ÚTVONAL A `:id/measurements/:occasionId` ELŐTT -- ugyanaz a
   * minta, mint a `maintainers/selectable`-nél: "export.xlsx" egyébként
   * `occasionId`-ként esne be egy `DELETE`/`send-email` hívásba.
   */
  @Get(":id/measurements/export.xlsx")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  async exportMeasurementsXlsx(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { filename, buffer } = await this.measurements.exportXlsx(id, user);
    return new StreamableFile(buffer, {
      type: XLSX_MIME,
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }

  /**
   * THE MEASUREMENT REPORT PDF OF ONE OCCASION (card 77767969): the same
   * right and visibility as reading the occasions (`measurements.list`).
   */
  @Get(":id/measurements/:occasionId/pdf")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  async measurementReportPdf(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const { filename, buffer } = await this.measurements.reportPdf(
      id,
      occasionId,
      user,
    );
    return new StreamableFile(buffer, {
      type: "application/pdf",
      disposition: `attachment; filename="${filename}"`,
      length: buffer.length,
    });
  }

  @Post(":id/measurements")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  createMeasurement(
    @Param("id") id: string,
    @Body() input: CreateAquariumMeasurementDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.measurements.create(id, input, user.id, user);
  }

  /**
   * RELEASE OF A SHOP OCCASION TO THE CUSTOMER'S REEFCLUB (ReefClub plan
   * v6.1, 3.5): the manage right, internal only (the service refuses a
   * partner), idempotent.
   */
  @Post(":id/measurements/:occasionId/release")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  releaseMeasurement(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.measurements.release(id, occasionId, user);
  }

  /**
   * AZ `occasionId` A MÉRÉSI ALKALOM `measuredAt` ÉRTÉKÉNEK ISO-ALAKJA,
   * URL-KÓDOLVA -- lásd `aquarium-measurements.repository.ts` fejlécét,
   * miért nincs külön azonosító.
   */
  @Delete(":id/measurements/:occasionId")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  deleteMeasurement(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.measurements.delete(id, occasionId, user);
  }

  /**
   * A VÍZMÉRÉSI TERMÉKAJÁNLÁS (kártya 2b3983e1): a vázlat és a jóváhagyás
   * belső lépés (a szolgáltatás `requireInternalWriter`-rel állítja meg a
   * partnert); a vevő a jóváhagyott szöveget a mérések listájában kapja.
   */
  @Get(":id/measurements/:occasionId/recommendation")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_VIEW)
  measurementRecommendation(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.recommendations.get(id, occasionId, user);
  }

  @Post(":id/measurements/:occasionId/recommendation/request")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  requestMeasurementRecommendation(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.recommendations.request(id, occasionId, user);
  }

  @Patch(":id/measurements/:occasionId/recommendation")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  saveMeasurementRecommendation(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @Body() input: UpdateMeasurementRecommendationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.recommendations.saveDraft(id, occasionId, input, user);
  }

  @Post(":id/measurements/:occasionId/recommendation/approve")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  approveMeasurementRecommendation(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @Body() input: ApproveMeasurementRecommendationDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.recommendations.approve(id, occasionId, input, user);
  }

  @Post(":id/measurements/:occasionId/send-email")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  sendMeasurementEmail(
    @Param("id") id: string,
    @Param("occasionId") occasionId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.measurements.sendEmail(
      id,
      occasionId,
      user.id,
      user.displayName,
      user,
    );
  }

  @Patch(":id/maintainers")
  @RequirePermissions(PERMISSIONS.AQUARIUMS_MANAGE)
  setMaintainers(
    @Param("id") id: string,
    @Body() input: SetAquariumMaintainersDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.maintainers.set(id, input.userIds, user);
  }
}

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type {
  AquariumMeasurementOccasion,
  AuthenticatedUser,
} from "@acropora/types";
import { icpLaboratoryName, icpReportNote } from "@acropora/types";

import { AquariumMeasurementMailService } from "../notifications/mail/aquarium-measurement-mail.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import { AquariumMeasurementXlsx } from "./aquarium-measurement-xlsx.js";
import {
  AquariumMeasurementsRepository,
  type MeasurementListOptions,
} from "./aquarium-measurements.repository.js";
import { AquariumReefClubService } from "./aquarium-reefclub.service.js";
import { AquariumsService } from "./aquariums.service.js";
import {
  deviationCount,
  formatReportMoment,
  icpRows,
  icpReportDay,
  icpWindow,
  measuredRows,
  pickIcpReport,
  previousValues,
} from "./measurement-report.js";
import { renderMeasurementReportPdf } from "./measurement-report-pdf.js";
import { MeasurementRecommendationService } from "./recommendation/measurement-recommendation.service.js";
import type { CreateAquariumMeasurementDto } from "./dto/aquarium-measurement.dto.js";

/** A phone clock may run a few minutes ahead of the server; its measurement is still accepted. */
const FUTURE_TOLERANCE_MS = 5 * 60_000;

@Injectable()
export class AquariumMeasurementsService {
  private readonly logger = new Logger(AquariumMeasurementsService.name);
  private pending: Promise<void> = Promise.resolve();

  constructor(
    private readonly repository: AquariumMeasurementsRepository,
    private readonly aquariums: AquariumsService,
    private readonly notifications: NotificationsService,
    private readonly mail: AquariumMeasurementMailService,
    private readonly xlsx: AquariumMeasurementXlsx,
    private readonly recommendations: MeasurementRecommendationService,
    private readonly reefclub: AquariumReefClubService,
  ) {}

  async list(
    aquariumId: string,
    user: AuthenticatedUser,
    options: MeasurementListOptions = {},
  ) {
    await this.requireAquarium(aquariumId, user, "mérések");
    const list = await this.repository.list(aquariumId, options);
    // the APPROVED recommendation only (2b3983e1): a draft never leaves here
    const approved = await this.recommendations.approvedSegments(aquariumId);
    return {
      ...list,
      occasions: list.occasions.map((occasion) => {
        const recommendation = approved.get(occasion.id);
        return recommendation ? { ...occasion, recommendation } : occasion;
      }),
    };
  }

  /**
   * A PUSH-ÉRTESÍTÉS A MENTÉS UTÁN, DE A HÍVÓ VÁLASZÁT NEM VÁRAKOZTATJA --
   * ugyanaz a szabály, mint minden más értesítésnél ebben a rendszerben
   * (lásd `NotificationsService` fejlécét): nincs sor, tehát a küldés a
   * mentés UTÁN, BEVÁRÁS NÉLKÜL indul (`notify...`, nem `deliver...`).
   *
   * A `created === false` ÁGON NEM KÜLDÜNK: ez a klienskulcs miatt
   * VISSZAADOTT, MÁR LÉTEZŐ alkalom -- egy offline sorból megismételt
   * kérés, aminek a válasza korábban elveszett. Balázs kérése kimondottan
   * EGYSZERI értesítést kér erre az esetre is; lásd
   * `aquarium-measurements.repository.ts` `AquariumMeasurementCreateResult`
   * fejlécét, miért nem lehetne ezt itt, a `create` eredményéből kitalálni.
   */
  async create(
    aquariumId: string,
    input: CreateAquariumMeasurementDto,
    actorUserId: string,
    user: AuthenticatedUser,
  ) {
    const aquarium = await this.aquariums.writable(aquariumId, user);
    this.rejectFutureMeasuredAt(input.measuredAt);
    const result = await this.repository.create(aquariumId, input, actorUserId);

    if (result.created) {
      /**
       * A CÍMZETT-KÖR: A KARBANTARTÓK, AZ ÉRTESÍTŐ NÉLKÜL.
       *
       * Balázs kérése, szó szerint: "push üzenetet, hogy új vízmérés
       * eredménye van" -- de aki épp MOST rögzítette, az tudja, hogy
       * rögzítette. A `detail()`-ből kapott `maintainers` lista már a mai
       * állapotot tükrözi, tehát nem kell külön lekérdezés.
       */
      const recipientIds = aquarium.maintainers
        .map((maintainer) => maintainer.userId)
        .filter((userId) => userId !== actorUserId);
      this.notifications.notifyAquariumMeasurementRecorded({
        aquariumId,
        aquariumName: aquarium.name,
        userIds: recipientIds,
      });
    }

    return result.occasion;
  }

  /**
   * THE WRITE OF AN UNATTENDED SOURCE (the AquaWiz hourly import, card af1c6852): the same row write as `create`, and NO PUSH.
   *
   * Balázs, 2026-12-11 16:35 UTC: the hourly readings go into the log "értesítés nélkül". `create` notifies the maintainers of every
   * new occasion, so an hourly import through it would send twenty-four notices a day per aquarium. This method is the only door
   * that skips them, named for what it is, so the quiet path is a visible choice at the call site and not a flag that defaults to
   * quiet. There is no colleague behind it: the actor is null, and the caller states the `source`.
   *
   * No access check either: there is no user. The caller (the sync) takes the aquarium from the stored connection, which only accepts
   * an internal aquarium an admin may write to.
   */
  async recordFromIntegration(
    aquariumId: string,
    input: CreateAquariumMeasurementDto,
  ): Promise<{ created: boolean }> {
    this.rejectFutureMeasuredAt(input.measuredAt);
    // the domain event is `imported`, not `recorded`: the dashboard's activity list is the colleagues' work, and an hourly import must not fill it
    const result = await this.repository.create(
      aquariumId,
      input,
      null,
      "IMPORTED",
    );
    return { created: result.created };
  }

  /**
   * BELSŐS LÉPÉS -- Balázs 2026-09-25-i döntése a portálra a listát,
   * adatlapot és ÚJ mérést engedte, törlést nem. Lásd
   * `aquariums.service.ts` `update()` fejlécét, ugyanaz a minta.
   */
  async delete(
    aquariumId: string,
    occasionId: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    requireInternalWriter(user, "Vízmérés törlése");
    await this.aquariums.writable(aquariumId, user);
    // A RELEASED OCCASION IS NOT CHANGED SILENTLY (ReefClub plan 3.5): the
    // customer may already have read it in the ReefClub. A mistake found after
    // the release needs its own correction step, which this slice does not
    // have; until then the delete is refused, not done quietly.
    const moment = new Date(occasionId);
    if (
      !Number.isNaN(moment.getTime()) &&
      (await this.repository.isReleased(aquariumId, moment))
    )
      throw new ConflictException(
        "A véglegesített mérés nem törölhető: a vevő már láthatja a ReefClubban.",
      );
    const removed = await this.repository.delete(aquariumId, occasionId);
    if (removed === 0)
      throw new NotFoundException("A mérési alkalom nem található.");
  }

  /**
   * RELEASE OF A SHOP OCCASION TO THE CUSTOMER'S REEFCLUB (ReefClub plan v6.1,
   * 3.5; slice 5). Internal only. Idempotent: the second call answers the
   * first release and sends nothing. Only an aquarium with a customer can be
   * released (the ReefClub reads shop aquariums through the customer's link).
   *
   * The e-mail to the linked accounts goes after the answer, without making
   * the colleague wait, the same rule as the push notices here; `settled()`
   * lets a test wait for it.
   */
  async release(
    aquariumId: string,
    occasionId: string,
    user: AuthenticatedUser,
  ): Promise<AquariumMeasurementOccasion> {
    requireInternalWriter(user, "Vízmérés véglegesítése");
    const aquarium = await this.aquariums.writable(aquariumId, user);
    if (!aquarium.customerId)
      throw new BadRequestException(
        "Csak vevőhöz tartozó akvárium mérése véglegesíthető.",
      );
    const { occasions } = await this.repository.list(aquariumId);
    const occasion = occasions.find((o) => o.id === occasionId);
    if (!occasion)
      throw new NotFoundException("A mérési alkalom nem található.");
    const result = await this.repository.release(
      aquariumId,
      new Date(occasion.measuredAt),
      user.id,
    );
    if (result.created) {
      const customerId = aquarium.customerId;
      this.pending = this.pending
        .then(() =>
          this.reefclub.notifyRelease({
            aquariumId,
            aquariumName: aquarium.name,
            customerId,
          }),
        )
        .catch((error: unknown) =>
          this.logger.warn(
            `A véglegesítés értesítése elbukott: ${error instanceof Error ? error.message : "ismeretlen hiba"}`,
          ),
        );
    }
    return { ...occasion, releasedAt: result.releasedAt.toISOString() };
  }

  /** Resolves when every release e-mail started so far has been tried. */
  settled(): Promise<void> {
    return this.pending;
  }

  /**
   * "EREDMÉNY KÜLDÉSE E-MAILBEN" -- GOMBRA, NEM AUTOMATIKUS.
   *
   * Balázs kérése: csak akkor ajánljuk fel, ha az ügyfélnek van e-mail
   * címe -- ez a web felületen a gomb feltétele, ITT pedig kikényszerítve
   * is áll, mert a hívó (más kliens, script) nem hagyatkozhat a felület
   * rejtésére.
   */
  async sendEmail(
    aquariumId: string,
    occasionId: string,
    actorUserId: string,
    actorName: string,
    user: AuthenticatedUser,
  ): Promise<void> {
    requireInternalWriter(user, "Mérési eredmény e-mailben küldése");
    const aquarium = await this.aquariums.writable(aquariumId, user);
    if (!aquarium.customerEmail)
      throw new BadRequestException(
        "Az ügyfélnek nincs e-mail címe, ezért nem küldhető el az eredmény.",
      );
    const occasions = await this.repository.list(aquariumId);
    const occasion = occasions.occasions.find((o) => o.id === occasionId);
    if (!occasion)
      throw new NotFoundException("A mérési alkalom nem található.");

    await this.mail.send({
      aquariumId,
      aquariumName: aquarium.name,
      // D4 (2026-10-08): the mail carries the measurement report PDF
      pdf: await this.reportFor(aquarium, occasions.occasions, occasion),
      occasion,
      customerEmail: aquarium.customerEmail,
      customerName: aquarium.customerName ?? "Ügyfél",
      actorUserId,
      actorName,
    });
  }

  /**
   * A "Letöltés Excelben" gomb kiszolgálója -- lásd `AquariumMeasurementXlsx`
   * fejlécét. Belsős lépés, ugyanazon okból, mint a törlés és az e-mail
   * küldés: Balázs mai kérése ezt nem sorolta a portál képességei közé.
   */
  async exportXlsx(
    aquariumId: string,
    user: AuthenticatedUser,
  ): Promise<{ filename: string; buffer: Buffer }> {
    requireInternalWriter(user, "Mérések exportálása");
    const aquarium = await this.requireAquarium(aquariumId, user, "XLSX");
    const measurements = await this.repository.list(aquariumId);
    const buffer = await this.xlsx.build({
      aquariumName: aquarium.name,
      waterType: aquarium.waterType,
      measurements,
    });
    return { filename: this.xlsx.filename(aquarium.name), buffer };
  }

  /**
   * A "MÉRÉS IDEJE" MEZŐ MOSTANTÓL SZERKESZTHETŐ (Balázs kérése,
   * 2026-09-25: "elofordulhat, hogy nem akkor mertuk, amikor rogzitjuk"),
   * DE A JÖVŐBE NEM MUTATHAT: az akvárium ma nem tud olyan mérést, amit
   * még nem végeztek el. 5 PERC TŰRÉSSEL, mint az üzemeltetési naplónál: a
   * pár perccel siető telefon mérése különben a sorban végleg elakadna. Csak akkor ellenőrizzük, ha a hívó egyáltalán
   * küldött `measuredAt`-et -- a mező hiányában a repository a mentés
   * pillanatát írja, ami definíció szerint nem lehet jövőbeli.
   */
  private rejectFutureMeasuredAt(measuredAt: string | undefined): void {
    if (!measuredAt) return;
    if (new Date(measuredAt).getTime() > Date.now() + FUTURE_TOLERANCE_MS)
      throw new BadRequestException("A mérés ideje nem lehet a jövőben.");
  }

  /**
   * THE MEASUREMENT REPORT PDF OF ONE OCCASION (card 77767969): the same
   * right and visibility as reading the occasions.
   */
  async reportPdf(
    aquariumId: string,
    occasionId: string,
    user: AuthenticatedUser,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const aquarium = await this.requireAquarium(aquariumId, user, "PDF");
    const { occasions } = await this.repository.list(aquariumId);
    const occasion = occasions.find((o) => o.id === occasionId);
    if (!occasion)
      throw new NotFoundException("A mérési alkalom nem található.");
    const buffer = await this.reportFor(aquarium, occasions, occasion);
    return {
      filename: `meres-${occasion.measuredAt.slice(0, 10)}.pdf`,
      buffer,
    };
  }

  private async reportFor(
    aquarium: Awaited<ReturnType<AquariumsService["detail"]>>,
    occasions: readonly AquariumMeasurementOccasion[],
    occasion: AquariumMeasurementOccasion,
  ): Promise<Buffer> {
    const rows = measuredRows(
      occasion,
      previousValues(occasions, occasion),
      aquarium.waterType,
      aquarium.targets,
    );
    const window = icpWindow(occasion.measuredAt);
    const report = pickIcpReport(
      await this.repository.icpReportsIn(aquarium.id, window.from, window.to),
      window,
    );
    const icp = report
      ? {
          // the sampling day, or the upload day when the laboratory gave none
          title: `ICP eredmények · ${icpLaboratoryName(report.laboratoryCode)} · ${report.sampledAt ? "minta" : "feltöltve"}: ${formatReportMoment(icpReportDay(report).toISOString()).replace(/ \d{1,2}:\d{2}$/, "")}`,
          note: icpReportNote(report.laboratoryCode),
          rows: icpRows(
            report.results.map((r) => ({
              elementCode: r.elementCode,
              value: r.value === null ? null : Number(r.value),
              unit: r.unit,
              minimum: r.minimum === null ? null : Number(r.minimum),
              maximum: r.maximum === null ? null : Number(r.maximum),
              target: r.target === null ? null : Number(r.target),
              trend: r.trend,
              labRating: r.labRating,
            })),
          ),
        }
      : null;
    const moment = formatReportMoment(occasion.measuredAt);
    return renderMeasurementReportPdf({
      partner: aquarium.customerName
        ? `${aquarium.customerName} · ${aquarium.name}`
        : aquarium.name,
      volumeAndMoment: aquarium.systemVolumeLiters
        ? `${aquarium.systemVolumeLiters} liter · ${moment}`
        : moment,
      examination: icp
        ? "Helyszíni mérés + laboratóriumi ICP eredmények"
        : "Helyszíni mérés",
      rows,
      icp,
      deviations: deviationCount(rows) + (icp ? deviationCount(icp.rows) : 0),
      notes: occasion.notes?.trim() || null,
      // the approved recommendation, as the customer sees it (2b3983e1)
      recommendation:
        (await this.recommendations.approvedSegments(aquarium.id)).get(
          occasion.id,
        ) ?? null,
    });
  }

  /**
   * EACH PARAMETER'S MOST RECENT VALUE (task os-meresnaplo-lapozas, plan point 2). The SAME guard as the list, with the same purpose, so
   * a private ReefClub aquarium is the same 404 and a shared one's read is logged the same way (barracuda 70742, binding 3).
   */
  async latest(aquariumId: string, user: AuthenticatedUser) {
    await this.requireAquarium(aquariumId, user, "mérések");
    return this.repository.latest(aquariumId);
  }

  /** A read; a write path asks `aquariums.writable` instead. */
  private async requireAquarium(
    id: string,
    user: AuthenticatedUser,
    purpose: string,
  ) {
    return this.aquariums.detail(id, user, purpose);
  }
}

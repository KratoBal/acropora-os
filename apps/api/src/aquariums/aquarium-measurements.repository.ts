import { randomUUID } from "node:crypto";

import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma, prisma } from "@acropora/database";
import {
  AQUAWIZ_MEASUREMENT_SOURCE,
  aquariumMeasurementParameter,
  type AquariumMeasurementLatestResponse,
  type AquariumMeasurementListResponse,
  type AquariumMeasurementOccasion,
  type AquariumMeasurementParameterCode,
  type AquariumMeasurementValue,
  type MeasurementSourceFilter,
} from "@acropora/types";

import { isPrismaUniqueConstraintViolation } from "../common/prisma-error.util.js";
import type { CreateAquariumMeasurementDto } from "./dto/aquarium-measurement.dto.js";

/**
 * A MÉRÉSI ALKALOM NEM SAJÁT TÁBLA -- A `measuredAt` A TERMÉSZETES KULCSA.
 *
 * Balázs kérése: "egy mérés = egy mérési alkalom, több paraméterrel." A
 * séma (`AquariumMeasurement`, 0 sor élesben, önmagában is meglévő) ezt
 * DENORMALIZÁLTAN tárolja: egy alkalom annyi sort ír, ahány paramétert
 * mértek, mindegyik UGYANAZT a `measuredAt`, `measuredById`, `source` és
 * `notes` értéket viszi. Egy külön "alkalom" tábla bevezetése ide plusz
 * egy szintet, plusz egy idegen kulcsot tenne minden meglévő és jövőbeli
 * sorra -- a séma MA is válaszol mindenre, amit ez a kör kér (lista,
 * felvitel, törlés egy alkalomra), tehát ez a bővítés a mérés nélkül
 * spekulatív lenne.
 *
 * AZ ALKALOM AZONOSÍTÓJA A `measuredAt` ISO-ALAKJA. Két alkalom nem
 * eshet egybe ugyanarra az ezredmásodpercre -- ha valaha mégis, az egy
 * MÁSIK, önmagában is mérendő kérdés, nem ennek a körnek a hatóköre.
 */

export interface MeasurementListOptions {
  source?: MeasurementSourceFilter;
  from?: Date;
  to?: Date;
  limit?: number;
  before?: Date;
}

/** The source filter in SQL: the same rule as `matchesMeasurementSource` ("manual" keeps a null source). */
function sourceWhere(
  source: MeasurementSourceFilter | undefined,
): Prisma.AquariumMeasurementWhereInput {
  if (source === "aquawiz") return { source: AQUAWIZ_MEASUREMENT_SOURCE };
  if (source === "manual")
    return {
      OR: [{ source: null }, { source: { not: AQUAWIZ_MEASUREMENT_SOURCE } }],
    };
  return {};
}

function toValues(
  rows: readonly { parameterCode: string; value: Prisma.Decimal }[],
): AquariumMeasurementValue[] {
  return rows.map((row) => ({
    parameterCode: row.parameterCode as AquariumMeasurementParameterCode,
    value: row.value.toNumber(),
  }));
}

function groupIntoOccasions(
  rows: readonly {
    parameterCode: string;
    value: Prisma.Decimal;
    measuredAt: Date;
    measuredById: string | null;
    source: string | null;
    notes: string | null;
  }[],
  measuredByName: (userId: string) => string | undefined,
): AquariumMeasurementOccasion[] {
  const byOccasion = new Map<string, (typeof rows)[number][]>();
  for (const row of rows) {
    const key = row.measuredAt.toISOString();
    const existing = byOccasion.get(key);
    if (existing) existing.push(row);
    else byOccasion.set(key, [row]);
  }
  return [...byOccasion.entries()]
    .map(([id, occasionRows]) => {
      const first = occasionRows[0]!;
      return {
        id,
        measuredAt: id,
        measuredById: first.measuredById ?? undefined,
        measuredByName: first.measuredById
          ? measuredByName(first.measuredById)
          : undefined,
        source: first.source ?? undefined,
        notes: first.notes ?? undefined,
        values: toValues(occasionRows),
      };
    })
    .sort((a, b) => b.measuredAt.localeCompare(a.measuredAt));
}

/**
 * A `created` MEZŐ A PUSH-ÉRTESÍTÉS EGYETLEN VÉDELME AZ ISMÉTELT KÜLDÉS
 * ELLEN.
 *
 * Balázs kérése: "az offline sorból később beérkező mérés is ugyanígy
 * értesít (egyszer, az idempotencia-kulcs szerint)." Ha a hívó csak az
 * `AquariumMeasurementOccasion`-t kapná vissza, a szolgáltatás-réteg NEM
 * tudná megkülönböztetni a "most jött létre" és a "már létezett, a kulcs
 * miatt visszaadtuk" esetet -- egy megismételt kérés (retry) tehát
 * MÁSODSZOR is push-ot küldene. Lásd `aquarium-measurements.service.ts`
 * `create()`-jét, ahol ez a mező dönt.
 */
export interface AquariumMeasurementCreateResult {
  occasion: AquariumMeasurementOccasion;
  created: boolean;
}

/**
 * A `measuredAt` A NEVEZŐ, ÉS EZ A HÁROM HELYEN VISSZATÉRŐ ÜZENET, hogy egy
 * kliens ne kapjon két különböző szöveget ugyanarra az ütközésre attól
 * függően, hogy a normál előzetes keresés vagy a versenyhelyzeti egyedi
 * index-hiba fogta meg.
 */
const OCCASION_CONFLICT_MESSAGE =
  "Erre az időpontra már van rögzített mérés ennél az akváriumnál. Válassz másik időpontot.";

@Injectable()
export class AquariumMeasurementsRepository {
  /**
   * D3 of the measurement report (2026-10-08): the aquarium's ICP reports
   * whose day falls in the window, with their results. The day is the
   * sampling day, or the upload day when there is none (`pickIcpReport`
   * chooses the latest; barracuda's review, #1640).
   */
  async icpReportsIn(aquariumId: string, from: Date, to: Date) {
    return prisma.icpReport.findMany({
      where: {
        aquariumId,
        // an organic report has no element values: it must never stand in the inorganic one's place in the customer's PDF
        kind: "INORGANIC",
        OR: [
          { sampledAt: { gte: from, lte: to } },
          { sampledAt: null, createdAt: { gte: from, lte: to } },
        ],
      },
      select: {
        laboratoryCode: true,
        sampledAt: true,
        createdAt: true,
        results: {
          // the aquarium's own water only: the reverse-osmosis sample of the same report shares the element codes and must not
          // show up next to the tank's values
          where: { sampleKind: "TANK" },
          orderBy: { elementCode: "asc" },
          select: {
            elementCode: true,
            value: true,
            unit: true,
            minimum: true,
            maximum: true,
            target: true,
            trend: true,
            labRating: true,
          },
        },
      },
    });
  }

  /**
   * THE LIST, OPTIONALLY NARROWED AND PAGED ON THE SERVER (task os-meresnaplo-lapozas; plan agents/nautilus/atadas/meresnaplo-lapozas-terv.md,
   * barracuda 70742). With NO option it is today's query and today's answer, so an old mobile build and the partner portal are unchanged.
   *   - `source`: "manual" is every row that is not the AquaWiz import's (a null source included), "aquawiz" only those;
   *   - `from` / `to`: the `measuredAt` range, inclusive; `before`: exclusive, the previous page's cursor;
   *   - `limit`: a page of OCCASIONS, not rows. First the `limit + 1` newest distinct `measuredAt` (the occasion's id; the unique index
   *     (aquariumId, measuredAt, parameterCode) serves it), then the page's rows by the RANGE between its newest and oldest moment (no
   *     id list), with the same source filter. `nextBefore` is the page's oldest moment when there is more, null when not.
   * The internal callers (PDF, xlsx, recommendation) call it with no option and keep the full list.
   */
  async list(
    aquariumId: string,
    options: MeasurementListOptions = {},
  ): Promise<AquariumMeasurementListResponse> {
    const where: Prisma.AquariumMeasurementWhereInput = {
      aquariumId,
      ...sourceWhere(options.source),
      ...(options.from || options.to || options.before
        ? {
            measuredAt: {
              ...(options.from ? { gte: options.from } : {}),
              ...(options.to ? { lte: options.to } : {}),
              ...(options.before ? { lt: options.before } : {}),
            },
          }
        : {}),
    };
    let rowsWhere = where;
    let nextBefore: string | null | undefined;
    if (options.limit !== undefined) {
      const keys = await prisma.aquariumMeasurement.groupBy({
        by: ["measuredAt"],
        where,
        orderBy: { measuredAt: "desc" },
        take: options.limit + 1,
      });
      const page = keys.slice(0, options.limit);
      if (page.length === 0) return { occasions: [], nextBefore: null };
      const newest = page[0]!.measuredAt;
      const oldest = page[page.length - 1]!.measuredAt;
      nextBefore = keys.length > options.limit ? oldest.toISOString() : null;
      rowsWhere = { ...where, measuredAt: { gte: oldest, lte: newest } };
    }
    const rows = await prisma.aquariumMeasurement.findMany({
      where: rowsWhere,
      orderBy: [{ measuredAt: "desc" }, { createdAt: "asc" }],
    });
    const measuredByIds = [
      ...new Set(
        rows.flatMap((row) => (row.measuredById ? [row.measuredById] : [])),
      ),
    ];
    const users =
      measuredByIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: measuredByIds } },
            select: { id: true, displayName: true },
          })
        : [];
    const nameById = new Map(users.map((u) => [u.id, u.displayName]));
    const releases = await prisma.aquariumMeasurementRelease.findMany({
      where: { aquariumId },
      select: { measuredAt: true, releasedAt: true },
    });
    const releasedAt = new Map(
      releases.map((r) => [r.measuredAt.toISOString(), r.releasedAt]),
    );
    const occasions = groupIntoOccasions(rows, (id) => nameById.get(id)).map(
      (occasion) => {
        const released = releasedAt.get(occasion.id);
        return released
          ? { ...occasion, releasedAt: released.toISOString() }
          : occasion;
      },
    );
    // the cursor key only when a page was asked for: without a limit the answer keeps today's shape exactly
    return nextBefore === undefined ? { occasions } : { occasions, nextBefore };
  }

  /**
   * EACH PARAMETER'S MOST RECENT VALUE, whatever its source (the calculators' input; plan, point 2). A paged list may hold nothing but
   * AquaWiz KH and pH; this answers the calcium and the magnesium too. The newest moment per parameter by `groupBy` (the index
   * (aquariumId, parameterCode, measuredAt) serves it), then those rows.
   */
  async latest(aquariumId: string): Promise<AquariumMeasurementLatestResponse> {
    const newest = await prisma.aquariumMeasurement.groupBy({
      by: ["parameterCode"],
      where: { aquariumId },
      _max: { measuredAt: true },
    });
    const keys = newest.flatMap((g) =>
      g._max.measuredAt
        ? [{ parameterCode: g.parameterCode, measuredAt: g._max.measuredAt }]
        : [],
    );
    if (keys.length === 0) return { values: [] };
    const rows = await prisma.aquariumMeasurement.findMany({
      where: { aquariumId, OR: keys },
      select: {
        parameterCode: true,
        value: true,
        measuredAt: true,
        source: true,
      },
      orderBy: { parameterCode: "asc" },
    });
    return {
      values: rows.map((row) => ({
        parameterCode: row.parameterCode as AquariumMeasurementParameterCode,
        value: row.value.toNumber(),
        measuredAt: row.measuredAt.toISOString(),
        ...(row.source ? { source: row.source } : {}),
      })),
    };
  }

  /**
   * THE RELEASE OF A SHOP OCCASION TO THE CUSTOMER'S REEFCLUB (ReefClub plan
   * v6.1, 3.5; slice 5). Idempotent on the (aquarium, moment) unique index:
   * the second call returns the first release with `created: false`, so the
   * caller sends the e-mail once. Two calls at the same moment: the loser's
   * insert meets the index and reads the winner's row.
   */
  async release(
    aquariumId: string,
    measuredAt: Date,
    actorUserId: string,
  ): Promise<{ releasedAt: Date; created: boolean }> {
    const existing = await prisma.aquariumMeasurementRelease.findUnique({
      where: { aquariumId_measuredAt: { aquariumId, measuredAt } },
      select: { releasedAt: true },
    });
    if (existing) return { releasedAt: existing.releasedAt, created: false };
    try {
      const created = await prisma.aquariumMeasurementRelease.create({
        data: { aquariumId, measuredAt, releasedById: actorUserId },
        select: { releasedAt: true },
      });
      return { releasedAt: created.releasedAt, created: true };
    } catch (error) {
      if (!isPrismaUniqueConstraintViolation(error, "measuredAt")) throw error;
      const winner = await prisma.aquariumMeasurementRelease.findUniqueOrThrow({
        where: { aquariumId_measuredAt: { aquariumId, measuredAt } },
        select: { releasedAt: true },
      });
      return { releasedAt: winner.releasedAt, created: false };
    }
  }

  async isReleased(aquariumId: string, measuredAt: Date): Promise<boolean> {
    const row = await prisma.aquariumMeasurementRelease.findUnique({
      where: { aquariumId_measuredAt: { aquariumId, measuredAt } },
      select: { id: true },
    });
    return row !== null;
  }

  async byClientOperationId(
    aquariumId: string,
    clientOperationId: string,
  ): Promise<AquariumMeasurementOccasion | null> {
    const rows = await prisma.aquariumMeasurement.findMany({
      where: { aquariumId, clientOperationId },
    });
    if (rows.length === 0) return null;
    const measuredById = rows[0]!.measuredById;
    const user = measuredById
      ? await prisma.user.findUnique({
          where: { id: measuredById },
          select: { displayName: true },
        })
      : null;
    const occasions = groupIntoOccasions(rows, () => user?.displayName);
    return occasions[0] ?? null;
  }

  /**
   * A KLIENS-KULCS VÉDELME KÉTRÉTEGŰ, UGYANÚGY, MINT AZ AKVÁRIUM SAJÁT
   * `create()`-JÉNÉL: keresés a beszúrás előtt (a rendes eset), és egy
   * `catch`-ág az egyedi index ütközésére (a versenyhelyzet). Lásd
   * `aquariums.repository.ts` fejlécét.
   */
  async create(
    aquariumId: string,
    input: CreateAquariumMeasurementDto,
    // null: no colleague recorded this (an unattended source, `recordFromIntegration`): `measuredById` and the domain event's actor stay empty
    actorUserId: string | null,
    /**
     * RECORDED (default): a colleague saved it, and the dashboard's activity list shows it. IMPORTED: an unattended source wrote it; the
     * event is `aquarium-measurement.imported`, which no list of human activity reads.
     */
    origin: "RECORDED" | "IMPORTED" = "RECORDED",
  ): Promise<AquariumMeasurementCreateResult> {
    if (input.clientOperationId) {
      const existing = await this.byClientOperationId(
        aquariumId,
        input.clientOperationId,
      );
      if (existing) return { occasion: existing, created: false };
    }

    const measuredAt = input.measuredAt
      ? new Date(input.measuredAt)
      : new Date();
    const source = input.source?.trim() || null;
    const notes = input.notes?.trim() || null;

    /**
     * AZ ELŐZETES KERESÉS -- A RENDES ESET. Az alkalom azonosítója a
     * `measuredAt` (lásd a fájl fejlécét), tehát ha ezen az akváriumon már
     * áll sor pontosan ugyanazzal az időponttal, egy újabb beszúrás nem egy
     * ÚJ alkalmat hozna létre, hanem ÉSZREVÉTLENÜL beleolvadna a meglévőbe a
     * listázásnál. Ezt a `clientOperationId`-s keresés fentebb NEM fogja
     * meg: az csak a SAJÁT kulcsú ismétlést szűri, ez pedig egy MÁSIK
     * alkalommal való ütközést.
     */
    const collision = await prisma.aquariumMeasurement.findFirst({
      where: { aquariumId, measuredAt },
      select: { id: true },
    });
    if (collision) throw new ConflictException(OCCASION_CONFLICT_MESSAGE);

    try {
      const created = await prisma.$transaction(async (tx) => {
        const rows = [];
        for (const entry of input.values) {
          const parameter = aquariumMeasurementParameter(
            entry.parameterCode as AquariumMeasurementParameterCode,
          );
          const row = await tx.aquariumMeasurement.create({
            data: {
              aquariumId,
              parameterCode: entry.parameterCode,
              value: entry.value,
              unit: parameter.unit,
              measuredAt,
              measuredById: actorUserId,
              source,
              notes,
              clientOperationId: input.clientOperationId ?? null,
            },
          });
          rows.push(row);
          /**
           * A DOMÉN-ESEMÉNY PARAMÉTERENKÉNT EGY -- a megosztott
           * `AquariumMeasurementRecorded` szerződés (`domain-events.ts`)
           * ezt a szemcsézettséget rögzíti előre (payload:
           * `{measurementId, parameterCode, value, unit}`, egyes számban).
           */
          await tx.domainEvent.create({
            data: {
              id: randomUUID(),
              eventType:
                origin === "IMPORTED"
                  ? "aquarium-measurement.imported"
                  : "aquarium-measurement.recorded",
              aggregateType: "Aquarium",
              aggregateId: aquariumId,
              actorUserId,
              payload: {
                measurementId: row.id,
                parameterCode: row.parameterCode,
                value: row.value.toString(),
                unit: row.unit,
                ...(origin === "IMPORTED" ? { source: row.source ?? "" } : {}),
              },
              occurredAt: new Date(),
              schemaVersion: 1,
            },
          });
        }
        return rows;
      });

      const actor = actorUserId
        ? await prisma.user.findUnique({
            where: { id: actorUserId },
            select: { displayName: true },
          })
        : null;
      const occasion = groupIntoOccasions(
        created,
        () => actor?.displayName,
      )[0]!;
      return { occasion, created: true };
    } catch (error) {
      if (
        input.clientOperationId &&
        isPrismaUniqueConstraintViolation(error, "clientOperationId")
      ) {
        const existing = await this.byClientOperationId(
          aquariumId,
          input.clientOperationId,
        );
        if (existing) return { occasion: existing, created: false };
      }
      /**
       * A VERSENYHELYZET -- KÉT PÁRHUZAMOS KÉRÉS, EGYIK SEM LÁTTA MÉG A
       * MÁSIKAT a fenti előzetes keresésnél. Az `@@unique([aquariumId,
       * measuredAt, parameterCode])` (séma) ilyenkor a beszúrásnál bukik el,
       * és ugyanazt az üzenetet adjuk, mint a normál esetben.
       */
      if (isPrismaUniqueConstraintViolation(error, "measuredAt"))
        throw new ConflictException(OCCASION_CONFLICT_MESSAGE);
      throw error;
    }
  }

  /**
   * EGY TELJES MÉRÉSI ALKALOM TÖRLÉSE -- MINDEN PARAMÉTERÉVEL EGYÜTT.
   *
   * Balázs kérése: "egy mérési alkalom törölhető (megerősítéssel),
   * szerkesztés nincs". A `measuredAt` a kulcs -- lásd a fájl fejlécét.
   */
  /**
   * Az alkalom a hozzá tartozó termékajánlást is viszi, ugyanabban a
   * tranzakcióban (2b3983e1): a mérés hibás volt, az ajánlás rá épült.
   */
  async delete(aquariumId: string, measuredAt: string): Promise<number> {
    const at = new Date(measuredAt);
    const [result] = await prisma.$transaction([
      prisma.aquariumMeasurement.deleteMany({
        where: { aquariumId, measuredAt: at },
      }),
      prisma.aquariumMeasurementRecommendation.deleteMany({
        where: { aquariumId, measuredAt: at },
      }),
    ]);
    return result.count;
  }
}

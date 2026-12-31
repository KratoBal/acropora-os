import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";

export interface NotificationAttempt {
  userId: string;
  delivered: boolean;
  /**
   * A KULDO SAJAT SZAVA AZ ELUTASITASRA, vagy a mi helyi indokunk. Sikernel
   * hianyzik.
   *
   * 2026-09-21-IG EZ A SOR „Apple's own word"-ot mondott, es akkor igaz volt:
   * egy kuldo ut letezett. Ma ketto van, tehat ide a Google `UNREGISTERED` vagy
   * `SENDER_ID_MISMATCH` szava is bekerulhet.
   */
  reason?: string;
  /** Whether the device was dropped as a result. */
  retired?: boolean;
  /**
   * AMI ITT NINCS, ES KIMONDVA JOBB, MINT HALLGATVA: a PLATFORM.
   *
   * Egy felhasznalonak lehet iPhone-ja ES androidos keszuleke is; ilyenkor ket
   * `attempt` all ugyanazzal a `userId`-val, es a naplobol nem derul ki,
   * melyik keszulekrol van szo. A megkulonboztetes uj mezot kivanna a naplo
   * tablajan -- az mar sema-valtozas, es nem ennek a kartyanak a targya.
   */
}

export interface NotificationOutcome {
  worksheetId: string;
  attempts: NotificationAttempt[];
}

/** Ugyanaz a kimenetel, hibajegyre. */
export interface ServiceJobNotificationOutcome {
  serviceJobId: string;
  attempts: NotificationAttempt[];
}

/** Ugyanaz a kimenetel, anyagigenyre. */
export interface MaterialRequestNotificationOutcome {
  materialRequestId: string;
  attempts: NotificationAttempt[];
}

/** Ugyanaz a kimenetel, egy webshop rendelés beérkezett előre utalására. */
export interface WebshopTransferNotificationOutcome {
  orderId: string;
  attempts: NotificationAttempt[];
}

/** Ugyanaz a kimenetel, vizmeresre -- az aggregatum az AKVARIUM, nem a
 * mereskent felvitt sorok, mert egy mereesi alkalom tobb sort ir. */
export interface AquariumMeasurementNotificationOutcome {
  aquariumId: string;
  attempts: NotificationAttempt[];
}

/**
 * What an access notice is about: a row of the audit log, told to the admins; the same row, told to the person whose account it is; an account
 * or a key of the webshop.
 */
export interface AccessSubject {
  type: "AuditLog" | "AuditLogConcerned" | "WebshopAccess";
  id: string;
}

/**
 * Writes down who was reached and who was not.
 *
 * A log line is enough while somebody is watching the process; this is for
 * the question asked a day later - "did the technician get it?" - which a
 * rotated log file cannot answer. `DomainEvent` is where this system already
 * records what happened, so the answer lives with the rest of the history of
 * the worksheet rather than in a table of its own.
 *
 * NO DEVICE TOKEN IS STORED HERE. A token is a credential for reaching
 * somebody's phone; the colleague's id answers the question just as well, and
 * an event row is read by more people than the device table is.
 */
@Injectable()
export class NotificationLogRepository extends Repository {
  constructor() {
    super(prisma);
  }

  async recordWorksheetAssignment(outcome: NotificationOutcome): Promise<void> {
    await this.record({
      eventType: "worksheet.assignment.notified",
      aggregateType: "Worksheet",
      aggregateId: outcome.worksheetId,
      attempts: outcome.attempts,
    });
  }

  /**
   * UGYANAZ A KERDES, HIBAJEGYRE -- ES KULON ESEMENY-TIPUSSAL.
   *
   * Nem ugyanaz a sor mas azonositoval: a `DomainEvent` a MAGA aggregatuma
   * szerint kereshető, es egy "worksheet.assignment.notified" tipusu sor egy
   * hibajegy azonositojaval a napló olvasójat vinne felre -- a munkalapok
   * esemenyeit kerdezve egy jegy-esemenyt kapna vissza.
   */
  async recordServiceJobAssignment(
    outcome: ServiceJobNotificationOutcome,
  ): Promise<void> {
    await this.record({
      eventType: "serviceJob.assignment.notified",
      aggregateType: "ServiceJob",
      aggregateId: outcome.serviceJobId,
      attempts: outcome.attempts,
    });
  }

  /** Ugyanaz a kimenetel, vizmeresre -- az aggregatum az AKVARIUM. */
  async recordAquariumMeasurement(
    outcome: AquariumMeasurementNotificationOutcome,
  ): Promise<void> {
    await this.record({
      eventType: "aquarium.measurement.notified",
      aggregateType: "Aquarium",
      aggregateId: outcome.aquariumId,
      attempts: outcome.attempts,
    });
  }

  /**
   * The release e-mail of a shop measurement to the linked ReefClub accounts
   * (ReefClub slice 5). The `userId` of an attempt is the ACCOUNT's id here,
   * not a colleague's: the payload field keeps its name for one reader.
   */
  async recordReefClubRelease(input: {
    aquariumId: string;
    attempts: NotificationAttempt[];
  }): Promise<void> {
    await this.record({
      eventType: "reefclub.release.notified",
      aggregateType: "Aquarium",
      aggregateId: input.aquariumId,
      attempts: input.attempts,
    });
  }

  /** The notice of a new shop link to the customer; `userId` is the customer's id. */
  async recordReefClubLinkNotice(input: {
    linkId: string;
    attempts: NotificationAttempt[];
  }): Promise<void> {
    await this.record({
      eventType: "reefclub.link.notified",
      aggregateType: "ReefClubCustomerLink",
      aggregateId: input.linkId,
      attempts: input.attempts,
    });
  }

  /** Ugyanaz a kimenetel, anyagigenyre -- lasd a fenti ket metodus fejleceit. */
  async recordMaterialRequestCreated(
    outcome: MaterialRequestNotificationOutcome,
  ): Promise<void> {
    await this.record({
      eventType: "materialRequest.created.notified",
      aggregateType: "MaterialRequest",
      aggregateId: outcome.materialRequestId,
      attempts: outcome.attempts,
    });
  }

  /** Az előre utalás megjött (bb3a6bd5): az aggregátum a webshop rendelés. */
  async recordWebshopTransferReceived(
    outcome: WebshopTransferNotificationOutcome,
  ): Promise<void> {
    await this.record({
      eventType: "webshopOrder.transferReceived.notified",
      aggregateType: "WebshopOrder",
      aggregateId: outcome.orderId,
      attempts: outcome.attempts,
    });
  }

  /** Kulon esemeny-tipus, ugyanazon okbol, mint fent: kulon aggregatum. */
  async recordMaterialRequestReceived(
    outcome: MaterialRequestNotificationOutcome,
  ): Promise<void> {
    await this.record({
      eventType: "materialRequest.received.notified",
      aggregateType: "MaterialRequest",
      aggregateId: outcome.materialRequestId,
      attempts: outcome.attempts,
    });
  }

  /** V2: `materialRequest.claimed|assigned|ordered|cancelled.notified`, the same shape. */
  async recordMaterialRequestStep(
    step: "claimed" | "assigned" | "ordered" | "cancelled",
    outcome: MaterialRequestNotificationOutcome,
  ): Promise<void> {
    await this.record({
      eventType: `materialRequest.${step}.notified`,
      aggregateType: "MaterialRequest",
      aggregateId: outcome.materialRequestId,
      attempts: outcome.attempts,
    });
  }

  /**
   * A KOZOS TORZS. A ket bejegyzes alakja beture azonos, es ez SZANDEKOS: aki a
   * munkalap-ertesitesek naplojat olvasni tudja, a jegyet is tudja, atirás
   * nelkul. Egy masodik alak ugyanarra a tenyre csak azt jelentene, hogy az
   * egyik olvasot elfelejtettuk karbantartani.
   */
  /** Az Üzenetek modul pushja (kártya 51d7aba0): üzenetenként egy bejegyzés, szöveg nélkül. */
  recordNewMessage(outcome: {
    messageId: string;
    attempts: NotificationAttempt[];
  }) {
    return this.record({
      eventType: "message.created.notified",
      aggregateType: "Message",
      aggregateId: outcome.messageId,
      attempts: outcome.attempts,
    });
  }

  recordServiceDraftsArrived(outcome: {
    mailId: string;
    attempts: NotificationAttempt[];
  }) {
    return this.record({
      eventType: "serviceDraft.arrived.notified",
      aggregateType: "ServiceDraftMail",
      aggregateId: outcome.mailId,
      attempts: outcome.attempts,
    });
  }

  /**
   * A NYEREMENYJATEK HETI JELZESE (task t-20261205-jatek-heti-jelzes): egy bejegyzes jelzesenkent, az aggregatum a kerdes. Az esemeny-tipus
   * hordozza az esetet (`game.weekNotice.PRIZE_MISSING.notified`, `...DRAW_DUE...`), mert ugyanarra a kerdesre a ket eset kulon jelzes.
   */
  recordGameWeekNotice(outcome: {
    questionId: string;
    kind: "PRIZE_MISSING" | "DRAW_DUE" | "REVIEW_DUE";
    attempts: NotificationAttempt[];
  }) {
    return this.record({
      eventType: `game.weekNotice.${outcome.kind}.notified`,
      aggregateType: "GameQuestion",
      aggregateId: outcome.questionId,
      attempts: outcome.attempts,
    });
  }

  /**
   * MEGKAPTA-E MAR VALAKI EZT A JELZEST: igen, ha van olyan naplosor, amelyiknek `deliveredTo` listaja nem ures. Egy sor, ami CSAK hibat
   * tartalmaz (minden eszkoz elutasitotta), nem szamit kezbesitettnek: azt a kovetkezo futas ujraprobalja.
   */
  async gameWeekNoticeDelivered(
    questionId: string,
    kind: "PRIZE_MISSING" | "DRAW_DUE" | "REVIEW_DUE",
  ): Promise<boolean> {
    const rows = await this.database.domainEvent.findMany({
      where: {
        eventType: `game.weekNotice.${kind}.notified`,
        aggregateType: "GameQuestion",
        aggregateId: questionId,
      },
      select: { payload: true },
    });
    return rows.some((row) => {
      const payload = row.payload as { deliveredTo?: unknown } | null;
      return (
        Array.isArray(payload?.deliveredTo) && payload.deliveredTo.length > 0
      );
    });
  }

  /**
   * A BESZERZES EMLEKEZTETOJE (beszerzes-s4): egy bejegyzes jelzesenkent, az aggregatum a TETEL, az esemeny-tipus a jelzes
   * fajtaja (`sourcingItem.OVERDUE.notified`, `...STALE...`), a `cycle` pedig az, amire szolt (a varhato nap, vagy az ar
   * megadasanak pillanata). Egy push tobb jelzest is vihet: mindegyik a sajat sorat kapja, ugyanazzal a kimenetellel.
   */
  async recordSourcingReminders(outcome: {
    reminders: readonly {
      itemId: string;
      kind: "OVERDUE" | "STALE";
      cycle: string;
    }[];
    attempts: NotificationAttempt[];
  }): Promise<void> {
    for (const reminder of outcome.reminders)
      await this.record({
        eventType: `sourcingItem.${reminder.kind}.notified`,
        aggregateType: "SourcingRequestItem",
        aggregateId: reminder.itemId,
        attempts: outcome.attempts,
        extra: { cycle: reminder.cycle },
      });
  }

  /**
   * MELYIK JELZEST KAPTA MEG MAR A FELELOS: a kulcs (`tetel|fajta|ciklus`) benne van, ha van olyan naplosora, amelyiknek
   * `deliveredTo` listaja nem ures. Ugyanaz a szabaly, mint a nyeremenyjateknal: a csak hibat tartalmazo sor nem szamit,
   * azt a kovetkezo kor ujraprobalja.
   */
  async sourcingRemindersTold(
    itemIds: readonly string[],
  ): Promise<Set<string>> {
    const told = new Set<string>();
    if (itemIds.length === 0) return told;
    const rows = await this.database.domainEvent.findMany({
      where: {
        eventType: {
          in: ["sourcingItem.OVERDUE.notified", "sourcingItem.STALE.notified"],
        },
        aggregateType: "SourcingRequestItem",
        aggregateId: { in: [...itemIds] },
      },
      select: { eventType: true, aggregateId: true, payload: true },
    });
    for (const row of rows) {
      const payload = row.payload as {
        deliveredTo?: unknown;
        cycle?: unknown;
      } | null;
      if (
        !Array.isArray(payload?.deliveredTo) ||
        payload.deliveredTo.length === 0 ||
        typeof payload.cycle !== "string"
      )
        continue;
      const kind = row.eventType.split(".")[1];
      told.add(`${row.aggregateId}|${kind}|${payload.cycle}`);
    }
    return told;
  }

  /** WHO HAS WHAT ACCESS (`account-changes/`): one row per subject, also when one notice carried several. A mail is written down like a push. */
  async recordAccessNotice(outcome: {
    subjects: readonly AccessSubject[];
    channel: "push" | "mail";
    attempts: NotificationAttempt[];
  }): Promise<void> {
    for (const { type, id } of outcome.subjects)
      await this.record({
        eventType: "access.changed.notified",
        aggregateType: type,
        aggregateId: id,
        attempts: outcome.attempts,
        extra: { channel: outcome.channel },
      });
  }

  /** When the watch of the accesses first ran here: written once, the earliest row counts. What is older is history to it. */
  async accessWatchStartedAt(now: Date): Promise<Date> {
    const eventType = "access.watch.started";
    const first = await this.database.domainEvent.findFirst({
      where: { eventType },
      orderBy: { occurredAt: "asc" },
      select: { occurredAt: true },
    });
    if (first) return first.occurredAt;
    await this.database.domainEvent.create({
      data: {
        id: randomUUID(),
        eventType,
        aggregateType: "AccessWatch",
        aggregateId: "accounts",
        payload: {},
        occurredAt: now,
      },
    });
    return now;
  }

  /** Which of these somebody has been told about: a row that holds only failures does not count, as at the game's notice. */
  async accessNoticesTold(
    type: AccessSubject["type"],
    ids: readonly string[],
  ): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.database.domainEvent.findMany({
      where: {
        eventType: "access.changed.notified",
        aggregateType: type,
        aggregateId: { in: [...ids] },
      },
      select: { aggregateId: true, payload: true },
    });
    return new Set(
      rows
        .filter((row) => {
          const payload = row.payload as { deliveredTo?: unknown } | null;
          return (
            Array.isArray(payload?.deliveredTo) &&
            payload.deliveredTo.length > 0
          );
        })
        .map((row) => row.aggregateId),
    );
  }

  private async record(input: {
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    attempts: NotificationAttempt[];
    /** more fields of the payload, next to who was reached (no personal data) */
    extra?: Prisma.JsonObject;
  }): Promise<void> {
    if (input.attempts.length === 0) return;

    const delivered = input.attempts.filter((attempt) => attempt.delivered);
    const failed = input.attempts.filter((attempt) => !attempt.delivered);

    await this.database.domainEvent.create({
      data: {
        id: randomUUID(),
        eventType: input.eventType,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        occurredAt: new Date(),
        schemaVersion: 1,
        payload: {
          ...input.extra,
          deliveredTo: delivered.map((attempt) => attempt.userId),
          failed: failed.map((attempt) => ({
            userId: attempt.userId,
            reason: attempt.reason ?? "unknown",
            retiredDevice: attempt.retired ?? false,
          })),
        } satisfies Prisma.JsonObject,
      },
    });
  }
}

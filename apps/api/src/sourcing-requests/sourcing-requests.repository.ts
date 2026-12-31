import { Injectable } from "@nestjs/common";
import { Prisma, Repository, prisma } from "@acropora/database";
import {
  INTERNAL_ROLES,
  PERMISSIONS,
  SOURCING_ITEM_CLOSED_STATUSES,
  SOURCING_ITEM_WAITING_STATUSES,
  SOURCING_PRICE_GIVEN_STALE_DAYS,
  SOURCING_TURNS,
  isSourcingItemOverdue,
  isSourcingItemStale,
  isSourcingRequestOpen,
  personDisplayName,
  type SourcingItemStatus,
  type SourcingLostReason,
  type SourcingPerson,
  type SourcingRequestChannel,
  type SourcingRequestDetail,
  type SourcingRequestItemView,
  type SourcingRequestLogEntry,
  type SourcingRequestLogKind,
  type SourcingRequestPage,
  type SourcingRequestSummary,
  type SourcingTurn,
  type SourcingTurnCounts,
  sourcingItemTurn,
  sourcingMergeProblem,
  sourcingRequestTurn,
  sourcingStatusesOfTurn,
} from "@acropora/types";

import { usersWithPermissionWhere } from "../auth/permission-holders.js";
import {
  sourcingReminderSubject,
  type SourcingReminderCandidate,
} from "./sourcing-reminder.rules.js";

/** One page of the list. */
export const SOURCING_PAGE_SIZE = 50;

export interface SourcingItemData {
  productId: string | null;
  description: string | null;
  species: string | null;
  size: string | null;
  quantity: number;
  supplierId: string | null;
  supplierName: string | null;
  purchasePrice: number | null;
  quotedPrice: number | null;
  /** `YYYY-MM-DD` */
  expectedArrivalOn: string | null;
}

export interface SourcingHeaderData {
  customerId: string | null;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  channel: SourcingRequestChannel;
  receivedAt: Date;
  ownerId: string | null;
  note: string | null;
}

export interface SourcingListFilter {
  /** whose turn it is: the request's most urgent item (`sourcingRequestTurn`) */
  turn?: SourcingTurn;
  /** `true`: a request with an overdue or a stale item; `false`: one without */
  attention?: boolean;
  /** `true`: only requests with an open item; `false`: only closed ones; absent: both */
  open?: boolean;
  /** a request with at least one item in this status */
  status?: SourcingItemStatus;
  channel?: SourcingRequestChannel;
  ownerId?: string;
  /** a request with at least one overdue item (`today` is the shop's day) */
  overdue?: boolean;
  q?: string;
  cursor?: string;
}

/** The item fields an edit may change, by name: the log records which ones changed, not their values. */
export type SourcingItemPatch = Partial<SourcingItemData>;

/** The other side changed the item first: the caller answers 409. */
export class SourcingItemRaceLost extends Error {}

/** A merge the rule refuses (`sourcingMergeProblem`), or an item that is not on this request; nothing was written. */
export class SourcingMergeRefused extends Error {
  constructor(
    message: string,
    readonly notFound = false,
  ) {
    super(message);
  }
}

const person = (
  user: { id: string; displayName: string; nickname: string | null } | null,
): SourcingPerson | null =>
  user ? { id: user.id, name: personDisplayName(user) } : null;

const userSelect = {
  select: { id: true, displayName: true, nickname: true },
} as const;

const itemInclude = {
  product: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true } },
} as const;

const summaryInclude = {
  customer: { select: { id: true, displayName: true } },
  owner: userSelect,
  items: { include: itemInclude, orderBy: { position: "asc" } },
} as const satisfies Prisma.SourcingRequestInclude;

const detailInclude = {
  ...summaryInclude,
  createdBy: userSelect,
  log: {
    include: { actor: userSelect },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.SourcingRequestInclude;

type SummaryRow = Prisma.SourcingRequestGetPayload<{
  include: typeof summaryInclude;
}>;
type DetailRow = Prisma.SourcingRequestGetPayload<{
  include: typeof detailInclude;
}>;
type ItemRow = SummaryRow["items"][number];

const day = (value: Date | null) =>
  value ? value.toISOString().slice(0, 10) : null;
const dateColumn = (value: string | null) =>
  value === null ? null : new Date(`${value}T00:00:00.000Z`);
const money = (value: Prisma.Decimal | null) =>
  value === null ? null : value.toNumber();

/** The shop's day (`YYYY-MM-DD`) for the overdue rule and the moment for the stale rule, taken once per request. */
export interface SourcingClock {
  today: string;
  now: Date;
}

function toItem(row: ItemRow, clock: SourcingClock): SourcingRequestItemView {
  const view = {
    id: row.id,
    position: row.position,
    product: row.product,
    description: row.description,
    species: row.species,
    size: row.size,
    quantity: row.quantity,
    supplier: row.supplier,
    supplierName: row.supplierName,
    purchasePrice: money(row.purchasePrice),
    quotedPrice: money(row.quotedPrice),
    expectedArrivalOn: day(row.expectedArrivalOn),
    status: row.status,
    statusChangedAt: row.statusChangedAt.toISOString(),
    lostReason: row.lostReason,
    lostNote: row.lostNote,
  };
  return {
    ...view,
    overdue: isSourcingItemOverdue(view, clock.today),
    stale: isSourcingItemStale(view, clock.now),
  };
}

function toSummary(
  row: SummaryRow,
  clock: SourcingClock,
): SourcingRequestSummary {
  const items = row.items.map((item) => toItem(item, clock));
  return {
    id: row.id,
    customer: row.customer
      ? { id: row.customer.id, name: row.customer.displayName }
      : null,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    contactEmail: row.contactEmail,
    channel: row.channel,
    receivedAt: row.receivedAt.toISOString(),
    owner: person(row.owner),
    note: row.note,
    open: isSourcingRequestOpen(items),
    overdue: items.some((item) => item.overdue),
    turn: sourcingRequestTurn(items.map(sourcingItemTurn)),
    attention: items.some((item) => item.overdue || item.stale),
    items,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toLog(row: DetailRow["log"][number]): SourcingRequestLogEntry {
  const fields =
    row.payload !== null &&
    typeof row.payload === "object" &&
    !Array.isArray(row.payload) &&
    Array.isArray((row.payload as { fields?: unknown }).fields)
      ? ((row.payload as { fields: unknown[] }).fields.filter(
          (field) => typeof field === "string",
        ) as string[])
      : null;
  return {
    id: row.id,
    kind: row.kind,
    itemId: row.itemId,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    channel: row.channel,
    text: row.text,
    changedFields: fields,
    actor: person(row.actor),
    createdAt: row.createdAt.toISOString(),
  };
}

function itemColumns(data: SourcingItemPatch) {
  return {
    ...(data.productId !== undefined ? { productId: data.productId } : {}),
    ...(data.description !== undefined
      ? { description: data.description }
      : {}),
    ...(data.species !== undefined ? { species: data.species } : {}),
    ...(data.size !== undefined ? { size: data.size } : {}),
    ...(data.quantity !== undefined ? { quantity: data.quantity } : {}),
    ...(data.supplierId !== undefined ? { supplierId: data.supplierId } : {}),
    ...(data.supplierName !== undefined
      ? { supplierName: data.supplierName }
      : {}),
    ...(data.purchasePrice !== undefined
      ? { purchasePrice: data.purchasePrice }
      : {}),
    ...(data.quotedPrice !== undefined
      ? { quotedPrice: data.quotedPrice }
      : {}),
    ...(data.expectedArrivalOn !== undefined
      ? { expectedArrivalOn: dateColumn(data.expectedArrivalOn) }
      : {}),
  };
}

/**
 * THE LIST'S FILTER, as one `where`: every condition on the items is "at least one item" (`some`), so a request with
 * three items shows under each of their statuses. "Closed" is "every item closed" (`every`): a request has at least one
 * item (the create requires it, there is no item delete), so `every` is never true of an empty list here.
 */
/** An overdue item, as a `where`: the same rule as `isSourcingItemOverdue`. */
function overdueItem(
  clock: SourcingClock,
): Prisma.SourcingRequestItemWhereInput {
  return {
    status: { in: [...SOURCING_ITEM_WAITING_STATUSES] },
    expectedArrivalOn: { lt: dateColumn(clock.today)! },
  };
}

/** A stale item, as a `where`: the same rule as `isSourcingItemStale` (`>=` the days there, `lte` the moment here). */
function staleItem(clock: SourcingClock): Prisma.SourcingRequestItemWhereInput {
  return {
    status: "PRICE_GIVEN",
    statusChangedAt: {
      lte: new Date(
        clock.now.getTime() -
          SOURCING_PRICE_GIVEN_STALE_DAYS * 24 * 60 * 60 * 1000,
      ),
    },
  };
}

function attentionItem(
  clock: SourcingClock,
): Prisma.SourcingRequestItemWhereInput {
  return { OR: [overdueItem(clock), staleItem(clock)] };
}

/** An item whose turn is `turn`, the same rule as `sourcingItemTurn`: an overdue or stale item is MINE whatever its status. */
function itemOfTurn(
  turn: SourcingTurn,
  clock: SourcingClock,
): Prisma.SourcingRequestItemWhereInput {
  const status = { status: { in: sourcingStatusesOfTurn(turn) } };
  return turn === "MINE" ? { OR: [status, attentionItem(clock)] } : status;
}

/**
 * A REQUEST WHOSE TURN IS `turn`, the same rule as `sourcingRequestTurn`: it has an item of that turn and none of a more
 * urgent one. CLOSED needs no item of the three open turns, which with at least one item is "every item closed".
 */
export function sourcingTurnWhere(
  turn: SourcingTurn,
  clock: SourcingClock,
): Prisma.SourcingRequestWhereInput {
  const urgent = SOURCING_TURNS.slice(0, SOURCING_TURNS.indexOf(turn));
  return {
    AND: [
      ...urgent.map((more) => ({
        NOT: { items: { some: itemOfTurn(more, clock) } },
      })),
      turn === "CLOSED"
        ? {
            items: {
              every: { status: { in: [...SOURCING_ITEM_CLOSED_STATUSES] } },
            },
          }
        : { items: { some: itemOfTurn(turn, clock) } },
    ],
  };
}

export function sourcingListWhere(
  filter: SourcingListFilter,
  clock: SourcingClock,
): Prisma.SourcingRequestWhereInput {
  const closed = [...SOURCING_ITEM_CLOSED_STATUSES];
  const and: Prisma.SourcingRequestWhereInput[] = [];
  if (filter.turn) and.push(sourcingTurnWhere(filter.turn, clock));
  if (filter.attention === true)
    and.push({ items: { some: attentionItem(clock) } });
  if (filter.attention === false)
    and.push({ NOT: { items: { some: attentionItem(clock) } } });
  if (filter.open === true)
    and.push({ items: { some: { status: { notIn: closed } } } });
  if (filter.open === false)
    and.push({ items: { every: { status: { in: closed } } } });
  if (filter.status) and.push({ items: { some: { status: filter.status } } });
  if (filter.channel) and.push({ channel: filter.channel });
  if (filter.ownerId) and.push({ ownerId: filter.ownerId });
  if (filter.overdue) and.push({ items: { some: overdueItem(clock) } });
  const q = filter.q?.trim();
  if (q) {
    const text = { contains: q, mode: "insensitive" as const };
    and.push({
      OR: [
        { contactName: text },
        { contactPhone: text },
        { contactEmail: text },
        { note: text },
        { customer: { displayName: text } },
        {
          items: {
            some: {
              OR: [
                { description: text },
                { species: text },
                { supplierName: text },
              ],
            },
          },
        },
      ],
    });
  }
  return and.length ? { AND: and } : {};
}

@Injectable()
export class SourcingRequestsRepository extends Repository {
  constructor() {
    super(prisma);
  }

  /** The newest question first; the cursor is the last row's id (receivedAt, then id, keep the order total). */
  async list(
    filter: SourcingListFilter,
    today: string,
    now = new Date(),
  ): Promise<SourcingRequestPage> {
    const clock = { today, now };
    const rows = await this.database.sourcingRequest.findMany({
      where: sourcingListWhere(filter, clock),
      include: summaryInclude,
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      take: SOURCING_PAGE_SIZE + 1,
      ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    });
    const page = rows.slice(0, SOURCING_PAGE_SIZE);
    return {
      items: page.map((row) => toSummary(row, clock)),
      nextCursor:
        rows.length > SOURCING_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /** The turn buttons' numbers: each turn, all, and the ones asking for attention, within the same channel, owner, text. */
  async turnCounts(
    filter: Pick<SourcingListFilter, "channel" | "ownerId" | "q">,
    today: string,
    now = new Date(),
  ): Promise<SourcingTurnCounts> {
    const clock = { today, now };
    const count = (more: SourcingListFilter) =>
      this.database.sourcingRequest.count({
        where: sourcingListWhere({ ...filter, ...more }, clock),
      });
    const [mine, customer, inTransit, closed, all, attention] =
      await Promise.all([
        ...SOURCING_TURNS.map((turn) => count({ turn })),
        count({}),
        count({ attention: true }),
      ]);
    return {
      MINE: mine!,
      CUSTOMER: customer!,
      IN_TRANSIT: inTransit!,
      CLOSED: closed!,
      ALL: all!,
      ATTENTION: attention!,
    };
  }

  async detail(
    id: string,
    today: string,
    now = new Date(),
  ): Promise<SourcingRequestDetail | null> {
    const row = await this.database.sourcingRequest.findUnique({
      where: { id },
      include: detailInclude,
    });
    if (!row) return null;
    return {
      ...toSummary(row, { today, now }),
      createdBy: person(row.createdBy),
      createdAt: row.createdAt.toISOString(),
      log: row.log.map(toLog),
    };
  }

  /** The request, its items and its CREATED log row in one transaction: a half-entered request cannot be stored. */
  async create(input: {
    header: SourcingHeaderData;
    items: readonly SourcingItemData[];
    actorId: string;
  }): Promise<string> {
    return this.database.$transaction(async (tx) => {
      const created = await tx.sourcingRequest.create({
        data: {
          ...input.header,
          createdById: input.actorId,
          items: {
            create: input.items.map((item, position) => ({
              position,
              ...itemColumns(item),
            })),
          },
        },
        select: { id: true },
      });
      await tx.sourcingRequestLog.create({
        data: {
          sourcingRequestId: created.id,
          kind: "CREATED",
          channel: input.header.channel,
          actorUserId: input.actorId,
        },
      });
      return created.id;
    });
  }

  async updateHeader(
    id: string,
    data: Partial<SourcingHeaderData>,
  ): Promise<boolean> {
    const result = await this.database.sourcingRequest.updateMany({
      where: { id },
      data,
    });
    return result.count > 0;
  }

  /** The new item goes to the end; the ITEM_ADDED row in the same transaction. */
  async addItem(
    id: string,
    item: SourcingItemData,
    actorId: string,
  ): Promise<string> {
    return this.database.$transaction(async (tx) => {
      const last = await tx.sourcingRequestItem.findFirst({
        where: { sourcingRequestId: id },
        orderBy: { position: "desc" },
        select: { position: true },
      });
      const created = await tx.sourcingRequestItem.create({
        data: {
          sourcingRequestId: id,
          position: (last?.position ?? -1) + 1,
          ...itemColumns(item),
        },
        select: { id: true },
      });
      await tx.sourcingRequestLog.create({
        data: {
          sourcingRequestId: id,
          itemId: created.id,
          kind: "ITEM_ADDED",
          actorUserId: actorId,
        },
      });
      await tx.sourcingRequest.update({
        where: { id },
        data: { updatedAt: new Date() },
      });
      return created.id;
    });
  }

  async item(
    id: string,
    itemId: string,
  ): Promise<{
    status: SourcingItemStatus;
    quotedPrice: number | null;
    description: string | null;
    species: string | null;
  } | null> {
    const row = await this.database.sourcingRequestItem.findFirst({
      where: { id: itemId, sourcingRequestId: id },
      select: {
        status: true,
        quotedPrice: true,
        description: true,
        species: true,
      },
    });
    return row ? { ...row, quotedPrice: money(row.quotedPrice) } : null;
  }

  /** The request's item ids, in their order; `null` when there is no such request (the photo list's door, beszerzes-kep). */
  async itemIds(id: string): Promise<string[] | null> {
    const row = await this.database.sourcingRequest.findUnique({
      where: { id },
      select: {
        items: { select: { id: true }, orderBy: { position: "asc" } },
      },
    });
    return row ? row.items.map((item) => item.id) : null;
  }

  /** The edit and its ITEM_UPDATED row (the changed fields' names) together. Nothing changed: no row. */
  async updateItem(
    id: string,
    itemId: string,
    patch: SourcingItemPatch,
    actorId: string,
  ): Promise<void> {
    const fields = Object.keys(itemColumns(patch));
    if (!fields.length) return;
    await this.database.$transaction(async (tx) => {
      await tx.sourcingRequestItem.update({
        where: { id: itemId, sourcingRequestId: id },
        data: itemColumns(patch),
      });
      await tx.sourcingRequestLog.create({
        data: {
          sourcingRequestId: id,
          itemId,
          kind: "ITEM_UPDATED",
          payload: { fields },
          actorUserId: actorId,
        },
      });
      await tx.sourcingRequest.update({
        where: { id },
        data: { updatedAt: new Date() },
      });
    });
  }

  /**
   * PIECES OF THE SAME THING MERGED INTO ONE ITEM (Luca, 2026-12-15). Under row locks, in one transaction: the rule is asked
   * again on the locked rows (`sourcingMergeProblem`), the counts are added to the target, the merged items' photo links and
   * log rows move to it (a photo the target already has is not linked twice; the photo trigger refuses to delete an item that
   * still has links), the merged items go, and one ITEM_UPDATED row says how many were merged.
   */
  async mergeItems(input: {
    id: string;
    targetId: string;
    itemIds: readonly string[];
    actorId: string;
  }): Promise<void> {
    const ids = [input.targetId, ...input.itemIds];
    await this.database.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT "id" FROM "SourcingRequestItem" WHERE "sourcingRequestId" = ${input.id} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`,
      );
      if (locked.length !== ids.length)
        throw new SourcingMergeRefused(
          "Nincs ilyen tétel ennél a megkeresésnél.",
          true,
        );
      const rows = await tx.sourcingRequestItem.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          productId: true,
          description: true,
          species: true,
          size: true,
          quantity: true,
          status: true,
          lostReason: true,
          quotedPrice: true,
          purchasePrice: true,
          supplierId: true,
          supplierName: true,
          expectedArrivalOn: true,
        },
      });
      const facts = new Map(
        rows.map((row) => [
          row.id,
          {
            ...row,
            quotedPrice: money(row.quotedPrice),
            purchasePrice: money(row.purchasePrice),
            expectedArrivalOn: day(row.expectedArrivalOn),
          },
        ]),
      );
      const target = facts.get(input.targetId)!;
      for (const id of input.itemIds) {
        const problem = sourcingMergeProblem(target, facts.get(id)!);
        if (problem) throw new SourcingMergeRefused(problem);
      }
      const merged = [...input.itemIds];
      const pieces = merged.reduce(
        (sum, id) => sum + facts.get(id)!.quantity,
        0,
      );
      // the photos: a document the target already shows is not linked twice
      const targetDocuments = (
        await tx.documentLink.findMany({
          where: {
            ownerType: "SOURCING_REQUEST_ITEM",
            ownerId: input.targetId,
          },
          select: { documentId: true },
        })
      ).map((link) => link.documentId);
      await tx.documentLink.deleteMany({
        where: {
          ownerType: "SOURCING_REQUEST_ITEM",
          ownerId: { in: merged },
          documentId: { in: targetDocuments },
        },
      });
      await tx.documentLink.updateMany({
        where: { ownerType: "SOURCING_REQUEST_ITEM", ownerId: { in: merged } },
        data: { ownerId: input.targetId },
      });
      // the merged items' history stays, on the item they became
      await tx.sourcingRequestLog.updateMany({
        where: { sourcingRequestId: input.id, itemId: { in: merged } },
        data: { itemId: input.targetId },
      });
      await tx.sourcingRequestItem.update({
        where: { id: input.targetId },
        data: { quantity: { increment: pieces } },
      });
      await tx.sourcingRequestItem.deleteMany({
        where: { id: { in: merged }, sourcingRequestId: input.id },
      });
      await tx.sourcingRequestLog.create({
        data: {
          sourcingRequestId: input.id,
          itemId: input.targetId,
          kind: "ITEM_UPDATED",
          payload: { fields: ["quantity"], mergedItems: merged.length },
          text: `${merged.length + 1} azonos tétel összevonva, ${target.quantity + pieces} db.`,
          actorUserId: input.actorId,
        },
      });
      await tx.sourcingRequest.update({
        where: { id: input.id },
        data: { updatedAt: new Date() },
      });
    });
  }

  /**
   * THE STATUS CHANGE, CONDITIONAL ON THE STATUS THE CALLER SAW: two people moving the same item at once, the second
   * finds a different status and gets nothing written (`SourcingItemRaceLost`). The STATUS_CHANGED row is written in the
   * same transaction. Leaving LOST clears the reason (DB CHECK `SourcingRequestItem_lost_has_reason`).
   */
  async changeStatus(input: {
    id: string;
    itemId: string;
    from: SourcingItemStatus;
    to: SourcingItemStatus;
    lostReason: SourcingLostReason | null;
    lostNote: string | null;
    quotedPrice?: number;
    text: string | null;
    actorId: string;
  }): Promise<void> {
    await this.database.$transaction(async (tx) => {
      const moved = await tx.sourcingRequestItem.updateMany({
        where: {
          id: input.itemId,
          sourcingRequestId: input.id,
          status: input.from,
        },
        data: {
          status: input.to,
          statusChangedAt: new Date(),
          lostReason: input.to === "LOST" ? input.lostReason : null,
          lostNote: input.to === "LOST" ? input.lostNote : null,
          ...(input.quotedPrice !== undefined
            ? { quotedPrice: input.quotedPrice }
            : {}),
        },
      });
      if (moved.count === 0) throw new SourcingItemRaceLost();
      await tx.sourcingRequestLog.create({
        data: {
          sourcingRequestId: input.id,
          itemId: input.itemId,
          kind: "STATUS_CHANGED",
          fromStatus: input.from,
          toStatus: input.to,
          text: input.text,
          actorUserId: input.actorId,
        },
      });
      await tx.sourcingRequest.update({
        where: { id: input.id },
        data: { updatedAt: new Date() },
      });
    });
  }

  async addLog(input: {
    id: string;
    kind: SourcingRequestLogKind;
    text: string;
    channel: SourcingRequestChannel | null;
    actorId: string;
  }): Promise<void> {
    await this.database.$transaction([
      this.database.sourcingRequestLog.create({
        data: {
          sourcingRequestId: input.id,
          kind: input.kind,
          text: input.text,
          channel: input.channel,
          actorUserId: input.actorId,
        },
      }),
      this.database.sourcingRequest.update({
        where: { id: input.id },
        data: { updatedAt: new Date() },
      }),
    ]);
  }

  /**
   * THE REMINDERS' CANDIDATES (beszerzes-s4): the overdue or stale items (`attentionItem`, the list's own rule) of the
   * requests whose owner is an active colleague who can still see them (`sourcing.view`, no partner, no machine account).
   * A request without an owner, or with one who left, has nobody to remind: it stays first on the list.
   */
  async reminderCandidates(
    clock: SourcingClock,
  ): Promise<SourcingReminderCandidate[]> {
    const rows = await this.database.sourcingRequestItem.findMany({
      where: {
        AND: [
          attentionItem(clock),
          {
            sourcingRequest: {
              owner: {
                is: {
                  isActive: true,
                  isServiceAccount: false,
                  customerId: null,
                  supplierId: null,
                  ...usersWithPermissionWhere(
                    PERMISSIONS.SOURCING_VIEW,
                    INTERNAL_ROLES,
                  ),
                },
              },
            },
          },
        ],
      },
      select: {
        id: true,
        description: true,
        species: true,
        size: true,
        quantity: true,
        status: true,
        expectedArrivalOn: true,
        statusChangedAt: true,
        product: { select: { name: true } },
        sourcingRequest: {
          select: { id: true, ownerId: true, contactName: true },
        },
      },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => ({
      itemId: row.id,
      requestId: row.sourcingRequest.id,
      ownerId: row.sourcingRequest.ownerId!,
      contactName: row.sourcingRequest.contactName,
      subject: sourcingReminderSubject({
        productName: row.product?.name ?? null,
        description: row.description,
        species: row.species,
        size: row.size,
        quantity: row.quantity,
      }),
      status: row.status,
      expectedArrivalOn: day(row.expectedArrivalOn),
      statusChangedAt: row.statusChangedAt,
    }));
  }

  /** Who may own a request: active colleagues (no partner, no machine account) holding `sourcing.manage`. */
  async ownerOptions(): Promise<SourcingPerson[]> {
    const rows = await this.database.user.findMany({
      where: {
        isActive: true,
        isServiceAccount: false,
        customerId: null,
        supplierId: null,
        ...usersWithPermissionWhere(
          PERMISSIONS.SOURCING_MANAGE,
          INTERNAL_ROLES,
        ),
      },
      select: { id: true, displayName: true, nickname: true },
      orderBy: [{ displayName: "asc" }, { id: "asc" }],
    });
    return rows.map((row) => person(row)!);
  }

  async exists(model: "customer" | "product" | "supplier", id: string) {
    const where = { where: { id }, select: { id: true } } as const;
    if (model === "customer")
      return (await this.database.customer.findUnique(where)) !== null;
    if (model === "product")
      return (await this.database.product.findUnique(where)) !== null;
    return (await this.database.supplier.findUnique(where)) !== null;
  }

  async customerName(id: string): Promise<string | null> {
    const row = await this.database.customer.findUnique({
      where: { id },
      select: { displayName: true },
    });
    return row?.displayName ?? null;
  }

  async productName(id: string): Promise<string | null> {
    const row = await this.database.product.findUnique({
      where: { id },
      select: { name: true },
    });
    return row?.name ?? null;
  }
}

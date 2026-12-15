import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  budapestDayKey,
  sourcingStatusNeedsQuotedPrice,
  sourcingTransitionProblem,
  SOURCING_ITEM_STATUS_LABELS,
  type AuthenticatedUser,
  type SourcingPerson,
  type SourcingRequestDetail,
  type SourcingRequestPage,
  type SourcingTurnCounts,
} from "@acropora/types";

import { requireInternalWriter } from "../worksheets/worksheet-internal-write.js";
import type {
  SourcingCountQueryDto,
  SourcingHeaderDto,
  SourcingItemDto,
  SourcingListQueryDto,
  SourcingNoteDto,
  SourcingStatusDto,
  CreateSourcingRequestDto,
} from "./dto/sourcing-request.dto.js";
import {
  SourcingItemRaceLost,
  SourcingMergeRefused,
  SourcingRequestsRepository,
  type SourcingHeaderData,
  type SourcingItemData,
  type SourcingItemPatch,
} from "./sourcing-requests.repository.js";

/** The repository as the service uses it: the specs hand in a fake of exactly this. */
export type SourcingStore = Pick<
  SourcingRequestsRepository,
  | "list"
  | "turnCounts"
  | "detail"
  | "create"
  | "updateHeader"
  | "addItem"
  | "item"
  | "itemIds"
  | "updateItem"
  | "changeStatus"
  | "addLog"
  | "ownerOptions"
  | "exists"
  | "customerName"
  | "productName"
>;

/** A receivedAt this far ahead is a typo, not a clock difference. */
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;

/** A query flag: "1"/"true" is `true`, "0"/"false" is `false`, absent stays absent. */
function flag(value: string | undefined): boolean | undefined {
  return value === undefined ? undefined : value === "1" || value === "true";
}

/** Trimmed text, `null` for empty; `undefined` stays `undefined` (the field was not sent). */
function text(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/**
 * BESZERZÉSTÁMOGATÁS S1 (beszerzes-s1): the rules around the repository. Internal colleagues only (a partner account
 * cannot hold the rights today, and this keeps it so if one is ever granted one by one); the route decides view or
 * manage, the status steps come from the shared `sourcingTransitionProblem`.
 */
@Injectable()
export class SourcingRequestsService {
  constructor(private readonly repository: SourcingRequestsRepository) {}

  private today(now = new Date()): string {
    return budapestDayKey(now);
  }

  async list(
    actor: AuthenticatedUser,
    query: SourcingListQueryDto,
  ): Promise<SourcingRequestPage> {
    requireInternalWriter(actor, "A beszerzési kérések megtekintése");
    const now = new Date();
    return this.repository.list(
      {
        turn: query.turn,
        attention: flag(query.attention),
        open:
          query.open === undefined
            ? undefined
            : query.open === "1" || query.open === "true",
        status: query.status,
        channel: query.channel,
        ownerId: query.ownerId,
        overdue: query.overdue === "1" || query.overdue === "true",
        q: query.q,
        cursor: query.cursor,
      },
      this.today(now),
      now,
    );
  }

  /** The turn buttons' numbers, within the same channel, owner and text as the list. */
  async turnCounts(
    actor: AuthenticatedUser,
    query: SourcingCountQueryDto,
  ): Promise<SourcingTurnCounts> {
    requireInternalWriter(actor, "A beszerzési kérések megtekintése");
    const now = new Date();
    return this.repository.turnCounts(
      { channel: query.channel, ownerId: query.ownerId, q: query.q },
      this.today(now),
      now,
    );
  }

  async detail(
    id: string,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "A beszerzési kérés megtekintése");
    return this.detailOr404(id);
  }

  async ownerOptions(actor: AuthenticatedUser): Promise<SourcingPerson[]> {
    requireInternalWriter(actor, "A felelősök listája");
    return this.repository.ownerOptions();
  }

  async create(
    input: CreateSourcingRequestDto,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Beszerzési kérés felvitele");
    if (!input.channel)
      throw new BadRequestException(
        "Add meg, hol jött a kérés (e-mail, Messenger, üzlet, telefon).",
      );
    const customerId = text(input.customerId) ?? null;
    const contactName =
      text(input.contactName) ??
      (customerId ? await this.customerNameOr400(customerId) : null);
    if (!contactName)
      throw new BadRequestException(
        "Add meg a vevő nevét, vagy válaszd ki a vevők közül.",
      );
    const ownerId = text(input.ownerId);
    const header: SourcingHeaderData = {
      customerId,
      contactName,
      contactPhone: text(input.contactPhone) ?? null,
      contactEmail: text(input.contactEmail) ?? null,
      channel: input.channel,
      receivedAt: this.receivedAt(input.receivedAt),
      ownerId:
        ownerId === undefined || ownerId === null
          ? actor.id
          : await this.ownerOr400(ownerId),
      note: text(input.note) ?? null,
    };
    const items: SourcingItemData[] = [];
    for (const item of input.items) items.push(await this.newItem(item));
    const id = await this.repository.create({
      header,
      items,
      actorId: actor.id,
    });
    return this.detailOr404(id);
  }

  async update(
    id: string,
    input: SourcingHeaderDto,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Beszerzési kérés módosítása");
    const before = await this.detailOr404(id);
    const data: Partial<SourcingHeaderData> = {};
    const customerId = text(input.customerId);
    if (customerId !== undefined) {
      data.customerId = customerId;
      // switching to a customer brings their name, unless a name is sent with it
      if (customerId !== null && input.contactName === undefined)
        data.contactName = await this.customerNameOr400(customerId);
      else if (customerId !== null) await this.customerNameOr400(customerId);
    }
    const contactName = text(input.contactName);
    if (contactName === null)
      throw new BadRequestException("A vevő neve nem lehet üres.");
    if (contactName !== undefined) data.contactName = contactName;
    const phone = text(input.contactPhone);
    if (phone !== undefined) data.contactPhone = phone;
    const email = text(input.contactEmail);
    if (email !== undefined) data.contactEmail = email;
    if (input.channel === null)
      throw new BadRequestException("A csatorna nem lehet üres.");
    if (input.channel !== undefined) data.channel = input.channel;
    if (input.receivedAt !== undefined)
      data.receivedAt = this.receivedAt(input.receivedAt);
    const ownerId = text(input.ownerId);
    if (ownerId !== undefined)
      data.ownerId = ownerId === null ? null : await this.ownerOr400(ownerId);
    const note = text(input.note);
    if (note !== undefined) data.note = note;
    if (Object.keys(data).length)
      await this.repository.updateHeader(before.id, data);
    return this.detailOr404(id);
  }

  async addItem(
    id: string,
    input: SourcingItemDto,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Tétel hozzáadása");
    await this.detailOr404(id);
    await this.repository.addItem(id, await this.newItem(input), actor.id);
    return this.detailOr404(id);
  }

  async updateItem(
    id: string,
    itemId: string,
    input: SourcingItemDto,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Tétel módosítása");
    const item = await this.repository.item(id, itemId);
    if (!item) throw new NotFoundException("Nincs ilyen tétel.");
    const patch = await this.itemPatch(input);
    // a product picked without a text brings its name (the item must always say what was asked)
    if (patch.productId && input.description === undefined)
      patch.description = await this.repository.productName(patch.productId);
    const description =
      patch.description !== undefined ? patch.description : item.description;
    const species = patch.species !== undefined ? patch.species : item.species;
    if (description === null && species === null)
      throw new BadRequestException(
        "A tételnél meg kell adni, mit kér a vevő (leírás vagy faj).",
      );
    if (
      patch.quotedPrice === null &&
      sourcingStatusNeedsQuotedPrice(item.status)
    )
      throw new BadRequestException(
        `„${SOURCING_ITEM_STATUS_LABELS[item.status]}” állapotban a vevőnek mondott ár nem törölhető.`,
      );
    await this.repository.updateItem(id, itemId, patch, actor.id);
    return this.detailOr404(id);
  }

  async changeStatus(
    id: string,
    itemId: string,
    input: SourcingStatusDto,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Tétel állapotának módosítása");
    const item = await this.repository.item(id, itemId);
    if (!item) throw new NotFoundException("Nincs ilyen tétel.");
    if (item.status !== input.fromStatus) throw this.moved(item.status);
    const problem = sourcingTransitionProblem(item.status, input.status, {
      quotedPrice: input.quotedPrice ?? item.quotedPrice,
      lostReason: input.lostReason ?? null,
    });
    if (problem) throw new BadRequestException(problem);
    try {
      await this.repository.changeStatus({
        id,
        itemId,
        from: item.status,
        to: input.status,
        lostReason: input.lostReason ?? null,
        lostNote: text(input.lostNote) ?? null,
        ...(input.quotedPrice !== undefined
          ? { quotedPrice: input.quotedPrice }
          : {}),
        text: text(input.text) ?? null,
        actorId: actor.id,
      });
    } catch (error) {
      if (!(error instanceof SourcingItemRaceLost)) throw error;
      const now = await this.repository.item(id, itemId);
      throw this.moved(now?.status ?? item.status);
    }
    return this.detailOr404(id);
  }

  /** Pieces of the same thing merged into one item (Luca, 2026-12-15; the rule: `sourcingMergeProblem`). */
  async mergeItems(
    id: string,
    itemId: string,
    itemIds: readonly string[],
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Tételek összevonása");
    const others = [...new Set(itemIds)];
    if (others.includes(itemId))
      throw new BadRequestException("Egy tétel nem vonható össze önmagával.");
    await this.detailOr404(id);
    try {
      await this.repository.mergeItems({
        id,
        targetId: itemId,
        itemIds: others,
        actorId: actor.id,
      });
    } catch (error) {
      if (!(error instanceof SourcingMergeRefused)) throw error;
      throw error.notFound
        ? new NotFoundException(error.message)
        : new BadRequestException(error.message);
    }
    return this.detailOr404(id);
  }

  async addNote(
    id: string,
    input: SourcingNoteDto,
    actor: AuthenticatedUser,
  ): Promise<SourcingRequestDetail> {
    requireInternalWriter(actor, "Bejegyzés a beszerzési kéréshez");
    await this.detailOr404(id);
    const body = text(input.text);
    if (!body) throw new BadRequestException("A bejegyzés nem lehet üres.");
    await this.repository.addLog({
      id,
      kind: "NOTE",
      text: body,
      channel: input.channel ?? null,
      actorId: actor.id,
    });
    return this.detailOr404(id);
  }

  /**
   * THE PHOTOS' DOOR (beszerzes-kep): an internal caller and an item of THIS request. The photos themselves are the shared document
   * store's; the photo controller asks here first, so an item of another request, or an unknown one, answers 404 before the store.
   */
  async photoItem(
    id: string,
    itemId: string,
    actor: AuthenticatedUser,
  ): Promise<void> {
    requireInternalWriter(actor, "A tétel képei");
    if (!(await this.repository.item(id, itemId)))
      throw new NotFoundException("Nincs ilyen tétel.");
  }

  /** The same door for the whole request's photo list: its item ids, or 404. */
  async photoItems(id: string, actor: AuthenticatedUser): Promise<string[]> {
    requireInternalWriter(actor, "A tétel képei");
    const ids = await this.repository.itemIds(id);
    if (!ids) throw new NotFoundException("Nincs ilyen beszerzési kérés.");
    return ids;
  }

  // -------------------------------------------------------------------------

  private moved(status: keyof typeof SOURCING_ITEM_STATUS_LABELS) {
    return new ConflictException({
      message: `A tétel közben „${SOURCING_ITEM_STATUS_LABELS[status]}” állapotba került: frissítsd az oldalt.`,
      currentStatus: status,
    });
  }

  private async detailOr404(id: string): Promise<SourcingRequestDetail> {
    const now = new Date();
    const detail = await this.repository.detail(id, this.today(now), now);
    if (!detail) throw new NotFoundException("Nincs ilyen beszerzési kérés.");
    return detail;
  }

  private receivedAt(value: string | undefined): Date {
    if (value === undefined) return new Date();
    const at = new Date(value);
    if (
      Number.isNaN(at.getTime()) ||
      at.getTime() > Date.now() + FUTURE_TOLERANCE_MS
    )
      throw new BadRequestException("A kérés időpontja nem lehet a jövőben.");
    return at;
  }

  private async customerNameOr400(customerId: string): Promise<string> {
    const name = await this.repository.customerName(customerId);
    if (name === null) throw new BadRequestException("Nincs ilyen vevő.");
    return name;
  }

  private async ownerOr400(ownerId: string): Promise<string> {
    const options = await this.repository.ownerOptions();
    if (!options.some((option) => option.id === ownerId))
      throw new BadRequestException(
        "Felelősnek csak aktív, beszerzéstámogatási joggal rendelkező kolléga választható.",
      );
    return ownerId;
  }

  /** The edit's fields after the checks: an absent field stays absent, `null` clears. */
  private async itemPatch(input: SourcingItemDto): Promise<SourcingItemPatch> {
    const patch: SourcingItemPatch = {};
    const productId = text(input.productId);
    if (productId !== undefined) {
      if (
        productId !== null &&
        !(await this.repository.exists("product", productId))
      )
        throw new BadRequestException("Nincs ilyen termék.");
      patch.productId = productId;
    }
    const supplierId = text(input.supplierId);
    if (supplierId !== undefined) {
      if (
        supplierId !== null &&
        !(await this.repository.exists("supplier", supplierId))
      )
        throw new BadRequestException("Nincs ilyen szállító.");
      patch.supplierId = supplierId;
    }
    for (const key of [
      "description",
      "species",
      "size",
      "supplierName",
    ] as const) {
      const value = text(input[key]);
      if (value !== undefined) patch[key] = value;
    }
    if (input.quantity !== undefined) {
      if (input.quantity === null)
        throw new BadRequestException("A mennyiség nem lehet üres.");
      patch.quantity = input.quantity;
    }
    if (input.purchasePrice !== undefined)
      patch.purchasePrice = input.purchasePrice;
    if (input.quotedPrice !== undefined) patch.quotedPrice = input.quotedPrice;
    if (input.expectedArrivalOn !== undefined)
      patch.expectedArrivalOn = input.expectedArrivalOn;
    return patch;
  }

  /** A new item: every field set, a product's name as its description when none was written. */
  private async newItem(input: SourcingItemDto): Promise<SourcingItemData> {
    const patch = await this.itemPatch(input);
    const description =
      patch.description ??
      (patch.productId
        ? await this.repository.productName(patch.productId)
        : null);
    const species = patch.species ?? null;
    if (description === null && species === null)
      throw new BadRequestException(
        "A tételnél meg kell adni, mit kér a vevő (leírás, termék vagy faj).",
      );
    return {
      productId: patch.productId ?? null,
      description,
      species,
      size: patch.size ?? null,
      quantity: patch.quantity ?? 1,
      supplierId: patch.supplierId ?? null,
      supplierName: patch.supplierName ?? null,
      purchasePrice: patch.purchasePrice ?? null,
      quotedPrice: patch.quotedPrice ?? null,
      expectedArrivalOn: patch.expectedArrivalOn ?? null,
    };
  }
}

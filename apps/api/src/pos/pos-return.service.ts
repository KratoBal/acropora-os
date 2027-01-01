import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  CreatePosReturnInput,
  PosReturnListResponse,
  PosReturnView,
  PosSaleReturns,
} from "@acropora/types";

import type { PosSaleListQueryDto } from "./dto/pos-sale-list-query.dto.js";
import {
  PosReturnRepository,
  type PosReturnFacts,
} from "./pos-return.repository.js";
import { PosReturnLoyaltyService } from "./pos-return-loyalty.service.js";
import {
  lineFootprints,
  posReturnRefusal,
  returnableLines,
  returnLoyalty,
} from "./pos-return.rules.js";

const refusalOf = (facts: PosReturnFacts): string | null =>
  posReturnRefusal({
    orderNumber: facts.sale.orderNumber,
    status: facts.status,
    loyaltyRedeemedPoints: facts.loyaltyRedeemedPoints,
    loyaltyRedeemedHuf: facts.loyaltyRedeemedHuf,
    redemption: facts.sale.redemption,
  });

/**
 * THE TILL RETURN (card 0beddccf): the goods, the money's record, and the points the sale was paid with (card 3b24c63d). The sale's
 * invoice, the points it earned and the cash register's own document are separate steps.
 */
@Injectable()
export class PosReturnService {
  constructor(
    private readonly returns: PosReturnRepository,
    private readonly credits: PosReturnLoyaltyService,
  ) {}

  private async tillSale(saleId: string): Promise<PosReturnFacts> {
    const facts = await this.returns.facts(saleId);
    if (!facts || facts.channel !== "POS")
      throw new NotFoundException("Az eladás nem található.");
    return facts;
  }

  async forSale(saleId: string): Promise<PosSaleReturns> {
    const facts = await this.tillSale(saleId);
    return {
      refusal: refusalOf(facts),
      wholeOnly: lineFootprints(facts.sale) === null,
      loyalty: returnLoyalty(facts.sale, facts.earlier),
      lines: returnableLines(facts.sale, facts.earlier),
      returns: await this.returns.bySale(saleId),
    };
  }

  list(query: PosSaleListQueryDto): Promise<PosReturnListResponse> {
    return this.returns.list(query);
  }

  async create(
    saleId: string,
    input: CreatePosReturnInput,
    actorUserId: string,
  ): Promise<PosReturnView> {
    const note = input.note?.trim() || null;
    if (!note && input.lines.some((line) => !line.restock))
      throw new BadRequestException(
        "A nem eladható tételhez írd be a megjegyzésbe, mi a baja.",
      );
    await this.tillSale(saleId);
    const recorded = await this.returns.create({
      saleId,
      requestKey: input.key,
      actorUserId,
      refundMethod: input.refundMethod,
      note,
      lines: input.lines,
      shown: input.shown,
      refusal: refusalOf,
    });
    // the record stands whatever the webshop answers; the same request again gives a waiting credit one more try
    if (recorded.loyalty?.state !== "PENDING") return recorded;
    await this.credits.creditNow(recorded.id);
    return this.returns.one(recorded.id);
  }

  async retryLoyalty(id: string, actorUserId: string): Promise<PosReturnView> {
    await this.credits.retry(id, actorUserId);
    return this.returns.one(id);
  }

  async resolveLoyalty(
    id: string,
    actorUserId: string,
    note: string,
  ): Promise<PosReturnView> {
    await this.credits.resolve(id, actorUserId, note);
    return this.returns.one(id);
  }
}
